#!/usr/bin/env node
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { analyzeAcousticGuitarWav } from '../ample-guitar-suite/lib/wav-dsp.mjs';
import { parseScore } from '../ample-guitar-suite/lib/musicxml-parser.mjs';
import {
  mapScoreToGuitarGrid,
  applyAudioAndStyleDecisions,
  RYAN_DEFAULT_PROFILE,
} from '../ample-guitar-suite/lib/guitar-mapper.mjs';
import {
  validateArrangement,
  writeGriffFile,
  writeAgmStateFile,
  writeAmpleMidiFile,
} from '../ample-guitar-suite/lib/ample-exporter.mjs';
import {
  findReaperExe,
  findAmpleTemplateRpp,
  buildRenderRpp,
  renderWithReaper,
} from './lib/reaper-render.mjs';
import { loadNotesForSynth, synthesizeScoreToWav } from './lib/midi-synth.mjs';
import { AI_BACKENDS, generateAiMusic } from './lib/ai-music-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');
const RECORDINGS_ROOT = path.join(WORKSPACE_ROOT, 'recordings');
const HF_TOKEN_FILE = path.join(__dirname, '.hf_token');
const DEFAULT_AGM_TEMPLATE = path.join(
  WORKSPACE_ROOT,
  'prior projects',
  'Acoustic Guitar Analysis',
  'Christmas Day Ample Sound Example',
  'Christmas Day.agmstate'
);
const DEFAULT_PROFILE_PATH = path.join(
  WORKSPACE_ROOT,
  'tools',
  'ample-guitar-suite',
  'profiles',
  'ryan_christmas_day_profile.json'
);

const PORT = Number(process.env.PORT || 3456);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sanitizeName(s, fallback = 'Untitled') {
  return (String(s || '').replace(/[^a-zA-Z0-9 _.-]/g, '_').trim() || fallback);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 150 * 1024 * 1024) {
        reject(new Error('Payload too large (>150MB)'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj, null, 2));
}

/**
 * Convert raw audio DSP detected notes into a temporary score object placed at exact
 * startBar / startBeat so Ryan can generate Ample .griff + .mid straight from a recorded audio clip
 * even BEFORE writing a MusicXML score!
 */
function audioEventsToScore(analysis, meta) {
  const bpm = Number(meta.bpm || analysis.styleProfile.estimatedBpm || 80);
  const [beats, beatType] = (meta.timeSignature || '4/4').split('/').map(Number);
  const quartersPerBar = beats * (4 / beatType);
  const quarterSec = 60 / bpm;
  const startBar = Number(meta.startBar || 1);
  const startBeat = Number(meta.startBeat || 1);
  const baseQuarterOffset = (startBar - 1) * quartersPerBar + (startBeat - 1) * (4 / beatType);

  const notes = [];
  for (const n of analysis.events.notes) {
    if (!n.midi || n.midi < 36 || n.midi > 96) continue;
    const startQ = baseQuarterOffset + n.time / quarterSec;
    const durQ = Math.max(0.25, Math.min(4.0, (n.durationSec || 0.25) / quarterSec));
    notes.push({
      bar: Math.floor(startQ / quartersPerBar) + 1,
      beat: 1 + (startQ % quartersPerBar),
      startQuarter: +startQ.toFixed(4),
      durationQuarters: +durQ.toFixed(4),
      midi: n.midi,
      velocity: n.velocity,
      stringHint: null,
      fretHint: null,
      articulations: {
        hammerOn: false, pullOff: false, slide: false,
        bendSemitones: 0, harmonic: false, staccato: false, accent: false, slurStart: false,
      },
    });
  }

  return {
    sourceFile: 'recorded-audio',
    format: 'audio-transcribed',
    partName: meta.trackName || 'Recorded Acoustic Guitar',
    tempo: bpm,
    key: meta.key || 'E',
    timeSignature: meta.timeSignature || '4/4',
    beatsPerBar: beats || 4,
    beatType: beatType || 4,
    totalBars: Math.max(8, Math.ceil((notes.reduce((m, x) => Math.max(m, x.startQuarter + x.durationQuarters), 16)) / quartersPerBar)),
    notes,
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/api/health') {
      const reaperExe = findReaperExe();
      const ampleTemplate = findAmpleTemplateRpp(WORKSPACE_ROOT);
      return sendJson(res, 200, {
        ok: true,
        workspace: WORKSPACE_ROOT,
        recordingsRoot: RECORDINGS_ROOT,
        reaperReady: Boolean(reaperExe),
        reaperExe,
        ampleTemplateReady: Boolean(ampleTemplate),
        ampleTemplate: ampleTemplate ? path.relative(WORKSPACE_ROOT, ampleTemplate) : null,
      });
    }

    if (req.method === 'GET' && urlPath === '/api/list-recordings') {
      const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const proj = sanitizeName(parsedUrl.searchParams.get('project') || 'New_Acoustic_Idea', 'New_Acoustic_Idea');
      const sessionDir = path.join(RECORDINGS_ROOT, proj);
      const items = [];
      const scan = (dir, isRendered) => {
        if (!fs.existsSync(dir)) return;
        for (const f of fs.readdirSync(dir)) {
          const low = f.toLowerCase();
          if (f.startsWith('._') || (!low.endsWith('.wav') && !low.endsWith('.mp3') && !low.endsWith('.flac'))) continue;
          const full = path.join(dir, f);
          const stat = fs.statSync(full);
          const base = f.replace(/\.(wav|mp3|flac)$/i, '');
          const metaPath = path.join(dir, `${base}.meta.json`);
          let meta = {};
          if (fs.existsSync(metaPath)) {
            try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch {}
          }
          const isAi = isRendered === 'ai';
          items.push({
            name: base,
            filename: f,
            relPath: path.relative(RECORDINGS_ROOT, full).replace(/\\/g, '/'),
            isRendered: Boolean(isRendered),
            startBar: isRendered ? 1 : (meta.startBar || 1),
            startBeat: isRendered ? 1 : (meta.startBeat || 1),
            trackName: isAi ? 'AI Studio (ACE-Step)' : isRendered ? 'Ample Guitar M (Rendered)' : (meta.trackName || 'Acoustic Guitar (Main)'),
            trackRole: isAi ? 'ai_generated' : isRendered ? 'ample_rendered' : (meta.trackRole || 'acoustic_guitar_main'),
            mtimeMs: stat.mtimeMs,
          });
        }
      };
      scan(sessionDir, false);
      scan(path.join(sessionDir, 'ample_out'), true);
      scan(path.join(sessionDir, 'ai_out'), 'ai');
      items.sort((a, b) => a.isRendered - b.isRendered || b.mtimeMs - a.mtimeMs);
      return sendJson(res, 200, { ok: true, project: proj, items });
    }

    if (req.method === 'GET' && urlPath === '/api/recording-file') {
      const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const rel = (parsedUrl.searchParams.get('path') || '').replace(/\.\./g, '');
      const full = path.resolve(RECORDINGS_ROOT, rel);
      if (!full.startsWith(RECORDINGS_ROOT) || !fs.existsSync(full)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      const ct = ext === '.mp3' ? 'audio/mpeg' : ext === '.flac' ? 'audio/flac' : 'audio/wav';
      res.writeHead(200, { 'Content-Type': ct });
      fs.createReadStream(full).pipe(res);
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/ai/info') {
      const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
      const proj = sanitizeName(parsedUrl.searchParams.get('project') || 'New_Acoustic_Idea', 'New_Acoustic_Idea');
      const scoreFiles = [];
      const walkScores = (dir, depth = 0) => {
        if (depth > 3 || !fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('._') || entry.name.startsWith('.')) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walkScores(full, depth + 1);
          else if (/\.(mid|midi|musicxml|xml)$/i.test(entry.name) && !entry.name.endsWith('.agmstate')) {
            scoreFiles.push(path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/'));
          }
        }
      };
      walkScores(path.join(RECORDINGS_ROOT, proj));
      walkScores(path.join(WORKSPACE_ROOT, 'prior projects'));
      const savedToken = fs.existsSync(HF_TOKEN_FILE) ? fs.readFileSync(HF_TOKEN_FILE, 'utf8').trim() : '';
      return sendJson(res, 200, {
        ok: true,
        backends: Object.values(AI_BACKENDS),
        hasSavedToken: Boolean(savedToken || process.env.HF_TOKEN),
        scoreFiles: scoreFiles.slice(0, 60),
      });
    }

    if (req.method === 'POST' && urlPath === '/api/ai/synth-midi') {
      const body = await readJsonBody(req);
      const proj = sanitizeName(body.projectName, 'Untitled_Session');
      const aiDir = path.join(RECORDINGS_ROOT, proj, 'ai_out');
      fs.mkdirSync(aiDir, { recursive: true });

      let filePath = null;
      if (body.scorePath) {
        const resolved = path.isAbsolute(body.scorePath)
          ? body.scorePath
          : path.join(WORKSPACE_ROOT, body.scorePath);
        if (!fs.existsSync(resolved)) return sendJson(res, 400, { error: `Score not found: ${body.scorePath}` });
        filePath = resolved;
      }

      const parsed = loadNotesForSynth({
        filePath,
        fileBase64: body.fileBase64,
        filename: body.filename,
        bpmOverride: body.useSessionBpm ? body.bpm : null,
      });
      const synth = synthesizeScoreToWav(parsed, {
        timbre: body.timbre || 'ensemble',
        maxDurationSec: body.durationSec || 90,
      });
      const stemName = sanitizeName(
        path.basename(body.filename || body.scorePath || 'MIDI_Guide', path.extname(body.filename || body.scorePath || '.mid')),
        'MIDI_Guide'
      );
      const outPath = path.join(aiDir, `${stemName}_Guide_${synth.bpm}bpm.wav`);
      fs.writeFileSync(outPath, synth.wavBuffer);

      return sendJson(res, 200, {
        ok: true,
        audioBase64: synth.wavBuffer.toString('base64'),
        mimeType: 'audio/wav',
        clipName: `${stemName} (MIDI Guide)`,
        relPath: path.relative(WORKSPACE_ROOT, outPath).replace(/\\/g, '/'),
        durationSec: synth.durationSec,
        bpm: synth.bpm,
        noteCount: synth.noteCount,
        parts: synth.parts,
      });
    }

    if (req.method === 'POST' && urlPath === '/api/ai/generate') {
      const body = await readJsonBody(req);
      const proj = sanitizeName(body.projectName, 'Untitled_Session');
      const aiDir = path.join(RECORDINGS_ROOT, proj, 'ai_out');
      fs.mkdirSync(aiDir, { recursive: true });

      // Handle optional Hugging Face token persistence (stored only locally, never logged)
      let hfToken = (body.hfToken || '').trim();
      if (hfToken && body.saveToken !== false) {
        fs.writeFileSync(HF_TOKEN_FILE, hfToken, 'utf8');
      } else if (!hfToken && fs.existsSync(HF_TOKEN_FILE)) {
        hfToken = fs.readFileSync(HF_TOKEN_FILE, 'utf8').trim();
      }

      const mode = body.mode || 'text2music';
      let sourceAudioBuffer = null;
      let sourceFilename = 'source.wav';
      let guideRelPath = null;
      let effectiveBpm = Number(body.bpm || 80);
      let effectiveDuration = Number(body.durationSec || 20);

      if (mode === 'cover' || mode === 'repaint') {
        if (!body.sourceAudioBase64) {
          return sendJson(res, 400, { error: 'Select a clip on the timeline first for Cover / Repaint mode.' });
        }
        sourceAudioBuffer = Buffer.from(body.sourceAudioBase64, 'base64');
        sourceFilename = `${sanitizeName(body.clipName, 'clip')}.wav`;
      } else if (mode === 'midi2ai') {
        let filePath = null;
        if (body.scorePath) {
          const resolved = path.isAbsolute(body.scorePath)
            ? body.scorePath
            : path.join(WORKSPACE_ROOT, body.scorePath);
          if (!fs.existsSync(resolved)) return sendJson(res, 400, { error: `Score not found: ${body.scorePath}` });
          filePath = resolved;
        } else if (!body.fileBase64) {
          return sendJson(res, 400, { error: 'Pick a workspace MIDI/MusicXML file or upload one for MIDI → AI Audio mode.' });
        }
        const parsed = loadNotesForSynth({
          filePath,
          fileBase64: body.fileBase64,
          filename: body.filename,
          bpmOverride: body.useSessionBpm ? body.bpm : null,
        });
        const synth = synthesizeScoreToWav(parsed, {
          timbre: body.timbre || 'ensemble',
          maxDurationSec: Math.max(15, effectiveDuration),
        });
        effectiveBpm = synth.bpm || effectiveBpm;
        effectiveDuration = Math.min(120, Math.max(10, Math.ceil(synth.durationSec)));
        sourceAudioBuffer = synth.wavBuffer;
        const gName = sanitizeName(
          path.basename(body.filename || body.scorePath || 'MIDI', path.extname(body.filename || body.scorePath || '.mid')),
          'MIDI'
        );
        sourceFilename = `${gName}_guide.wav`;
        const gPath = path.join(aiDir, sourceFilename);
        fs.writeFileSync(gPath, sourceAudioBuffer);
        guideRelPath = path.relative(WORKSPACE_ROOT, gPath).replace(/\\/g, '/');
      }

      const result = await generateAiMusic({
        backend: body.backend || 'acestep-hf-v15',
        customUrl: body.customUrl,
        hfToken,
        mode,
        prompt: body.prompt,
        lyrics: body.lyrics,
        instrumental: Boolean(body.instrumental),
        bpm: effectiveBpm,
        key: body.key,
        timeSignature: body.timeSignature,
        durationSec: effectiveDuration,
        coverStrength: Number(body.coverStrength ?? 0.78),
        steps: Number(body.steps || 12),
        seed: body.seed,
        repaintStartSec: body.repaintStartSec,
        repaintEndSec: body.repaintEndSec,
        audioFormat: body.audioFormat || 'flac',
        sourceAudioBuffer,
        sourceFilename,
      });

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(11, 19);
      const tag = mode === 'midi2ai' ? 'MIDI_AI' : mode === 'cover' ? 'AI_Cover' : mode === 'repaint' ? 'AI_Repaint' : 'AI_Song';
      const outFilename = `${tag}_${stamp}${result.ext}`;
      const outPath = path.join(aiDir, outFilename);
      fs.writeFileSync(outPath, result.audioBuffer);

      return sendJson(res, 200, {
        ok: true,
        audioBase64: result.audioBuffer.toString('base64'),
        mimeType: result.mimeType,
        clipName: `${tag} (${effectiveBpm} BPM)`,
        relPath: path.relative(WORKSPACE_ROOT, outPath).replace(/\\/g, '/'),
        guideRelPath,
        bpm: effectiveBpm,
        durationSec: effectiveDuration,
        statusMsg: result.statusMsg,
        seed: result.seed,
      });
    }

    if (req.method === 'POST' && urlPath === '/api/save-session') {
      const body = await readJsonBody(req);
      const proj = sanitizeName(body.projectName, 'Untitled_Session');
      const sessionDir = path.join(RECORDINGS_ROOT, proj);
      fs.mkdirSync(sessionDir, { recursive: true });

      for (const f of (body.files || [])) {
        const safeFile = sanitizeName(f.filename, 'clip.wav');
        fs.writeFileSync(path.join(sessionDir, safeFile), Buffer.from(f.wavBase64, 'base64'));
      }
      fs.writeFileSync(path.join(sessionDir, 'session.json'), JSON.stringify(body.manifest, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, sessionDir: path.relative(WORKSPACE_ROOT, sessionDir) });
    }

    if (req.method === 'POST' && (urlPath === '/api/analyze-clip' || urlPath === '/api/generate-ample' || urlPath === '/api/render-ample')) {
      const body = await readJsonBody(req);
      const proj = sanitizeName(body.projectName, 'Untitled_Session');
      const clipName = sanitizeName(body.clipName, 'Take_1');
      const sessionDir = path.join(RECORDINGS_ROOT, proj);
      fs.mkdirSync(sessionDir, { recursive: true });

      const wavPath = path.join(sessionDir, `${clipName}.wav`);
      fs.writeFileSync(wavPath, Buffer.from(body.wavBase64, 'base64'));

      // Save clip placement metadata alongside WAV
      const metaPath = path.join(sessionDir, `${clipName}.meta.json`);
      fs.writeFileSync(metaPath, JSON.stringify({
        projectName: proj,
        clipName,
        trackName: body.trackName,
        trackRole: body.trackRole,
        bpm: body.bpm,
        timeSignature: body.timeSignature,
        key: body.key,
        startBar: body.startBar,
        startBeat: body.startBeat,
        startTimeSec: body.startTimeSec,
      }, null, 2), 'utf8');

      // Run our Acoustic Guitar DSP Analyzer at exact session BPM, Key, and Nuance tuning!
      const tuningOpts = body.nuanceOptions || {};
      const analysis = analyzeAcousticGuitarWav(wavPath, {
        bpm: body.bpm,
        key: body.key,
        slapSensitivity: tuningOpts.slapSensitivity,
        dynamics: tuningOpts.dynamics,
        legatoSensitivity: tuningOpts.legatoSensitivity,
        fxLevel: tuningOpts.fxLevel,
      });
      const analysisPath = path.join(sessionDir, `${clipName}_analysis.json`);
      fs.writeFileSync(analysisPath, JSON.stringify(analysis, null, 2), 'utf8');

      // Compact timestamped event markers for the DAW waveform overlay
      const markers = [
        ...analysis.events.slaps.map(e => ({ time: e.time, type: 'SLAP', color: '#ff4757', label: `Slap v${e.velocity}` })),
        ...analysis.events.bodyHits.map(e => ({ time: e.time, type: 'HIT', color: '#ffa502', label: `${e.ampleFx} v${e.velocity}` })),
        ...analysis.events.scratches.map(e => ({ time: e.time, type: 'SCR', color: '#ffd32a', label: `Scratch v${e.velocity}` })),
        ...analysis.events.silentPresses.map(e => ({ time: e.time, type: 'SP', color: '#94a3b8', label: 'Silent Press' })),
        ...analysis.events.hammerPulls.map(e => ({ time: e.time, type: 'HP', color: '#a78bfa', label: e.direction })),
        ...analysis.events.slides.map(e => ({ time: e.time, type: 'LS', color: '#c084fc', label: 'Legato Slide' })),
        ...(analysis.events.slideIns || []).map(e => ({ time: e.time, type: 'SI', color: '#e879f9', label: 'Slide In' })),
        ...analysis.events.palmMutes.map(e => ({ time: e.time, type: 'PM', color: '#38bdf8', label: 'Palm Mute' })),
        ...analysis.events.bends.map(e => ({ time: e.time, type: 'BND', color: '#2ed573', label: `Bend +${e.bendSemitones}st` })),
        ...analysis.events.vibratos.map(e => ({ time: e.time, type: 'VIB', color: '#34d399', label: `Vib ${e.ampleVibratoPct}%` })),
      ];

      if (urlPath === '/api/analyze-clip') {
        return sendJson(res, 200, {
          ok: true,
          wavPath: path.relative(WORKSPACE_ROOT, wavPath),
          analysisPath: path.relative(WORKSPACE_ROOT, analysisPath),
          analysis: analysis.styleProfile,
          markers,
        });
      }

      // Generate Ample Guitar M (.griff + .agmstate + .mid) aligned to startBar/startBeat!
      const outDir = path.join(sessionDir, 'ample_out');
      fs.mkdirSync(outDir, { recursive: true });

      let score;
      let audioOffsetSec = -(Number(body.startTimeSec || 0));
      if (body.scorePath) {
        const resolvedScore = path.isAbsolute(body.scorePath)
          ? body.scorePath
          : path.join(WORKSPACE_ROOT, body.scorePath);
        if (!fs.existsSync(resolvedScore)) {
          return sendJson(res, 400, { error: `MusicXML/MIDI score not found: ${resolvedScore}` });
        }
        score = parseScore(resolvedScore);
      } else {
        score = audioEventsToScore(analysis, body);
      }

      const styleProfile = fs.existsSync(DEFAULT_PROFILE_PATH)
        ? JSON.parse(fs.readFileSync(DEFAULT_PROFILE_PATH, 'utf8'))
        : RYAN_DEFAULT_PROFILE;

      const grid = mapScoreToGuitarGrid(score);
      const arranged = applyAudioAndStyleDecisions(grid, score, {
        audioAnalysis: analysis,
        styleProfile,
        audioOffsetSec,
      });

      const validation = validateArrangement(arranged);
      if (!validation.ok) {
        return sendJson(res, 500, { error: `Validation failed: ${validation.errors.join('; ')}` });
      }

      const outName = `${clipName}_Ample`;
      const meta = {
        name: outName,
        tempo: score.tempo,
        key: body.key || score.key || 'E',
        timeSignature: body.timeSignature || score.timeSignature || '4/4',
        author: 'Ryan Record',
      };

      const griffPath = path.join(outDir, `${outName}.griff`);
      const midiPath = path.join(outDir, `${outName}.mid`);
      const decisionsPath = path.join(outDir, `${outName}_decisions.json`);
      writeGriffFile(griffPath, arranged, meta);
      writeAmpleMidiFile(midiPath, arranged, meta);

      let agmPath = null;
      if (fs.existsSync(DEFAULT_AGM_TEMPLATE)) {
        agmPath = path.join(outDir, `${outName}.agmstate`);
        writeAgmStateFile(agmPath, DEFAULT_AGM_TEMPLATE, arranged, meta);
      }

      fs.writeFileSync(decisionsPath, JSON.stringify({
        meta,
        startBar: body.startBar,
        startBeat: body.startBeat,
        validation,
        decisions: arranged.decisionLog,
      }, null, 2), 'utf8');

      let renderedWavBase64 = null;
      let renderedWavRel = null;
      if (urlPath === '/api/render-ample') {
        const reaperExe = findReaperExe();
        if (!reaperExe) {
          return sendJson(res, 400, {
            error: 'reaper.exe not found in C:\\Program Files\\REAPER (x64)\\reaper.exe. Set REAPER_PATH env var if installed elsewhere.',
          });
        }
        const templateRpp = findAmpleTemplateRpp(WORKSPACE_ROOT);
        if (!templateRpp) {
          const expected = path.join(WORKSPACE_ROOT, 'tools', 'daw-recorder', 'templates', 'ample_guitar_template.rpp');
          return sendJson(res, 400, {
            error: `Ample Guitar Reaper template missing. Save a 1-track Reaper project with Ample Guitar M loaded (or copy Christmas Day.rpp) to: ${expected}`,
          });
        }
        const renderRppPath = path.join(outDir, `${outName}_render.rpp`);
        const renderedWavPath = path.join(outDir, `${outName}_Rendered.wav`);
        const maxStep = arranged.notes.reduce((m, n) => Math.max(m, n.end), 16);
        const renderEndSec = (maxStep * (60 / (score.tempo || 80) / 4)) + 3.0;

        buildRenderRpp({
          templateRppPath: templateRpp,
          midiPath,
          outWavPath: renderedWavPath,
          outRppPath: renderRppPath,
          bpm: score.tempo,
          timeSignature: meta.timeSignature,
          renderEndSec,
        });
        const actualWavPath = await renderWithReaper(reaperExe, renderRppPath, renderedWavPath);
        renderedWavBase64 = fs.readFileSync(actualWavPath).toString('base64');
        renderedWavRel = path.relative(WORKSPACE_ROOT, actualWavPath);
      }

      return sendJson(res, 200, {
        ok: true,
        wavPath: path.relative(WORKSPACE_ROOT, wavPath),
        analysis: analysis.styleProfile,
        markers,
        renderedWavBase64,
        outputs: {
          griff: path.relative(WORKSPACE_ROOT, griffPath),
          agmstate: agmPath ? path.relative(WORKSPACE_ROOT, agmPath) : null,
          midi: path.relative(WORKSPACE_ROOT, midiPath),
          decisions: path.relative(WORKSPACE_ROOT, decisionsPath),
          renderedWav: renderedWavRel,
        },
      });
    }

    // Serve static frontend files
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const filePath = path.join(__dirname, rel);
    if (!filePath.startsWith(__dirname) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Suite DAW Recorder running at http://127.0.0.1:${PORT}`);
  console.log(`Recordings save directory: ${RECORDINGS_ROOT}`);
});

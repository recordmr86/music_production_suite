import fs from 'fs';
import path from 'path';
import { loadAnyScore } from '../../composition-suite/lib/score-loader.mjs';

/**
 * Zero-dependency MIDI (.mid) & MusicXML (.musicxml) -> Stereo WAV Guide Synthesizer.
 * Renders warm, musically accurate guide audio (Acoustic Guitar Karplus-Strong,
 * Warm Piano, Bowed Strings, or Auto-Ensemble) for:
 *   1. Instant offline auditioning inside the DAW timeline
 *   2. Feeding directly into ACE-Step 1.5 Cover mode ("MIDI -> AI Studio Audio")
 *      so the AI preserves your exact melody, chords, tempo, and structure!
 */

function parseRawMidiBuffer(buf) {
  if (buf.length < 14 || buf.toString('ascii', 0, 4) !== 'MThd') {
    throw new Error('Not a valid Standard MIDI File (.mid)');
  }
  const numTracks = buf.readUInt16BE(10);
  const tpq = buf.readUInt16BE(12);
  let offset = 8 + buf.readUInt32BE(4);

  let tempo = 90;
  let beats = 4;
  let beatType = 4;
  const rawNotes = [];
  let hasHighOrMidNotes = false;

  for (let t = 0; t < numTracks && offset + 8 <= buf.length; t++) {
    const id = buf.toString('ascii', offset, offset + 4);
    const len = buf.readUInt32BE(offset + 4);
    offset += 8;
    const end = Math.min(buf.length, offset + len);
    if (id !== 'MTrk') { offset = end; continue; }

    let tick = 0;
    let runningStatus = 0;
    const active = new Map();
    let trackName = `Track ${t + 1}`;

    const readVLQ = () => {
      let val = 0;
      for (let i = 0; i < 4 && offset < end; i++) {
        const b = buf[offset++];
        val = (val << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return val;
    };

    while (offset < end) {
      tick += readVLQ();
      if (offset >= end) break;
      let status = buf[offset];
      if (status & 0x80) {
        offset++;
        if (status < 0xf0) runningStatus = status;
      } else {
        status = runningStatus;
      }

      if (status === 0xff) {
        const metaType = buf[offset++];
        const mLen = readVLQ();
        if (metaType === 0x03 && mLen > 0) {
          trackName = buf.toString('utf8', offset, Math.min(end, offset + mLen)).trim() || trackName;
        } else if (metaType === 0x51 && mLen === 3) {
          const usPerBeat = (buf[offset] << 16) | (buf[offset + 1] << 8) | buf[offset + 2];
          if (usPerBeat > 0) tempo = Math.round(60000000 / usPerBeat);
        } else if (metaType === 0x58 && mLen >= 2) {
          beats = buf[offset];
          beatType = 1 << buf[offset + 1];
        }
        offset += mLen;
      } else if (status === 0xf0 || status === 0xf7) {
        offset += readVLQ();
      } else {
        const type = status & 0xf0;
        const ch = status & 0x0f;
        if (type === 0x90 || type === 0x80) {
          const note = buf[offset++];
          const vel = buf[offset++];
          if (ch === 9) continue; // skip GM drum channel from tonal synth
          const key = `${ch}:${note}`;
          if (type === 0x90 && vel > 0) {
            if (active.has(key)) {
              const prev = active.get(key);
              rawNotes.push({ track: trackName, channel: ch, midi: note, velocity: prev.vel, startTick: prev.tick, endTick: tick });
            }
            active.set(key, { tick, vel });
            if (note >= 48 && note <= 84) hasHighOrMidNotes = true;
          } else if (active.has(key)) {
            const prev = active.get(key);
            rawNotes.push({ track: trackName, channel: ch, midi: note, velocity: prev.vel, startTick: prev.tick, endTick: Math.max(prev.tick + 1, tick) });
            active.delete(key);
          }
        } else if (type === 0xc0 || type === 0xd0) {
          offset += 1;
        } else if (type === 0xb0 || type === 0xe0 || type === 0xa0) {
          offset += 2;
        }
      }
    }
    // Close any unclosed notes
    for (const [k, prev] of active.entries()) {
      const note = Number(k.split(':')[1]);
      rawNotes.push({ track: trackName, channel: 0, midi: note, velocity: prev.vel, startTick: prev.tick, endTick: Math.max(prev.tick + tpq / 2, tick) });
    }
    offset = end;
  }

  // Filter out Ample Guitar keyswitches (24..36) & FX triggers (>= 89) if file looks like an Ample MIDI
  const looksLikeAmple = rawNotes.some(n => n.midi === 24 || n.midi === 29 || n.midi === 90) && hasHighOrMidNotes;
  const quarterSec = 60 / tempo;
  const notes = [];
  for (const n of rawNotes) {
    if (looksLikeAmple && (n.midi <= 36 || n.midi >= 89)) continue;
    if (n.midi < 21 || n.midi > 108) continue;
    const startSec = (n.startTick / tpq) * quarterSec;
    const durSec = Math.max(0.08, ((n.endTick - n.startTick) / tpq) * quarterSec);
    notes.push({
      midi: n.midi,
      startSec,
      durSec,
      velocity: n.velocity,
      part: n.track,
    });
  }
  notes.sort((a, b) => a.startSec - b.startSec);

  return {
    bpm: tempo,
    timeSignature: `${beats}/${beatType}`,
    key: 'C',
    notes,
    parts: [...new Set(notes.map(n => n.part))],
  };
}

export function loadNotesForSynth({ filePath, fileBase64, filename, bpmOverride }) {
  const ext = path.extname(filePath || filename || '.mid').toLowerCase();
  if (ext === '.mid' || ext === '.midi') {
    const buf = fileBase64 ? Buffer.from(fileBase64, 'base64') : fs.readFileSync(filePath);
    const parsed = parseRawMidiBuffer(buf);
    if (bpmOverride && Number(bpmOverride) > 0 && parsed.bpm > 0) {
      const scale = parsed.bpm / Number(bpmOverride);
      parsed.notes = parsed.notes.map(n => ({ ...n, startSec: n.startSec * scale, durSec: n.durSec * scale }));
      parsed.bpm = Number(bpmOverride);
    }
    return parsed;
  }

  if (ext === '.musicxml' || ext === '.xml') {
    let targetPath = filePath;
    let cleanup = null;
    if (fileBase64 && !filePath) {
      const tmp = path.join(process.cwd(), 'recordings', `_tmp_${Date.now()}.musicxml`);
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      fs.writeFileSync(tmp, Buffer.from(fileBase64, 'base64'));
      targetPath = tmp;
      cleanup = tmp;
    }
    try {
      const score = loadAnyScore(targetPath);
      const bpm = Number(bpmOverride || score.tempo || 90);
      const quarterSec = 60 / bpm;
      const notes = [];
      for (const p of (score.tracks || [])) {
        if (p.pitched === false) continue;
        for (const n of (p.notes || [])) {
          if (n.midi < 21 || n.midi > 108) continue;
          notes.push({
            midi: n.midi,
            startSec: n.startQuarter * quarterSec,
            durSec: Math.max(0.08, n.durationQuarters * quarterSec),
            velocity: n.velocity || 68,
            part: p.name || p.id,
          });
        }
      }
      notes.sort((a, b) => a.startSec - b.startSec);
      return {
        bpm,
        timeSignature: score.timeSignature || '4/4',
        key: score.key || 'C',
        notes,
        parts: (score.tracks || []).map(p => p.name || p.id),
      };
    } finally {
      if (cleanup && fs.existsSync(cleanup)) fs.unlinkSync(cleanup);
    }
  }

  throw new Error(`Unsupported score format "${ext}". Use .mid or .musicxml.`);
}

function encodeStereoWav(left, right, sampleRate = 44100) {
  const numFrames = left.length;
  const dataSize = numFrames * 4; // 2 ch * 16-bit
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let pos = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), pos);
    buf.writeInt16LE(r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), pos + 2);
    pos += 4;
  }
  return buf;
}

/**
 * Synthesize parsed MIDI/MusicXML notes into a rich musical stereo guide WAV.
 * Timbre presets: 'ensemble' (auto bass/mid/treble), 'guitar', 'piano', 'strings'.
 */
export function synthesizeScoreToWav(parsed, options = {}) {
  const sampleRate = options.sampleRate || 44100;
  const timbre = options.timbre || 'ensemble';
  const maxDurationSec = Math.min(180, Number(options.maxDurationSec || 90));

  if (!parsed.notes || parsed.notes.length === 0) {
    throw new Error('No playable notes found in MIDI/MusicXML file.');
  }

  const rawEnd = parsed.notes.reduce((mx, n) => Math.max(mx, n.startSec + n.durSec), 2.0);
  const totalSec = Math.min(maxDurationSec, rawEnd + 1.4);
  const numFrames = Math.ceil(totalSec * sampleRate);
  const outL = new Float32Array(numFrames);
  const outR = new Float32Array(numFrames);

  // Deterministic pseudo-random generator for Karplus-Strong pluck excitation
  let rng = 0x13579bdf;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return (rng / 0xffffffff) * 2 - 1;
  };

  for (const n of parsed.notes) {
    if (n.startSec >= totalSec - 0.05) continue;
    const freq = 440 * Math.pow(2, (n.midi - 69) / 12);
    const velNorm = Math.max(0.18, Math.min(1.0, (n.velocity || 70) / 110));
    const startIdx = Math.floor(n.startSec * sampleRate);

    // Choose voice mode
    let voice = timbre;
    if (timbre === 'ensemble') {
      if (n.midi < 48) voice = 'bass';
      else if (n.midi <= 67) voice = 'piano';
      else voice = 'guitar';
    }

    // Gentle stereo spread by pitch (low slightly center-left, high slightly right)
    const pan = Math.max(-0.42, Math.min(0.42, ((n.midi - 60) / 36) * 0.38));
    const gL = Math.cos((pan + 1) * Math.PI * 0.25);
    const gR = Math.sin((pan + 1) * Math.PI * 0.25);

    if (voice === 'guitar') {
      // Karplus-Strong physical plucked acoustic guitar string
      const ringSec = Math.min(totalSec - n.startSec, Math.max(n.durSec + 0.55, 0.9));
      const len = Math.min(numFrames - startIdx, Math.floor(ringSec * sampleRate));
      const delayLen = Math.max(8, Math.round(sampleRate / freq));
      const buf = new Float32Array(delayLen);
      // Warm finger-plucked initial excitation (low-pass filtered noise + sine core)
      let lp = 0;
      const bright = 0.28 + velNorm * 0.45;
      for (let i = 0; i < delayLen; i++) {
        const noise = nextRand();
        lp = lp * (1 - bright) + noise * bright;
        buf[i] = lp * 0.65 + Math.sin((2 * Math.PI * i) / delayLen) * 0.35;
      }
      const damp = 0.9945 - Math.max(0, (n.midi - 60) * 0.00018);
      const releaseStart = Math.floor(n.durSec * sampleRate);
      let p = 0;
      let prev = buf[delayLen - 1];
      const amp = velNorm * 0.24;
      for (let i = 0; i < len; i++) {
        const cur = buf[p];
        const filtered = (cur + prev) * 0.5 * damp;
        buf[p] = filtered;
        prev = cur;
        p = (p + 1) % delayLen;
        let env = 1.0;
        if (i < 60) env = i / 60;
        else if (i > releaseStart) {
          env = Math.exp(-(i - releaseStart) / (sampleRate * 0.35));
        }
        const s = filtered * env * amp;
        outL[startIdx + i] += s * gL;
        outR[startIdx + i] += s * gR;
      }
    } else if (voice === 'strings' || voice === 'bass') {
      // Warm bowed string / cello-bass pad with harmonic richness + subtle vibrato
      const ringSec = Math.min(totalSec - n.startSec, n.durSec + 0.35);
      const len = Math.min(numFrames - startIdx, Math.floor(ringSec * sampleRate));
      const attack = Math.min(len * 0.3, Math.floor((voice === 'bass' ? 0.03 : 0.09) * sampleRate));
      const releaseStart = Math.floor(n.durSec * sampleRate);
      const amp = velNorm * (voice === 'bass' ? 0.28 : 0.16);
      const w0 = (2 * Math.PI * freq) / sampleRate;
      const vibW = (2 * Math.PI * 5.2) / sampleRate;
      for (let i = 0; i < len; i++) {
        const t = i;
        const vib = voice === 'strings' && i > attack ? Math.sin(vibW * t) * 0.0035 : 0;
        const ph = w0 * t * (1 + vib);
        const raw = voice === 'bass'
          ? (Math.sin(ph) * 0.65 + Math.sin(ph * 2) * 0.28 + Math.sin(ph * 3) * 0.11 + Math.sin(ph * 4) * 0.04)
          : (Math.sin(ph) * 0.50 + Math.sin(ph * 2) * 0.26 + Math.sin(ph * 3) * 0.14 + Math.sin(ph * 4) * 0.07 + Math.sin(ph * 1.003) * 0.20);
        let env = 1.0;
        if (i < attack) env = i / Math.max(1, attack);
        else if (i > releaseStart) env = Math.exp(-(i - releaseStart) / (sampleRate * 0.18));
        const s = raw * env * amp;
        outL[startIdx + i] += s * gL;
        outR[startIdx + i] += s * gR;
      }
    } else {
      // Warm acoustic piano (inharmonic overtone decay + velocity brightness)
      const ringSec = Math.min(totalSec - n.startSec, Math.max(n.durSec + 0.45, 0.7));
      const len = Math.min(numFrames - startIdx, Math.floor(ringSec * sampleRate));
      const releaseStart = Math.floor(n.durSec * sampleRate);
      const amp = velNorm * 0.22;
      const w0 = (2 * Math.PI * freq) / sampleRate;
      const decayTau = Math.max(0.35, 1.8 - (n.midi - 48) * 0.025) * sampleRate;
      for (let i = 0; i < len; i++) {
        const d1 = Math.exp(-i / decayTau);
        const d2 = Math.exp(-i / (decayTau * 0.55));
        const d3 = Math.exp(-i / (decayTau * 0.28));
        const ph = w0 * i;
        const raw =
          Math.sin(ph) * d1 * 0.62 +
          Math.sin(ph * 2.0006) * d2 * (0.28 + velNorm * 0.14) +
          Math.sin(ph * 3.0018) * d3 * (0.12 + velNorm * 0.12) +
          Math.sin(ph * 4.004) * d3 * 0.05 * velNorm;
        let env = 1.0;
        if (i < 90) env = i / 90;
        else if (i > releaseStart) env = Math.exp(-(i - releaseStart) / (sampleRate * 0.14));
        const s = raw * env * amp;
        outL[startIdx + i] += s * gL;
        outR[startIdx + i] += s * gR;
      }
    }
  }

  // Soft-clip & normalize to -1.5 dBFS (~0.84 peak)
  let peak = 1e-6;
  for (let i = 0; i < numFrames; i++) {
    const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
    if (a > peak) peak = a;
  }
  const gain = Math.min(4.0, 0.84 / peak);
  for (let i = 0; i < numFrames; i++) {
    outL[i] = Math.tanh(outL[i] * gain * 1.05);
    outR[i] = Math.tanh(outR[i] * gain * 1.05);
  }

  return {
    wavBuffer: encodeStereoWav(outL, outR, sampleRate),
    durationSec: +totalSec.toFixed(2),
    bpm: parsed.bpm,
    key: parsed.key,
    timeSignature: parsed.timeSignature,
    noteCount: parsed.notes.length,
    parts: parsed.parts,
  };
}

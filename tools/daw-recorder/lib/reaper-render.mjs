import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';

const DEFAULT_REAPER_CANDIDATES = [
  process.env.REAPER_PATH,
  'C:\\Program Files\\REAPER (x64)\\reaper.exe',
  'C:\\Program Files\\REAPER\\reaper.exe',
  'C:\\Program Files (x86)\\REAPER\\reaper.exe',
].filter(Boolean);

export function findReaperExe() {
  for (const p of DEFAULT_REAPER_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function findAmpleTemplateRpp(workspaceRoot) {
  const templatesDir = path.join(workspaceRoot, 'tools', 'daw-recorder', 'templates');
  const preferred = path.join(templatesDir, 'ample_guitar_template.rpp');
  if (fs.existsSync(preferred)) return preferred;

  if (fs.existsSync(templatesDir)) {
    for (const f of fs.readdirSync(templatesDir)) {
      if (f.toLowerCase().endsWith('.rpp') && !f.startsWith('._')) {
        return path.join(templatesDir, f);
      }
    }
  }

  const searchDir = path.join(workspaceRoot, 'prior projects');
  if (fs.existsSync(searchDir)) {
    const stack = [searchDir];
    while (stack.length) {
      const dir = stack.pop();
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name.startsWith('._')) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.name.toLowerCase().endsWith('.rpp')) {
          const text = fs.readFileSync(full, 'utf8');
          if (/Ample Guitar/i.test(text)) return full;
        }
      }
    }
  }
  return null;
}

function buildMidiItemLines(midiPath, lengthSec) {
  const escaped = midiPath.replace(/\\/g, '/');
  return [
    `    <ITEM`,
    `      POSITION 0`,
    `      SNAPOFFS 0`,
    `      LENGTH ${lengthSec.toFixed(4)}`,
    `      LOOP 0`,
    `      ALLTAKES 0`,
    `      FADEIN 1 0 0 1 0 0 0`,
    `      FADEOUT 1 0 0 1 0 0 0`,
    `      MUTE 0 0`,
    `      SEL 0`,
    `      VOLPAN 1 0 1 -1`,
    `      SOFFS 0`,
    `      PLAYRATE 1 1 0 -1 0 0.0025`,
    `      CHANMODE 0`,
    `      NAME "${path.basename(midiPath)}"`,
    `      <SOURCE MIDI`,
    `        FILE "${escaped}"`,
    `      >`,
    `    >`,
  ];
}

/**
 * Line-oriented, brace-depth-aware Reaper .RPP builder:
 *  - Preserves exact line breaks (\r\n)
 *  - Sets RENDER_FILE, RENDER_PATTERN, RENDER_RANGE, RENDER_STEMS, RENDER_CFG, TEMPO cleanly
 *  - Locates the exact <TRACK ...> containing Ample Guitar by nesting depth (never leaking into <EXTENSIONS>)
 *  - Strips old <ITEM> blocks inside that track and inserts our new MIDI <ITEM> right before the track's closing ">"
 */
export function buildRenderRpp({ templateRppPath, midiPath, outWavPath, outRppPath, bpm, timeSignature, renderEndSec }) {
  const rawLines = fs.readFileSync(templateRppPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const [num, den] = (timeSignature || '4/4').split('/').map(Number);

  const wavDir = path.dirname(outWavPath).replace(/\\/g, '/');
  const wavBase = path.basename(outWavPath, path.extname(outWavPath));

  const replacements = new Map([
    ['RENDER_FILE', `  RENDER_FILE "${wavDir}"`],
    ['RENDER_PATTERN', `  RENDER_PATTERN "${wavBase}"`],
    ['RENDER_FMT', `  RENDER_FMT 0 2 44100`],
    ['RENDER_1X', `  RENDER_1X 0`],
    ['RENDER_RANGE', `  RENDER_RANGE 0 0 ${Math.max(4, renderEndSec).toFixed(3)} 0 1000`],
    ['RENDER_STEMS', `  RENDER_STEMS 0`],
    ['RENDER_ADDTOPROJ', `  RENDER_ADDTOPROJ 0`],
    ['TEMPO', `  TEMPO ${Number(bpm || 80)} ${num || 4} ${den || 4} 0`],
  ]);

  const seenKeys = new Set();

  // Pass 1: Find the exact start & end line indices of the <TRACK> block containing Ample Guitar
  let depth = 0;
  let tracks = [];
  let curTrack = null;

  for (let i = 0; i < rawLines.length; i++) {
    const t = rawLines[i].trim();
    if (t.startsWith('<')) {
      if (depth === 1 && t.startsWith('<TRACK')) {
        curTrack = { start: i, end: -1, hasAmple: false };
      }
      depth++;
    } else if (t === '>') {
      depth--;
      if (curTrack && depth === 1) {
        curTrack.end = i;
        tracks.push(curTrack);
        curTrack = null;
      }
    }
    if (curTrack && /Ample Guitar/i.test(rawLines[i])) {
      curTrack.hasAmple = true;
    }
  }

  const targetTrack = tracks.find(tr => tr.hasAmple);
  if (!targetTrack) {
    throw new Error(`Template RPP does not contain an Ample Guitar track: ${templateRppPath}`);
  }

  // Pass 2: Rebuild file cleanly
  const outLines = [];
  let inRenderCfg = false;
  let inItem = false;
  let itemDepth = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // Update top-level project keys (depth outside tracks)
    if (i < targetTrack.start) {
      if (trimmed.startsWith('<RENDER_CFG')) {
        inRenderCfg = true;
        outLines.push('  <RENDER_CFG');
        outLines.push('    ZXZhdxgAAQ==');
        continue;
      }
      if (inRenderCfg) {
        if (trimmed === '>') {
          inRenderCfg = false;
          outLines.push('  >');
        }
        continue;
      }

      const keyMatch = trimmed.match(/^([A-Z0-9_]+)\b/);
      if (keyMatch && replacements.has(keyMatch[1])) {
        const k = keyMatch[1];
        outLines.push(replacements.get(k));
        seenKeys.add(k);
        continue;
      }
    }

    // Inside target Ample Guitar track: strip old <ITEM> blocks, insert our MIDI item right before closing '>'
    if (i > targetTrack.start && i < targetTrack.end) {
      if (!inItem && trimmed.startsWith('<ITEM')) {
        inItem = true;
        itemDepth = 1;
        continue;
      }
      if (inItem) {
        if (trimmed.startsWith('<')) itemDepth++;
        else if (trimmed === '>') {
          itemDepth--;
          if (itemDepth === 0) inItem = false;
        }
        continue;
      }
      // Make sure the Ample Guitar track is unmuted!
      if (trimmed.startsWith('MUTESOLO ')) {
        outLines.push('    MUTESOLO 0 0 0');
        continue;
      }
    }

    if (i === targetTrack.end) {
      outLines.push(...buildMidiItemLines(midiPath, Math.max(4, renderEndSec - 1.5)));
      outLines.push(line); // closing "  >" of <TRACK>
      continue;
    }

    outLines.push(line);
  }

  // Insert any missing RENDER_* keys right after line 0 (<REAPER_PROJECT ...>)
  const missing = [];
  for (const [k, val] of replacements.entries()) {
    if (!seenKeys.has(k)) missing.push(val);
  }
  if (missing.length > 0) {
    outLines.splice(1, 0, ...missing);
  }

  fs.writeFileSync(outRppPath, outLines.join('\r\n'), 'utf8');
  return outRppPath;
}

export function renderWithReaper(reaperExe, rppPath, outWavPath, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(outWavPath)) {
      try { fs.unlinkSync(outWavPath); } catch {}
    }
    // -newinst avoids colliding with an already-open Reaper window; -nosplash speeds up headless render
    execFile(reaperExe, ['-newinst', '-nosplash', '-renderproject', rppPath], { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(`Reaper render failed: ${err.message} ${stderr || ''}`.trim()));
      }
      if (!fs.existsSync(outWavPath)) {
        // Check if Reaper appended -001 or .wav inside the same directory
        const dir = path.dirname(outWavPath);
        const base = path.basename(outWavPath, '.wav');
        const alt = fs.readdirSync(dir).find(f => f.startsWith(base) && f.toLowerCase().endsWith('.wav'));
        if (alt) return resolve(path.join(dir, alt));
        return reject(new Error(`Reaper exited cleanly, but rendered WAV was not found at ${outWavPath}`));
      }
      resolve(outWavPath);
    });
  });
}

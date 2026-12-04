import fs from 'fs';

/**
 * Validated Ample Guitar M v3.7.0 Exporter:
 *  - Native Riffer .griff XML (with 8-bar Measures multiple rule & strict adjacency checks)
 *  - Full .agmstate preset XML (embeds <Riff> & bumps preset Name to bypass AGM caching)
 *  - Binary Standard MIDI File (.mid) with StrMan, articulation KS, FX, Pitch Bend & CC1 vibrato
 *  - Reaper .RPP base64 <AAG_STATE> extractor
 */

export const AMPLE_MIDI = {
  // Articulation Keyswitches (C0 = MIDI 24)
  SUS: 24,
  NH: 25,
  PM: 26,
  SIO: 27,
  LS: 28,
  HP: 29,
  // String Force (StrMan)
  STRMAN: { 6: 31, 5: 32, 4: 33, 3: 34, 2: 35, 1: 36 },
  // FX Sound Group
  FX: {
    'Scratch': 89,
    'Slap': 90,
    'Silent Press': 91,
    'Hit Top(Open)': 101,
    'Hit Top(Mute)': 102,
    'Hit Rim': 103,
  },
};

/**
 * Automated validator enforcing every critical rule verified on Ample Guitar M v3.7.0:
 *  1. Zero same-string step collisions
 *  2. Strict same-string adjacency for every Hammer-On/Pull-Off and Legato Slide
 *  3. Zero duplicate simultaneous MIDI pitches across strings
 */
export function validateArrangement(arrangement) {
  const errors = [];
  const warnings = [];
  const byString = new Map();
  for (let s = 1; s <= 6; s++) byString.set(s, []);
  for (const n of arrangement.notes) byString.get(n.string).push(n);

  for (let s = 1; s <= 6; s++) {
    const arr = byString.get(s).sort((a, b) => a.begin - b.begin);
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      if (cur.end < cur.begin) {
        errors.push(`Str ${s} step ${cur.begin}: End (${cur.end}) < Begin (${cur.begin})`);
      }
      if (cur.velocity === 127) {
        warnings.push(`Str ${s} step ${cur.begin}: Velocity 127 triggers AGM Pop/Slap layer`);
      }
      if (i + 1 < arr.length) {
        const next = arr[i + 1];
        if (cur.end >= next.begin) {
          errors.push(`Str ${s} collision: [${cur.begin}-${cur.end}] overlaps [${next.begin}-${next.end}]`);
        }
        if (cur.legato !== 'No Legato') {
          if (cur.end + 1 !== next.begin) {
            // Auto-heal or report
            errors.push(`Str ${s} legato adjacency violation at step ${cur.begin}: End=${cur.end}, next Begin=${next.begin}`);
          }
          if (cur.fret === next.fret) {
            errors.push(`Str ${s} legato same-fret violation at step ${cur.begin} (fret ${cur.fret})`);
          }
        }
      } else if (cur.legato !== 'No Legato') {
        errors.push(`Str ${s} dangling legato at step ${cur.begin} with no following note`);
      }
    }
  }

  // Check duplicate simultaneous MIDI pitches across strings
  const pitchAtStep = new Map();
  for (const n of arrangement.notes) {
    const key = `${n.begin}:${n.midi}`;
    if (pitchAtStep.has(key)) {
      errors.push(`Duplicate simultaneous MIDI pitch ${n.midi} at step ${n.begin} (Str ${pitchAtStep.get(key)} & Str ${n.string})`);
    } else {
      pitchAtStep.set(key, n.string);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Ample Guitar M v3.7 Riffer requires Measures in multiples of 8 (8, 16, 24, ..., 64)
 * when > 8 bars, otherwise AGM falls back and hides trailing bars.
 */
export function roundRifferMeasures(totalBars) {
  if (totalBars <= 8) return 8;
  return Math.min(64, Math.ceil(totalBars / 8) * 8);
}

export function buildRiffXml(arrangement, meta = {}) {
  const stepsPerBar = arrangement.stepsPerBar || 16;
  const maxStep = arrangement.notes.reduce((m, n) => Math.max(m, n.end), 16);
  const rawBars = Math.ceil(maxStep / stepsPerBar);
  const measures = roundRifferMeasures(rawBars);
  const tempo = Math.round(meta.tempo || 80);
  const key = meta.key || 'E';
  const timeSig = meta.timeSignature || '4/4';
  const name = meta.name || 'Generated_Riff';
  const author = meta.author || 'Ryan Record';
  const tuning = arrangement.tuning || { 6: 40, 5: 45, 4: 50, 3: 55, 2: 59, 1: 64 };

  const lines = [];
  lines.push(`<Riff Author="${author}" Category="Folk" Measures="${measures}" Time-Signature="${timeSig}"`);
  lines.push(`      Quantize="1/16" Tempo="${tempo}" Key="${key}" Type="ARP" Chord="${key}" Rating="0"`);
  lines.push(`      numStr="6" Ver="1.1" Inst="AGM" Path="C:\\Users\\Worship\\Documents\\Ample Sound\\Riffs\\Guitar"`);
  lines.push(`      Name="${name}" Ext=".griff">`);

  const maxAllowedStep = measures * stepsPerBar;

  for (let s = 6; s >= 1; s--) {
    const strNotes = arrangement.notes
      .filter(n => n.string === s && n.begin <= maxAllowedStep)
      .sort((a, b) => a.begin - b.begin);
    lines.push(`  <String ID="${s}" note="${tuning[s]}">`);
    for (const n of strNotes) {
      const endClamped = Math.min(n.end, maxAllowedStep);
      const leg = (n.legato !== 'No Legato' && endClamped >= maxAllowedStep) ? 'No Legato' : n.legato;
      lines.push(
        `    <Note FX="0" Velocity="${n.velocity}" Off-Velocity="${n.offVelocity || 65}" ` +
        `Begin="${n.begin}" End="${endClamped}" Articulation="${n.articulation || 'Sus'}" ` +
        `Fret="${n.fret}" Legato="${leg}" ExpPos="${n.expPos || 50}" ` +
        `Bend-Type="${n.bendType || 'No Bend'}" Vibrato-Percentage="${n.vibratoPct || 0}" ` +
        `Duration-Percentage="${n.durationPct || 100}"/>`
      );
    }
    lines.push(`  </String>`);
  }

  for (const fx of (arrangement.fxEvents || [])) {
    if (fx.begin > maxAllowedStep) continue;
    lines.push(
      `  <Note FX="1" Velocity="${fx.velocity}" Off-Velocity="0" ` +
      `Begin="${fx.begin}" End="${fx.begin}" Articulation="${fx.articulation}"/>`
    );
  }

  lines.push(`</Riff>`);
  return { riffXml: lines.join('\r\n'), measures, rawBars, truncatedBeyond64: rawBars > 64 };
}

export function writeGriffFile(outPath, arrangement, meta = {}) {
  const { riffXml, measures, rawBars, truncatedBeyond64 } = buildRiffXml(arrangement, meta);
  const fullXml = `<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n${riffXml}\r\n`;
  fs.writeFileSync(outPath, fullXml, 'utf8');
  return { outPath, measures, rawBars, truncatedBeyond64 };
}

export function writeAgmStateFile(outPath, templatePath, arrangement, meta = {}) {
  let stateXml = fs.readFileSync(templatePath, 'utf8');
  const { riffXml, measures, rawBars } = buildRiffXml(arrangement, meta);
  const safeName = meta.name || 'Generated_AGM';

  // Bump top-level <AAG_STATE Name="..."> to prevent AGM preset caching
  stateXml = stateXml.replace(/(<AAG_STATE\b[^>]*\bName=")[^"]*(")/, `$1${safeName}$2`);
  // Replace <Riff ...>...</Riff> block cleanly
  if (/<Riff\b[\s\S]*?<\/Riff>/.test(stateXml)) {
    stateXml = stateXml.replace(/<Riff\b[\s\S]*?<\/Riff>/, riffXml);
  } else {
    throw new Error(`Template .agmstate does not contain a <Riff> block: ${templatePath}`);
  }
  fs.writeFileSync(outPath, stateXml, 'utf8');
  return { outPath, measures, rawBars };
}

// --- Pure-JS Standard MIDI File (.mid) Writer (Format 1, 480 TPQ) ---
function encodeVLQ(val) {
  let v = Math.max(0, Math.round(val));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function buildMidiTrack(events) {
  // Stable sort by tick, then priority (meta -> KS/StrMan -> NoteOff -> CC/PB -> NoteOn)
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const bytes = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    bytes.push(...encodeVLQ(delta), ...ev.bytes);
  }
  // End of Track
  bytes.push(0x00, 0xff, 0x2f, 0x00);
  const header = Buffer.alloc(8);
  header.write('MTrk', 0, 'ascii');
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, Buffer.from(bytes)]);
}

export function writeAmpleMidiFile(outPath, arrangement, meta = {}) {
  const tpq = 480;
  const ticksPerStep = tpq / 4; // 120 ticks per 16th note
  const tempo = Math.round(meta.tempo || 80);
  const usPerBeat = Math.round(60000000 / tempo);
  const [num, den] = (meta.timeSignature || '4/4').split('/').map(Number);

  // Track 0: Tempo & Time Signature map
  const metaEvents = [
    { tick: 0, order: 0, bytes: [0xff, 0x58, 0x04, num || 4, Math.round(Math.log2(den || 4)), 24, 8] },
    { tick: 0, order: 1, bytes: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff] },
  ];

  // Track 1: Ample Guitar M notes + StrMan + Articulation KS + FX + Pitch Bend + CC1 Vibrato
  const evs = [];
  const pushNote = (tick, durTicks, midi, vel, order = 5) => {
    const t0 = Math.max(0, Math.round(tick));
    const t1 = Math.max(t0 + 1, Math.round(tick + durTicks));
    evs.push({ tick: t0, order, bytes: [0x90, midi & 0x7f, Math.max(1, Math.min(126, vel)) & 0x7f] });
    evs.push({ tick: t1, order: 2, bytes: [0x80, midi & 0x7f, 64] });
  };
  const pushCC = (tick, cc, val) => {
    evs.push({ tick: Math.max(0, Math.round(tick)), order: 4, bytes: [0xb0, cc & 0x7f, Math.max(0, Math.min(127, val)) & 0x7f] });
  };
  const pushPitchBend = (tick, value14) => {
    const v = Math.max(0, Math.min(16383, Math.round(value14)));
    evs.push({ tick: Math.max(0, Math.round(tick)), order: 4, bytes: [0xe0, v & 0x7f, (v >> 7) & 0x7f] });
  };

  // Start in Sustain mode
  pushNote(0, 20, AMPLE_MIDI.SUS, 30, 1);

  // Sort notes so bass notes fire slightly before treble legato triggers (per README rule D)
  const sortedNotes = [...arrangement.notes].sort((a, b) => a.begin - b.begin || b.string - a.string);

  // Index by string to know if previous note had legato into this note
  const legatoTargets = new Set();
  const byStr = new Map();
  for (let s = 1; s <= 6; s++) byStr.set(s, []);
  for (const n of sortedNotes) byStr.get(n.string).push(n);
  for (let s = 1; s <= 6; s++) {
    const arr = byStr.get(s);
    for (let i = 0; i < arr.length - 1; i++) {
      if (arr[i].legato !== 'No Legato') legatoTargets.add(arr[i + 1]);
    }
  }

  for (const n of sortedNotes) {
    const baseTick = (n.begin - 1) * ticksPerStep;
    const rawDur = (n.end - n.begin + 1) * ticksPerStep;
    // Slight overlap (+18 ticks) on legato source notes so AGM triggers true poly legato
    const durTicks = n.legato !== 'No Legato' ? rawDur + 18 : Math.max(30, rawDur - 6);

    // 1. StrMan keyswitch 1 tick before note
    const strKs = AMPLE_MIDI.STRMAN[n.string];
    if (strKs) pushNote(Math.max(0, baseTick - 1), 15, strKs, 30, 3);

    // 2. Articulation keyswitch (PM / NH / SI / Sus reset)
    if (n.articulation === 'PM') {
      pushNote(Math.max(0, baseTick - 2), 15, AMPLE_MIDI.PM, 30, 3);
    } else if (n.articulation === 'NH') {
      pushNote(Math.max(0, baseTick - 2), 15, AMPLE_MIDI.NH, 30, 3);
    } else if (n.articulation === 'SI') {
      pushNote(Math.max(0, baseTick - 2), 18, AMPLE_MIDI.SIO, 30, 3);
    } else if (!legatoTargets.has(n) && n.legato === 'No Legato') {
      pushNote(Math.max(0, baseTick - 2), 12, AMPLE_MIDI.SUS, 30, 2);
    }

    // 3. Legato keyswitch (HP=29 or LS=28) placed right before source note
    if (n.legato === 'Hammer-On/Pull-Off') {
      pushNote(Math.max(0, baseTick - 1), 18, AMPLE_MIDI.HP, 30, 3);
    } else if (n.legato === 'Legato Slide') {
      pushNote(Math.max(0, baseTick - 1), 18, AMPLE_MIDI.LS, 30, 3);
    }

    // 4. Musical note itself
    pushNote(baseTick, durTicks, n.midi, n.velocity, 5);

    // 5. Vibrato via CC1 (reset cleanly to 0 at note end)
    if (n.vibratoPct > 0) {
      const cc1 = Math.round((n.vibratoPct / 100) * 127);
      pushCC(baseTick + Math.round(durTicks * 0.2), 1, cc1);
      pushCC(baseTick + durTicks - 4, 1, 0);
    }

    // 6. Pitch Bend curve (calibrated to AGM Bend Range = 2 semitones)
    if (n.bendType && n.bendType !== 'No Bend') {
      const semi = n.bendSemitones || 1.0;
      const peakVal = Math.min(16383, Math.round(8192 + (semi / 2) * 8191));
      const steps = 6;
      const riseTicks = Math.round(durTicks * (n.bendType === 'Bend & Release' ? 0.42 : 0.55));
      for (let k = 0; k <= steps; k++) {
        const frac = k / steps;
        const smooth = 0.5 - 0.5 * Math.cos(Math.PI * frac);
        pushPitchBend(baseTick + Math.round(riseTicks * frac), 8192 + (peakVal - 8192) * smooth);
      }
      if (n.bendType === 'Bend & Release') {
        for (let k = 1; k <= steps; k++) {
          const frac = k / steps;
          const smooth = 0.5 - 0.5 * Math.cos(Math.PI * frac);
          pushPitchBend(baseTick + riseTicks + Math.round((durTicks - riseTicks - 4) * frac), peakVal - (peakVal - 8192) * smooth);
        }
      }
      pushPitchBend(baseTick + durTicks, 8192);
    }
  }

  // 7. FX Sound Group hits (Scratch=89, Slap=90, Silent Press=91, Hit Top Open=101, Hit Top Mute=102)
  for (const fx of (arrangement.fxEvents || [])) {
    const tick = (fx.begin - 1) * ticksPerStep;
    const midi = fx.midiNote || AMPLE_MIDI.FX[fx.articulation] || 89;
    pushNote(tick, 60, midi, fx.velocity || 24, 6);
  }

  const header = Buffer.alloc(14);
  header.write('MThd', 0, 'ascii');
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);  // Format 1
  header.writeUInt16BE(2, 10); // 2 tracks
  header.writeUInt16BE(tpq, 12);

  const trk0 = buildMidiTrack(metaEvents);
  const trk1 = buildMidiTrack(evs);
  const midiBuf = Buffer.concat([header, trk0, trk1]);
  fs.writeFileSync(outPath, midiBuf);
  return { outPath, bytes: midiBuf.length, noteEvents: sortedNotes.length, fxEvents: (arrangement.fxEvents || []).length };
}

/**
 * Extract live <AAG_STATE> XML from a Reaper .RPP project containing VST3i: Ample Guitar M
 * (Reaper stores VST3 plugin state as base64 chunks inside <VST "VST3i: Ample Guitar M ...">).
 */
export function extractAmpleStateFromRpp(rppPath, outPath = null) {
  const rpp = fs.readFileSync(rppPath, 'utf8');
  const vstMatch = rpp.match(/<VST\s+"[^"]*Ample Guitar[^"]*"[\s\S]*?\n\s*>/);
  if (!vstMatch) {
    throw new Error(`No Ample Guitar VST block found in Reaper project: ${rppPath}`);
  }
  const b64Lines = vstMatch[0]
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => /^[A-Za-z0-9+/=]{16,}$/.test(l));
  const rawBuf = Buffer.from(b64Lines.join(''), 'base64');
  const rawStr = rawBuf.toString('utf8');
  const start = rawStr.indexOf('<?xml');
  const endTag = '</AAG_STATE>';
  const end = rawStr.indexOf(endTag);
  if (start < 0 || end < 0) {
    throw new Error(`Decoded VST3 chunk did not contain <AAG_STATE> XML in ${rppPath}`);
  }
  const xml = rawStr.slice(start, end + endTag.length);
  if (outPath) fs.writeFileSync(outPath, xml, 'utf8');
  return xml;
}

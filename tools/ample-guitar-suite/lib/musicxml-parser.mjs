import fs from 'fs';

/**
 * Zero-dependency MusicXML & Standard MIDI File (.mid) score parser.
 * Extracts tempo, key, time signature, measure-level grid, notes,
 * guitar tab hints (<string>/<fret>), and score articulations
 * (<hammer-on>, <pull-off>, <slide>, <bend>, <slur>, <dynamics>).
 */

const STEP_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FIFTHS_TO_KEY = {
  '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
  '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#',
};
const DYNAMIC_TO_VEL = {
  ppp: 32, pp: 38, p: 46, mp: 55, mf: 65, f: 75, ff: 84, fff: 92,
};

export function parseMusicXML(filePath, options = {}) {
  const xml = fs.readFileSync(filePath, 'utf8');

  // Parse part list
  const parts = [];
  for (const m of xml.matchAll(/<score-part\s+id="([^"]+)"[\s\S]*?<part-name[^>]*>([\s\S]*?)<\/part-name>/g)) {
    parts.push({ id: m[1], name: m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() });
  }

  // Pick requested part, or auto-pick a Guitar part, or fallback to first part
  let targetPart = null;
  if (options.partId) {
    targetPart = parts.find(p => p.id === options.partId || p.name.toLowerCase().includes(options.partId.toLowerCase()));
  }
  if (!targetPart) {
    targetPart = parts.find(p => /guitar|acoustic|nylon|steel/i.test(p.name)) || parts[0];
  }
  if (!targetPart) {
    throw new Error(`No <score-part> found in MusicXML: ${filePath}`);
  }

  // Extract the <part id="...">...</part> block
  const partRe = new RegExp(`<part\\s+id="${targetPart.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([\\s\\S]*?)<\\/part>`);
  const partMatch = xml.match(partRe);
  if (!partMatch) throw new Error(`Could not locate <part id="${targetPart.id}"> in ${filePath}`);
  const partXml = partMatch[1];

  // Global defaults
  let tempo = 90;
  const globalTempo = xml.match(/tempo="([0-9.]+)"/);
  if (globalTempo) tempo = Math.round(Number(globalTempo[1]));

  let fifths = 0;
  let beats = 4;
  let beatType = 4;
  let divisions = 1;
  let currentVel = 60;

  const notes = [];
  const activeTies = new Map(); // midi -> note object
  let measureIdx = 0;
  let globalQuarterOffset = 0;

  for (const mMatch of partXml.matchAll(/<measure\s+number="([^"]+)"[^>]*>([\s\S]*?)<\/measure>/g)) {
    measureIdx++;
    const mBody = mMatch[2];

    const divM = mBody.match(/<divisions>(\d+)<\/divisions>/);
    if (divM) divisions = Number(divM[1]);

    const fifthM = mBody.match(/<fifths>(-?\d+)<\/fifths>/);
    if (fifthM) fifths = Number(fifthM[1]);

    const timeM = mBody.match(/<beats>(\d+)<\/beats>\s*<beat-type>(\d+)<\/beat-type>/);
    if (timeM) {
      beats = Number(timeM[1]);
      beatType = Number(timeM[2]);
    }

    const soundTempo = mBody.match(/tempo="([0-9.]+)"/);
    if (soundTempo) tempo = Math.round(Number(soundTempo[1]));

    const measureQuarters = beats * (4 / beatType);
    let cursorDiv = 0;
    let lastNoteStartDiv = 0;

    // Walk <note>, <backup>, <forward>, <direction> in document order
    const tokenRe = /<(note|backup|forward|direction)\b[^>]*>[\s\S]*?<\/\1>/g;
    for (const tok of mBody.matchAll(tokenRe)) {
      const tag = tok[1];
      const block = tok[0];

      if (tag === 'direction') {
        const dynM = block.match(/<dynamics[^>]*>[\s\S]*?<(ppp|pp|p|mp|mf|f|ff|fff)\s*\/>/);
        if (dynM && DYNAMIC_TO_VEL[dynM[1]]) currentVel = DYNAMIC_TO_VEL[dynM[1]];
        continue;
      }

      if (tag === 'backup') {
        const d = Number((block.match(/<duration>(\d+)<\/duration>/) || [, 0])[1]);
        cursorDiv = Math.max(0, cursorDiv - d);
        continue;
      }

      if (tag === 'forward') {
        const d = Number((block.match(/<duration>(\d+)<\/duration>/) || [, 0])[1]);
        cursorDiv += d;
        continue;
      }

      // <note>
      const isGrace = /<grace\b/.test(block);
      const isChord = /<chord\b/.test(block);
      const isRest = /<rest\b/.test(block);
      const durDiv = Number((block.match(/<duration>(\d+)<\/duration>/) || [, 0])[1]);
      const startDiv = isChord ? lastNoteStartDiv : cursorDiv;

      if (!isGrace && !isChord) {
        lastNoteStartDiv = cursorDiv;
        cursorDiv += durDiv;
      }
      if (isRest) continue;

      const stepM = block.match(/<step>([A-G])<\/step>/);
      const octM = block.match(/<octave>(-?\d+)<\/octave>/);
      if (!stepM || !octM) continue;
      const alter = Number((block.match(/<alter>(-?\d+)<\/alter>/) || [, 0])[1]);
      const midi = (Number(octM[1]) + 1) * 12 + STEP_TO_SEMITONE[stepM[1]] + alter;

      const startQuarter = globalQuarterOffset + startDiv / divisions;
      const durQuarter = isGrace ? 0.125 : Math.max(0.125, durDiv / divisions);

      const tieStop = /<tie\s+type="stop"/.test(block);
      const tieStart = /<tie\s+type="start"/.test(block);

      if (tieStop && activeTies.has(midi)) {
        const prev = activeTies.get(midi);
        prev.durationQuarters = +(prev.durationQuarters + durQuarter).toFixed(4);
        if (!tieStart) activeTies.delete(midi);
        continue;
      }

      const strM = block.match(/<string>(\d+)<\/string>/);
      const fretM = block.match(/<fret>(\d+)<\/fret>/);
      const bendM = block.match(/<bend-alter>([+-]?[0-9.]+)<\/bend-alter>/);

      const noteObj = {
        bar: measureIdx,
        beat: +(1 + (startDiv / divisions) * (beatType / 4)).toFixed(4),
        startQuarter: +startQuarter.toFixed(4),
        durationQuarters: +durQuarter.toFixed(4),
        midi,
        velocity: currentVel,
        stringHint: strM ? Number(strM[1]) : null,
        fretHint: fretM ? Number(fretM[1]) : null,
        articulations: {
          hammerOn: /<hammer-on\b[^>]*type="start"/.test(block),
          pullOff: /<pull-off\b[^>]*type="start"/.test(block),
          slide: /<slide\b[^>]*type="start"/.test(block) || /<glissando\b[^>]*type="start"/.test(block),
          bendSemitones: bendM ? Number(bendM[1]) : 0,
          harmonic: /<harmonic\b/.test(block),
          staccato: /<staccato\b/.test(block),
          accent: /<accent\b/.test(block),
          slurStart: /<slur\b[^>]*type="start"/.test(block),
        },
      };

      notes.push(noteObj);
      if (tieStart) activeTies.set(midi, noteObj);
    }

    globalQuarterOffset += measureQuarters;
  }

  return {
    sourceFile: filePath,
    format: 'musicxml',
    partName: targetPart.name,
    availableParts: parts,
    tempo,
    key: FIFTHS_TO_KEY[String(fifths)] || 'C',
    timeSignature: `${beats}/${beatType}`,
    beatsPerBar: beats,
    beatType,
    totalBars: measureIdx,
    notes,
  };
}

/**
 * Pure-JS Standard MIDI File (.mid) parser — also reads Ample Sound keyswitches & FX
 * when analyzing Ryan's prior MIDI edits!
 */
export function parseMidi(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'MThd') {
    throw new Error(`Not a valid Standard MIDI file: ${filePath}`);
  }
  const format = buf.readUInt16BE(8);
  const numTracks = buf.readUInt16BE(10);
  const tpq = buf.readUInt16BE(12);

  let offset = 8 + buf.readUInt32BE(4);
  let tempo = 120;
  let beats = 4;
  let beatType = 4;

  const rawNotes = [];
  const ccEvents = [];
  const pitchBends = [];

  for (let t = 0; t < numTracks; t++) {
    if (offset + 8 > buf.length) break;
    const id = buf.toString('ascii', offset, offset + 4);
    const len = buf.readUInt32BE(offset + 4);
    offset += 8;
    const end = offset + len;
    if (id !== 'MTrk') { offset = end; continue; }

    let tick = 0;
    let runningStatus = 0;
    const active = new Map(); // `${ch}:${note}` -> { tick, vel }

    const readVLQ = () => {
      let val = 0;
      while (offset < end) {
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
        if (metaType === 0x51 && mLen === 3) {
          const usPerBeat = (buf[offset] << 16) | (buf[offset + 1] << 8) | buf[offset + 2];
          tempo = Math.round(60000000 / usPerBeat);
        } else if (metaType === 0x58 && mLen >= 2) {
          beats = buf[offset];
          beatType = 1 << buf[offset + 1];
        }
        offset += mLen;
      } else if (status === 0xf0 || status === 0xf7) {
        const sLen = readVLQ();
        offset += sLen;
      } else {
        const type = status & 0xf0;
        const ch = status & 0x0f;
        if (type === 0x90 || type === 0x80) {
          const note = buf[offset++];
          const vel = buf[offset++];
          const key = `${ch}:${note}`;
          if (type === 0x90 && vel > 0) {
            if (active.has(key)) {
              const prev = active.get(key);
              rawNotes.push({ track: t, channel: ch, midi: note, velocity: prev.vel, startTick: prev.tick, endTick: tick });
            }
            active.set(key, { tick, vel });
          } else if (active.has(key)) {
            const prev = active.get(key);
            rawNotes.push({ track: t, channel: ch, midi: note, velocity: prev.vel, startTick: prev.tick, endTick: Math.max(prev.tick + 1, tick) });
            active.delete(key);
          }
        } else if (type === 0xb0) {
          const cc = buf[offset++];
          const val = buf[offset++];
          ccEvents.push({ tick, channel: ch, cc, value: val });
        } else if (type === 0xe0) {
          const lsb = buf[offset++];
          const msb = buf[offset++];
          pitchBends.push({ tick, channel: ch, value: (msb << 7) | lsb });
        } else if (type === 0xc0 || type === 0xd0) {
          offset += 1;
        } else if (type === 0xa0) {
          offset += 2;
        }
      }
    }
    offset = end;
  }

  const quartersPerBar = beats * (4 / beatType);
  const notes = [];
  const keyswitches = [];
  const fxNotes = [];

  for (const n of rawNotes) {
    const startQuarter = n.startTick / tpq;
    const durQuarter = Math.max(0.0625, (n.endTick - n.startTick) / tpq);
    const bar = Math.floor(startQuarter / quartersPerBar) + 1;
    const beat = 1 + (startQuarter % quartersPerBar) * (beatType / 4);

    if (n.midi >= 24 && n.midi <= 36) {
      keyswitches.push({ ...n, startQuarter: +startQuarter.toFixed(4), bar, beat: +beat.toFixed(3) });
    } else if (n.midi >= 89 && n.midi <= 104) {
      fxNotes.push({ ...n, startQuarter: +startQuarter.toFixed(4), bar, beat: +beat.toFixed(3) });
    } else if (n.midi >= 40 && n.midi <= 88) {
      notes.push({
        bar,
        beat: +beat.toFixed(4),
        startQuarter: +startQuarter.toFixed(4),
        durationQuarters: +durQuarter.toFixed(4),
        midi: n.midi,
        velocity: n.velocity,
        stringHint: null,
        fretHint: null,
        articulations: { hammerOn: false, pullOff: false, slide: false, bendSemitones: 0, harmonic: false, staccato: false, accent: false, slurStart: false },
      });
    }
  }

  notes.sort((a, b) => a.startQuarter - b.startQuarter || a.midi - b.midi);
  const maxQ = notes.reduce((m, n) => Math.max(m, n.startQuarter + n.durationQuarters), 0);

  return {
    sourceFile: filePath,
    format: 'midi',
    midiFormat: format,
    tpq,
    tempo,
    key: 'C',
    timeSignature: `${beats}/${beatType}`,
    beatsPerBar: beats,
    beatType,
    totalBars: Math.max(1, Math.ceil(maxQ / quartersPerBar)),
    notes,
    keyswitches,
    fxNotes,
    ccEvents,
    pitchBends,
  };
}

export function parseScore(filePath, options = {}) {
  const low = filePath.toLowerCase();
  if (low.endsWith('.mid') || low.endsWith('.midi')) return parseMidi(filePath);
  if (low.endsWith('.musicxml') || low.endsWith('.xml')) return parseMusicXML(filePath, options);
  throw new Error(`Unsupported score format: ${filePath} (expected .musicxml, .xml, or .mid)`);
}

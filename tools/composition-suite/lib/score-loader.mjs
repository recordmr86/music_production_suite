import fs from 'fs';
import path from 'path';

/**
 * Universal Multi-Part / Multi-Voice MusicXML & Multi-Track MIDI Loader.
 * Normalizes all pitched parts to concert MIDI pitch on a quarter-note timeline,
 * preserves per-voice separation (e.g. Soprano/Alto on a shared staff),
 * and classifies every part into canonical instrument roles & orchestral families.
 */

const STEP_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FIFTHS_TO_MAJOR_PC = {
  '-7': 11, '-6': 6, '-5': 1, '-4': 8, '-3': 3, '-2': 10, '-1': 5,
  '0': 0, '1': 7, '2': 2, '3': 9, '4': 4, '5': 11, '6': 6, '7': 1,
};

export function classifyInstrument(rawName = '') {
  const n = rawName.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/timpani|drum|cymbal|gong|block|snare|perc|xylophone|marimba|triangle|shaker/.test(n)) {
    return { family: 'percussion', role: /timpani/.test(n) ? 'timpani' : 'percussion', pitched: /timpani|xylophone|marimba/.test(n) };
  }
  if (/contrabass|double bass|upright bass|^bass$|\bbass\b(?!oon| clar)/.test(n) && !/soprano|alto|tenor|satb|t b|voice/.test(n)) {
    return { family: 'strings', role: 'contrabass', pitched: true };
  }
  if (/cello|violoncello/.test(n)) return { family: 'strings', role: 'cello', pitched: true };
  if (/viola/.test(n)) return { family: 'strings', role: 'viola', pitched: true };
  if (/violin\s*2|violins\s*2|violins\s*ii|violin\s*ii/.test(n)) return { family: 'strings', role: 'violin2', pitched: true };
  if (/violin/.test(n)) return { family: 'strings', role: 'violin1', pitched: true };
  if (/flute|piccolo/.test(n)) return { family: 'woodwinds', role: 'flute', pitched: true };
  if (/oboe|english horn/.test(n)) return { family: 'woodwinds', role: 'oboe', pitched: true };
  if (/clarinet/.test(n)) return { family: 'woodwinds', role: 'clarinet', pitched: true };
  if (/bassoon/.test(n)) return { family: 'woodwinds', role: 'bassoon', pitched: true };
  if (/sax/.test(n)) return { family: 'saxes', role: /bari/.test(n) ? 'bari_sax' : /tenor/.test(n) ? 'tenor_sax' : 'alto_sax', pitched: true };
  if (/horn/.test(n)) return { family: 'brass', role: 'horn', pitched: true };
  if (/trumpet/.test(n)) return { family: 'brass', role: 'trumpet', pitched: true };
  if (/trombone/.test(n)) return { family: 'brass', role: 'trombone', pitched: true };
  if (/tuba/.test(n)) return { family: 'brass', role: 'tuba', pitched: true };
  if (/harp/.test(n)) return { family: 'keys_guitar', role: 'harp', pitched: true };
  if (/piano|keyboard|organ|synth/.test(n)) return { family: 'keys_guitar', role: 'piano', pitched: true };
  if (/guitar/.test(n)) return { family: 'keys_guitar', role: 'guitar', pitched: true };
  if (/soprano|^s a$|^s$/.test(n)) return { family: 'choir_lead', role: 'soprano', pitched: true };
  if (/alto/.test(n)) return { family: 'choir_lead', role: 'alto', pitched: true };
  if (/tenor|^t b$/.test(n)) return { family: 'choir_lead', role: 'tenor', pitched: true };
  if (/vocal|voice|choir|baritone/.test(n)) return { family: 'choir_lead', role: 'vocal', pitched: true };
  return { family: 'other', role: n || 'unknown', pitched: true };
}

export function loadMusicXMLFull(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');

  const partMeta = [];
  for (const m of xml.matchAll(/<score-part\s+id="([^"]+)"[\s\S]*?<part-name[^>]*>([\s\S]*?)<\/part-name>/g)) {
    const name = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    partMeta.push({ id: m[1], name });
  }

  let globalTempo = 90;
  const gt = xml.match(/tempo="([0-9.]+)"/);
  if (gt) globalTempo = Math.round(Number(gt[1]));

  let globalFifths = 0;
  let globalBeats = 4;
  let globalBeatType = 4;
  let totalBars = 0;
  let totalQuarters = 0;

  const tracks = [];
  const measureTimeline = []; // [{ bar, startQuarter, quarters, beats, beatType, fifths }]

  for (let pIdx = 0; pIdx < partMeta.length; pIdx++) {
    const pm = partMeta[pIdx];
    const partRe = new RegExp(`<part\\s+id="${pm.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([\\s\\S]*?)<\\/part>`);
    const partMatch = xml.match(partRe);
    if (!partMatch) continue;
    const partXml = partMatch[1];

    let divisions = 1;
    let beats = globalBeats;
    let beatType = globalBeatType;
    let fifths = globalFifths;
    let transposeChromatic = 0;
    let currentDyn = 'mf';
    let globalQuarterOffset = 0;
    let barIdx = 0;

    // Group notes by voice id so S+A or T+B on a single staff become separate clean voice tracks!
    const voiceBuckets = new Map();
    const activeTies = new Map(); // `${voice}:${midi}` -> note

    for (const mMatch of partXml.matchAll(/<measure\s+number="([^"]+)"[^>]*>([\s\S]*?)<\/measure>/g)) {
      barIdx++;
      const mBody = mMatch[2];

      const divM = mBody.match(/<divisions>(\d+)<\/divisions>/);
      if (divM) divisions = Number(divM[1]);

      const fifthM = mBody.match(/<fifths>(-?\d+)<\/fifths>/);
      if (fifthM) {
        fifths = Number(fifthM[1]);
        if (pIdx === 0 && barIdx === 1) globalFifths = fifths;
      }

      const timeM = mBody.match(/<beats>(\d+)<\/beats>\s*<beat-type>(\d+)<\/beat-type>/);
      if (timeM) {
        beats = Number(timeM[1]);
        beatType = Number(timeM[2]);
        if (pIdx === 0 && barIdx === 1) { globalBeats = beats; globalBeatType = beatType; }
      }

      const transM = mBody.match(/<transpose>[\s\S]*?<chromatic>(-?\d+)<\/chromatic>[\s\S]*?<\/transpose>/);
      if (transM) transposeChromatic = Number(transM[1]);

      const measureQuarters = beats * (4 / beatType);
      if (pIdx === 0) {
        measureTimeline.push({ bar: barIdx, startQuarter: +globalQuarterOffset.toFixed(4), quarters: measureQuarters, beats, beatType, fifths });
      }

      let cursorDiv = 0;
      let lastNoteStartDiv = 0;
      const tokenRe = /<(note|backup|forward|direction)\b[^>]*>[\s\S]*?<\/\1>/g;

      for (const tok of mBody.matchAll(tokenRe)) {
        const tag = tok[1];
        const block = tok[0];

        if (tag === 'direction') {
          const dynM = block.match(/<dynamics[^>]*>[\s\S]*?<(ppp|pp|p|mp|mf|f|ff|fff)\s*\/>/);
          if (dynM) currentDyn = dynM[1];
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
        const midi = (Number(octM[1]) + 1) * 12 + STEP_TO_SEMITONE[stepM[1]] + alter + transposeChromatic;
        const voice = (block.match(/<voice>([^<]+)<\/voice>/) || [, '1'])[1].trim();
        const startQuarter = globalQuarterOffset + startDiv / divisions;
        const durQuarter = isGrace ? 0.125 : Math.max(0.0625, durDiv / divisions);

        const tieStop = /<tie\s+type="stop"/.test(block);
        const tieStart = /<tie\s+type="start"/.test(block);
        const tieKey = `${voice}:${midi}`;

        if (tieStop && activeTies.has(tieKey)) {
          const prev = activeTies.get(tieKey);
          prev.durationQuarters = +(prev.durationQuarters + durQuarter).toFixed(4);
          prev.endQuarter = +(prev.startQuarter + prev.durationQuarters).toFixed(4);
          if (!tieStart) activeTies.delete(tieKey);
          continue;
        }

        if (!voiceBuckets.has(voice)) voiceBuckets.set(voice, []);
        const noteObj = {
          bar: barIdx,
          startQuarter: +startQuarter.toFixed(4),
          durationQuarters: +durQuarter.toFixed(4),
          endQuarter: +(startQuarter + durQuarter).toFixed(4),
          midi,
          dynamic: currentDyn,
          slur: /<slur\b/.test(block),
          staccato: /<staccato\b/.test(block),
          accent: /<accent\b/.test(block),
        };
        voiceBuckets.get(voice).push(noteObj);
        if (tieStart) activeTies.set(tieKey, noteObj);
      }

      globalQuarterOffset += measureQuarters;
    }

    if (pIdx === 0) {
      totalBars = barIdx;
      totalQuarters = +globalQuarterOffset.toFixed(4);
    }

    // Emit separate tracks if multi-voice chorale staff (e.g. "S A" -> Soprano & Alto, "T B" -> Tenor & Bass)
    const voicesSorted = [...voiceBuckets.keys()].sort();
    for (let vIdx = 0; vIdx < voicesSorted.length; vIdx++) {
      const vId = voicesSorted[vIdx];
      const vNotes = voiceBuckets.get(vId);
      if (!vNotes || vNotes.length === 0) continue;

      let trackName = pm.name;
      let cls = classifyInstrument(pm.name);

      if (/^s\s+a$/i.test(pm.name)) {
        trackName = vIdx === 0 ? 'Soprano' : 'Alto';
        cls = { family: 'choir_lead', role: vIdx === 0 ? 'soprano' : 'alto', pitched: true };
      } else if (/^t\s+b$/i.test(pm.name)) {
        trackName = vIdx === 0 ? 'Tenor' : 'Bass';
        cls = { family: 'choir_lead', role: vIdx === 0 ? 'tenor' : 'bass_voice', pitched: true };
      } else if (voicesSorted.length > 1) {
        trackName = `${pm.name} (v${vId})`;
      }

      tracks.push({
        id: `${pm.id}:v${vId}`,
        partId: pm.id,
        voice: vId,
        name: trackName,
        ...cls,
        notes: vNotes.sort((a, b) => a.startQuarter - b.startQuarter || a.midi - b.midi),
      });
    }
  }

  return {
    filePath,
    title: path.basename(filePath, path.extname(filePath)),
    format: 'musicxml',
    tempo: globalTempo,
    fifths: globalFifths,
    declaredMajorPc: FIFTHS_TO_MAJOR_PC[String(globalFifths)] ?? 0,
    beatsPerBar: globalBeats,
    beatType: globalBeatType,
    timeSignature: `${globalBeats}/${globalBeatType}`,
    totalBars,
    totalQuarters,
    measureTimeline,
    tracks,
  };
}

export function loadMidiFull(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'MThd') {
    throw new Error(`Invalid MIDI file: ${filePath}`);
  }
  const numTracks = buf.readUInt16BE(10);
  const tpq = buf.readUInt16BE(12);
  let offset = 8 + buf.readUInt32BE(4);

  let tempo = 120;
  let beats = 4;
  let beatType = 4;
  let fifths = 0;
  const tracks = [];
  let maxQuarter = 0;

  for (let t = 0; t < numTracks; t++) {
    if (offset + 8 > buf.length) break;
    const id = buf.toString('ascii', offset, offset + 4);
    const len = buf.readUInt32BE(offset + 4);
    offset += 8;
    const end = offset + len;
    if (id !== 'MTrk') { offset = end; continue; }

    let tick = 0;
    let running = 0;
    let name = `Track ${t + 1}`;
    const active = new Map();
    const notes = [];
    const readVLQ = () => { let v = 0; while (offset < end) { const b = buf[offset++]; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return v; };

    while (offset < end) {
      tick += readVLQ();
      if (offset >= end) break;
      let st = buf[offset];
      if (st & 0x80) { offset++; if (st < 0xf0) running = st; } else st = running;

      if (st === 0xff) {
        const mt = buf[offset++];
        const ml = readVLQ();
        if (mt === 0x03) name = buf.toString('utf8', offset, offset + ml).trim() || name;
        else if (mt === 0x51 && ml === 3) {
          const us = (buf[offset] << 16) | (buf[offset + 1] << 8) | buf[offset + 2];
          tempo = Math.round(60000000 / us);
        } else if (mt === 0x58 && ml >= 2) {
          beats = buf[offset];
          beatType = 1 << buf[offset + 1];
        } else if (mt === 0x59 && ml === 2) {
          fifths = buf.readInt8(offset);
        }
        offset += ml;
      } else if (st === 0xf0 || st === 0xf7) {
        offset += readVLQ();
      } else {
        const type = st & 0xf0;
        const ch = st & 0x0f;
        if (type === 0x90 || type === 0x80) {
          const p = buf[offset++], v = buf[offset++];
          const key = `${ch}:${p}`;
          if (type === 0x90 && v > 0) {
            if (active.has(key)) {
              const prev = active.get(key);
              const sq = prev.tick / tpq;
              const dq = Math.max(0.0625, (tick - prev.tick) / tpq);
              notes.push({ startQuarter: +sq.toFixed(4), durationQuarters: +dq.toFixed(4), endQuarter: +(sq + dq).toFixed(4), midi: p, velocity: prev.vel, channel: ch });
            }
            active.set(key, { tick, vel: v });
          } else if (active.has(key)) {
            const prev = active.get(key);
            const sq = prev.tick / tpq;
            const dq = Math.max(0.0625, (tick - prev.tick) / tpq);
            notes.push({ startQuarter: +sq.toFixed(4), durationQuarters: +dq.toFixed(4), endQuarter: +(sq + dq).toFixed(4), midi: p, velocity: prev.vel, channel: ch });
            active.delete(key);
          }
        } else if (type === 0xa0 || type === 0xb0 || type === 0xe0) offset += 2;
        else if (type === 0xc0 || type === 0xd0) offset += 1;
      }
    }
    offset = end;

    if (notes.length > 0) {
      const cls = classifyInstrument(name);
      // Channel 9 is GM Drums
      const isDrum = notes.every(n => n.channel === 9) || cls.family === 'percussion';
      const quartersPerBar = beats * (4 / beatType);
      for (const n of notes) {
        n.bar = Math.floor(n.startQuarter / quartersPerBar) + 1;
        if (n.endQuarter > maxQuarter) maxQuarter = n.endQuarter;
      }
      tracks.push({
        id: `T${t}`,
        partId: `T${t}`,
        voice: '1',
        name,
        family: isDrum ? 'percussion' : cls.family,
        role: isDrum ? 'percussion' : cls.role,
        pitched: !isDrum && cls.pitched,
        notes: notes.sort((a, b) => a.startQuarter - b.startQuarter || a.midi - b.midi),
      });
    }
  }

  const quartersPerBar = beats * (4 / beatType);
  const totalBars = Math.max(1, Math.ceil(maxQuarter / quartersPerBar));
  const measureTimeline = [];
  for (let b = 1; b <= totalBars; b++) {
    measureTimeline.push({ bar: b, startQuarter: +((b - 1) * quartersPerBar).toFixed(4), quarters: quartersPerBar, beats, beatType, fifths });
  }

  return {
    filePath,
    title: path.basename(filePath, path.extname(filePath)),
    format: 'midi',
    tempo,
    fifths,
    declaredMajorPc: FIFTHS_TO_MAJOR_PC[String(fifths)] ?? 0,
    beatsPerBar: beats,
    beatType,
    timeSignature: `${beats}/${beatType}`,
    totalBars,
    totalQuarters: +maxQuarter.toFixed(4),
    measureTimeline,
    tracks,
  };
}

export function loadAnyScore(filePath) {
  const low = filePath.toLowerCase();
  if (low.endsWith('.musicxml') || low.endsWith('.xml')) return loadMusicXMLFull(filePath);
  if (low.endsWith('.mid') || low.endsWith('.midi')) return loadMidiFull(filePath);
  throw new Error(`Unsupported score file: ${filePath}`);
}

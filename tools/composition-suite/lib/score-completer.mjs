import fs from 'fs';
import { detectKeyAndMode, getChordTemplates } from './style-analyzer.mjs';

/**
 * Partial-Score Harmonizer, Classical/Choral Voice-Leading Solver,
 * Style-Driven Orchestrator, and Valid MusicXML 3.1 Exporter.
 */

const SHARP_SPELLING = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
  ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];
const FLAT_SPELLING = [
  ['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0],
  ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0],
];

const PC_TO_ROOT_NAME_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PC_TO_ROOT_NAME_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

function midiToPitchXml(midi, useFlats = false) {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const oct = Math.floor(m / 12) - 1;
  const [step, alter] = (useFlats ? FLAT_SPELLING : SHARP_SPELLING)[pc];
  return `<pitch><step>${step}</step>${alter !== 0 ? `<alter>${alter}</alter>` : ''}<octave>${oct}</octave></pitch>`;
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function chordToHarmonyXml(chord, tonicPc, useFlats = false) {
  const rootPc = (tonicPc + chord.root) % 12;
  const [step, alter] = (useFlats ? FLAT_SPELLING : SHARP_SPELLING)[rootPc];
  const kindMap = {
    maj: 'major', min: 'minor', dim: 'diminished', dom7: 'dominant',
    maj7: 'major-seventh', min7: 'minor-seventh', sus4: 'suspended-fourth',
  };
  const kind = kindMap[chord.quality] || 'major';
  return `<harmony><root><root-step>${step}</root-step>${alter !== 0 ? `<root-alter>${alter}</root-alter>` : ''}</root><kind text="${escapeXml(chord.roman)}">${kind}</kind></harmony>`;
}

/**
 * Stage 1 & 2: Viterbi Harmonizer driven by Ryan's learned Roman-numeral Markov transitions.
 */
function inferHarmonicProgression(partialScore, keyInfo, profile, mode = 'orchestra') {
  const templates = getChordTemplates(keyInfo.mode);
  const transProbs = profile?.harmonyProfile?.transitionProbabilities || {};
  const tonicRoman = keyInfo.mode === 'minor' ? 'i' : 'I';
  const domRoman = 'V';
  const subdomRoman = keyInfo.mode === 'minor' ? 'iv' : 'IV';
  const isChoral = mode === 'satb';

  // Pick chord grid step (half-bar in 4/4, full-bar or dotted-quarter in 3/4 & 6/8)
  const quartersPerBar = partialScore.beatsPerBar * (4 / partialScore.beatType);
  const slotQ = quartersPerBar >= 4 ? 2.0 : quartersPerBar === 3 ? 3.0 : 1.5;

  // Gather written lead & optional bass notes per harmonic slot
  const leadTrack = partialScore.tracks.find(t => t.pitched && ['soprano', 'tenor', 'vocal', 'violin1', 'flute'].includes(t.role))
    || partialScore.tracks.find(t => t.pitched);
  const bassTrack = partialScore.tracks.find(t => t.pitched && t !== leadTrack && ['bass_voice', 'contrabass', 'cello', 'bassoon', 'tuba'].includes(t.role))
    || null;

  const slots = [];
  for (let q = 0; q < partialScore.totalQuarters - 0.01; q += slotQ) {
    const endQ = Math.min(partialScore.totalQuarters, q + slotQ);
    const bar = Math.floor(q / quartersPerBar) + 1;
    const leadNotes = (leadTrack?.notes || []).filter(n => n.startQuarter < endQ - 0.01 && n.endQuarter > q + 0.01);
    const bassNotes = (bassTrack?.notes || []).filter(n => n.startQuarter < endQ - 0.01 && n.endQuarter > q + 0.01);
    const nextLeadNotes = (leadTrack?.notes || []).filter(n => n.startQuarter < endQ + slotQ - 0.01 && n.endQuarter > endQ + 0.01);
    const isPhraseEnd = (leadNotes.length > 0 && nextLeadNotes.length === 0) || (endQ >= partialScore.totalQuarters - 0.01);
    const isFinal = endQ >= partialScore.totalQuarters - 0.01;
    const isPenultimate = !isFinal && (endQ + slotQ >= partialScore.totalQuarters - 0.01);
    slots.push({ startQ: +q.toFixed(4), endQ: +endQ.toFixed(4), durQ: +(endQ - q).toFixed(4), bar, leadNotes, bassNotes, isPhraseEnd, isFinal, isPenultimate });
  }

  // Viterbi DP over chord templates
  const N = slots.length;
  const K = templates.length;
  const dp = Array.from({ length: N }, () => new Float64Array(K).fill(-1e9));
  const back = Array.from({ length: N }, () => new Int32Array(K).fill(-1));

  // Common chord frequency priors from Ryan's profile
  const freqPrior = {};
  for (const c of (profile?.harmonyProfile?.topChords || [])) {
    freqPrior[c.roman] = Math.log((c.pct + 0.5) / 100);
  }

  for (let t = 0; t < N; t++) {
    const sl = slots[t];
    for (let k = 0; k < K; k++) {
      const tpl = templates[k];
      let emit = (freqPrior[tpl.roman] ?? -3.8) * 0.45;

      // Melody compatibility (weight strong-beat / longer notes higher)
      if (sl.leadNotes.length > 0) {
        let hitW = 0, totalW = 0;
        for (const n of sl.leadNotes) {
          const relPc = (((n.midi % 12) - keyInfo.tonicPc) % 12 + 12) % 12;
          const overlap = Math.min(sl.endQ, n.endQuarter) - Math.max(sl.startQ, n.startQuarter);
          const strongBeat = Math.abs(n.startQuarter - sl.startQ) < 0.05 ? 1.5 : 1.0;
          const w = Math.max(0.1, overlap) * strongBeat;
          totalW += w;
          if (tpl.pcs.includes(relPc)) hitW += w;
        }
        emit += (hitW / Math.max(0.1, totalW)) * 4.2;
      }

      // Bass compatibility if Ryan wrote a bass line!
      if (sl.bassNotes.length > 0) {
        const bPc = (((sl.bassNotes[0].midi % 12) - keyInfo.tonicPc) % 12 + 12) % 12;
        if (bPc === tpl.root) emit += 3.5;
        else if (tpl.pcs.includes(bPc)) emit += 1.6;
        else emit -= 3.5;
      }

      // In SATB choral mode, favor classical triads & V7 over jazz/cinematic extensions unless melody demands them
      if (isChoral && tpl.pcs.length > 3 && tpl.roman !== 'V7') emit -= 0.9;
      if (isChoral && /^(bVI|bVII)$/.test(tpl.roman)) emit -= 0.7;

      // Phrase-level musical anchors (start on tonic, authentic cadence at end)
      if (t === 0 && tpl.roman === tonicRoman) emit += 2.2;
      if (sl.isFinal && tpl.roman === tonicRoman) emit += 3.6;
      if (sl.isPenultimate && (tpl.roman === domRoman || tpl.roman === 'V7')) emit += 2.4;
      if (sl.isPhraseEnd && !sl.isFinal && (tpl.roman === tonicRoman || tpl.roman === domRoman || tpl.roman === subdomRoman)) emit += 0.9;

      if (t === 0) {
        dp[0][k] = emit;
      } else {
        for (let pk = 0; pk < K; pk++) {
          const prevRoman = templates[pk].roman;
          let trans = 0;
          if (prevRoman === tpl.roman) {
            // Encourage harmonic movement during silent intro/interlude bars so intros breathe musically
            trans = sl.leadNotes.length === 0 ? -1.45 : -0.45;
          } else {
            const p = transProbs[prevRoman]?.[tpl.roman] ?? 0.02;
            trans = Math.log(p + 0.015) * 0.75;
          }
          const score = dp[t - 1][pk] + trans + emit;
          if (score > dp[t][k]) {
            dp[t][k] = score;
            back[t][k] = pk;
          }
        }
      }
    }
  }

  // Backtrack optimal chord path
  const chosenIdx = new Int32Array(N);
  let bestLast = 0;
  for (let k = 1; k < K; k++) if (dp[N - 1][k] > dp[N - 1][bestLast]) bestLast = k;
  chosenIdx[N - 1] = bestLast;
  for (let t = N - 2; t >= 0; t--) chosenIdx[t] = back[t + 1][chosenIdx[t + 1]];

  return {
    leadTrack,
    bassTrack,
    progression: slots.map((sl, i) => ({
      ...sl,
      chord: templates[chosenIdx[i]],
    })),
  };
}

/**
 * Stage 3: Dynamic-Programming 4-Voice SATB Voice-Leading Solver.
 * Enforces Ryan's comfortable ranges, strict parallel 5th/8ve avoidance,
 * contrary/oblique outer-voice motion, and stepwise inner voices.
 */
function solveVoiceLeading(progression, keyInfo, profile) {
  const tonicPc = keyInfo.tonicPc;
  const vl = profile?.voiceLeadingProfile?.outerVoiceCounterpointPct || {};
  const contraryBonus = (vl.contrary || 35) / 25;

  // Comfortable SATB ranges (informed by Ryan's chorale & vocal ranges)
  const RANGES = {
    S: [60, 79], // C4–G5
    A: [55, 72], // G3–C5
    T: [48, 66], // C3–F#4
    B: [40, 58], // E2–Bb3
  };

  function pitchesForChordInRange(pcs, [lo, hi]) {
    const out = [];
    for (let m = lo; m <= hi; m++) {
      const rel = (((m % 12) - tonicPc) % 12 + 12) % 12;
      if (pcs.includes(rel)) out.push(m);
    }
    return out;
  }

  // Build candidate 4-voice voicings [B, T, A, S] for each harmonic slot
  const candidatesPerSlot = progression.map((sl, idx) => {
    const pcs = sl.chord.pcs;
    const rootPc = sl.chord.root;
    const leadTop = sl.leadNotes.length ? sl.leadNotes[0].midi : null;
    const bassFixed = sl.bassNotes.length ? sl.bassNotes[0].midi : null;

    // Determine whether Ryan's lead is in Soprano range (>= 62) or Tenor range (< 62)
    const leadIsTenor = leadTop !== null && leadTop < 61;

    const bOpts = bassFixed !== null
      ? [bassFixed]
      : pitchesForChordInRange(
          sl.isFinal || idx === 0 ? [rootPc] : [rootPc, pcs[1]], // Root or 1st inversion
          RANGES.B
        );
    const sOpts = (leadTop !== null && !leadIsTenor) ? [leadTop] : pitchesForChordInRange(pcs, RANGES.S);
    const tOpts = (leadTop !== null && leadIsTenor) ? [leadTop] : pitchesForChordInRange(pcs, RANGES.T);
    const aOpts = pitchesForChordInRange(pcs, RANGES.A);

    const voicings = [];
    for (const b of bOpts) {
      for (const s of sOpts) {
        if (s <= b + 7) continue;
        for (const a of aOpts) {
          if (a > s || s - a > 12) continue; // Alto–Soprano <= octave
          for (const t of tOpts) {
            if (t > a || t < b || a - t > 12 || t - b > 19) continue; // Standard SATB spacing
            // Check chord completeness (root & 3rd present)
            const present = new Set([b, t, a, s].map(m => (((m % 12) - tonicPc) % 12 + 12) % 12));
            let staticScore = 0;
            if (present.has(rootPc)) staticScore += 2.5;
            if (present.has(pcs[1])) staticScore += 2.5; // 3rd is essential
            if (pcs[2] !== undefined && present.has(pcs[2])) staticScore += 1.2;
            if (pcs[3] !== undefined && present.has(pcs[3])) staticScore += 1.0;
            // Prefer root in bass
            if ((((b % 12) - tonicPc) % 12 + 12) % 12 === rootPc) staticScore += 1.2;
            // Avoid doubling leading tone (scale degree 11)
            const ltCount = [b, t, a, s].filter(m => (((m % 12) - tonicPc) % 12 + 12) % 12 === 11).length;
            if (ltCount > 1) staticScore -= 3.0;
            // Sweet-spot centering
            staticScore -= Math.abs(a - 63) * 0.05 + Math.abs(t - 57) * 0.05;
            voicings.push({ B: b, T: t, A: a, S: s, staticScore });
          }
        }
      }
    }
    // Keep top 28 voicings per slot for fast DP
    voicings.sort((x, y) => y.staticScore - x.staticScore);
    if (voicings.length === 0) {
      // Safe fallback voicing
      const rootMidi = 48 + tonicPc + rootPc;
      voicings.push({ B: rootMidi - 12, T: rootMidi, A: rootMidi + 4, S: leadTop ?? (rootMidi + 12), staticScore: 0 });
    }
    return voicings.slice(0, 28);
  });

  // DP over voice-leading transitions
  const N = candidatesPerSlot.length;
  const dp = candidatesPerSlot.map(c => new Float64Array(c.length).fill(-1e9));
  const back = candidatesPerSlot.map(c => new Int32Array(c.length).fill(-1));

  for (let j = 0; j < candidatesPerSlot[0].length; j++) {
    dp[0][j] = candidatesPerSlot[0][j].staticScore;
  }

  for (let i = 1; i < N; i++) {
    const prevC = candidatesPerSlot[i - 1];
    const curC = candidatesPerSlot[i];
    for (let j = 0; j < curC.length; j++) {
      const c = curC[j];
      for (let p = 0; p < prevC.length; p++) {
        const pr = prevC[p];
        let vlScore = 0;

        // Inner voice smoothness (strong preference for 0–2 semitones in Alto & Tenor)
        const dA = Math.abs(c.A - pr.A);
        const dT = Math.abs(c.T - pr.T);
        const dB = Math.abs(c.B - pr.B);
        const dS = Math.abs(c.S - pr.S);
        vlScore -= dA * 0.75 + dT * 0.75 + dB * 0.25 + dS * 0.35;
        if (dA > 4) vlScore -= 2.0;
        if (dT > 4) vlScore -= 2.0;

        // Outer-voice contrary & oblique motion reward (Ryan's voice-leading preference)
        const mvB = c.B - pr.B;
        const mvS = c.S - pr.S;
        if ((mvB > 0 && mvS < 0) || (mvB < 0 && mvS > 0)) vlScore += contraryBonus;
        else if ((mvB === 0) !== (mvS === 0)) vlScore += 0.6;

        // Strict parallel 5th & octave penalty across ALL 6 voice pairs!
        const pairs = [['B', 'T'], ['B', 'A'], ['B', 'S'], ['T', 'A'], ['T', 'S'], ['A', 'S']];
        for (const [v1, v2] of pairs) {
          const m1 = c[v1] - pr[v1];
          const m2 = c[v2] - pr[v2];
          if (m1 !== 0 && m2 !== 0 && ((m1 > 0) === (m2 > 0))) {
            const pInt = (pr[v2] - pr[v1]) % 12;
            const cInt = (c[v2] - c[v1]) % 12;
            if (pInt === 7 && cInt === 7) vlScore -= 8.0; // Parallel 5th!
            if (pInt === 0 && cInt === 0) vlScore -= 8.0; // Parallel 8ve!
          }
        }

        // Leading-tone upward resolution bonus (scale degree 11 -> 0)
        for (const v of ['A', 'T', 'S']) {
          const prevRel = (((pr[v] % 12) - tonicPc) % 12 + 12) % 12;
          const curRel = (((c[v] % 12) - tonicPc) % 12 + 12) % 12;
          if (prevRel === 11 && curRel === 0 && c[v] - pr[v] === 1) vlScore += 1.5;
        }

        const total = dp[i - 1][p] + vlScore + c.staticScore;
        if (total > dp[i][j]) {
          dp[i][j] = total;
          back[i][j] = p;
        }
      }
    }
  }

  let bestJ = 0;
  for (let j = 1; j < dp[N - 1].length; j++) if (dp[N - 1][j] > dp[N - 1][bestJ]) bestJ = j;
  const path = new Array(N);
  for (let i = N - 1; i >= 0; i--) {
    path[i] = candidatesPerSlot[i][bestJ];
    bestJ = back[i][bestJ];
  }
  return path;
}

/**
 * Stage 4: Expand voice-led SATB core + Ryan's original lead part into the target ensemble
 * ('satb', 'strings', or 'orchestra' matching Ryan's Stolen Hours / Moonbeam doubling habits).
 */
function buildEnsembleParts(partialScore, progression, voicings, keyInfo, profile, mode = 'orchestra') {
  const leadTrack = partialScore.tracks.find(t => t.pitched && ['soprano', 'tenor', 'vocal', 'violin1', 'flute'].includes(t.role))
    || partialScore.tracks.find(t => t.pitched);
  const totalSlots = progression.length;
  const parts = [];

  const toSlotNotes = (fn) => {
    const out = [];
    for (let i = 0; i < totalSlots; i++) {
      const sl = progression[i];
      const v = voicings[i];
      const phrasePos = i / Math.max(1, totalSlots - 1);
      const isPeak = (phrasePos >= 0.55 && phrasePos <= 0.88) || sl.isFinal;
      const leadResting = sl.leadNotes.length === 0;
      const res = fn(sl, v, i, { isPeak, leadResting, phrasePos });
      if (res === null || res === undefined) continue;
      if (Array.isArray(res)) out.push(...res);
      else out.push({ startQuarter: sl.startQ, durationQuarters: sl.durQ, endQuarter: sl.endQ, midi: res, dynamic: isPeak ? 'mf' : 'mp' });
    }
    return out;
  };

  const leadIsTenor = leadTrack && (leadTrack.role === 'tenor' || (leadTrack.notes.reduce((s, n) => s + n.midi, 0) / Math.max(1, leadTrack.notes.length)) < 61);

  if (mode === 'satb') {
    parts.push({
      id: 'P1', name: leadTrack && !leadIsTenor ? `${leadTrack.name} (Original)` : 'Soprano', clef: 'G',
      notes: (leadTrack && !leadIsTenor) ? leadTrack.notes : toSlotNotes((sl, v) => v.S),
      chords: progression,
    });
    parts.push({ id: 'P2', name: 'Alto', clef: 'G', notes: toSlotNotes((sl, v) => v.A) });
    parts.push({
      id: 'P3', name: leadTrack && leadIsTenor ? `${leadTrack.name} (Original)` : 'Tenor', clef: 'G8',
      notes: (leadTrack && leadIsTenor) ? leadTrack.notes : toSlotNotes((sl, v) => v.T),
    });
    parts.push({ id: 'P4', name: 'Bass', clef: 'F', notes: toSlotNotes((sl, v) => v.B) });
    return parts;
  }

  // Orchestral / String doubling & texture rules learned from Ryan's Moonbeam & Stolen Hours
  let pid = 1;
  const addPart = (name, clef, notes, chords = null) => {
    parts.push({ id: `P${pid++}`, name, clef, notes, chords });
  };

  if (mode === 'orchestra') {
    // Flutes: soar an octave above melody during peaks & gentle answers during vocal rests
    addPart('Flutes', 'G', toSlotNotes((sl, v, i, ctx) => {
      if (ctx.isPeak) return v.S + 12 <= 91 ? v.S + 12 : v.S;
      if (ctx.leadResting && i % 2 === 0) return v.S + 12 <= 88 ? v.S + 12 : v.S;
      return null;
    }));
    // Oboes: expressive countermelody / melody doubling in peaks & rests
    addPart('Oboes', 'G', toSlotNotes((sl, v, i, ctx) => {
      if (ctx.leadResting) return v.S;
      if (ctx.isPeak && i % 2 === 1) return v.A + 12 <= 81 ? v.A + 12 : v.S;
      return null;
    }));
    // Clarinets in Bb (concert pitch): warm inner harmony doubling Alto/Tenor
    addPart('Clarinets in Bb', 'G', toSlotNotes((sl, v, i, ctx) => {
      return ctx.isPeak || ctx.leadResting ? v.A : (i % 2 === 0 ? v.A : null);
    }));
    // Bassoons: double Cellos / Bass foundation on strong bars & peaks
    addPart('Bassoons', 'F', toSlotNotes((sl, v, i, ctx) => {
      return ctx.isPeak || i % 2 === 0 || sl.isFinal ? v.B : null;
    }));
    // Horns in F (concert pitch): Ryan's signature warm sustained inner harmonic pads (Tenor/Alto register)
    addPart('Horns in F', 'G', toSlotNotes((sl, v, i, ctx) => {
      return ctx.isPeak || sl.isPhraseEnd || i % 2 === 0 ? v.T : null;
    }));
    // Trumpets in Bb: reserved strictly for climactic peaks & final cadences
    addPart('Trumpets in Bb', 'G', toSlotNotes((sl, v, i, ctx) => {
      return (ctx.isPeak && sl.isPhraseEnd) || sl.isFinal ? v.S : null;
    }));
    // Timpani: tonic/dominant punctuation on climactic phrase boundaries & final cadence
    addPart('Timpani', 'F', toSlotNotes((sl, v, i, ctx) => {
      if (!(ctx.isPeak && (sl.isPhraseEnd || i % 4 === 0)) && !sl.isFinal) return null;
      const pc = (keyInfo.tonicPc + sl.chord.root) % 12;
      let m = 48 + pc;
      if (m > 55) m -= 12;
      if (m < 41) m += 12;
      return m;
    }));
  }

  // Ryan's Original Important Part(s) preserved 100% verbatim!
  for (const orig of partialScore.tracks.filter(t => t.pitched)) {
    const avg = orig.notes.reduce((s, n) => s + n.midi, 0) / Math.max(1, orig.notes.length);
    addPart(`${orig.name} (Original)`, avg < 54 ? 'F' : 'G', orig.notes, progression);
  }

  // Full String Section (warm foundation throughout, matching Ryan's orchestral DNA)
  addPart('Violins 1', 'G', toSlotNotes((sl, v, i, ctx) => (ctx.isPeak ? v.S + 12 <= 88 ? v.S + 12 : v.S : v.S)));
  addPart('Violins 2', 'G', toSlotNotes((sl, v) => v.A));
  addPart('Violas', 'C', toSlotNotes((sl, v) => v.T));
  addPart('Violoncellos', 'F', toSlotNotes((sl, v) => v.B));
  addPart('Contrabasses', 'F', toSlotNotes((sl, v, i, ctx) => {
    if (!ctx.isPeak && !sl.isPhraseEnd && i % 2 === 1) return null;
    return v.B - 12 >= 28 ? v.B - 12 : v.B;
  }));

  return parts;
}

/**
 * Split a duration in 16th-note units (divisions = 4) into valid MusicXML notehead pieces.
 */
const DUR_TABLE = [
  { div: 16, type: 'whole', dot: false },
  { div: 12, type: 'half', dot: true },
  { div: 8, type: 'half', dot: false },
  { div: 6, type: 'quarter', dot: true },
  { div: 4, type: 'quarter', dot: false },
  { div: 3, type: 'eighth', dot: true },
  { div: 2, type: 'eighth', dot: false },
  { div: 1, type: '16th', dot: false },
];

function splitDurationUnits(totalUnits) {
  const pieces = [];
  let rem = Math.max(1, Math.round(totalUnits));
  while (rem > 0) {
    const pick = DUR_TABLE.find(d => d.div <= rem) || DUR_TABLE[DUR_TABLE.length - 1];
    pieces.push(pick);
    rem -= pick.div;
  }
  return pieces;
}

/**
 * Stage 5: Valid MusicXML 3.1 Exporter (exact per-bar duration accounting, MuseScore & Dorico safe).
 */
export function exportCompletedMusicXML(outPath, partialScore, parts, keyInfo, options = {}) {
  const divisions = 4; // 4 units per quarter note (16th-note resolution)
  const useFlats = partialScore.fifths < 0;
  const title = options.title || `${partialScore.title} (Completed)`;

  const lines = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">`);
  lines.push(`<score-partwise version="3.1">`);
  lines.push(`  <work><work-title>${escapeXml(title)}</work-title></work>`);
  lines.push(`  <identification><creator type="composer">Ryan Record (Completed with Antigravity Suite)</creator></identification>`);
  lines.push(`  <part-list>`);
  for (const p of parts) {
    lines.push(`    <score-part id="${p.id}"><part-name>${escapeXml(p.name)}</part-name></score-part>`);
  }
  lines.push(`  </part-list>`);

  const timeline = partialScore.measureTimeline;

  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const p = parts[pIdx];
    lines.push(`  <part id="${p.id}">`);

    // Sort & flatten non-overlapping monophonic stream (handling simultaneous chords cleanly)
    const sortedNotes = [...p.notes].sort((a, b) => a.startQuarter - b.startQuarter || a.midi - b.midi);

    for (let mIdx = 0; mIdx < timeline.length; mIdx++) {
      const m = timeline[mIdx];
      const barStartU = Math.round(m.startQuarter * divisions);
      const barLenU = Math.max(1, Math.round(m.quarters * divisions));
      const barEndU = barStartU + barLenU;

      lines.push(`    <measure number="${m.bar}">`);
      if (mIdx === 0) {
        const clefXml = p.clef === 'F'
          ? `<clef><sign>F</sign><line>4</line></clef>`
          : p.clef === 'C'
            ? `<clef><sign>C</sign><line>3</line></clef>`
            : p.clef === 'G8'
              ? `<clef><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>`
              : `<clef><sign>G</sign><line>2</line></clef>`;
        lines.push(`      <attributes><divisions>${divisions}</divisions><key><fifths>${partialScore.fifths}</fifths></key><time><beats>${m.beats}</beats><beat-type>${m.beatType}</beat-type></time>${clefXml}</attributes>`);
        if (pIdx === 0) {
          lines.push(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${partialScore.tempo}</per-minute></metronome></direction-type><sound tempo="${partialScore.tempo}"/></direction>`);
        }
      }

      // Collect note slices overlapping this measure
      const inBar = [];
      for (const n of sortedNotes) {
        const nStart = Math.round(n.startQuarter * divisions);
        const nEnd = Math.max(nStart + 1, Math.round(n.endQuarter * divisions));
        if (nEnd <= barStartU || nStart >= barEndU) continue;
        const cStart = Math.max(barStartU, nStart);
        const cEnd = Math.min(barEndU, nEnd);
        inBar.push({
          startU: cStart,
          endU: cEnd,
          midi: n.midi,
          tieFromPrev: nStart < barStartU,
          tieToNext: nEnd > barEndU,
        });
      }

      // Group simultaneous chord onsets
      const byOnset = new Map();
      for (const x of inBar) {
        if (!byOnset.has(x.startU)) byOnset.set(x.startU, []);
        byOnset.get(x.startU).push(x);
      }
      const onsets = [...byOnset.keys()].sort((a, b) => a - b);

      // Optional chord symbols on the annotated part
      const barChords = p.chords
        ? p.chords.filter(c => Math.round(c.startQ * divisions) >= barStartU && Math.round(c.startQ * divisions) < barEndU)
        : [];
      const chordAtU = new Map(barChords.map(c => [Math.round(c.startQ * divisions), c.chord]));

      let cursor = barStartU;
      for (let oi = 0; oi < onsets.length; oi++) {
        const onU = onsets[oi];
        if (onU < cursor) continue; // skip overlapping polyphony collision safely
        if (onU > cursor) {
          for (const rp of splitDurationUnits(onU - cursor)) {
            if (chordAtU.has(cursor)) { lines.push(`      ${chordToHarmonyXml(chordAtU.get(cursor), keyInfo.tonicPc, useFlats)}`); chordAtU.delete(cursor); }
            lines.push(`      <note><rest/><duration>${rp.div}</duration><voice>1</voice><type>${rp.type}</type>${rp.dot ? '<dot/>' : ''}</note>`);
            cursor += rp.div;
          }
        }

        const chordGroup = byOnset.get(onU);
        const nextOnset = oi + 1 < onsets.length ? onsets[oi + 1] : barEndU;
        const targetEnd = Math.min(barEndU, nextOnset, Math.max(...chordGroup.map(c => c.endU)));
        const durU = Math.max(1, targetEnd - cursor);

        if (chordAtU.has(cursor)) {
          lines.push(`      ${chordToHarmonyXml(chordAtU.get(cursor), keyInfo.tonicPc, useFlats)}`);
          chordAtU.delete(cursor);
        }

        const pieces = splitDurationUnits(durU);
        for (let pi = 0; pi < pieces.length; pi++) {
          const piece = pieces[pi];
          for (let ci = 0; ci < chordGroup.length; ci++) {
            const noteItem = chordGroup[ci];
            const isChordTag = ci > 0 ? '<chord/>' : '';
            const needTieStop = (pi === 0 && noteItem.tieFromPrev) || pi > 0;
            const needTieStart = (pi < pieces.length - 1) || (pi === pieces.length - 1 && noteItem.tieToNext);
            const ties = `${needTieStop ? '<tie type="stop"/>' : ''}${needTieStart ? '<tie type="start"/>' : ''}`;
            const nots = (needTieStop || needTieStart)
              ? `<notations>${needTieStop ? '<tied type="stop"/>' : ''}${needTieStart ? '<tied type="start"/>' : ''}</notations>`
              : '';
            lines.push(
              `      <note>${isChordTag}${midiToPitchXml(noteItem.midi, useFlats)}` +
              `<duration>${piece.div}</duration>${ties}<voice>1</voice><type>${piece.type}</type>` +
              `${piece.dot ? '<dot/>' : ''}${nots}</note>`
            );
          }
          cursor += piece.div;
        }
      }

      // Fill remainder of bar with clean rests
      if (cursor < barEndU) {
        for (const rp of splitDurationUnits(barEndU - cursor)) {
          if (chordAtU.has(cursor)) { lines.push(`      ${chordToHarmonyXml(chordAtU.get(cursor), keyInfo.tonicPc, useFlats)}`); chordAtU.delete(cursor); }
          lines.push(`      <note><rest/><duration>${rp.div}</duration><voice>1</voice><type>${rp.type}</type>${rp.dot ? '<dot/>' : ''}</note>`);
          cursor += rp.div;
        }
      }

      lines.push(`    </measure>`);
    }
    lines.push(`  </part>`);
  }

  lines.push(`</score-partwise>`);
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  return { outPath, partCount: parts.length, measureCount: timeline.length };
}

export function completePartialScore(partialScore, profile, options = {}) {
  const mode = options.mode || 'orchestra';
  const keyInfo = detectKeyAndMode(partialScore);
  const { progression } = inferHarmonicProgression(partialScore, keyInfo, profile, mode);
  const voicings = solveVoiceLeading(progression, keyInfo, profile);
  const parts = buildEnsembleParts(partialScore, progression, voicings, keyInfo, profile, mode);

  // Measure voice-leading quality of the generated solution
  let p5 = 0, p8 = 0, contrary = 0, oblique = 0, moving = 0;
  for (let i = 1; i < voicings.length; i++) {
    const pr = voicings[i - 1], c = voicings[i];
    const mvB = c.B - pr.B, mvS = c.S - pr.S;
    if (mvB !== 0 || mvS !== 0) {
      moving++;
      if ((mvB > 0 && mvS < 0) || (mvB < 0 && mvS > 0)) contrary++;
      else if ((mvB === 0) !== (mvS === 0)) oblique++;
    }
    for (const [v1, v2] of [['B', 'T'], ['B', 'A'], ['B', 'S'], ['T', 'A'], ['T', 'S'], ['A', 'S']]) {
      const m1 = c[v1] - pr[v1], m2 = c[v2] - pr[v2];
      if (m1 !== 0 && m2 !== 0 && ((m1 > 0) === (m2 > 0))) {
        const pi = (pr[v2] - pr[v1]) % 12, ci = (c[v2] - c[v1]) % 12;
        if (pi === 7 && ci === 7) p5++;
        if (pi === 0 && ci === 0) p8++;
      }
    }
  }

  return {
    keyInfo,
    mode,
    progression: progression.map(p => ({ bar: p.bar, startQ: p.startQ, roman: p.chord.roman, quality: p.chord.quality })),
    parts,
    voiceLeadingAudit: {
      slots: voicings.length,
      parallel5ths: p5,
      parallel8ves: p8,
      outerContraryPct: +(100 * contrary / Math.max(1, moving)).toFixed(1),
      outerObliquePct: +(100 * oblique / Math.max(1, moving)).toFixed(1),
    },
  };
}

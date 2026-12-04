/**
 * Deep Composition, Harmonic Vocabulary, Voice-Leading, Counterpoint,
 * and Orchestration Analyzer for MusicXML & MIDI Scores.
 */

const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Krumhansl-Schmuckler key profiles
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export function midiToNoteName(midi) {
  const m = Math.round(midi);
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

export function detectKeyAndMode(score) {
  const hist = new Float64Array(12);
  for (const tr of score.tracks) {
    if (!tr.pitched) continue;
    for (const n of tr.notes) {
      hist[((n.midi % 12) + 12) % 12] += n.durationQuarters;
    }
  }
  const corr = (profile, tonic) => {
    let meanH = 0, meanP = 0;
    for (let i = 0; i < 12; i++) { meanH += hist[i]; meanP += profile[i]; }
    meanH /= 12; meanP /= 12;
    let num = 0, denH = 0, denP = 0;
    for (let i = 0; i < 12; i++) {
      const dh = hist[(tonic + i) % 12] - meanH;
      const dp = profile[i] - meanP;
      num += dh * dp; denH += dh * dh; denP += dp * dp;
    }
    return denH > 0 && denP > 0 ? num / Math.sqrt(denH * denP) : 0;
  };

  let best = { tonicPc: score.declaredMajorPc ?? 0, mode: 'major', score: -2 };
  for (let pc = 0; pc < 12; pc++) {
    const maj = corr(KS_MAJOR, pc) + (pc === score.declaredMajorPc ? 0.08 : 0);
    const min = corr(KS_MINOR, pc) + (pc === ((score.declaredMajorPc + 9) % 12) ? 0.08 : 0);
    if (maj > best.score) best = { tonicPc: pc, mode: 'major', score: maj };
    if (min > best.score) best = { tonicPc: pc, mode: 'minor', score: min };
  }
  return {
    tonicPc: best.tonicPc,
    mode: best.mode,
    keyName: `${NOTE_NAMES[best.tonicPc]} ${best.mode}`,
    confidence: +best.score.toFixed(3),
  };
}

// Roman numeral chord templates relative to tonicPc
const MAJOR_CHORDS = [
  { roman: 'I', pcs: [0, 4, 7], root: 0, quality: 'maj' },
  { roman: 'Iadd9', pcs: [0, 2, 4, 7], root: 0, quality: 'maj' },
  { roman: 'Imaj7', pcs: [0, 4, 7, 11], root: 0, quality: 'maj7' },
  { roman: 'Isus4', pcs: [0, 5, 7], root: 0, quality: 'sus4' },
  { roman: 'ii', pcs: [2, 5, 9], root: 2, quality: 'min' },
  { roman: 'ii7', pcs: [2, 5, 9, 0], root: 2, quality: 'min7' },
  { roman: 'iii', pcs: [4, 7, 11], root: 4, quality: 'min' },
  { roman: 'IV', pcs: [5, 9, 0], root: 5, quality: 'maj' },
  { roman: 'IVmaj7', pcs: [5, 9, 0, 4], root: 5, quality: 'maj7' },
  { roman: 'iv', pcs: [5, 8, 0], root: 5, quality: 'min' }, // borrowed minor iv
  { roman: 'V', pcs: [7, 11, 2], root: 7, quality: 'maj' },
  { roman: 'V7', pcs: [7, 11, 2, 5], root: 7, quality: 'dom7' },
  { roman: 'Vsus4', pcs: [7, 0, 2], root: 7, quality: 'sus4' },
  { roman: 'vi', pcs: [9, 0, 4], root: 9, quality: 'min' },
  { roman: 'vi7', pcs: [9, 0, 4, 7], root: 9, quality: 'min7' },
  { roman: 'viio', pcs: [11, 2, 5], root: 11, quality: 'dim' },
  { roman: 'V/V', pcs: [2, 6, 9], root: 2, quality: 'maj' },
  { roman: 'V/vi', pcs: [4, 8, 11], root: 4, quality: 'maj' },
  { roman: 'V/ii', pcs: [9, 1, 4], root: 9, quality: 'maj' },
  { roman: 'bVII', pcs: [10, 2, 5], root: 10, quality: 'maj' },
  { roman: 'bVI', pcs: [8, 0, 3], root: 8, quality: 'maj' },
];

const MINOR_CHORDS = [
  { roman: 'i', pcs: [0, 3, 7], root: 0, quality: 'min' },
  { roman: 'i7', pcs: [0, 3, 7, 10], root: 0, quality: 'min7' },
  { roman: 'iio', pcs: [2, 5, 8], root: 2, quality: 'dim' },
  { roman: 'ii', pcs: [2, 5, 9], root: 2, quality: 'min' },
  { roman: 'III', pcs: [3, 7, 10], root: 3, quality: 'maj' },
  { roman: 'iv', pcs: [5, 8, 0], root: 5, quality: 'min' },
  { roman: 'iv7', pcs: [5, 8, 0, 3], root: 5, quality: 'min7' },
  { roman: 'IV', pcs: [5, 9, 0], root: 5, quality: 'maj' }, // Dorian IV
  { roman: 'V', pcs: [7, 11, 2], root: 7, quality: 'maj' },
  { roman: 'V7', pcs: [7, 11, 2, 5], root: 7, quality: 'dom7' },
  { roman: 'v', pcs: [7, 10, 2], root: 7, quality: 'min' },
  { roman: 'VI', pcs: [8, 0, 3], root: 8, quality: 'maj' },
  { roman: 'VII', pcs: [10, 2, 5], root: 10, quality: 'maj' },
  { roman: 'viio', pcs: [11, 2, 5], root: 11, quality: 'dim' },
  { roman: 'I', pcs: [0, 4, 7], root: 0, quality: 'maj' }, // Picardy third
];

export function getChordTemplates(mode) {
  return mode === 'minor' ? MINOR_CHORDS : MAJOR_CHORDS;
}

function activeNotesAt(tracks, qPos) {
  const out = [];
  for (const tr of tracks) {
    if (!tr.pitched) continue;
    for (const n of tr.notes) {
      if (n.startQuarter <= qPos + 0.01 && n.endQuarter > qPos + 0.01) {
        out.push({ ...n, role: tr.role, family: tr.family, trackName: tr.name });
      }
    }
  }
  return out;
}

function classifyChordAtSlice(notes, tonicPc, templates) {
  if (notes.length === 0) return null;
  const pcWeights = new Float64Array(12);
  let lowestMidi = 999;
  let lowestPc = 0;

  for (const n of notes) {
    const relPc = (((n.midi % 12) - tonicPc) % 12 + 12) % 12;
    const w = n.role === 'contrabass' || n.role === 'bass_voice' || n.role === 'cello' ? 1.8 : 1.0;
    pcWeights[relPc] += w;
    if (n.midi < lowestMidi) {
      lowestMidi = n.midi;
      lowestPc = relPc;
    }
  }
  // Extra bass anchor weight
  pcWeights[lowestPc] += 1.4;
  const totalW = pcWeights.reduce((a, b) => a + b, 0) || 1;

  let best = null;
  for (const tpl of templates) {
    let inChord = 0;
    let covered = 0;
    for (const p of tpl.pcs) {
      inChord += pcWeights[p];
      if (pcWeights[p] > 0.05) covered++;
    }
    const outChord = totalW - inChord;
    const bassBonus = lowestPc === tpl.root ? 0.35 : tpl.pcs.includes(lowestPc) ? 0.15 : -0.25;
    // Slight parsimony bonus for triads over 4-note extensions unless 4th pitch is actually present
    const extPenalty = tpl.pcs.length > 3 ? (covered < tpl.pcs.length ? -0.35 : 0.04) : 0;
    const score = (inChord - outChord * 0.85) / totalW + (covered / tpl.pcs.length) * 0.45 + bassBonus + extPenalty;
    if (!best || score > best.score) {
      let inversion = 'root';
      if (lowestPc !== tpl.root && tpl.pcs.includes(lowestPc)) {
        const idx = tpl.pcs.indexOf(lowestPc);
        inversion = idx === 1 ? '1st' : idx === 2 ? '2nd' : '3rd';
      }
      best = { roman: tpl.roman, root: tpl.root, quality: tpl.quality, inversion, bassRelPc: lowestPc, score: +score.toFixed(3) };
    }
  }
  return best;
}

export function analyzeScore(score) {
  const keyInfo = detectKeyAndMode(score);
  const templates = getChordTemplates(keyInfo.mode);

  // --- 1. HARMONIC ANALYSIS (slice every beat) ---
  const stepQ = score.beatType === 8 ? 1.5 : 1.0; // dotted-quarter pulse in 6/8, quarter note in 3/4 & 4/4
  const chordSeq = [];
  const chordCounts = {};
  const transitions = {};
  const trigrams = {};
  const inversions = { root: 0, '1st': 0, '2nd': 0, '3rd': 0 };
  const cadences = {};

  let prevRoman = null;
  let prevPrevRoman = null;
  let runLenBeats = 0;
  const runLengths = [];

  for (let q = 0; q < score.totalQuarters; q += stepQ) {
    const active = activeNotesAt(score.tracks, q);
    const ch = classifyChordAtSlice(active, keyInfo.tonicPc, templates);
    if (!ch) {
      // Phrase break -> record cadence if we had >= 2 chords before silence
      if (prevPrevRoman && prevRoman) {
        const cad = `${prevPrevRoman} -> ${prevRoman}`;
        cadences[cad] = (cadences[cad] || 0) + 1;
      }
      if (runLenBeats > 0) { runLengths.push(runLenBeats); runLenBeats = 0; }
      prevRoman = null;
      prevPrevRoman = null;
      continue;
    }

    chordSeq.push({ q: +q.toFixed(2), ...ch });
    chordCounts[ch.roman] = (chordCounts[ch.roman] || 0) + 1;
    inversions[ch.inversion] = (inversions[ch.inversion] || 0) + 1;

    if (ch.roman === prevRoman) {
      runLenBeats++;
    } else {
      if (runLenBeats > 0) runLengths.push(runLenBeats);
      runLenBeats = 1;
      if (prevRoman) {
        if (!transitions[prevRoman]) transitions[prevRoman] = {};
        transitions[prevRoman][ch.roman] = (transitions[prevRoman][ch.roman] || 0) + 1;
        if (prevPrevRoman) {
          const tri = `${prevPrevRoman} -> ${prevRoman} -> ${ch.roman}`;
          trigrams[tri] = (trigrams[tri] || 0) + 1;
        }
      }
      prevPrevRoman = prevRoman;
      prevRoman = ch.roman;
    }
  }
  if (prevPrevRoman && prevRoman) {
    const cad = `${prevPrevRoman} -> ${prevRoman}`;
    cadences[cad] = (cadences[cad] || 0) + 1;
  }

  // --- 2. VOICE-LEADING & COUNTERPOINT ANALYSIS ---
  // Pick outer & inner voices cleanly (SATB if choral, else highest melody + inner + lowest bass)
  const pitchedTracks = score.tracks.filter(t => t.pitched && t.notes.length > 0);
  const trackAvgPitch = pitchedTracks.map(t => ({
    track: t,
    avg: t.notes.reduce((s, n) => s + n.midi, 0) / t.notes.length,
  })).sort((a, b) => b.avg - a.avg);

  // Track melodic intervals per voice role
  const intervalStats = {
    all: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    melody: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    bass: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    inner: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
  };

  for (let i = 0; i < trackAvgPitch.length; i++) {
    const tr = trackAvgPitch[i].track;
    const bucket = i === 0 || tr.role === 'soprano' || tr.role === 'tenor' || tr.role === 'violin1'
      ? intervalStats.melody
      : (i === trackAvgPitch.length - 1 || tr.role === 'bass_voice' || tr.role === 'contrabass' || tr.role === 'cello')
        ? intervalStats.bass
        : intervalStats.inner;

    const ns = tr.notes;
    for (let k = 1; k < ns.length; k++) {
      // Only consecutive melodic notes (ignore chord stacks at same onset or huge rests > 4 beats)
      if (Math.abs(ns[k].startQuarter - ns[k - 1].startQuarter) < 0.05) continue;
      if (ns[k].startQuarter - ns[k - 1].endQuarter > 4.0) continue;
      const diff = ns[k].midi - ns[k - 1].midi;
      const absD = Math.abs(diff);

      for (const b of [intervalStats.all, bucket]) {
        b.total++;
        if (absD === 0) b.repeat++;
        else if (absD <= 2) b.step++;
        else if (absD <= 4) b.smallLeap++;
        else {
          b.largeLeap++;
          if (k + 1 < ns.length && ns[k + 1].startQuarter - ns[k].endQuarter <= 2.0) {
            const nextDiff = ns[k + 1].midi - ns[k].midi;
            b.largeLeapsChecked++;
            if ((diff > 0 && nextDiff < 0 && Math.abs(nextDiff) <= 2) || (diff < 0 && nextDiff > 0 && Math.abs(nextDiff) <= 2)) {
              b.leapRecoveries++;
            }
          }
        }
      }
    }
  }

  // Outer-voice motion (Highest sounding pitch vs Lowest sounding pitch across consecutive beat slices)
  const motion = { contrary: 0, oblique: 0, similar: 0, parallel: 0, static: 0, parallel5ths: 0, parallel8ves: 0, totalPairs: 0 };
  const spacings = { outerSpan: [], adjacentGap: [] };
  let prevSlice = null;

  for (let q = 0; q < score.totalQuarters; q += stepQ) {
    const active = activeNotesAt(score.tracks, q);
    if (active.length < 2) { prevSlice = null; continue; }
    const pitches = [...new Set(active.map(n => n.midi))].sort((a, b) => a - b);
    if (pitches.length < 2) { prevSlice = null; continue; }
    const low = pitches[0];
    const high = pitches[pitches.length - 1];
    spacings.outerSpan.push(high - low);
    for (let i = 1; i < pitches.length; i++) spacings.adjacentGap.push(pitches[i] - pitches[i - 1]);

    if (prevSlice) {
      const dLow = low - prevSlice.low;
      const dHigh = high - prevSlice.high;
      motion.totalPairs++;
      if (dLow === 0 && dHigh === 0) motion.static++;
      else if (dLow === 0 || dHigh === 0) motion.oblique++;
      else if ((dLow > 0 && dHigh < 0) || (dLow < 0 && dHigh > 0)) motion.contrary++;
      else if (dLow === dHigh) motion.parallel++;
      else motion.similar++;

      // Check outer-voice parallel 5ths & 8ves (when both voices move!)
      if (dLow !== 0 && dHigh !== 0) {
        const prevInt = (prevSlice.high - prevSlice.low) % 12;
        const curInt = (high - low) % 12;
        if (prevInt === 7 && curInt === 7 && ((dLow > 0) === (dHigh > 0))) motion.parallel5ths++;
        if (prevInt === 0 && curInt === 0 && ((dLow > 0) === (dHigh > 0))) motion.parallel8ves++;
      }
    }
    prevSlice = { low, high };
  }

  // --- 3. ORCHESTRATION, TESSITURA, DOUBLING & LEAD INTERACTION ---
  const instrumentStats = {};
  const familyActivity = {};
  const doublingPairs = {};
  let maxSimultaneousVoices = 0;
  let leadActiveSlices = 0, leadRestSlices = 0;
  let accompDensityDuringLead = 0, accompDensityDuringRest = 0;

  for (const tr of score.tracks) {
    if (!tr.notes.length) continue;
    const midis = tr.notes.map(n => n.midi).sort((a, b) => a - b);
    const activeQ = tr.notes.reduce((s, n) => s + n.durationQuarters, 0);
    const roleKey = tr.role;
    if (!instrumentStats[roleKey]) {
      instrumentStats[roleKey] = {
        family: tr.family,
        appearances: 0,
        minMidi: 127,
        maxMidi: 0,
        medians: [],
        activeRatios: [],
      };
    }
    const st = instrumentStats[roleKey];
    st.appearances++;
    st.minMidi = Math.min(st.minMidi, midis[0]);
    st.maxMidi = Math.max(st.maxMidi, midis[midis.length - 1]);
    st.medians.push(midis[Math.floor(midis.length / 2)]);
    st.activeRatios.push(Math.min(1, activeQ / Math.max(1, score.totalQuarters)));
  }

  // Slice-by-slice orchestral texture & doubling check (every 2 beats for speed on 130-bar symphonies)
  const orchStep = Math.max(1, stepQ);
  const leadRoles = new Set(['tenor', 'soprano', 'vocal']);
  const hasDedicatedLead = score.tracks.some(t => leadRoles.has(t.role)) && score.tracks.length >= 6;

  for (let q = 0; q < score.totalQuarters; q += orchStep) {
    const active = activeNotesAt(score.tracks, q);
    if (active.length === 0) continue;

    const rolesNow = new Map(); // role -> Set of midi pitches
    const famNow = new Set();
    for (const n of active) {
      if (!rolesNow.has(n.role)) rolesNow.set(n.role, new Set());
      rolesNow.get(n.role).add(n.midi);
      famNow.add(n.family);
    }
    if (rolesNow.size > maxSimultaneousVoices) maxSimultaneousVoices = rolesNow.size;
    for (const f of famNow) familyActivity[f] = (familyActivity[f] || 0) + 1;

    if (hasDedicatedLead) {
      const leadSinging = [...rolesNow.keys()].some(r => leadRoles.has(r));
      const accompCount = [...rolesNow.keys()].filter(r => !leadRoles.has(r)).length;
      if (leadSinging) { leadActiveSlices++; accompDensityDuringLead += accompCount; }
      else { leadRestSlices++; accompDensityDuringRest += accompCount; }
    }

    // Doubling matrix (unison or octave doubling between distinct instrument roles)
    const roleList = [...rolesNow.keys()].sort();
    for (let i = 0; i < roleList.length; i++) {
      for (let j = i + 1; j < roleList.length; j++) {
        const rA = roleList[i], rB = roleList[j];
        const pA = rolesNow.get(rA), pB = rolesNow.get(rB);
        let unison = false, octave = false;
        for (const mA of pA) {
          for (const mB of pB) {
            const diff = Math.abs(mA - mB);
            if (diff === 0) unison = true;
            else if (diff === 12) octave = true;
          }
        }
        if (unison || octave) {
          const pairKey = `${rA} + ${rB}`;
          if (!doublingPairs[pairKey]) doublingPairs[pairKey] = { unison: 0, octave: 0, total: 0 };
          if (unison) doublingPairs[pairKey].unison++;
          if (octave) doublingPairs[pairKey].octave++;
          doublingPairs[pairKey].total++;
        }
      }
    }
  }

  const avgHarmonicRhythmBeats = runLengths.length
    ? +(runLengths.reduce((a, b) => a + b, 0) / runLengths.length * stepQ).toFixed(2)
    : 2.0;

  return {
    title: score.title,
    format: score.format,
    tempo: score.tempo,
    timeSignature: score.timeSignature,
    totalBars: score.totalBars,
    trackCount: score.tracks.length,
    key: keyInfo,
    harmony: {
      avgHarmonicRhythmBeats,
      chordCounts,
      transitions,
      trigrams,
      inversions,
      cadences,
    },
    voiceLeading: {
      intervalStats,
      outerMotion: motion,
      avgOuterSpanSemitones: spacings.outerSpan.length
        ? +(spacings.outerSpan.reduce((a, b) => a + b, 0) / spacings.outerSpan.length).toFixed(1)
        : 0,
      avgAdjacentGapSemitones: spacings.adjacentGap.length
        ? +(spacings.adjacentGap.reduce((a, b) => a + b, 0) / spacings.adjacentGap.length).toFixed(1)
        : 0,
    },
    orchestration: {
      maxSimultaneousRoles: maxSimultaneousVoices,
      familyActivity,
      instrumentStats,
      doublingPairs,
      leadInteraction: hasDedicatedLead ? {
        avgAccompRolesDuringLead: +(accompDensityDuringLead / Math.max(1, leadActiveSlices)).toFixed(2),
        avgAccompRolesDuringRest: +(accompDensityDuringRest / Math.max(1, leadRestSlices)).toFixed(2),
      } : null,
    },
  };
}

export function aggregateCorpusProfiles(analyses) {
  const chordCounts = {};
  const transitions = {};
  const trigrams = {};
  const cadences = {};
  const inversions = { root: 0, '1st': 0, '2nd': 0, '3rd': 0 };
  const harmonicRhythms = [];

  const intervals = {
    all: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    melody: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    bass: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
    inner: { repeat: 0, step: 0, smallLeap: 0, largeLeap: 0, total: 0, leapRecoveries: 0, largeLeapsChecked: 0 },
  };
  const motion = { contrary: 0, oblique: 0, similar: 0, parallel: 0, static: 0, parallel5ths: 0, parallel8ves: 0, totalPairs: 0 };
  const instruments = {};
  const doublings = {};

  for (const a of analyses) {
    harmonicRhythms.push(a.harmony.avgHarmonicRhythmBeats);
    for (const [k, v] of Object.entries(a.harmony.chordCounts)) chordCounts[k] = (chordCounts[k] || 0) + v;
    for (const [k, v] of Object.entries(a.harmony.trigrams)) trigrams[k] = (trigrams[k] || 0) + v;
    for (const [k, v] of Object.entries(a.harmony.cadences)) cadences[k] = (cadences[k] || 0) + v;
    for (const [k, v] of Object.entries(a.harmony.inversions)) inversions[k] = (inversions[k] || 0) + v;
    for (const [from, toMap] of Object.entries(a.harmony.transitions)) {
      if (!transitions[from]) transitions[from] = {};
      for (const [to, cnt] of Object.entries(toMap)) transitions[from][to] = (transitions[from][to] || 0) + cnt;
    }

    for (const role of ['all', 'melody', 'bass', 'inner']) {
      for (const f of Object.keys(intervals[role])) {
        intervals[role][f] += a.voiceLeading.intervalStats[role][f] || 0;
      }
    }
    for (const f of Object.keys(motion)) motion[f] += a.voiceLeading.outerMotion[f] || 0;

    for (const [role, st] of Object.entries(a.orchestration.instrumentStats)) {
      if (!instruments[role]) {
        instruments[role] = { family: st.family, scoresPresent: 0, minMidi: 127, maxMidi: 0, medians: [], activeRatios: [] };
      }
      instruments[role].scoresPresent++;
      instruments[role].minMidi = Math.min(instruments[role].minMidi, st.minMidi);
      instruments[role].maxMidi = Math.max(instruments[role].maxMidi, st.maxMidi);
      instruments[role].medians.push(...st.medians);
      instruments[role].activeRatios.push(...st.activeRatios);
    }

    for (const [pair, d] of Object.entries(a.orchestration.doublingPairs)) {
      if (!doublings[pair]) doublings[pair] = { unison: 0, octave: 0, total: 0 };
      doublings[pair].unison += d.unison;
      doublings[pair].octave += d.octave;
      doublings[pair].total += d.total;
    }
  }

  // Normalize Markov transition probabilities
  const transitionProbs = {};
  for (const [from, toMap] of Object.entries(transitions)) {
    const sum = Object.values(toMap).reduce((s, x) => s + x, 0) || 1;
    transitionProbs[from] = {};
    for (const [to, cnt] of Object.entries(toMap).sort((a, b) => b[1] - a[1])) {
      transitionProbs[from][to] = +(cnt / sum).toFixed(3);
    }
  }

  const pct = (n, d) => +(100 * (n / Math.max(1, d))).toFixed(1);
  const movingPairs = Math.max(1, motion.totalPairs - motion.static);

  const instrumentTessituras = {};
  for (const [role, st] of Object.entries(instruments)) {
    const med = Math.round(st.medians.reduce((s, x) => s + x, 0) / Math.max(1, st.medians.length));
    const avgActive = +(st.activeRatios.reduce((s, x) => s + x, 0) / Math.max(1, st.activeRatios.length)).toFixed(2);
    instrumentTessituras[role] = {
      family: st.family,
      scoresPresent: st.scoresPresent,
      minMidi: st.minMidi,
      maxMidi: st.maxMidi,
      medianMidi: med,
      rangeNames: `${midiToNoteName(st.minMidi)} – ${midiToNoteName(st.maxMidi)} (med ${midiToNoteName(med)})`,
      avgActivityRatio: avgActive,
    };
  }

  const topEntries = (obj, limit = 12) =>
    Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k, v]) => ({ label: k, count: v }));

  const totalChords = Object.values(chordCounts).reduce((s, x) => s + x, 0) || 1;
  const totalInv = Object.values(inversions).reduce((s, x) => s + x, 0) || 1;

  return {
    generatedAt: new Date().toISOString(),
    corpusCount: analyses.length,
    scoresAnalyzed: analyses.map(a => ({
      title: a.title,
      format: a.format,
      key: a.key.keyName,
      tempo: a.tempo,
      timeSignature: a.timeSignature,
      bars: a.totalBars,
      tracks: a.trackCount,
    })),
    harmonyProfile: {
      avgHarmonicRhythmBeats: +(harmonicRhythms.reduce((s, x) => s + x, 0) / Math.max(1, harmonicRhythms.length)).toFixed(2),
      topChords: topEntries(chordCounts, 15).map(x => ({ roman: x.label, count: x.count, pct: pct(x.count, totalChords) })),
      inversionMixPct: {
        root: pct(inversions.root, totalInv),
        firstInversion: pct(inversions['1st'], totalInv),
        secondInversion: pct(inversions['2nd'], totalInv),
      },
      topProgressions: topEntries(trigrams, 15),
      topCadences: topEntries(cadences, 10),
      transitionProbabilities: transitionProbs,
    },
    voiceLeadingProfile: {
      melodyMotionPct: {
        repeat: pct(intervals.melody.repeat, intervals.melody.total),
        stepwise: pct(intervals.melody.step, intervals.melody.total),
        smallLeap: pct(intervals.melody.smallLeap, intervals.melody.total),
        largeLeap: pct(intervals.melody.largeLeap, intervals.melody.total),
        leapStepwiseRecoveryPct: pct(intervals.melody.leapRecoveries, intervals.melody.largeLeapsChecked),
      },
      innerVoiceMotionPct: {
        repeat: pct(intervals.inner.repeat, intervals.inner.total),
        stepwise: pct(intervals.inner.step, intervals.inner.total),
        smallLeap: pct(intervals.inner.smallLeap, intervals.inner.total),
        largeLeap: pct(intervals.inner.largeLeap, intervals.inner.total),
      },
      bassMotionPct: {
        repeat: pct(intervals.bass.repeat, intervals.bass.total),
        stepwise: pct(intervals.bass.step, intervals.bass.total),
        smallLeap: pct(intervals.bass.smallLeap, intervals.bass.total),
        largeLeap: pct(intervals.bass.largeLeap, intervals.bass.total),
      },
      outerVoiceCounterpointPct: {
        contrary: pct(motion.contrary, movingPairs),
        oblique: pct(motion.oblique, movingPairs),
        similar: pct(motion.similar, movingPairs),
        parallel: pct(motion.parallel, movingPairs),
        parallel5thsRatePct: pct(motion.parallel5ths, movingPairs),
        parallel8vesRatePct: pct(motion.parallel8ves, movingPairs),
      },
    },
    orchestrationProfile: {
      instrumentTessituras,
      topDoublings: Object.entries(doublings)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 20)
        .map(([pair, d]) => ({ pair, ...d })),
      perScoreLeadInteraction: analyses
        .filter(a => a.orchestration.leadInteraction)
        .map(a => ({ title: a.title, ...a.orchestration.leadInteraction })),
    },
  };
}

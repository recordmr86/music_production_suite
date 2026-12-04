import fs from 'fs';

/**
 * Guitar Fretboard Optimizer, Audio-to-Score Matcher, Style Transfer Engine,
 * and Corrections Learner for Ample Guitar M v3.7.0.
 */

// Standard tuning: String 6 (low E2=40) -> String 1 (high E4=64)
export const STANDARD_TUNING = {
  6: 40,
  5: 45,
  4: 50,
  3: 55,
  2: 59,
  1: 64,
};

export const RYAN_DEFAULT_PROFILE = {
  name: 'Ryan Acoustic Fingerstyle Baseline (from Christmas Day)',
  velocityRange: { min: 36, median: 58, max: 80, fxMin: 18, fxMax: 30 },
  sustainLetRing: true,
  preferOpenStrings: true,
  legatoDensityPerBar: 0.9,
  fxDensityPerBar: 0.85,
  vibratoDensityPerBar: 0.35,
  vibratoRange: [28, 60],
  preferredFxMix: ['Scratch', 'Hit Top(Mute)', 'Silent Press', 'Hit Top(Open)', 'Slap'],
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Convert score quarter-note position to 1-indexed 16th-note Riffer step
 * (4 steps per quarter note).
 */
export function quarterToStep(quarter) {
  return Math.max(1, Math.round(quarter * 4) + 1);
}

/**
 * Assign optimal (string 1..6, fret 0..20) to every note in the score:
 * - Respects MusicXML <string>/<fret> hints when valid
 * - Prevents duplicate simultaneous MIDI pitches across strings
 * - Prevents same-string collisions at the same onset step
 * - Strongly prefers open strings & low folk/fingerstyle hand positions (frets 0–7)
 * - Keeps adjacent melodic steps (1–4 semitones) on the same string when ergonomic
 */
export function mapScoreToGuitarGrid(score, options = {}) {
  const capo = Number(options.capo || 0);
  const tuning = {};
  for (let s = 1; s <= 6; s++) tuning[s] = STANDARD_TUNING[s] + capo;

  // Group score notes by quantized 16th step, deduplicating exact simultaneous MIDI pitches
  const byStep = new Map();
  for (const n of score.notes) {
    // Clamp/transpose notes outside playable acoustic guitar range (E2..E6) into guitar range if needed
    let midi = n.midi;
    while (midi < tuning[6]) midi += 12;
    while (midi > tuning[1] + 20) midi -= 12;

    const begin = quarterToStep(n.startQuarter);
    const durSteps = Math.max(1, Math.round(n.durationQuarters * 4));
    const end = begin + durSteps - 1;

    if (!byStep.has(begin)) byStep.set(begin, new Map());
    const stepMap = byStep.get(begin);
    if (!stepMap.has(midi)) {
      stepMap.set(midi, { ...n, midi, begin, end });
    } else {
      // Keep longer duration & higher velocity on duplicate simultaneous pitch
      const prev = stepMap.get(midi);
      prev.end = Math.max(prev.end, end);
      prev.velocity = Math.max(prev.velocity, n.velocity);
    }
  }

  const sortedSteps = [...byStep.keys()].sort((a, b) => a - b);
  const placed = [];
  const lastNoteOnString = new Map(); // string -> last placed note
  let handPos = 2; // centered near open/first position

  for (const step of sortedSteps) {
    // Sort chord tones low-to-high and find globally optimal collision-free string assignment
    // (avoids greedy trap where C4 steals String 2 from a simultaneous D4 passing tone, forcing D4 to Fret 12!)
    const stepNotes = [...byStep.get(step).values()].sort((a, b) => a.midi - b.midi);
    const noteCandidates = stepNotes.map((n) => {
      const cands = [];
      for (let s = 6; s >= 1; s--) {
        const fret = n.midi - tuning[s];
        if (fret < 0 || fret > 20) continue;

        let cost = 0;
        // Hint bonus
        if (n.stringHint === s) cost -= 12;
        if (n.fretHint === fret) cost -= 6;
        // Open string preference (warm acoustic resonance)
        if (fret === 0) cost -= 4.5;
        // Low-position folk preference + steep penalty for unplayable high-neck jumps (> fret 7)
        cost += fret * 0.65 + (fret > 7 ? (fret - 7) * 1.6 : 0);
        // Hand position continuity
        if (fret > 0) cost += Math.abs(fret - handPos) * 0.55;
        // Slight preference for bass notes on bass strings & melody on treble strings
        if (n.midi <= 52 && s >= 5) cost -= 2.0;
        if (n.midi >= 60 && s <= 2) cost -= 2.0;

        // Legato bonus if previous note on same string ended right before this step and is 1-4 st away
        const prev = lastNoteOnString.get(s);
        if (prev && prev.end <= step && (step - prev.end) <= 2) {
          const interval = Math.abs(n.midi - prev.midi);
          if (interval >= 1 && interval <= 4) cost -= 2.8;
        }
        // Small penalty for truncating a very freshly plucked ringing note on the same string
        if (prev && prev.end >= step && (step - prev.begin) <= 2) cost += 2.5;

        cands.push({ string: s, fret, cost });
      }
      cands.sort((a, b) => a.cost - b.cost);
      return cands;
    });

    // Exact backtracking search over the 1..6 notes at this step (tiny search space, guarantees optimal open-position voicings)
    let bestAssign = null;
    let bestTotal = Infinity;
    const usedMask = new Array(7).fill(false);
    const curAssign = new Array(stepNotes.length).fill(null);
    const search = (idx, accCost) => {
      if (accCost >= bestTotal) return;
      if (idx === stepNotes.length) {
        bestTotal = accCost;
        bestAssign = curAssign.slice();
        return;
      }
      const cands = noteCandidates[idx];
      let tried = false;
      for (const c of cands) {
        if (usedMask[c.string]) continue;
        tried = true;
        usedMask[c.string] = true;
        curAssign[idx] = c;
        search(idx + 1, accCost + c.cost);
        usedMask[c.string] = false;
      }
      // Fallback: skip note only if all its strings are occupied
      if (!tried) {
        curAssign[idx] = null;
        search(idx + 1, accCost + 40);
      }
    };
    search(0, 0);

    for (let idx = 0; idx < stepNotes.length; idx++) {
      const n = stepNotes[idx];
      const chosen = bestAssign ? bestAssign[idx] : null;
      if (!chosen) continue;

      // Truncate any overlapping earlier note on the exact same string (strict collision-free rule)
      const prev = lastNoteOnString.get(chosen.string);
      if (prev && prev.end >= step) {
        prev.end = Math.max(prev.begin, step - 1);
      }

      if (chosen.fret > 0) {
        handPos = handPos * 0.7 + chosen.fret * 0.3;
      }

      const placedNote = {
        string: chosen.string,
        fret: chosen.fret,
        midi: n.midi,
        begin: step,
        end: n.end,
        velocity: clamp(Math.round(n.velocity || 60), 32, 114),
        offVelocity: 65,
        articulation: n.articulations?.harmonic ? 'NH' : 'Sus',
        legato: 'No Legato',
        expPos: 50,
        bendType: n.articulations?.bendSemitones ? 'Bend' : 'No Bend',
        bendSemitones: n.articulations?.bendSemitones || 0,
        vibratoPct: 0,
        durationPct: 100,
        scoreHints: n.articulations || {},
        decisions: [],
      };

      placed.push(placedNote);
      lastNoteOnString.set(chosen.string, placedNote);
    }
  }

  // Ryan's "let notes ring naturally across strings" pass (extend cross-string sustain up to bar boundary or next pluck on same string)
  const byString = new Map();
  for (let s = 1; s <= 6; s++) byString.set(s, []);
  for (const n of placed) byString.get(n.string).push(n);

  const stepsPerBar = Math.round(score.beatsPerBar * (4 / score.beatType) * 4);
  for (let s = 1; s <= 6; s++) {
    const arr = byString.get(s).sort((a, b) => a.begin - b.begin);
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      const next = arr[i + 1];
      if (cur.scoreHints?.staccato) continue;
      const barEnd = Math.ceil(cur.begin / stepsPerBar) * stepsPerBar;
      const maxRing = next ? next.begin - 1 : Math.min(barEnd, cur.begin + 7);
      // Extend bass/harmony notes smoothly without colliding with next note on same string
      const desiredEnd = cur.string >= 4 ? Math.min(barEnd, cur.begin + 7) : Math.min(barEnd, cur.begin + 3);
      if (desiredEnd > cur.end && maxRing >= cur.end) {
        cur.end = Math.min(desiredEnd, maxRing);
      }
      // Strict non-overlap safety guarantee
      if (next && cur.end >= next.begin) {
        cur.end = Math.max(cur.begin, next.begin - 1);
      }
    }
  }

  return { notes: placed, stepsPerBar, tuning };
}

/**
 * Apply Acoustic Guitar Audio Analysis (Mode A: matched WAV) and/or Style Profile (Mode B)
 * onto the mapped guitar grid to decide slaps, body hits, scratches, silent presses,
 * bends, legato slides, hammer-ons/pull-offs, palm mutes, vibrato, and velocities!
 */
export function applyAudioAndStyleDecisions(grid, score, options = {}) {
  const { audioAnalysis = null, styleProfile = null, audioOffsetSec = 0 } = options;
  const bpm = score.tempo || audioAnalysis?.styleProfile?.estimatedBpm || 80;
  const secPerStep = 60 / bpm / 4; // 16th note duration in seconds
  const stepsPerBar = grid.stepsPerBar || 16;
  const maxStep = grid.notes.reduce((m, n) => Math.max(m, n.end), 16);

  const fxEvents = [];
  const decisionLog = [];

  // Index notes by string and by begin step
  const byString = new Map();
  for (let s = 1; s <= 6; s++) byString.set(s, []);
  for (const n of grid.notes) byString.get(n.string).push(n);
  for (let s = 1; s <= 6; s++) byString.get(s).sort((a, b) => a.begin - b.begin);

  const timeToStep = (sec) => Math.round((sec - audioOffsetSec) / secPerStep) + 1;

  // --- 1. Explicit MusicXML Score Articulations first (always honored!) ---
  for (let s = 1; s <= 6; s++) {
    const arr = byString.get(s);
    for (let i = 0; i < arr.length - 1; i++) {
      const cur = arr[i];
      const next = arr[i + 1];
      if (cur.fret === next.fret) continue;
      if ((cur.scoreHints.hammerOn || cur.scoreHints.pullOff) && next.begin - cur.begin <= 4) {
        cur.end = next.begin - 1;
        cur.legato = 'Hammer-On/Pull-Off';
        cur.decisions.push('score:HP');
      } else if (cur.scoreHints.slide && next.begin - cur.begin <= 4) {
        cur.end = next.begin - 1;
        cur.legato = 'Legato Slide';
        cur.decisions.push('score:LS');
      }
    }
  }

  // --- 2. Mode A: Matched Acoustic Guitar Audio Analysis ---
  if (audioAnalysis && audioAnalysis.events) {
    const ev = audioAnalysis.events;

    // 2a. Transfer dynamic velocity contour from audio onsets while preserving per-string polyphonic balance!
    const audioVelByStepPitch = new Map();
    const audioVelByStep = new Map();
    for (const an of ev.notes) {
      const st = timeToStep(an.time);
      if (st < 1 || st > maxStep) continue;
      audioVelByStepPitch.set(`${st}:${an.midi}`, an.velocity);
      const existing = audioVelByStep.get(st);
      if (!existing || an.velocity > existing) audioVelByStep.set(st, an.velocity);
    }
    for (const n of grid.notes) {
      const exactPitchVel = audioVelByStepPitch.get(`${n.begin}:${n.midi}`)
        ?? audioVelByStepPitch.get(`${n.begin - 1}:${n.midi}`)
        ?? audioVelByStepPitch.get(`${n.begin + 1}:${n.midi}`);
      if (exactPitchVel !== undefined) {
        n.velocity = clamp(Math.round(exactPitchVel), 28, 114);
        n.decisions.push(`audio:vel(${n.velocity})`);
      } else {
        const matchedVel = audioVelByStep.get(n.begin) ?? audioVelByStep.get(n.begin - 1) ?? audioVelByStep.get(n.begin + 1);
        if (matchedVel !== undefined) {
          const voiceBias = n.string === 1 ? 3 : n.string === 6 ? 2 : n.string === 3 ? -6 : -3;
          n.velocity = clamp(Math.round(matchedVel + voiceBias), 28, 114);
          n.decisions.push(`audio:vel(${n.velocity})`);
        }
      }
    }

    // 2a-ii. Transfer Slide-Ins (MIDI 27 D#0) & Natural Harmonics (MIDI 25 C#0) from audio
    for (const si of (ev.slideIns || [])) {
      const st = timeToStep(si.time);
      const cand = grid.notes.find(n => Math.abs(n.begin - st) <= 1 && Math.abs(n.midi - si.targetMidi) <= 1 && n.fret >= 2);
      if (cand) {
        cand.articulation = 'SI';
        cand.decisions.push('audio:SI');
        decisionLog.push({ step: cand.begin, type: 'Slide In', detail: `Str ${cand.string} Fret ${cand.fret} (+${si.glideCents}¢) @ ${si.time}s` });
      }
    }
    for (const nh of (ev.naturalHarmonics || [])) {
      const st = timeToStep(nh.time);
      const cand = grid.notes.find(n => Math.abs(n.begin - st) <= 1 && Math.abs(n.midi - nh.midi) <= 1);
      if (cand) {
        cand.articulation = 'NH';
        cand.decisions.push('audio:NH');
        decisionLog.push({ step: cand.begin, type: 'Natural Harmonic', detail: `Str ${cand.string} Fret ${cand.fret} @ ${nh.time}s` });
      }
    }

    // 2a-iii. On every Slap step, choke/damp any notes ringing across that slap step so the percussive slap cuts cleanly!
    for (const slp of (ev.slaps || [])) {
      const slpStep = timeToStep(slp.time);
      for (const n of grid.notes) {
        if (n.begin < slpStep && n.end >= slpStep) {
          n.end = Math.max(n.begin, slpStep - 1);
        }
      }
    }

    // 2b. Transfer Bends from audio to nearest matching note on Strings 1–3 (attack or sustained body)
    for (const b of ev.bends) {
      const st = timeToStep(b.time);
      if (st < 1 || st > maxStep) continue;
      const cand = grid.notes
        .filter(n => st >= n.begin - 1 && st <= n.end && n.string <= 3 && n.fret >= 1 && (n.end - n.begin) >= 1)
        .sort((a, bNote) => Math.abs(a.midi - b.baseMidi) - Math.abs(bNote.midi - b.baseMidi))[0];
      if (cand) {
        cand.bendType = b.ampleBendType;
        cand.bendSemitones = b.bendSemitones;
        cand.decisions.push(`audio:bend(${b.ampleBendType},${b.bendSemitones}st)`);
        decisionLog.push({ step: cand.begin, type: 'Bend', detail: `Str ${cand.string} Fret ${cand.fret}: ${b.ampleBendType} (+${b.bendSemitones}st) from audio @ ${b.time}s` });
      }
    }

    // 2c. Transfer Palm Mutes from audio
    for (const pm of ev.palmMutes) {
      const st = timeToStep(pm.time);
      if (st < 1 || st > maxStep) continue;
      const cands = grid.notes.filter(n => Math.abs(n.begin - st) <= 1 && n.string >= 4);
      for (const c of cands) {
        c.articulation = 'PM';
        c.decisions.push('audio:PM');
      }
      if (cands.length) {
        decisionLog.push({ step: st, type: 'Palm Mute', detail: `Applied PM to ${cands.length} bass note(s) from audio @ ${pm.time}s` });
      }
    }

    // 2d. Transfer Legato Slides & Hammer-On/Pull-Offs from audio onto valid adjacent same-string pairs
    const applyAudioLegato = (list, legatoValue, maxSemi) => {
      for (const item of list) {
        const st = timeToStep(item.time);
        if (st < 1 || st > maxStep) continue;
        for (let s = 1; s <= 6; s++) {
          const arr = byString.get(s);
          for (let i = 0; i < arr.length - 1; i++) {
            const cur = arr[i];
            const next = arr[i + 1];
            const interval = Math.abs(next.fret - cur.fret);
            if (
              cur.legato === 'No Legato' &&
              interval >= 1 && interval <= maxSemi &&
              (Math.abs(cur.begin - st) <= 1 || Math.abs(next.begin - st) <= 1) &&
              (next.begin - cur.begin) <= 4
            ) {
              cur.end = next.begin - 1;
              cur.legato = legatoValue;
              cur.decisions.push(`audio:${legatoValue}`);
              decisionLog.push({ step: cur.begin, type: legatoValue, detail: `Str ${s} Fret ${cur.fret}->${next.fret} from audio @ ${item.time}s` });
              break;
            }
          }
        }
      }
    };
    applyAudioLegato(ev.slides, 'Legato Slide', 5);
    applyAudioLegato(ev.hammerPulls, 'Hammer-On/Pull-Off', 3);

    // 2e. Transfer Vibrato onto sustained melody notes (matches anywhere inside the ringing note)
    for (const v of ev.vibratos) {
      const st = timeToStep(v.time);
      if (st < 1 || st > maxStep) continue;
      const cand = grid.notes
        .filter(n => st >= n.begin - 1 && st <= n.end && n.string <= 2 && (n.end - n.begin) >= 2 && n.legato === 'No Legato')
        .sort((a, b) => Math.abs(a.midi - v.midi) - Math.abs(b.midi - v.midi))[0];
      if (cand && cand.vibratoPct === 0) {
        cand.vibratoPct = clamp(v.ampleVibratoPct, 24, 65);
        cand.decisions.push(`audio:vibrato(${cand.vibratoPct}%)`);
        decisionLog.push({ step: cand.begin, type: 'Vibrato', detail: `Str ${cand.string} Fret ${cand.fret}: ${cand.vibratoPct}% (${v.rateHz}Hz, ${v.depthCents}¢) @ ${v.time}s` });
      }
    }

    // 2f. Transfer Acoustic Guitar Noises & Percussive Hits (FX="1"): Slaps, Body Hits, Scratches, Silent Presses
    const usedFxSteps = new Set();
    const pushFx = (list, label) => {
      for (const item of list) {
        const st = timeToStep(item.time);
        if (st < 1 || st > maxStep || usedFxSteps.has(st)) continue;
        // Enforce natural spacing (at least 4 steps between FX hits so it never sounds cluttered)
        if ([...usedFxSteps].some(prev => Math.abs(prev - st) < 4)) continue;
        usedFxSteps.add(st);
        fxEvents.push({
          begin: st,
          end: st,
          articulation: item.ampleFx,
          midiNote: item.midiNote,
          velocity: clamp(item.velocity, 18, 42),
          source: `audio:${label}@${item.time}s`,
        });
        decisionLog.push({ step: st, type: item.ampleFx, detail: `vel=${item.velocity}, conf=${item.confidence} from audio @ ${item.time}s` });
      }
    };
    pushFx(ev.slaps, 'slap');
    pushFx(ev.bodyHits, 'bodyHit');
    pushFx(ev.scratches, 'scratch');
    pushFx(ev.silentPresses, 'silentPress');
  }

  // --- 3. Mode B: Style-Profile Humanization & Decision Engine (when no matched audio, or to fill natural gaps) ---
  const profile = styleProfile || RYAN_DEFAULT_PROFILE;
  const velMin = profile.velocityRange?.min ?? 36;
  const velMed = profile.velocityRange?.median ?? 58;
  const velMax = profile.velocityRange?.max ?? 80;

  // Deterministic pseudo-random helper so output is musical, varied across bars, yet reproducible
  const hash = (x) => {
    const s = Math.sin(x * 12.9898 + 78.233) * 43758.5453;
    return s - Math.floor(s);
  };

  if (!audioAnalysis) {
    // Organic velocity shaping (beat hierarchy + string role + phrase variation)
    for (const n of grid.notes) {
      const stepInBar = ((n.begin - 1) % stepsPerBar) + 1;
      const isDownbeat = stepInBar === 1;
      const isHalfBar = stepInBar === Math.floor(stepsPerBar / 2) + 1;
      const isStrongBeat = (stepInBar - 1) % 4 === 0;

      let v = velMed;
      if (isDownbeat) v += 7;
      else if (isHalfBar) v += 4;
      else if (isStrongBeat) v += 1;
      else v -= 6;

      // Bass grounded, inner strings warm/soft, top melody expressive
      if (n.string >= 5) v += 3;
      else if (n.string === 3 || n.string === 4) v -= 8;
      else if (n.string === 1) v += 4;

      if (n.scoreHints?.accent) v += 8;
      // Subtle organic jitter ±4
      v += Math.round((hash(n.begin * 7 + n.string * 13) - 0.5) * 8);
      n.velocity = clamp(v, velMin, velMax);
    }

    // Intelligently choose Hammer-On/Pull-Off & Legato Slide on musically natural adjacent same-string moves
    for (let s = 1; s <= 6; s++) {
      const arr = byString.get(s);
      for (let i = 0; i < arr.length - 1; i++) {
        const cur = arr[i];
        const next = arr[i + 1];
        if (cur.legato !== 'No Legato') continue;
        const fretDiff = Math.abs(next.fret - cur.fret);
        const stepGap = next.begin - cur.begin;
        if (fretDiff < 1 || fretDiff > 3 || stepGap > 3) continue;
        // Favor melodic treble strings (1–3) on off-beats / ornaments
        const r = hash(cur.begin * 19 + s * 31);
        if (s <= 3 && fretDiff <= 2 && r < 0.38) {
          cur.end = next.begin - 1;
          cur.legato = 'Hammer-On/Pull-Off';
          cur.decisions.push('style:HP');
          decisionLog.push({ step: cur.begin, type: 'Hammer-On/Pull-Off', detail: `Str ${s} Fret ${cur.fret}->${next.fret} (style profile)` });
        } else if (cur.fret > 0 && next.fret > 0 && fretDiff >= 2 && fretDiff <= 3 && r >= 0.38 && r < 0.55) {
          cur.end = next.begin - 1;
          cur.legato = 'Legato Slide';
          cur.decisions.push('style:LS');
          decisionLog.push({ step: cur.begin, type: 'Legato Slide', detail: `Str ${s} Fret ${cur.fret}->${next.fret} (style profile)` });
        }
      }
    }

    // Subtle Vibrato on long sustained treble notes (>= 4 steps)
    for (let s = 1; s <= 2; s++) {
      for (const n of byString.get(s)) {
        if ((n.end - n.begin) >= 3 && n.legato === 'No Legato' && n.vibratoPct === 0) {
          const r = hash(n.begin * 29 + s * 11);
          if (r < 0.32) {
            const lo = profile.vibratoRange?.[0] ?? 28;
            const hi = profile.vibratoRange?.[1] ?? 58;
            n.vibratoPct = Math.round(lo + hash(n.begin * 3) * (hi - lo));
            n.decisions.push(`style:vibrato(${n.vibratoPct}%)`);
          }
        }
      }
    }

    // Subtle Acoustic FX placement (Scratch at bar-end chord shifts, Hit Top on rhythmic lifts, Silent Press at rests)
    const totalBars = Math.ceil(maxStep / stepsPerBar);
    const fxMix = profile.preferredFxMix || ['Scratch', 'Hit Top(Mute)', 'Silent Press', 'Hit Top(Open)'];
    const fxMidiMap = { 'Scratch': 89, 'Slap': 90, 'Silent Press': 91, 'Hit Top(Open)': 101, 'Hit Top(Mute)': 102 };
    const fxMin = profile.velocityRange?.fxMin ?? 18;
    const fxMax = profile.velocityRange?.fxMax ?? 30;

    for (let bar = 1; bar <= totalBars; bar++) {
      const r = hash(bar * 43);
      if (r > Math.min(0.85, profile.fxDensityPerBar ?? 0.75)) continue;
      const fxType = fxMix[bar % fxMix.length];
      // Place Scratch/Silent Press at end of bar (step 16), Hit Top/Slap on beat 2 or 4
      const subStep = (fxType === 'Scratch' || fxType === 'Silent Press') ? stepsPerBar : (bar % 2 === 0 ? 5 : 13);
      const st = (bar - 1) * stepsPerBar + Math.min(stepsPerBar, subStep);
      if (st <= maxStep) {
        const vel = Math.round(fxMin + hash(bar * 17) * (fxMax - fxMin));
        fxEvents.push({
          begin: st,
          end: st,
          articulation: fxType,
          midiNote: fxMidiMap[fxType] || 89,
          velocity: vel,
          source: 'style:profile',
        });
        decisionLog.push({ step: st, type: fxType, detail: `vel=${vel} (bar ${bar} style placement)` });
      }
    }
  }

  fxEvents.sort((a, b) => a.begin - b.begin);
  return { notes: grid.notes, fxEvents, decisionLog, stepsPerBar, tuning: grid.tuning };
}

/**
 * Parameter #3: Corrections Learner!
 * Compares a "before" file (MIDI or .griff) vs Ryan's "after" correction (.mid or .griff)
 * and extracts a concrete JSON Style Profile capturing his taste deltas!
 */
export function parseGriff(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const riffM = xml.match(/<Riff\b([^>]*)>/);
  const attr = (str, name, def = '') => {
    const m = str.match(new RegExp(`${name}="([^"]*)"`));
    return m ? m[1] : def;
  };
  const header = riffM ? riffM[1] : '';
  const tempo = Number(attr(header, 'Tempo', '80'));
  const measures = Number(attr(header, 'Measures', '8'));
  const notes = [];
  const fxEvents = [];

  for (const sMatch of xml.matchAll(/<String\s+ID="(\d+)"\s+note="(\d+)">([\s\S]*?)<\/String>/g)) {
    const strId = Number(sMatch[1]);
    const openMidi = Number(sMatch[2]);
    for (const nMatch of sMatch[3].matchAll(/<Note\b([^>]*)\/>/g)) {
      const a = nMatch[1];
      const fret = Number(attr(a, 'Fret', '0'));
      notes.push({
        string: strId,
        fret,
        midi: openMidi + fret,
        begin: Number(attr(a, 'Begin', '1')),
        end: Number(attr(a, 'End', '1')),
        velocity: Number(attr(a, 'Velocity', '60')),
        articulation: attr(a, 'Articulation', 'Sus'),
        legato: attr(a, 'Legato', 'No Legato'),
        bendType: attr(a, 'Bend-Type', 'No Bend'),
        vibratoPct: Number(attr(a, 'Vibrato-Percentage', '0')),
      });
    }
  }
  for (const fMatch of xml.matchAll(/<Note\s+FX="1"([^>]*)\/>/g)) {
    const a = fMatch[1];
    fxEvents.push({
      begin: Number(attr(a, 'Begin', '1')),
      velocity: Number(attr(a, 'Velocity', '24')),
      articulation: attr(a, 'Articulation', 'Scratch'),
    });
  }
  return { tempo, measures, notes, fxEvents };
}

export function learnFromCorrection(beforeData, afterData, label = 'Ryan Correction Profile') {
  const summarize = (d) => {
    const vels = d.notes.map(n => n.velocity).sort((a, b) => a - b);
    const durs = d.notes.map(n => (n.end !== undefined ? (n.end - n.begin + 1) : Math.round((n.durationQuarters || 0.25) * 4)));
    const avgDur = durs.reduce((s, x) => s + x, 0) / Math.max(1, durs.length);
    const fx = d.fxEvents || d.fxNotes || [];
    const fxVels = fx.map(f => f.velocity).sort((a, b) => a - b);
    const legCount = d.notes.filter(n => n.legato && n.legato !== 'No Legato').length +
      (d.keyswitches ? d.keyswitches.filter(k => k.midi === 28 || k.midi === 29).length : 0);
    const vibNotes = d.notes.filter(n => (n.vibratoPct || 0) > 0);
    const totalBars = d.measures || d.totalBars || 8;
    const fxTypes = {};
    for (const f of fx) {
      const k = f.articulation || ({ 89: 'Scratch', 90: 'Slap', 91: 'Silent Press', 101: 'Hit Top(Open)', 102: 'Hit Top(Mute)' }[f.midi] || `MIDI_${f.midi}`);
      fxTypes[k] = (fxTypes[k] || 0) + 1;
    }
    return {
      noteCount: d.notes.length,
      totalBars,
      velMin: vels[0] || 40,
      velP25: vels[Math.floor(vels.length * 0.25)] || 50,
      velMedian: vels[Math.floor(vels.length * 0.5)] || 60,
      velP75: vels[Math.floor(vels.length * 0.75)] || 70,
      velMax: vels[vels.length - 1] || 80,
      avgDurSteps: +avgDur.toFixed(2),
      legatoCount: legCount,
      vibratoCount: vibNotes.length,
      vibratoRange: vibNotes.length
        ? [Math.min(...vibNotes.map(v => v.vibratoPct)), Math.max(...vibNotes.map(v => v.vibratoPct))]
        : [28, 60],
      fxCount: fx.length,
      fxMin: fxVels[0] || 18,
      fxMax: fxVels[fxVels.length - 1] || 30,
      fxTypes,
    };
  };

  const b = summarize(beforeData);
  const a = summarize(afterData);
  const activeBars = Math.max(1, Math.ceil(
    (afterData.notes.reduce((m, n) => Math.max(m, n.end || quarterToStep(n.startQuarter || 0)), 16)) / 16
  ));

  return {
    name: label,
    learnedAt: new Date().toISOString(),
    deltas: {
      velocityMedianShift: a.velMedian - b.velMedian,
      velocitySpreadChange: (a.velMax - a.velMin) - (b.velMax - b.velMin),
      avgSustainRatio: +(a.avgDurSteps / Math.max(0.5, b.avgDurSteps)).toFixed(2),
      legatoAdded: a.legatoCount - b.legatoCount,
      fxAdded: a.fxCount - b.fxCount,
      vibratoAdded: a.vibratoCount - b.vibratoCount,
    },
    beforeStats: b,
    afterStats: a,
    // Actionable Style Profile directly consumable by `translate --profile`
    velocityRange: {
      min: a.velMin,
      median: a.velMedian,
      max: a.velMax,
      fxMin: a.fxMin,
      fxMax: a.fxMax,
    },
    sustainLetRing: a.avgDurSteps >= b.avgDurSteps,
    preferOpenStrings: true,
    legatoDensityPerBar: +(a.legatoCount / activeBars).toFixed(2),
    fxDensityPerBar: +(a.fxCount / activeBars).toFixed(2),
    vibratoDensityPerBar: +(a.vibratoCount / activeBars).toFixed(2),
    vibratoRange: a.vibratoRange,
    preferredFxMix: Object.keys(a.fxTypes).length ? Object.keys(a.fxTypes) : RYAN_DEFAULT_PROFILE.preferredFxMix,
  };
}

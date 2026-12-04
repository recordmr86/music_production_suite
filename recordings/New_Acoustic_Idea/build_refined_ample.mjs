import path from 'path';
import {
  validateArrangement,
  writeGriffFile,
  writeAgmStateFile,
  writeAmpleMidiFile,
} from '../../tools/ample-guitar-suite/lib/ample-exporter.mjs';
import { buildRenderRpp } from '../../tools/daw-recorder/lib/reaper-render.mjs';

const WORKSPACE = String.raw`C:\Users\Worship\Documents\music_production_suite`;
const OUT_DIR = path.join(WORKSPACE, 'recordings', 'New_Acoustic_Idea', 'ample_out');
const TEMPLATE_AGM = path.join(WORKSPACE, 'prior projects', 'Acoustic Guitar Analysis', 'Christmas Day Ample Sound Example', 'Christmas Day.agmstate');
const TEMPLATE_RPP = path.join(WORKSPACE, 'tools', 'daw-recorder', 'templates', 'ample_guitar_template.rpp');

const TUNING = { 6: 40, 5: 45, 4: 50, 3: 55, 2: 59, 1: 64 };
const n = (string, fret, begin, end, velocity, extra = {}) => ({
  string,
  fret,
  midi: TUNING[string] + fret,
  begin,
  end,
  velocity,
  offVelocity: 65,
  articulation: extra.articulation || 'Sus',
  legato: extra.legato || 'No Legato',
  expPos: 50,
  bendType: extra.bendType || 'No Bend',
  bendSemitones: extra.bendSemitones || 0,
  vibratoPct: extra.vibratoPct || 0,
  durationPct: 100,
});

// Hand-transcribed & humanized from Ryan's Acoustic_Guitar__Main__Bar1.wav (80 BPM, 4/4, Key C)
// Groove: Percussive fingerstyle C -> Fmaj7 -> C -> Fmaj7 -> C with Beat 2/4 thumb slaps & Str-3 G3<->A3 hammer/pull-offs
const notes = [
  // ================= BAR 1: C (Steps 1–16) =================
  // Beat 1: C chord bass + warm arpeggio
  n(5, 3, 1, 4, 66),   // C3 bass
  n(4, 2, 1, 2, 50),   // E3
  n(3, 0, 1, 4, 48),   // G3
  n(2, 1, 1, 3, 52),   // C4
  n(4, 2, 3, 4, 54),   // E3 syncopated push
  n(2, 1, 4, 4, 56),   // C4 anticipation
  n(1, 0, 4, 4, 52),   // E4 shimmer
  // Beat 2 (Step 5): Percussive Slap / Mute (strings damped!)
  // Beat 2.5 (Step 7): Bounce back into C
  n(5, 3, 7, 8, 56),   // C3
  n(4, 2, 7, 8, 54),   // E3
  n(3, 0, 7, 8, 60),   // G3
  n(2, 1, 7, 8, 55),   // C4
  n(1, 0, 7, 8, 50),   // E4
  // Beat 3 (Step 9): Grounded C
  n(5, 3, 9, 12, 62),  // C3
  n(4, 2, 9, 12, 55),  // E3
  n(3, 0, 9, 12, 54),  // G3
  n(2, 1, 9, 12, 52),  // C4
  n(1, 0, 9, 12, 54),  // E4
  // Beat 4 (Steps 13–16): Signature Str-3 A3 ->[PO] G3 turnaround!
  n(3, 2, 13, 14, 68, { legato: 'Hammer-On/Pull-Off' }), // A3 -> PO
  n(3, 0, 15, 16, 56),                                   // G3 open

  // ================= BAR 2: Fmaj7 / Fadd9 (Steps 17–32) =================
  // Beat 1 (Steps 17–20)
  n(6, 1, 17, 20, 64), // F2 thumb bass
  n(4, 3, 17, 20, 58), // F3
  n(3, 0, 19, 20, 56), // G3 (lush Fadd9 suspension)
  n(2, 1, 17, 20, 50), // C4
  // Beat 2 (Step 21): Percussive Slap / Mute
  // Beat 2.5 (Steps 23–28): Bounce into Fadd9 -> Fmaj7
  n(6, 1, 23, 28, 58), // F2
  n(4, 3, 23, 24, 64), // F3
  n(3, 0, 23, 26, 62), // G3
  n(4, 3, 25, 28, 56), // F3 re-articulate
  n(2, 1, 25, 28, 54), // C4
  n(3, 0, 27, 28, 58, { legato: 'Hammer-On/Pull-Off' }), // G3 -> HO into Beat 4 A3
  // Beat 4 (Steps 29–32): A3 ->[PO] G3 turnaround!
  n(3, 2, 29, 30, 72, { legato: 'Hammer-On/Pull-Off' }), // A3 -> PO
  n(3, 0, 31, 32, 60),                                   // G3 open

  // ================= BAR 3: C (Steps 33–48) =================
  // Beat 1 (Steps 33–36)
  n(5, 3, 33, 36, 68), // C3 bass
  n(4, 2, 33, 36, 54), // E3
  n(3, 0, 33, 34, 60), // G3
  n(2, 1, 33, 36, 54), // C4
  n(1, 0, 34, 36, 52), // E4
  n(3, 0, 35, 36, 56), // G3 bounce
  // Beat 2 (Step 37): Percussive Slap / Mute
  // Beat 2.5 (Steps 39–44): Syncopated C shimmer
  n(5, 3, 39, 44, 60), // C3
  n(4, 2, 39, 44, 52), // E3
  n(3, 0, 39, 41, 60), // G3
  n(3, 0, 42, 44, 64), // G3 syncopated accent
  n(2, 1, 42, 44, 56), // C4
  n(1, 0, 44, 44, 58), // E4 pop
  // Beat 4 (Step 45): Percussive Hit Top(Mute) chuck
  // Beat 4.75 (Step 48): Syncopated pickup into Bar 4!
  n(5, 3, 48, 48, 56), // C3 pickup
  n(3, 0, 48, 48, 58), // G3 pickup

  // ================= BAR 4: Fmaj7 (Steps 49–64) =================
  // Beat 1 (Steps 49–52)
  n(6, 1, 49, 52, 66), // F2 bass
  n(3, 0, 49, 52, 62), // G3
  n(4, 3, 50, 52, 66), // F3 rolling in on the "e" of 1
  n(2, 1, 50, 52, 54), // C4
  // Beat 2 (Step 53): Percussive Slap / Hit Top(Open)
  // Beat 2.5 (Steps 55–64): Expressive Fmaj7 bloom & turnaround
  n(6, 1, 55, 60, 62), // F2
  n(4, 3, 55, 57, 62), // F3
  n(3, 2, 55, 57, 64), // A3 (Fmaj7 3rd)
  n(2, 1, 55, 60, 58), // C4
  n(1, 0, 55, 60, 56), // E4 (maj7 shimmer)
  n(3, 2, 58, 58, 68, { legato: 'Hammer-On/Pull-Off' }), // A3 -> PO
  n(3, 0, 59, 60, 66),                                   // G3
  n(4, 3, 59, 60, 62),                                   // F3
  n(6, 1, 61, 64, 66), // F2 strong beat 4
  n(4, 3, 61, 64, 70), // F3
  n(3, 0, 61, 61, 68, { legato: 'Hammer-On/Pull-Off' }), // G3 -> HO
  n(3, 2, 62, 64, 62),                                   // A3 leading into C

  // ================= BAR 5: Ending C Cadence (Steps 65–80) =================
  n(5, 3, 65, 68, 68), // C3
  n(4, 2, 65, 66, 56), // E3
  n(3, 0, 65, 68, 60), // G3
  n(2, 1, 65, 68, 56), // C4
  n(4, 2, 67, 68, 54), // E3 roll
  // Beat 2 (Step 69): Final crisp Slap!
  // Beat 2.5 (Steps 71–80): Final ringing open C chord with gentle vibrato!
  n(5, 3, 71, 80, 66), // C3
  n(4, 2, 71, 80, 58), // E3
  n(3, 0, 71, 80, 68, { vibratoPct: 28 }), // G3
  n(2, 1, 71, 80, 62, { vibratoPct: 32 }), // C4
  n(1, 0, 71, 80, 60, { vibratoPct: 30 }), // E4
];

// Percussive Slaps, Body Hits & subtle Fret Scratches matching Ryan's real groove!
const fxEvents = [
  { begin: 5, end: 5, articulation: 'Slap', midiNote: 90, velocity: 30 },
  { begin: 16, end: 16, articulation: 'Scratch', midiNote: 89, velocity: 22 },
  { begin: 21, end: 21, articulation: 'Hit Top(Mute)', midiNote: 102, velocity: 28 },
  { begin: 32, end: 32, articulation: 'Scratch', midiNote: 89, velocity: 20 },
  { begin: 37, end: 37, articulation: 'Slap', midiNote: 90, velocity: 30 },
  { begin: 45, end: 45, articulation: 'Hit Top(Mute)', midiNote: 102, velocity: 28 },
  { begin: 53, end: 53, articulation: 'Hit Top(Open)', midiNote: 101, velocity: 28 },
  { begin: 69, end: 69, articulation: 'Slap', midiNote: 90, velocity: 34 },
];

const arrangement = { notes, fxEvents, stepsPerBar: 16, tuning: TUNING };
const val = validateArrangement(arrangement);
if (!val.ok) {
  console.error('Validation failed:', val.errors);
  process.exit(1);
}
console.log('Validation PASSED:', val);

const name = 'Main_Guitar_Refined_v1';
const meta = { name, tempo: 80, key: 'C', timeSignature: '4/4', author: 'Ryan Record' };

const griffPath = path.join(OUT_DIR, `${name}.griff`);
const agmPath = path.join(OUT_DIR, `${name}.agmstate`);
const midiPath = path.join(OUT_DIR, `${name}.mid`);
const renderRppPath = path.join(OUT_DIR, `${name}_render.rpp`);
const renderedWavPath = path.join(OUT_DIR, `${name}_Rendered.wav`);

writeGriffFile(griffPath, arrangement, meta);
writeAgmStateFile(agmPath, TEMPLATE_AGM, arrangement, meta);
writeAmpleMidiFile(midiPath, arrangement, meta);
buildRenderRpp({
  templateRppPath: TEMPLATE_RPP,
  midiPath,
  outWavPath: renderedWavPath,
  outRppPath: renderRppPath,
  bpm: 80,
  timeSignature: '4/4',
  renderEndSec: 17.5,
});

console.log('Generated all refined Ample files:');
console.log('  MIDI:      ', midiPath);
console.log('  Riffer:    ', griffPath);
console.log('  AGM State: ', agmPath);
console.log('  Render RPP:', renderRppPath);

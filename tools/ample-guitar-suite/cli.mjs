#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { analyzeAcousticGuitarWav } from './lib/wav-dsp.mjs';
import { parseScore } from './lib/musicxml-parser.mjs';
import {
  mapScoreToGuitarGrid,
  applyAudioAndStyleDecisions,
  parseGriff,
  learnFromCorrection,
  RYAN_DEFAULT_PROFILE,
} from './lib/guitar-mapper.mjs';
import {
  validateArrangement,
  writeGriffFile,
  writeAgmStateFile,
  writeAmpleMidiFile,
  extractAmpleStateFromRpp,
} from './lib/ample-exporter.mjs';

function parseArgs(argv) {
  const cmd = argv[2];
  const flags = {};
  const positional = [];
  for (let i = 3; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) flags[k] = true;
      else { flags[k] = next; i++; }
    } else {
      positional.push(argv[i]);
    }
  }
  return { cmd, flags, positional };
}

function printHelp() {
  console.log(`
Ample Guitar M Audio + MusicXML Analysis & Translation Suite
=============================================================
Commands:
  analyze-audio <wav> [--bpm N] [--out report.json]
      Analyzes an acoustic guitar WAV recording for slaps, body hits (Hit Top Open/Mute),
      fret scratches, silent presses, palm mutes, bends, slides, hammer-ons/pull-offs,
      vibrato, and velocity dynamics.

  translate --score <file.musicxml|file.mid> [--audio <file.wav>] [--profile <profile.json>]
            [--template <base.agmstate>] [--part <id|name>] [--capo N] [--offset SEC]
            --out <outDir> --name <VersionName>
      Maps MusicXML/MIDI onto the 6-string fretboard, applies decisions from matched audio
      and/or learned style profile, validates zero collisions/legato adjacency, and writes:
        - <VersionName>.griff      (Native Ample Guitar Riffer XML)
        - <VersionName>.agmstate   (Full AGM v3.7 preset state, if --template given)
        - <VersionName>.mid        (Direct Reaper-timeline MIDI with KS/StrMan/FX/PB/CC1)
        - <VersionName>_decisions.json (Full explainable decision log)

  learn-correction --before <file.mid|file.griff> --after <file.mid|file.griff> --out <profile.json> [--name LABEL]
      Compares a before/after edit pair to learn Ryan's velocity, sustain, legato,
      vibrato, and FX taste profile for future songs.

  extract-rpp <project.rpp> --out <state.agmstate>
      Extracts the live Ample Guitar M <AAG_STATE> XML directly from a Reaper .RPP file.
`);
}

function main() {
  const { cmd, flags, positional } = parseArgs(process.argv);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    process.exit(0);
  }

  if (cmd === 'analyze-audio') {
    const wavPath = positional[0] || flags.audio;
    if (!wavPath) throw new Error('Usage: analyze-audio <wav> [--bpm N] [--out report.json]');
    console.log(`Analyzing acoustic guitar audio: ${wavPath}`);
    const t0 = Date.now();
    const res = analyzeAcousticGuitarWav(wavPath, { bpm: flags.bpm });
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const sp = res.styleProfile;
    console.log(`\nDone in ${elapsed}s!`);
    console.log(`  Duration: ${sp.durationSec}s @ ${sp.sampleRate} Hz | Est. Tempo: ${sp.estimatedBpm} BPM (conf ${sp.tempoConfidence})`);
    console.log(`  Velocity Profile (AGM Finger): min=${sp.velocityProfile.min}, p25=${sp.velocityProfile.p25}, median=${sp.velocityProfile.median}, p75=${sp.velocityProfile.p75}, max=${sp.velocityProfile.max}`);
    console.log(`  Detected Events:`);
    console.log(`    Total Onsets:       ${sp.counts.totalOnsets} (${sp.counts.pitchedNotes} pitched notes)`);
    console.log(`    Slaps (MIDI 90):    ${sp.counts.slaps} (${sp.techniqueRatesPerMinute.slaps}/min)`);
    console.log(`    Body Hits (101/102):${sp.counts.bodyHits} (${sp.techniqueRatesPerMinute.bodyHits}/min)`);
    console.log(`    Scratches (89):     ${sp.counts.scratches} (${sp.techniqueRatesPerMinute.scratches}/min)`);
    console.log(`    Silent Press (91):  ${sp.counts.silentPresses} (${sp.techniqueRatesPerMinute.silentPresses}/min)`);
    console.log(`    Palm Mutes (26):    ${sp.counts.palmMutes} (${sp.techniqueRatesPerMinute.palmMutes}/min)`);
    console.log(`    Bends (PB):         ${sp.counts.bends} (${sp.techniqueRatesPerMinute.bends}/min)`);
    console.log(`    Legato Slides (28): ${sp.counts.slides} (${sp.techniqueRatesPerMinute.slides}/min)`);
    console.log(`    Hammer/Pull (29):   ${sp.counts.hammerPulls} (${sp.techniqueRatesPerMinute.hammerPulls}/min)`);
    console.log(`    Vibrato (CC1):      ${sp.counts.vibratos} (${sp.techniqueRatesPerMinute.vibratos}/min)`);

    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(flags.out, JSON.stringify(res, null, 2), 'utf8');
      console.log(`  Saved full analysis JSON -> ${flags.out}`);
    }
    return;
  }

  if (cmd === 'learn-correction') {
    if (!flags.before || !flags.after) {
      throw new Error('Usage: learn-correction --before <mid|griff> --after <mid|griff> --out <profile.json>');
    }
    const loadAny = (p) => p.toLowerCase().endsWith('.griff') || p.toLowerCase().endsWith('.agmstate')
      ? parseGriff(p)
      : parseScore(p);
    const beforeData = loadAny(flags.before);
    const afterData = loadAny(flags.after);
    const profile = learnFromCorrection(beforeData, afterData, flags.name || 'Ryan Correction Profile');
    console.log('\nLearned Correction Profile:');
    console.log(JSON.stringify(profile, null, 2));
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(flags.out, JSON.stringify(profile, null, 2), 'utf8');
      console.log(`\nSaved correction profile -> ${flags.out}`);
    }
    return;
  }

  if (cmd === 'translate') {
    if (!flags.score || !flags.out) {
      throw new Error('Usage: translate --score <musicxml|mid> [--audio <wav>] [--profile <json>] [--template <agmstate>] --out <dir> --name <Name>');
    }
    const score = parseScore(flags.score, { partId: flags.part });
    const audioAnalysis = flags.audio ? analyzeAcousticGuitarWav(flags.audio, { bpm: score.tempo }) : null;
    const styleProfile = flags.profile
      ? JSON.parse(fs.readFileSync(flags.profile, 'utf8'))
      : RYAN_DEFAULT_PROFILE;

    const grid = mapScoreToGuitarGrid(score, { capo: Number(flags.capo || 0) });
    const arranged = applyAudioAndStyleDecisions(grid, score, {
      audioAnalysis,
      styleProfile,
      audioOffsetSec: Number(flags.offset || 0),
    });

    const validation = validateArrangement(arranged);
    if (!validation.ok) {
      console.error('Validation FAILED:', validation.errors);
      process.exit(1);
    }

    fs.mkdirSync(flags.out, { recursive: true });
    const name = flags.name || path.basename(flags.score, path.extname(flags.score)) + '_Ample';
    const meta = {
      name,
      tempo: score.tempo,
      key: score.key,
      timeSignature: score.timeSignature,
      author: 'Ryan Record',
    };

    const griffPath = path.join(flags.out, `${name}.griff`);
    const midiPath = path.join(flags.out, `${name}.mid`);
    const logPath = path.join(flags.out, `${name}_decisions.json`);

    const gRes = writeGriffFile(griffPath, arranged, meta);
    const mRes = writeAmpleMidiFile(midiPath, arranged, meta);
    let aRes = null;
    if (flags.template) {
      const agmPath = path.join(flags.out, `${name}.agmstate`);
      aRes = writeAgmStateFile(agmPath, flags.template, arranged, meta);
    }

    fs.writeFileSync(logPath, JSON.stringify({
      meta,
      validation,
      summary: {
        pitchedNotes: arranged.notes.length,
        fxEvents: arranged.fxEvents.length,
        legatoCount: arranged.notes.filter(n => n.legato !== 'No Legato').length,
        bendCount: arranged.notes.filter(n => n.bendType !== 'No Bend').length,
        vibratoCount: arranged.notes.filter(n => n.vibratoPct > 0).length,
        palmMuteCount: arranged.notes.filter(n => n.articulation === 'PM').length,
        rifferMeasures: gRes.measures,
      },
      decisions: arranged.decisionLog,
    }, null, 2), 'utf8');

    console.log(`\nTranslated & Validated "${name}" (${score.partName || score.format}, ${score.tempo} BPM, ${score.timeSignature}, Key ${score.key}):`);
    console.log(`  Validation: PASSED (0 collisions, strict legato adjacency, 0 duplicate simultaneous pitches)`);
    console.log(`  Pitched Notes: ${arranged.notes.length} | FX Hits: ${arranged.fxEvents.length} | Legato: ${arranged.notes.filter(n => n.legato !== 'No Legato').length} | Bends: ${arranged.notes.filter(n => n.bendType !== 'No Bend').length} | Vibrato: ${arranged.notes.filter(n => n.vibratoPct > 0).length}`);
    console.log(`  Riffer .griff:   ${gRes.outPath} (Measures=${gRes.measures})`);
    if (aRes) console.log(`  AGM .agmstate:   ${aRes.outPath}`);
    console.log(`  Reaper .mid:     ${mRes.outPath} (${mRes.bytes} bytes)`);
    console.log(`  Decision Log:    ${logPath}`);
    return;
  }

  if (cmd === 'extract-rpp') {
    const rppPath = positional[0] || flags.rpp;
    if (!rppPath || !flags.out) throw new Error('Usage: extract-rpp <project.rpp> --out <state.agmstate>');
    const xml = extractAmpleStateFromRpp(rppPath, flags.out);
    console.log(`Extracted Ample Guitar M state (${xml.length} chars) -> ${flags.out}`);
    return;
  }

  printHelp();
}

main();

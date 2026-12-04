#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { loadAnyScore } from './lib/score-loader.mjs';
import { analyzeScore, aggregateCorpusProfiles } from './lib/style-analyzer.mjs';
import { completePartialScore, exportCompletedMusicXML } from './lib/score-completer.mjs';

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
    } else positional.push(argv[i]);
  }
  return { cmd, flags, positional };
}

function walkScores(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('._')) continue; // skip macOS AppleDouble hidden files
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      // Skip single-instrument acoustic guitar example folder when profiling composition/orchestration corpus
      if (/Christmas Day Ample Sound Example/i.test(ent.name)) continue;
      walkScores(full, out);
    } else if (/\.(musicxml|xml|mid|midi)$/i.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

function buildMarkdownReport(profile) {
  const hp = profile.harmonyProfile;
  const vl = profile.voiceLeadingProfile;
  const op = profile.orchestrationProfile;

  const lines = [];
  lines.push(`# Ryan Record — Composition, Voice-Leading & Orchestration Profile`);
  lines.push(``);
  lines.push(`Generated from **${profile.corpusCount} prior scores** (MusicXML & MIDI).`);
  lines.push(``);
  lines.push(`## 1. Scores Analyzed`);
  lines.push(`| Score | Format | Key | Tempo | Meter | Bars | Voice/Instrument Tracks |`);
  lines.push(`| :--- | :--- | :--- | :--- | :--- | ---: | ---: |`);
  for (const s of profile.scoresAnalyzed) {
    lines.push(`| ${s.title} | ${s.format} | ${s.key} | ${s.tempo} BPM | ${s.timeSignature} | ${s.bars} | ${s.tracks} |`);
  }

  lines.push(``);
  lines.push(`## 2. Harmonic Vocabulary & Progression Habits`);
  lines.push(`- **Average Harmonic Rhythm:** ${hp.avgHarmonicRhythmBeats} beats per chord change`);
  lines.push(`- **Inversion Mix:** Root position **${hp.inversionMixPct.root}%** · 1st inversion **${hp.inversionMixPct.firstInversion}%** · 2nd inversion **${hp.inversionMixPct.secondInversion}%**`);
  lines.push(``);
  lines.push(`**Most Used Chords:** ` + hp.topChords.slice(0, 10).map(c => `\`${c.roman}\` (${c.pct}%)`).join(', '));
  lines.push(``);
  lines.push(`**Signature 3-Chord Progressions:**`);
  for (const p of hp.topProgressions.slice(0, 8)) {
    lines.push(`- \`${p.label}\` (${p.count}×)`);
  }
  lines.push(``);
  lines.push(`**Top Cadence Patterns:** ` + hp.topCadences.slice(0, 6).map(c => `\`${c.label}\` (${c.count}×)`).join(' · '));

  lines.push(``);
  lines.push(`## 3. Voice-Leading & Counterpoint DNA`);
  lines.push(`- **Outer Voices (Highest vs Lowest):** Contrary **${vl.outerVoiceCounterpointPct.contrary}%** · Oblique **${vl.outerVoiceCounterpointPct.oblique}%** · Similar **${vl.outerVoiceCounterpointPct.similar}%** · Parallel **${vl.outerVoiceCounterpointPct.parallel}%**`);
  lines.push(`- **Parallel 5ths / 8ves Rate:** ${vl.outerVoiceCounterpointPct.parallel5thsRatePct}% / ${vl.outerVoiceCounterpointPct.parallel8vesRatePct}%`);
  lines.push(`- **Melody Motion:** Stepwise **${vl.melodyMotionPct.stepwise}%**, Repeat ${vl.melodyMotionPct.repeat}%, Small Leap (3rd) ${vl.melodyMotionPct.smallLeap}%, Large Leap ${vl.melodyMotionPct.largeLeap}% (recovered stepwise in opposite direction **${vl.melodyMotionPct.leapStepwiseRecoveryPct}%** of the time)`);
  lines.push(`- **Inner Voices Motion:** Stepwise **${vl.innerVoiceMotionPct.stepwise}%**, Repeat ${vl.innerVoiceMotionPct.repeat}%, Small Leap ${vl.innerVoiceMotionPct.smallLeap}%, Large Leap ${vl.innerVoiceMotionPct.largeLeap}%`);
  lines.push(`- **Bass Motion:** Stepwise **${vl.bassMotionPct.stepwise}%**, Repeat ${vl.bassMotionPct.repeat}%, Small Leap ${vl.bassMotionPct.smallLeap}%, Large Leap ${vl.bassMotionPct.largeLeap}%`);

  lines.push(``);
  lines.push(`## 4. Orchestration Habits, Tessituras & Doublings`);
  lines.push(`| Instrument Role | Family | Scores | Comfort Range (Median) | Avg Activity |`);
  lines.push(`| :--- | :--- | ---: | :--- | ---: |`);
  for (const [role, st] of Object.entries(op.instrumentTessituras).sort((a, b) => b[1].scoresPresent - a[1].scoresPresent)) {
    lines.push(`| ${role} | ${st.family} | ${st.scoresPresent} | ${st.rangeNames} | ${Math.round(st.avgActivityRatio * 100)}% |`);
  }

  lines.push(``);
  lines.push(`**Top Orchestral Doublings (Unison / Octave):**`);
  for (const d of op.topDoublings.slice(0, 10)) {
    lines.push(`- **${d.pair}** — ${d.total} beats (${d.unison} unison, ${d.octave} octave)`);
  }

  if (op.perScoreLeadInteraction.length) {
    lines.push(``);
    lines.push(`**Lead Vocal vs. Accompaniment Density:**`);
    for (const l of op.perScoreLeadInteraction) {
      lines.push(`- *${l.title}*: avg **${l.avgAccompRolesDuringLead}** active accompaniment roles while lead sings vs. **${l.avgAccompRolesDuringRest}** during vocal rests`);
    }
  }

  return lines.join('\n') + '\n';
}

function main() {
  const { cmd, flags, positional } = parseArgs(process.argv);

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(`
Composition, Voice-Leading & Partial-Score Orchestration Suite
==============================================================
Commands:
  analyze-corpus <dir> --out <profile.json> [--report <summary.md>]
      Scans all MusicXML and MIDI scores in <dir> to extract Ryan's harmonic Markov
      model, voice-leading profile, instrument tessituras, and orchestration doublings.

  complete --input <partial.musicxml|mid> --profile <profile.json>
           --mode <satb|strings|orchestra> --out <completed.musicxml> [--plan <plan.json>]
      Takes a partial score containing only Ryan's important parts (melody/vocal/sketch),
      infers harmony & voice-leading in Ryan's style, expands orchestration, and writes a
      MuseScore/Dorico-ready MusicXML 3.1 file.

  strip-test --input <full.musicxml> --keep <partNameSubstring> --out <partial.musicxml>
      Extracts a single part from an existing full score into a clean partial MusicXML
      so you can test/benchmark the completer against real prior work.
`);
    return;
  }

  if (cmd === 'analyze-corpus') {
    const dir = positional[0] || flags.dir;
    if (!dir) throw new Error('Usage: analyze-corpus <dir> --out <profile.json> [--report <summary.md>]');
    const files = walkScores(dir);
    console.log(`Found ${files.length} composition scores in ${dir}:`);
    const analyses = [];
    for (const f of files) {
      const score = loadAnyScore(f);
      const a = analyzeScore(score);
      analyses.push(a);
      console.log(`  - ${a.title} (${a.format}): ${a.key.keyName}, ${a.tempo} BPM, ${a.timeSignature}, ${a.totalBars} bars, ${a.trackCount} tracks | Top chords: ${Object.entries(a.harmony.chordCounts).sort((x, y) => y[1] - x[1]).slice(0, 4).map(x => x[0]).join(', ')}`);
    }
    const profile = aggregateCorpusProfiles(analyses);
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(flags.out, JSON.stringify(profile, null, 2), 'utf8');
      console.log(`\nSaved composition profile -> ${flags.out}`);
    }
    if (flags.report) {
      fs.mkdirSync(path.dirname(path.resolve(flags.report)), { recursive: true });
      fs.writeFileSync(flags.report, buildMarkdownReport(profile), 'utf8');
      console.log(`Saved readable style report -> ${flags.report}`);
    }
    return;
  }

  if (cmd === 'strip-test') {
    if (!flags.input || !flags.keep || !flags.out) {
      throw new Error('Usage: strip-test --input <full.musicxml> --keep <partName> --out <partial.musicxml>');
    }
    const score = loadAnyScore(flags.input);
    const keep = score.tracks.filter(t => t.name.toLowerCase().includes(flags.keep.toLowerCase()));
    if (!keep.length) throw new Error(`No part matching "${flags.keep}" in ${flags.input}. Available: ${score.tracks.map(t => t.name).join(', ')}`);
    const maxBars = flags.bars ? Number(flags.bars) : score.totalBars;
    const trimmed = {
      ...score,
      totalBars: Math.min(score.totalBars, maxBars),
      measureTimeline: score.measureTimeline.slice(0, maxBars),
    };
    const maxQ = trimmed.measureTimeline.reduce((s, m) => s + m.quarters, 0);
    const parts = keep.map((t, i) => ({
      id: `P${i + 1}`,
      name: t.name,
      clef: (t.notes.reduce((s, n) => s + n.midi, 0) / Math.max(1, t.notes.length)) < 54 ? 'F' : 'G',
      notes: t.notes.filter(n => n.startQuarter < maxQ - 0.01).map(n => ({ ...n, endQuarter: Math.min(n.endQuarter, maxQ) })),
    }));
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    const res = exportCompletedMusicXML(flags.out, trimmed, parts, { tonicPc: score.declaredMajorPc }, { title: `${score.title} (${flags.keep} Sketch)` });
    console.log(`Stripped "${flags.keep}" (${res.measureCount} bars, ${parts[0].notes.length} notes) -> ${flags.out}`);
    return;
  }

  if (cmd === 'complete') {
    if (!flags.input || !flags.out) {
      throw new Error('Usage: complete --input <partial.musicxml> --profile <profile.json> --mode <satb|strings|orchestra> --out <completed.musicxml>');
    }
    const partial = loadAnyScore(flags.input);
    const profile = flags.profile ? JSON.parse(fs.readFileSync(flags.profile, 'utf8')) : null;
    const mode = flags.mode || 'orchestra';
    const result = completePartialScore(partial, profile, { mode });
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    const exp = exportCompletedMusicXML(flags.out, partial, result.parts, result.keyInfo, { title: flags.title });
    if (flags.plan) {
      fs.writeFileSync(flags.plan, JSON.stringify({
        source: flags.input,
        mode,
        key: result.keyInfo,
        voiceLeadingAudit: result.voiceLeadingAudit,
        progression: result.progression,
      }, null, 2), 'utf8');
    }
    console.log(`\nCompleted "${partial.title}" in mode="${mode}" (${result.keyInfo.keyName}, ${partial.tempo} BPM, ${partial.timeSignature}):`);
    console.log(`  Output MusicXML: ${exp.outPath} (${exp.partCount} parts, ${exp.measureCount} bars)`);
    console.log(`  Voice-Leading Audit: parallel 5ths=${result.voiceLeadingAudit.parallel5ths}, parallel 8ves=${result.voiceLeadingAudit.parallel8ves}, outer contrary=${result.voiceLeadingAudit.outerContraryPct}%, oblique=${result.voiceLeadingAudit.outerObliquePct}%`);
    console.log(`  Chord Progression (first 16 slots): ${result.progression.slice(0, 16).map(p => p.roman).join(' → ')}`);
    return;
  }
}

main();

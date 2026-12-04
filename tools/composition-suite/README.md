# Composition, Voice-Leading & Partial-Score Orchestration Suite

A zero-dependency Node.js toolkit (Node v22+) that learns Ryan's **harmonic vocabulary**, **voice-leading & counterpoint habits**, and **orchestration/doubling style** from prior MusicXML & MIDI scores, then completes full SATB, String, or Orchestral MusicXML scores from partial sketches containing only the important parts.

## Workflow

### 1. Analyze Prior Scores (`analyze-corpus`)
Scans a folder of `.musicxml`, `.xml`, and `.mid` scores and builds a reusable JSON style profile + readable Markdown report:
```powershell
node tools/composition-suite/cli.mjs analyze-corpus "prior projects" `
  --out "tools/composition-suite/profiles/ryan_composition_profile.json" `
  --report "tools/composition-suite/profiles/ryan_composition_report.md"
```

### 2. Complete a Partial MusicXML Score (`complete`)
Write only the important parts in MuseScore/Dorico (e.g., Vocal melody, Lead Violin, or Melody + Bass), export `.musicxml`, and complete it in `satb`, `strings`, or `orchestra` mode:
```powershell
node tools/composition-suite/cli.mjs complete `
  --input "path/to/my_sketch.musicxml" `
  --profile "tools/composition-suite/profiles/ryan_composition_profile.json" `
  --mode orchestra `
  --out "output/my_song_completed.musicxml" `
  --plan "output/my_song_plan.json"
```
- Preserves your written part(s) verbatim.
- Annotates inferred Roman-numeral chords as MusicXML `<harmony>` tags for easy inspection.
- Solves 4-voice harmony with strict parallel 5th/8ve avoidance and Ryan's contrary/oblique motion preferences.
- Expands into Strings / Woodwinds / Brass / Timpani using your learned doubling and density profile.

### 3. Benchmark Against Existing Scores (`strip-test`)
Extract a single part from an existing full score to test completion accuracy:
```powershell
node tools/composition-suite/cli.mjs strip-test `
  --input "prior projects/Chorales/God Eternal, Lord of Time.musicxml" `
  --keep "Soprano" `
  --out "tools/composition-suite/test_out/god_eternal_soprano_only.musicxml"
```

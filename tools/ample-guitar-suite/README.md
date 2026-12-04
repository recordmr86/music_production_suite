# Ample Guitar M — Acoustic Guitar Audio & MusicXML Suite

A zero-dependency Node.js toolkit (Node v22+) built for Ryan's **4-Parameter Music Production Suite**:

1. **Prior Work (`prior projects/`)** — analyzes your past acoustic masters, MusicXML scores, MIDI files, and Reaper `.RPP` sessions.
2. **Current Project** — maps a song's MusicXML or MIDI score onto the 6-string guitar fretboard with zero collisions and ergonomic open-string voicings.
3. **Corrections** — compares any before/after edit pair (`learn-correction`) to extract quantitative taste deltas (velocity curve, sustain lengthening, legato density, FX mix, vibrato depth) into reusable JSON profiles.
4. **References** — analyzes acoustic guitar WAV files (`analyze-audio`) to detect slaps, body hits, fret scratches, silent presses, palm mutes, bends, legato slides, hammer-ons/pull-offs, vibrato, and dynamics, then translates them directly into **Ample Guitar M v3.7.0**.

---

## Commands

### 1. Analyze an Acoustic Guitar Recording (`analyze-audio`)
```powershell
node tools/ample-guitar-suite/cli.mjs analyze-audio "path/to/acoustic.wav" --out "reports/song_analysis.json"
```
Detects and timestamps:
- **Slaps** → Ample `Slap` (`FX="1"` / MIDI `90` `F#5`)
- **Body Hits** → Ample `Hit Top(Open)` (`101` `F6`) & `Hit Top(Mute)` (`102` `F#6`)
- **Fret Squeaks / String Scratches** → Ample `Scratch` (`89` `F5`)
- **Silent Press / String Chokes** → Ample `Silent Press` (`91` `G5`)
- **Palm Mutes** → Ample `PM` (MIDI keyswitch `26` `D0`)
- **Bends & Bend-Releases** → Ample `Bend-Type` + calibrated 14-bit MIDI Pitch Bend (`Bend Range = 2` semitones)
- **Legato Slides** → Ample `Legato="Legato Slide"` (MIDI keyswitch `28` `E0`)
- **Hammer-Ons / Pull-Offs** → Ample `Legato="Hammer-On/Pull-Off"` (MIDI keyswitch `29` `F0`)
- **Vibrato** → Ample `Vibrato-Percentage` + MIDI `CC1` Mod Wheel (reset cleanly at note end)
- **Dynamic Velocity Curve** → Mapped into AGM Finger velocity layers (`32 / 64 / 96`)

> **Tip:** Isolated acoustic guitar stems give the highest precision for bends, palm mutes, and body hits. Full mixed masters (with drums/bass/vocals) are supported, and the detector uses percussive decay & pitch-continuity filters to separate guitar body hits and upper-string bends from bass/kick energy.

### 2. Translate MusicXML or MIDI (+ Optional Audio/Profile) → Ample Guitar M (`translate`)
```powershell
node tools/ample-guitar-suite/cli.mjs translate `
  --score "path/to/song.musicxml" `
  --audio "path/to/guitar_reference.wav" `
  --profile "tools/ample-guitar-suite/profiles/ryan_christmas_day_profile.json" `
  --template "prior projects/Acoustic Guitar Analysis/Christmas Day Ample Sound Example/Christmas Day.agmstate" `
  --out "output/MySong_Ample" `
  --name "MySong_Guitar_v1"
```
Outputs four validated files:
- `<Name>.griff` — Native Ample Guitar M Riffer XML (auto-rounded to 8-bar `Measures` multiples, zero same-string collisions, strict legato adjacency).
- `<Name>.agmstate` — Full AGM v3.7.0 preset state with bumped internal preset name (prevents AGM preset caching).
- `<Name>.mid` — Direct Reaper-timeline MIDI with per-note `StrMan` (`31–36`), articulation keyswitches (`24–29`), FX notes (`89–102`), `CC1` vibrato, and 14-bit Pitch Bend curves.
- `<Name>_decisions.json` — Full human-readable log explaining every articulation, bend, vibrato, and FX decision.

Optional flags: `--part "Guitar"` (selects a specific MusicXML part), `--capo 2`, `--offset 0.5` (audio alignment offset in seconds).

### 3. Learn From Ryan's Corrections (`learn-correction`)
```powershell
node tools/ample-guitar-suite/cli.mjs learn-correction `
  --before "path/to/ai_draft.mid" `
  --after "path/to/ryan_corrected.griff" `
  --name "Ryan Correction v2" `
  --out "tools/ample-guitar-suite/profiles/ryan_v2.json"
```

### 4. Extract Live Ample Guitar M State From Reaper (`extract-rpp`)
```powershell
node tools/ample-guitar-suite/cli.mjs extract-rpp "path/to/project.rpp" --out "extracted_live.agmstate"
```
Decodes the base64 VST3 chunk inside a Reaper `.RPP` so any manual tweaks you made inside Ample Guitar Riffer are preserved before the next generation pass.

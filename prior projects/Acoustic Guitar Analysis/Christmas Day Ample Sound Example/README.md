# Christmas Day — Ample Guitar M Acoustic Guitar Workflow & Handoff Guide

This README documents the musical structure, technical setup, files, and exact methods used to build and humanize the acoustic guitar part for **Christmas Day** in **Reaper** with **Ample Guitar M (v3.7.0, Full Version)**. It is written so you can drop this folder into a new chat and pick up seamlessly from Bar 21 onward.

---

## 1. Project & Plugin Setup

- **DAW:** Reaper (`Project Files/Christmas Day.rpp`)
- **Instrument:** VST3i `Ample Guitar M` v3.7.0 (Full)
- **Sample Library:** Finger (`DBName="AGMFg"`)
- **Tuning / Capo:** Standard tuning (`E2 A2 D3 G3 B3 E4` = MIDI `40, 45, 50, 55, 59, 64`), `M-Capo="0"`
- **Key / Tempo / Meter:** **E Major**, **76 BPM**, **4/4**
- **AGM Velocity Layer Thresholds (from `.agmstate`):** `32 / 64 / 96`
  - `1–32`: very soft / ghosted (`pp`)
  - `33–64`: warm, rounded finger-pad tone (`mp`)
  - `65–96`: clear, articulated fingerstyle pluck (`mf`)
  - `97–126`: bright/hard pluck (`f`)
  - `127`: Pop/Slap *(avoid unless intentionally wanted)*
- **Key AGM Settings:** `Auto Legato="1"`, `M-Fret Sound="1"`, `M-Rel Gain="0.5"`, `M-Fx Gain="1"`, `M-FA Gain="1"`, `M-FR Gain="1"`, `Auto Off Velocity="1"`.

---

## 2. Current Musical Structure (Bars 1–20)

The current active project (`Project Files/Christmas Day.rpp`, loaded from `Christmas Day Varied_Chorus.agmstate`) contains **20 bars of music inside a 24-measure Riffer grid** (Bars 21–24 are currently blank/ready for the next section).

| Section | Bars | Riffer 16th Steps | Chord Progression | Feel & Notable Details |
| :--- | :--- | :--- | :--- | :--- |
| **Intro / Theme A** | 1–4 | `1–64` | `E → A \| B → E \| E/G# → A \| B → E → A` | Intimate (`vel 40–71`). Preserves Ryan's chained String-1 `HP` run in Bar 2 (`F#4 → G#4`, `F#4 → E4 → F#4 → E4`), 3-note `B5` voicing (`B2, F#3, B3`) + rolled 5-note `E` chord in Bar 4, long cross-string sustains, subtle Scratch / Hit Top(Mute) / Silent Press. |
| **Verse — Pass 1** | 5–8 | `65–128` | `E → A \| B → E \| E/G# → A \| B → E → A` | Grounded & intimate (`vel 36–72`). Bar 6 walk-up uses `C#4 →[HP] D#4 →[LS] E4` (sliding 1 fret up to String 2 fret 5). Bar 7 `C#4` vibrato (56%). Bar 8 syncopated 16th-note `E2` pickup (`3.75`) into `C#4 →[PO] B3`. |
| **Verse — Pass 2** | 9–12 | `129–192` | `E → A \| B → E \| E/G# → A \| B → E → A` | Gentle rhythmic & extra variations (`vel 37–74`). Bar 9 adds soft inner `E3`, open `E4` shimmer, and `Asus2 → A` hammer-on (`B3 → C#4`). Bar 10 uses a 2-fret `C#4 →[LS] D#4` slide into open `E4` vibrato (34%) + bass `F#2 →[LS] G#2` slide into Bar 11. Bar 11 delays `E4` by a 16th + adds `C#4 →[PO] B3`. Bar 12 uses `Hit Top(Open)` + an 8th-note `E2` pickup (`3.50`). |
| **Verse — Pass 3** | 13–16 | `193–256` | `E → A \| B → E \| E/G# → A \| B → E → A` | Warmest verse expression (`vel 39–74`). Bar 13 recalls `G#3 →[HP] A3` from Bar 1 + warm inner `E3`. Bar 14 chains `B3 →[HP] C#4 →[LS] D#4` + `F#4 →[PO] E4` echo. Bar 15 adds rolling `B3` + peak `C#4` vibrato (60%). Bar 16 broadens chord rolls and tapers gently into the Chorus. |
| **Chorus** | 17–20 | `257–320` | `E(2) → A(2) \| B(2) → E(2) \| F#m7(4) \| Bsus(3/16) → B7(3/16) → E(10/16)` | Confident chorus lift (`vel 48–80`). Bar 17 opens wide with `F#4 →[PO] E4` and `C#4` vibrato + `C#4 →[PO] B3`. Bar 18 uses full `B` triad + `C#4 →[LS] D#4` into `E` (`Hit Top(Mute)` + `F#4 →[PO] E4`). Bar 19 voices `F#m7` with open strings (`F#2, E3, A3, C#4, E4`) + `E4 →[HO] F#4` and `C#4 →[PO] B3`. **Bar 20** hits `Bsus4` (`B2, F#3, B3, E4`, beats `1.00–1.50`), `B7` (`B2, F#3, A3, D#4`, beats `1.75–2.25`), and full 6-string `E` right on the **"and of 2"** (`2.50–4.75`) with `Hit Top(Open)` + `E4` vibrato (34%) and a gentle `G#3`/`B3` tail shimmer. |

> **Note on live project edits:** After loading `Christmas Day Varied_Chorus.agmstate` into Reaper, Ryan added 1 additional FX note directly in Riffer (`254` total notes / `18` FX in `Project Files/Christmas Day.rpp` vs `253` / `17` in the standalone `.agmstate`). Future sessions should check `Project Files/Christmas Day.rpp` first so any manual in-Reaper edits are preserved!

---

## 3. File Inventory

| File | Description | Status |
| :--- | :--- | :--- |
| `Project Files/Christmas Day.rpp` | Live Reaper project containing the current 20-bar (24-measure grid) AGM VST3 state | **Current live project** |
| `Christmas Day Varied_Chorus.agmstate` | Full Ample Guitar M v3.7.0 preset state with Bars 1–20 (`Measures="24"`) | **Latest standalone state** |
| `Christmas Day Varied_Chorus.griff` | Standalone Ample Guitar Riffer file with Bars 1–20 (`Measures="24"`) | **Latest standalone Riffer file** |
| `Christmas Day Guitar Ryan Edit Varied_Chorus.mid` | Synced 20-bar DAW-timeline MIDI (with per-note `StrMan`, `HP`/`LS` keyswitches, FX, and `CC1` vibrato) | **Latest standalone MIDI** |
| `Christmas Day Varied.agmstate` / `.griff` / `...Varied.mid` | Earlier copies before appending `_Chorus` to bypass AGM preset caching | Superseded by `_Chorus` |
| `Christmas Day Guitar Ryan Edit.mid` | Ryan's 16-bar Riffer-exported MIDI edit (basis for Bars 1–16) | Historical reference |
| `Christmas Day Guitar Humanized.mid` | First 8-bar humanized pass | Historical reference |
| `Christmas Day Guitar Test.mid` | Original flat-velocity (`80`) 8-bar MIDI with zero-length bass duplicates | Original baseline |
| `Christmas Day.agmstate` | Original untouched 8-bar AGM preset (`Sunset*`) | Original baseline |

---

## 4. How It Was Achieved (Technical Guide for Future Chats)

All `.griff`, `.agmstate`, and `.mid` files were generated programmatically from a single unified Node.js note-table script (`node` is installed on Windows at `C:\Program Files\nodejs\node.exe`) with automated validation for:
- Zero same-string step collisions
- Strict same-string adjacency for every Hammer-On, Pull-Off, and Legato Slide
- Zero duplicate simultaneous MIDI pitches across strings
- Round-trip MIDI binary parsing to verify exact byte length, track structure, and note-on/note-off balance.

### A. Critical Discovery #1: Why Native `.agmstate` / `.griff` XML Beats MIDI Import for Riffer
- **Ample Guitar M's Riffer MIDI Importer strips MIDI articulation keyswitches (`E0` Legato Slide, `F0` Hammer-On/Pull-Off) and `CC1` vibrato.** Importing a `.mid` file into Riffer only preserves plain notes, velocities, durations, and FX hits—every note resets to `Legato="No Legato"` and `Vibrato-Percentage="0"`.
- **Solution:** Author directly in Ample Guitar's native XML (`<Riff>` inside `.griff` and `.agmstate`) when working in Riffer, and generate a synced `.mid` separately only for direct Reaper-track playback (outside Riffer).

### B. Exact Ample Guitar M v3.7.0 `.griff` / `<Riff>` XML Schema
Every attribute below was verified directly against Ample Guitar M v3.7.0's own saved plugin states:

```xml
<?xml version="1.0" encoding="UTF-8"?>

<Riff Author="Ryan Record" Category="Folk" Measures="24" Time-Signature="4/4"
      Quantize="1/16" Tempo="76" Key="E" Type="ARP" Chord="E" Rating="0"
      numStr="6" Ver="1.1" Inst="AGM" Path="C:\Users\Worship\Documents\Ample Sound\Riffs\Guitar"
      Name="Christmas Day Varied_Chorus" Ext=".griff">
  <String ID="6" note="40">
    <Note FX="0" Velocity="72" Off-Velocity="65" Begin="257" End="264"
          Articulation="Sus" Fret="0" Legato="No Legato" ExpPos="50"
          Bend-Type="No Bend" Vibrato-Percentage="0" Duration-Percentage="100"/>
  </String>
  <!-- Strings 6 (40), 5 (45), 4 (50), 3 (55), 2 (59), 1 (64) -->
  <Note FX="1" Velocity="28" Off-Velocity="0" Begin="311" End="311" Articulation="Hit Top(Open)"/>
</Riff>
```

**Verified XML Rules:**
1. **16th-note step grid (`Quantize="1/16"`):** 1-indexed, 16 steps per 4/4 bar:
   - `step(bar, beat) = (bar - 1) * 16 + round((beat - 1) * 4) + 1`
   - `Begin` and `End` are inclusive (e.g., a 1-beat quarter note at Bar 1 Beat 1 is `Begin="1" End="4"`; a dotted eighth is 3 steps, e.g. `Begin="305" End="307"`).
2. **Verified `Legato` attribute values:**
   - `"No Legato"`
   - `"Hammer-On/Pull-Off"`
   - `"Legato Slide"`
   - **Adjacency rule:** `Legato` is placed on the **source note** (`End = k`) and connects to the immediately adjacent **destination note** on the **exact same `<String>`** starting at `Begin = k + 1` on a different fret.
3. **Verified `Articulation` values:**
   - Pitched notes (`FX="0"`): `"Sus"`
   - FX notes (`FX="1"`, placed as direct children of `<Riff>` after `</String>` for String 1):
     - `"Scratch"`
     - `"Silent Press"`
     - `"Hit Top(Mute)"`
     - `"Hit Top(Open)"`
4. **Vibrato:** Set `Vibrato-Percentage="0"` through `"100"` directly on the `<Note>` (in this song, subtle values `28–60` work best).
5. **Embedding in `.agmstate`:** Replace the `<Riff ...>...</Riff>` block inside `Christmas Day.agmstate` (preserving all mic mix, EQ, tuning, and library parameters).

### C. Critical Discovery #2: Riffer `Measures` Multiples & Preset Caching
1. **Always use multiples of 8 for `Measures` above 8 (`8`, `16`, `24`, `32` ... up to `64`):**
   - Setting `Measures="20"` caused Ample Guitar M v3.7 Riffer to fall back to `16` and hide Bars 17–20.
   - Setting `Measures="24"` (8-bar page increment) loads all 3 pages cleanly (`Bars 1–24`).
2. **Always append/bump the filename AND internal preset/riff names when creating a new version:**
   - Update all three: the filename (e.g., `..._v2.agmstate`), `<AAG_STATE Name="...">`, and `<Riff ... Name="...">`.
   - Reusing the exact same name can cause Ample Guitar M's preset loader to keep a cached older version.

### D. Direct Reaper-Timeline MIDI Conventions (When Bypassing Riffer)
- **Octave labeling:** Ample Sound uses `C3 = MIDI 60` (`C0 = 24`, `E1 = 40`), whereas Reaper's default piano roll displays `C4 = MIDI 60` (so keyswitches appear one octave higher in name in Reaper, though raw MIDI note numbers are identical).
- **Exact Raw MIDI Note Numbers (Ample Guitar M v3.7):**
  - Articulations: `24` (`C0` Sustain/Pop), `27` (`D#0` Slide In/Out), `28` (`E0` Legato Slide), `29` (`F0` Hammer-On/Pull-Off)
  - String Force (`StrMan`): `31` (`G0` Str 6), `32` (`G#0` Str 5), `33` (`A0` Str 4), `34` (`A#0` Str 3), `35` (`B0` Str 2), `36` (`C1` Str 1)
  - FX Sound Group: `89` (`F5` Scratch), `90` (`F#5` Slap), `91` (`G5` Silent Press), `101` (`F6` Hit Top Open), `102` (`F#6` Hit Top Mute)
- **Riffer-style MIDI timing rules:**
  - Trigger `StrMan` (`vel 30`) **1 tick before** every musical note.
  - Because `HP`/`LS` auto-revert after a transition, re-trigger `HP (29)` / `LS (28)` (`vel 30`) **1 tick before each legato source note** (and *after* any simultaneous bass note on a different string so the bass note doesn't consume it).
  - For chained transitions (e.g., `HP → LS`), place the new keyswitch **1 tick after** the middle note starts; overlap legato pairs by ~14–25 ticks on the same string; reset to `Sustain (24)` before the next non-legato note.
  - Scale Riffer `Vibrato-Percentage` (`0–100`) to `CC1` (`0–127`), resetting `CC1` to `0` at note end.
  - Never allow two different strings to overlap on the exact same MIDI pitch in single-channel MIDI (e.g., `B3` on Str 3 fret 4 overlapping open Str 2 `B3`).

### E. Musical Realism & Style Preferences (Ryan's Taste)
- **Intimate velocity feel:** Keep verse notes mostly in `36–74` (living gracefully across the `32` and `64` AGM Finger velocity layers) and chorus notes slightly lifted to `48–80`. Keep FX hits subtle (`vel 18–30`).
- **Err on the side of long note lengths:** Let notes on different strings ring into each other naturally until the chord changes or the same string is re-plucked.
- **Avoid robotic copy-paste loops:** Vary inner arpeggio notes, anticipation/pickup rhythms, chord roll widths, slide/hammer-on placements, vibrato amounts, and FX types (`Scratch`, `Silent Press`, `Hit Top(Mute)`, `Hit Top(Open)`) across repeated 4-bar phrases.

### F. Extracting the Latest Live State from Reaper (`Christmas Day.rpp`)
Reaper saves the live Ample Guitar M plugin state inside `Project Files/Christmas Day.rpp` as base64 lines inside the `<VST "VST3i: Ample Guitar M (Ample Sound)" ...>` block. Decoding those base64 lines yields the exact live `<AAG_STATE>...</AAG_STATE>` XML (including any manual tweaks Ryan made inside Riffer) so future sessions can build directly on top of the latest Reaper state without losing edits.

---

## 5. Quick Handoff Tip for Your Next Chat

When starting a new chat in this workspace, you can simply say:
> *"Read `README.md` and check the latest `<Riff>` state inside `Project Files/Christmas Day.rpp`. Let's continue building from Bar 21..."*

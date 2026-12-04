# Suite DAW Sound Recorder (HTML + Companion Server)

A browser-based, DAW-style multi-track sound recorder tailored for your **Music Production Suite** and **Ample Guitar M** workflow.

## Key Features
- **Tempo, Meter & Key Grid:** Set exact BPM (or Tap Tempo), `4/4` / `3/4` / `6/8`, and Key Signature.
- **DAW Start Bar & Beat Punch-In:** Click the timeline ruler or type `Start Bar` / `Beat` (e.g., Bar 1 for Main Guitar, Bar 5 for a Lead Line) with optional **1-bar or 2-bar Metronome Count-In**.
- **Multi-Track Overdubbing:** Hear earlier tracks (or imported backing WAVs) play back in sync while recording a new track underneath, with adjustable **Latency Compensation (ms)**, Mute, Solo, and Volume faders.
- **Reaper-Ready Exports:** Download any clip as raw uncompressed PCM `.wav`, or as a **Bar-1 Aligned `.wav`** (padded with silence up to its Start Bar so it drops right onto Bar 1 in Reaper).
- **Direct Ample Guitar M Pipeline (with `server.mjs`):** Save full sessions (`WAVs + session.json`) directly into `recordings/<ProjectName>/`, run acoustic guitar DSP analysis (slaps, body hits, scratches, bends, slides, vibrato), and generate validated **`.griff`**, **`.agmstate`**, and **`.mid`** files directly from the browser.

## How to Run

### Option 1 — Full Suite Mode (Recommended: Workspace Save + One-Click Ample `.griff` / MIDI)
```powershell
node tools/daw-recorder/server.mjs
```
Then open **http://127.0.0.1:3456** in your browser.

### Option 2 — Standalone HTML Mode
Open `tools/daw-recorder/index.html` directly in Chrome or Edge. Recording, multi-track overdubbing, metronome/count-in, Bar-1 aligned WAV download, and `session.json` export all work locally in the browser without starting a server.

(() => {
  'use strict';

  // --- Global DAW State ---
  const state = {
    projectName: 'New_Acoustic_Idea',
    bpm: 80,
    timeSig: '4/4',
    key: 'E',
    totalBars: 64,
    pxPerBeat: 80,
    playheadBeats: 0, // 0-indexed beats from Bar 1 Beat 1
    startBar: 1,
    startBeat: 1,
    countInBars: 1,
    metronomeOn: true,
    latencyMs: 35,
    serverConnected: false,

    audioCtx: null,
    micStream: null,
    micSource: null,
    analyser: null,
    recorderNode: null,
    monitorGain: null,

    isPlaying: false,
    isRecording: false,
    isCountingIn: false,
    transportStartCtxTime: 0,
    transportStartBeats: 0,
    activePlaybackNodes: [],
    metroTimer: null,
    nextMetroBeat: 0,
    rafId: null,

    // Recording capture buffers
    recChunks: [],
    recSampleRate: 44100,
    recTrackId: null,
    recStartBeats: 0,
    recClipId: null,

    tracks: [
      { id: 'trk-1', name: 'Acoustic Guitar (Main)', role: 'acoustic_guitar_main', armed: true, muted: false, solo: false, volume: 0.9, clips: [] },
      { id: 'trk-2', name: 'Lead Line', role: 'acoustic_guitar_lead', armed: false, muted: false, solo: false, volume: 0.9, clips: [] },
      { id: 'trk-3', name: 'Vocal / Scratch', role: 'vocal_sketch', armed: false, muted: false, solo: false, volume: 0.85, clips: [] },
    ],
    selectedClipId: null,
    nextTrackNum: 4,
    nextClipNum: 1,
    tapTimes: [],
  };

  // --- DOM Helpers ---
  const $ = (id) => document.getElementById(id);
  const log = (msg) => {
    const el = $('statusLog');
    const ts = new Date().toLocaleTimeString([], { hour12: false });
    el.textContent += `\n[${ts}] ${msg}`;
    el.scrollTop = el.scrollHeight;
  };

  function beatsPerBar() {
    const [num, den] = state.timeSig.split('/').map(Number);
    return den === 8 ? num / 2 : num; // 6/8 -> 3 quarter beats (or 6 eighth pulses)
  }

  function displayBeatsPerBar() {
    return Number(state.timeSig.split('/')[0]);
  }

  function secPerBeat() {
    const [, den] = state.timeSig.split('/').map(Number);
    // Treat BPM as quarter-note BPM; in 6/8 each displayed beat is an eighth note (0.5 quarter)
    const quarterSec = 60 / state.bpm;
    return den === 8 ? quarterSec * 0.5 : quarterSec;
  }

  function beatsToSec(beats) {
    return beats * secPerBeat();
  }

  function secToBeats(sec) {
    return sec / secPerBeat();
  }

  function barBeatToBeats(bar, beat) {
    return Math.max(0, (bar - 1) * displayBeatsPerBar() + (beat - 1));
  }

  function beatsToBarBeat(totalBeats) {
    const bpb = displayBeatsPerBar();
    const clamped = Math.max(0, totalBeats);
    const bar = Math.floor(clamped / bpb) + 1;
    const beatFloat = (clamped % bpb) + 1;
    const beat = Math.floor(beatFloat);
    const sub = Math.floor((beatFloat - beat) * 100);
    return { bar, beat, beatFloat: +beatFloat.toFixed(2), sub };
  }

  function formatLcd(totalBeats) {
    const { bar, beat, sub } = beatsToBarBeat(totalBeats);
    const sec = beatsToSec(totalBeats);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = (sec % 60).toFixed(2).padStart(5, '0');
    $('positionLcd').innerHTML = `${String(bar).padStart(3, '0')}.${beat}.${String(sub).padStart(2, '0')}<small id="timeLcd">${mm}:${ss}</small>`;
  }

  function ensureAudioCtx() {
    if (!state.audioCtx) {
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume();
    }
    return state.audioCtx;
  }

  // --- Synthesized Metronome Click ---
  function scheduleClick(when, isDownbeat, isCountIn = false) {
    const ctx = ensureAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isCountIn ? (isDownbeat ? 1500 : 1050) : (isDownbeat ? 1200 : 820), when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(isDownbeat ? 0.35 : 0.2, when + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(when);
    osc.stop(when + 0.05);
  }

  // --- Microphone Setup & Live Meter ---
  async function enableMic(deviceId = null) {
    try {
      const ctx = ensureAudioCtx();
      if (state.micStream) {
        state.micStream.getTracks().forEach(t => t.stop());
      }
      const audioConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (deviceId) audioConstraints.deviceId = { exact: deviceId };

      state.micStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      state.micSource = ctx.createMediaStreamSource(state.micStream);
      state.analyser = ctx.createAnalyser();
      state.analyser.fftSize = 1024;
      state.micSource.connect(state.analyser);

      // Populate device list
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(d => d.kind === 'audioinput');
      const sel = $('micSelect');
      const curVal = sel.value;
      sel.innerHTML = '';
      inputs.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Microphone ${idx + 1}`;
        sel.appendChild(opt);
      });
      if (deviceId) sel.value = deviceId;
      else if (curVal && inputs.some(i => i.deviceId === curVal)) sel.value = curVal;

      $('enableMicBtn').textContent = 'Mic Ready ✓';
      $('enableMicBtn').classList.remove('btn-primary');
      log(`Microphone enabled (${ctx.sampleRate} Hz, raw studio capture: AEC/NS/AGC off).`);
      startMeterLoop();
    } catch (err) {
      log(`Mic error: ${err.message}`);
      alert(`Could not access microphone: ${err.message}`);
    }
  }

  function startMeterLoop() {
    const buf = new Float32Array(state.analyser.fftSize);
    const tick = () => {
      if (!state.analyser) return;
      state.analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) {
        const a = Math.abs(buf[i]);
        if (a > peak) peak = a;
      }
      const db = peak > 1e-5 ? 20 * Math.log10(peak) : -Infinity;
      const pct = db === -Infinity ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
      $('meterFill').style.width = `${pct}%`;
      $('meterDb').textContent = db === -Infinity ? '-∞ dB' : `${db.toFixed(1)} dB`;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // --- PCM WAV Encoder (16-bit mono/stereo PCM, clean RIFF header) ---
  function encodeWavFromFloat32(floatSamples, sampleRate) {
    const numSamples = floatSamples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, floatSamples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  function clipToFloat32(clip, padFromBar1 = false) {
    const sr = clip.audioBuffer.sampleRate;
    const raw = clip.audioBuffer.getChannelData(0);
    if (!padFromBar1 || clip.startBeats <= 0.001) return { samples: raw, sampleRate: sr };
    const padSamples = Math.round(beatsToSec(clip.startBeats) * sr);
    const out = new Float32Array(padSamples + raw.length);
    out.set(raw, padSamples);
    return { samples: out, sampleRate: sr };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // --- Playback & Overdub Engine ---
  function stopTransport() {
    if (state.isRecording) finishRecording();
    state.isPlaying = false;
    state.isCountingIn = false;
    $('countdownBanner').style.display = 'none';
    if (state.metroTimer) { clearInterval(state.metroTimer); state.metroTimer = null; }
    if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
    for (const node of state.activePlaybackNodes) {
      try { node.stop(); } catch {}
    }
    state.activePlaybackNodes = [];
    $('playBtn').classList.remove('active');
    $('recBtn').classList.remove('active');
    updatePlayheadVisual();
  }

  function scheduleAllClips(fromBeats, startCtxTime) {
    const ctx = ensureAudioCtx();
    const anySolo = state.tracks.some(t => t.solo);
    const fromSec = beatsToSec(fromBeats);

    for (const trk of state.tracks) {
      if (trk.muted) continue;
      if (anySolo && !trk.solo) continue;

      for (const clip of trk.clips) {
        if (!clip.audioBuffer) continue;
        const clipStartSec = beatsToSec(clip.startBeats);
        const clipEndSec = clipStartSec + clip.audioBuffer.duration;
        if (clipEndSec <= fromSec) continue;

        const src = ctx.createBufferSource();
        src.buffer = clip.audioBuffer;
        const g = ctx.createGain();
        g.gain.value = trk.volume;
        src.connect(g);
        g.connect(ctx.destination);

        if (clipStartSec >= fromSec) {
          const delay = clipStartSec - fromSec;
          src.start(startCtxTime + delay, 0);
        } else {
          const offset = fromSec - clipStartSec;
          src.start(startCtxTime, offset);
        }
        state.activePlaybackNodes.push(src);
      }
    }
  }

  function startMetronomeScheduler() {
    const ctx = ensureAudioCtx();
    const bpb = displayBeatsPerBar();
    state.nextMetroBeat = Math.ceil(state.transportStartBeats - 1e-6);

    const lookahead = () => {
      if (!state.isPlaying) return;
      const now = ctx.currentTime;
      const elapsedSec = now - state.transportStartCtxTime;
      const curBeats = state.transportStartBeats + secToBeats(elapsedSec);
      const aheadBeats = curBeats + secToBeats(0.15);

      while (state.nextMetroBeat <= aheadBeats) {
        if (state.metronomeOn) {
          const beatSecFromStart = beatsToSec(state.nextMetroBeat - state.transportStartBeats);
          const when = state.transportStartCtxTime + beatSecFromStart;
          if (when >= now - 0.02) {
            const isDown = (Math.round(state.nextMetroBeat) % bpb) === 0;
            scheduleClick(Math.max(now, when), isDown, false);
          }
        }
        state.nextMetroBeat++;
      }
    };
    lookahead();
    state.metroTimer = setInterval(lookahead, 40);
  }

  function startPlayheadLoop() {
    const ctx = ensureAudioCtx();
    const tick = () => {
      if (!state.isPlaying) return;
      const elapsed = ctx.currentTime - state.transportStartCtxTime;
      state.playheadBeats = Math.max(0, state.transportStartBeats + secToBeats(elapsed));
      formatLcd(state.playheadBeats);
      updatePlayheadVisual();
      if (state.isRecording) renderRecordingClipPreview();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function startPlayback(fromBeats = state.playheadBeats) {
    stopTransport();
    const ctx = ensureAudioCtx();
    state.isPlaying = true;
    state.transportStartBeats = Math.max(0, fromBeats);
    state.transportStartCtxTime = ctx.currentTime + 0.05;
    scheduleAllClips(state.transportStartBeats, state.transportStartCtxTime);
    startMetronomeScheduler();
    startPlayheadLoop();
    $('playBtn').classList.add('active');
  }

  async function startRecording() {
    if (state.isRecording || state.isCountingIn) {
      stopTransport();
      return;
    }
    if (!state.micStream) {
      await enableMic();
      if (!state.micStream) return;
    }
    const armedTrack = state.tracks.find(t => t.armed) || state.tracks[0];
    if (!armedTrack) return;

    stopTransport();
    const ctx = ensureAudioCtx();
    const punchBeats = barBeatToBeats(state.startBar, state.startBeat);
    state.playheadBeats = punchBeats;
    formatLcd(punchBeats);
    updatePlayheadVisual();

    const bpb = displayBeatsPerBar();
    const countBeats = state.countInBars * bpb;
    const countSec = beatsToSec(countBeats);
    const startCtx = ctx.currentTime + 0.08;
    const punchCtxTime = startCtx + countSec;

    $('recBtn').classList.add('active');

    if (countBeats > 0) {
      state.isCountingIn = true;
      const banner = $('countdownBanner');
      banner.style.display = 'block';
      $('countdownSub').textContent = `COUNT-IN → BAR ${state.startBar}.${state.startBeat}`;

      for (let i = 0; i < countBeats; i++) {
        const clickTime = startCtx + beatsToSec(i);
        scheduleClick(clickTime, i % bpb === 0, true);
        const delayMs = Math.max(0, (clickTime - ctx.currentTime) * 1000);
        const beatNum = (i % bpb) + 1;
        setTimeout(() => {
          if (state.isCountingIn) $('countdownNum').textContent = String(beatNum);
        }, delayMs);
      }

      setTimeout(() => {
        if (!state.isCountingIn) return;
        state.isCountingIn = false;
        banner.style.display = 'none';
        beginActualCapture(armedTrack, punchBeats, punchCtxTime);
      }, Math.max(0, (punchCtxTime - ctx.currentTime) * 1000));
    } else {
      beginActualCapture(armedTrack, punchBeats, startCtx);
    }
  }

  function beginActualCapture(track, punchBeats, startCtxTime) {
    const ctx = ensureAudioCtx();
    state.isPlaying = true;
    state.isRecording = true;
    state.transportStartBeats = punchBeats;
    state.transportStartCtxTime = Math.max(ctx.currentTime, startCtxTime);
    state.recChunks = [];
    state.recSampleRate = ctx.sampleRate;
    state.recTrackId = track.id;
    state.recStartBeats = punchBeats;

    // Create placeholder recording clip
    const clipId = `clip-${state.nextClipNum++}`;
    const bb = beatsToBarBeat(punchBeats);
    const tempClip = {
      id: clipId,
      name: `${track.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_Bar${bb.bar}`,
      startBeats: punchBeats,
      durationSec: 0,
      audioBuffer: null,
      recording: true,
    };
    track.clips.push(tempClip);
    state.recClipId = clipId;
    state.selectedClipId = clipId;

    // Capture raw Float32 PCM using ScriptProcessorNode (universal across file:// & localhost)
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0; // prevent live feedback howl
    proc.onaudioprocess = (e) => {
      if (!state.isRecording) return;
      const input = e.inputBuffer.getChannelData(0);
      state.recChunks.push(new Float32Array(input));
    };
    state.micSource.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    state.recorderNode = proc;
    state.monitorGain = silentGain;

    // Play existing clips underneath for overdubbing!
    scheduleAllClips(punchBeats, state.transportStartCtxTime);
    startMetronomeScheduler();
    renderTracks();
    startPlayheadLoop();
    log(`Recording started on "${track.name}" at Bar ${bb.bar}.${bb.beat} (${state.bpm} BPM).`);
  }

  function finishRecording() {
    state.isRecording = false;
    if (state.recorderNode) {
      try { state.micSource.disconnect(state.recorderNode); } catch {}
      try { state.recorderNode.disconnect(); } catch {}
      state.recorderNode = null;
    }
    if (state.monitorGain) {
      try { state.monitorGain.disconnect(); } catch {}
      state.monitorGain = null;
    }

    const track = state.tracks.find(t => t.id === state.recTrackId);
    const clip = track?.clips.find(c => c.id === state.recClipId);
    if (!clip) return;

    const totalLen = state.recChunks.reduce((s, c) => s + c.length, 0);
    if (totalLen < 512) {
      track.clips = track.clips.filter(c => c.id !== clip.id);
      renderTracks();
      return;
    }

    const merged = new Float32Array(totalLen);
    let off = 0;
    for (const c of state.recChunks) { merged.set(c, off); off += c.length; }

    // Apply input latency compensation by trimming leading latencyMs samples
    const trimSamples = Math.min(Math.floor(merged.length * 0.25), Math.round((state.latencyMs / 1000) * state.recSampleRate));
    const trimmed = trimSamples > 0 ? merged.subarray(trimSamples) : merged;

    const ctx = ensureAudioCtx();
    const audioBuffer = ctx.createBuffer(1, trimmed.length, state.recSampleRate);
    audioBuffer.copyToChannel(trimmed, 0);

    clip.audioBuffer = audioBuffer;
    clip.durationSec = audioBuffer.duration;
    clip.recording = false;

    const bb = beatsToBarBeat(clip.startBeats);
    log(`Recorded "${clip.name}" (${clip.durationSec.toFixed(2)}s, starts Bar ${bb.bar}.${bb.beat}, latency comp -${state.latencyMs}ms).`);
    renderTracks();
    updateInspector();
  }

  // --- Timeline, Ruler & Waveform Rendering ---
  function totalTimelineWidth() {
    return state.totalBars * displayBeatsPerBar() * state.pxPerBeat;
  }

  function renderRuler() {
    const canvas = $('rulerCanvas');
    const width = totalTimelineWidth();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = 32 * dpr;
    canvas.style.width = `${width}px`;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#171a21';
    ctx.fillRect(0, 0, width, 32);

    const bpb = displayBeatsPerBar();
    const totalBeats = state.totalBars * bpb;

    // Highlight current Start Bar/Beat marker
    const startX = barBeatToBeats(state.startBar, state.startBeat) * state.pxPerBeat;
    ctx.fillStyle = 'rgba(255, 71, 87, 0.22)';
    ctx.fillRect(startX, 0, 8, 32);
    ctx.fillStyle = '#ff4757';
    ctx.fillRect(startX, 0, 2, 32);

    for (let b = 0; b <= totalBeats; b++) {
      const x = b * state.pxPerBeat;
      const isBar = b % bpb === 0;
      ctx.strokeStyle = isBar ? '#3d465a' : '#252b38';
      ctx.beginPath();
      ctx.moveTo(x + 0.5, isBar ? 0 : 18);
      ctx.lineTo(x + 0.5, 32);
      ctx.stroke();

      if (isBar) {
        const barNum = Math.floor(b / bpb) + 1;
        ctx.fillStyle = '#a8b3c7';
        ctx.font = '11px Consolas, monospace';
        ctx.fillText(String(barNum), x + 5, 13);
      }
    }
  }

  function drawGridBackground(laneEl) {
    const bpb = displayBeatsPerBar();
    const beatPx = state.pxPerBeat;
    const barPx = beatPx * bpb;
    laneEl.style.width = `${totalTimelineWidth()}px`;
    laneEl.style.backgroundImage = `
      repeating-linear-gradient(90deg, rgba(255,255,255,0.06) 0, rgba(255,255,255,0.06) 1px, transparent 1px, transparent ${barPx}px),
      repeating-linear-gradient(90deg, rgba(255,255,255,0.025) 0, rgba(255,255,255,0.025) 1px, transparent 1px, transparent ${beatPx}px)
    `;
  }

  function drawSamplesWaveform(canvas, data, opts = {}) {
    if (!canvas || !data || data.length === 0) return;
    const width = Math.max(24, Math.round(opts.width || canvas.clientWidth || 120));
    const height = Math.max(32, Math.round(opts.height || canvas.clientHeight || 54));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const mid = height / 2;

    // Subtle center axis
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();

    // Auto-gain visual scaling so quiet acoustic mic takes are still clearly visible (capped at 6x)
    let absPeak = 0;
    const scanStep = Math.max(1, Math.floor(data.length / 4000));
    for (let i = 0; i < data.length; i += scanStep) {
      const a = Math.abs(data[i]);
      if (a > absPeak) absPeak = a;
    }
    const visualGain = absPeak > 0.002 ? Math.min(6, 0.88 / absPeak) : 1;

    const samplesPerPx = data.length / width;
    const color = opts.color || '#6bb3ff';
    const rmsColor = opts.rmsColor || 'rgba(255, 255, 255, 0.45)';

    // Draw Peak envelope (filled bars) + inner RMS core
    ctx.fillStyle = color;
    for (let x = 0; x < width; x++) {
      const start = Math.floor(x * samplesPerPx);
      const end = Math.min(data.length, Math.max(start + 1, Math.floor((x + 1) * samplesPerPx)));
      let min = 0, max = 0, sumSq = 0;
      for (let j = start; j < end; j++) {
        const v = data[j];
        if (v < min) min = v;
        if (v > max) max = v;
        sumSq += v * v;
      }
      const scaledMax = Math.min(1, max * visualGain);
      const scaledMin = Math.max(-1, min * visualGain);
      const topY = mid - scaledMax * (mid - 2);
      const botY = mid - scaledMin * (mid - 2);
      const barH = Math.max(1.5, botY - topY);
      ctx.fillRect(x, topY, 1, barH);

      const rms = Math.min(1, Math.sqrt(sumSq / Math.max(1, end - start)) * visualGain);
      if (rms > 0.01) {
        const rH = Math.max(1, rms * (mid - 2) * 2);
        ctx.fillStyle = rmsColor;
        ctx.fillRect(x, mid - rH / 2, 1, rH);
        ctx.fillStyle = color;
      }
    }
    return absPeak;
  }

  function drawClipWaveform(canvas, audioBuffer, color = '#6bb3ff', explicitWidth = null) {
    if (!audioBuffer) return 0;
    return drawSamplesWaveform(canvas, audioBuffer.getChannelData(0), {
      color,
      rmsColor: 'rgba(255, 255, 255, 0.42)',
      width: explicitWidth || canvas.parentElement?.clientWidth || canvas.clientWidth,
      height: 54,
    });
  }

  function renderRecordingClipPreview() {
    const el = document.querySelector(`.clip[data-clip-id="${state.recClipId}"]`);
    if (!el) return;
    const durBeats = Math.max(0.25, state.playheadBeats - state.recStartBeats);
    const clipW = Math.max(24, Math.round(durBeats * state.pxPerBeat));
    el.style.width = `${clipW}px`;

    // Draw live waveform while recording
    const cnv = el.querySelector('canvas');
    if (cnv && state.recChunks.length > 0) {
      const total = state.recChunks.reduce((s, c) => s + c.length, 0);
      // Downsample on the fly to at most ~clipW*8 points for silky 60fps rendering
      const targetLen = Math.min(total, clipW * 8);
      const preview = new Float32Array(targetLen);
      const stride = total / targetLen;
      let chunkIdx = 0, chunkOff = 0, globalPos = 0;
      for (let i = 0; i < targetLen; i++) {
        const want = Math.floor(i * stride);
        while (chunkIdx < state.recChunks.length - 1 && globalPos + state.recChunks[chunkIdx].length <= want) {
          globalPos += state.recChunks[chunkIdx].length;
          chunkIdx++;
        }
        chunkOff = Math.min(state.recChunks[chunkIdx].length - 1, want - globalPos);
        preview[i] = state.recChunks[chunkIdx][chunkOff];
      }
      drawSamplesWaveform(cnv, preview, {
        color: '#ff6b7a',
        rmsColor: 'rgba(255, 220, 224, 0.55)',
        width: clipW,
        height: 54,
      });
    }
  }

  function updatePlayheadVisual() {
    const x = 250 + state.playheadBeats * state.pxPerBeat;
    $('playheadLine').style.left = `${x}px`;
  }

  function renderTracks() {
    renderRuler();
    const container = $('tracksContainer');
    container.innerHTML = '';

    for (const trk of state.tracks) {
      const row = document.createElement('div');
      row.className = 'track-row';

      // Track Header
      const hdr = document.createElement('div');
      hdr.className = `track-header ${trk.armed ? 'armed' : ''}`;
      hdr.innerHTML = `
        <div class="track-top">
          <input class="track-name" type="text" value="${trk.name}" />
          <div class="track-controls">
            <button class="mini-btn arm ${trk.armed ? 'on' : ''}" title="Arm for Recording">R</button>
            <button class="mini-btn mute ${trk.muted ? 'on' : ''}" title="Mute">M</button>
            <button class="mini-btn solo ${trk.solo ? 'on' : ''}" title="Solo">S</button>
            <button class="mini-btn del-track" title="Delete Track">×</button>
          </div>
        </div>
        <div class="track-role-row">
          <select class="track-role">
            <option value="acoustic_guitar_main" ${trk.role === 'acoustic_guitar_main' ? 'selected' : ''}>Acoustic Main</option>
            <option value="acoustic_guitar_lead" ${trk.role === 'acoustic_guitar_lead' ? 'selected' : ''}>Acoustic Lead</option>
            <option value="ample_rendered" ${trk.role === 'ample_rendered' ? 'selected' : ''}>Ample Rendered</option>
            <option value="ai_generated" ${trk.role === 'ai_generated' ? 'selected' : ''}>AI Studio</option>
            <option value="midi_guide" ${trk.role === 'midi_guide' ? 'selected' : ''}>MIDI Guide</option>
            <option value="vocal_sketch" ${trk.role === 'vocal_sketch' ? 'selected' : ''}>Vocal / Hum</option>
            <option value="backing_track" ${trk.role === 'backing_track' ? 'selected' : ''}>Backing Track</option>
            <option value="percussion_fx" ${trk.role === 'percussion_fx' ? 'selected' : ''}>Perc / FX</option>
          </select>
          <input class="vol-slider" type="range" min="0" max="1" step="0.02" value="${trk.volume}" title="Track Volume" />
        </div>
      `;

      hdr.querySelector('.track-name').addEventListener('change', (e) => { trk.name = e.target.value; });
      hdr.querySelector('.track-role').addEventListener('change', (e) => { trk.role = e.target.value; });
      hdr.querySelector('.vol-slider').addEventListener('input', (e) => { trk.volume = Number(e.target.value); });
      hdr.querySelector('.arm').addEventListener('click', () => {
        state.tracks.forEach(t => { t.armed = (t.id === trk.id); });
        renderTracks();
      });
      hdr.querySelector('.mute').addEventListener('click', () => { trk.muted = !trk.muted; renderTracks(); });
      hdr.querySelector('.solo').addEventListener('click', () => { trk.solo = !trk.solo; renderTracks(); });
      hdr.querySelector('.del-track').addEventListener('click', () => {
        if (state.isRecording && trk.armed) {
          log('Stop recording before deleting the armed track.');
          return;
        }
        if (trk.clips.some(c => c.id === state.selectedClipId)) {
          state.selectedClipId = null;
        }
        const wasArmed = trk.armed;
        const deletedName = trk.name;
        state.tracks = state.tracks.filter(t => t.id !== trk.id);
        if (state.tracks.length === 0) {
          state.tracks.push({
            id: `trk-${state.nextTrackNum++}`,
            name: 'Track 1',
            role: 'acoustic_guitar_main',
            armed: true,
            muted: false,
            solo: false,
            volume: 0.92,
            clips: [],
          });
        } else if (wasArmed) {
          state.tracks[0].armed = true;
        }
        renderTracks();
        updateInspector();
        log(`Deleted track "${deletedName}".`);
      });

      // Track Lane
      const lane = document.createElement('div');
      lane.className = 'track-lane';
      drawGridBackground(lane);

      for (const clip of trk.clips) {
        const clipEl = document.createElement('div');
        clipEl.className = `clip ${clip.id === state.selectedClipId ? 'selected' : ''} ${clip.recording ? 'recording' : ''}`;
        clipEl.dataset.clipId = clip.id;
        const durBeats = clip.audioBuffer ? secToBeats(clip.audioBuffer.duration) : 0.5;
        const clipW = Math.max(24, Math.round(durBeats * state.pxPerBeat));
        clipEl.style.left = `${clip.startBeats * state.pxPerBeat}px`;
        clipEl.style.width = `${clipW}px`;

        const bb = beatsToBarBeat(clip.startBeats);
        const lbl = document.createElement('div');
        lbl.className = 'clip-label';
        lbl.innerHTML = `<span>${clip.name}</span><span>Bar ${bb.bar}.${bb.beat}</span>`;
        const cnv = document.createElement('canvas');
        clipEl.appendChild(lbl);
        clipEl.appendChild(cnv);

        // Select & Drag clip along timeline (snaps to quarter/beat unless Alt held)
        clipEl.addEventListener('mousedown', (ev) => {
          ev.stopPropagation();
          state.selectedClipId = clip.id;
          updateInspector();
          document.querySelectorAll('.clip').forEach(el => el.classList.toggle('selected', el.dataset.clipId === clip.id));
          if (clip.recording) return;

          const startX = ev.clientX;
          const origBeats = clip.startBeats;
          const onMove = (mEv) => {
            const dx = mEv.clientX - startX;
            let nextBeats = Math.max(0, origBeats + dx / state.pxPerBeat);
            if (!mEv.altKey) nextBeats = Math.round(nextBeats * 2) / 2; // snap to half-beat
            clip.startBeats = nextBeats;
            clipEl.style.left = `${clip.startBeats * state.pxPerBeat}px`;
            const nbb = beatsToBarBeat(clip.startBeats);
            lbl.lastElementChild.textContent = `Bar ${nbb.bar}.${nbb.beat}`;
            updateInspector();
          };
          const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });

        lane.appendChild(clipEl);
        if (clip.audioBuffer) {
          drawClipWaveform(cnv, clip.audioBuffer, trk.role.includes('lead') ? '#c4b5fd' : '#6bb3ff', clipW);
        }
      }

      row.appendChild(hdr);
      row.appendChild(lane);
      container.appendChild(row);
    }

    updatePlayheadVisual();
  }

  function findSelectedClip() {
    for (const trk of state.tracks) {
      const clip = trk.clips.find(c => c.id === state.selectedClipId);
      if (clip) return { track: trk, clip };
    }
    return null;
  }

  let auditionNode = null;
  function auditionSelectedClip(startFrac = 0) {
    const found = findSelectedClip();
    if (!found || !found.clip.audioBuffer) return;
    const ctx = ensureAudioCtx();
    if (auditionNode) { try { auditionNode.stop(); } catch {} auditionNode = null; }
    const src = ctx.createBufferSource();
    src.buffer = found.clip.audioBuffer;
    src.connect(ctx.destination);
    const offset = Math.max(0, Math.min(found.clip.audioBuffer.duration - 0.05, startFrac * found.clip.audioBuffer.duration));
    src.start(0, offset);
    auditionNode = src;
  }

  function updateInspector() {
    const found = findSelectedClip();
    if (!found || found.clip.recording) {
      $('noClipHint').style.display = 'block';
      $('clipDetails').style.display = 'none';
      return;
    }
    $('noClipHint').style.display = 'none';
    $('clipDetails').style.display = 'flex';
    const { track, clip } = found;
    const bb = beatsToBarBeat(clip.startBeats);
    $('clipNameInput').value = clip.name;
    $('clipDurText').textContent = `${clip.durationSec.toFixed(2)}s (${secToBeats(clip.durationSec).toFixed(1)} beats)`;
    $('clipStartBarInput').value = bb.bar;
    $('clipStartBeatInput').value = bb.beatFloat;

    if (clip.audioBuffer) {
      const waveCnv = $('clipWaveCanvas');
      const wrapW = Math.max(240, waveCnv.parentElement?.clientWidth - 14 || 280);
      const peak = drawSamplesWaveform(waveCnv, clip.audioBuffer.getChannelData(0), {
        color: track.role.includes('lead') ? '#c4b5fd' : '#6bb3ff',
        rmsColor: 'rgba(255, 255, 255, 0.5)',
        width: wrapW,
        height: 76,
      });
      // Paint detected Ample nuance markers (SLAP, HIT, HP, LS, SI, PM, BND, VIB) directly on waveform!
      if (clip.markers && clip.markers.length > 0 && clip.audioBuffer.duration > 0) {
        const dpr = window.devicePixelRatio || 1;
        const mCtx = waveCnv.getContext('2d');
        mCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        for (const mk of clip.markers) {
          const x = Math.max(1, Math.min(wrapW - 2, (mk.time / clip.audioBuffer.duration) * wrapW));
          mCtx.strokeStyle = mk.color || '#ff4757';
          mCtx.lineWidth = mk.type === 'SLAP' ? 1.5 : 1;
          mCtx.beginPath();
          mCtx.moveTo(x, 0);
          mCtx.lineTo(x, 76);
          mCtx.stroke();
          mCtx.fillStyle = mk.color || '#ff4757';
          mCtx.font = 'bold 8px Consolas, monospace';
          mCtx.fillText(mk.type, Math.min(wrapW - 22, x + 2), mk.type === 'SLAP' || mk.type === 'HIT' ? 10 : 72);
        }
      }
      const db = peak > 1e-5 ? (20 * Math.log10(peak)).toFixed(1) : '-∞';
      $('clipPeakDb').textContent = `Peak: ${db} dB`;
    }
  }

  // --- Session Manifest Builder ---
  function buildSessionManifest() {
    return {
      projectName: state.projectName,
      createdAt: new Date().toISOString(),
      bpm: state.bpm,
      timeSignature: state.timeSig,
      key: state.key,
      tracks: state.tracks.map(t => ({
        id: t.id,
        name: t.name,
        role: t.role,
        volume: t.volume,
        muted: t.muted,
        clips: t.clips.filter(c => c.audioBuffer).map(c => {
          const bb = beatsToBarBeat(c.startBeats);
          return {
            id: c.id,
            name: c.name,
            wavFile: `${c.name}.wav`,
            alignedWavFile: `${c.name}_Bar1Aligned.wav`,
            startBar: bb.bar,
            startBeat: bb.beatFloat,
            startBeatsFromZero: +c.startBeats.toFixed(4),
            startTimeSec: +beatsToSec(c.startBeats).toFixed(4),
            durationSec: +c.durationSec.toFixed(4),
            sampleRate: c.audioBuffer.sampleRate,
          };
        }),
      })),
    };
  }

  async function blobToBase64(blob) {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  // --- Companion Server Integration ---
  async function checkServer() {
    if (window.location.protocol === 'file:') return;
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        const info = await res.json();
        state.serverConnected = true;
        const badge = $('serverBadge');
        badge.textContent = info.reaperReady && info.ampleTemplateReady
          ? 'Suite + Ample Render Ready'
          : 'Suite Server Connected';
        badge.classList.add('connected');
        log('Connected to local Suite Server (workspace save + Ample Guitar M pipeline active).');
        if (!info.reaperReady) log('Note: reaper.exe not detected at default path yet.');
        else if (!info.ampleTemplateReady) log('To enable 1-click Ample audio render: drop a 1-track Ample Guitar M Reaper project into tools/daw-recorder/templates/ample_guitar_template.rpp');
        else log(`Ample Guitar M Reaper renderer ready (${info.ampleTemplate}).`);
        // Auto-load any saved recordings & rendered Ample WAVs for the current project!
        await loadWorkspaceFiles(true);
        await loadAiStudioInfo();
      }
    } catch {}
  }

  async function loadWorkspaceFiles(quiet = false) {
    if (!state.serverConnected) {
      if (!quiet) log('Connect to local Suite Server to load workspace files.');
      return;
    }
    try {
      const res = await fetch(`/api/list-recordings?project=${encodeURIComponent(state.projectName)}`);
      const data = await res.json();
      if (!res.ok || !data.items || data.items.length === 0) {
        if (!quiet) log(`No saved WAVs found yet in recordings/${state.projectName}/.`);
        return;
      }
      const ctx = ensureAudioCtx();
      let added = 0;
      for (const item of data.items) {
        // Avoid duplicating clips already loaded on the timeline
        const alreadyLoaded = state.tracks.some(t => t.clips.some(c => c.sourceRelPath === item.relPath || c.name === item.name));
        if (alreadyLoaded) continue;

        const wavRes = await fetch(`/api/recording-file?path=${encodeURIComponent(item.relPath)}`);
        if (!wavRes.ok) continue;
        const arrBuf = await wavRes.arrayBuffer();
        const audioBuffer = await ctx.decodeAudioData(arrBuf);

        let trk = item.isRendered
          ? state.tracks.find(t => t.role === 'ample_rendered' && t.name === item.name)
          : state.tracks.find(t => t.name === item.trackName || t.role === item.trackRole);

        if (!trk) {
          trk = {
            id: `trk-${state.nextTrackNum++}`,
            name: item.isRendered ? item.name : item.trackName,
            role: item.trackRole,
            armed: false,
            muted: false,
            solo: false,
            volume: 0.92,
            clips: [],
          };
          state.tracks.push(trk);
        }

        const clipId = `clip-${state.nextClipNum++}`;
        trk.clips.push({
          id: clipId,
          name: item.name,
          sourceRelPath: item.relPath,
          startBeats: barBeatToBeats(item.startBar || 1, item.startBeat || 1),
          durationSec: audioBuffer.duration,
          audioBuffer,
          recording: false,
        });
        state.selectedClipId = clipId;
        added++;
      }
      if (added > 0) {
        renderTracks();
        updateInspector();
        log(`Loaded ${added} WAV clip(s) from recordings/${state.projectName}/ onto the timeline.`);
      } else if (!quiet) {
        log(`All workspace WAVs in recordings/${state.projectName}/ are already on the timeline.`);
      }
    } catch (err) {
      log(`Load workspace error: ${err.message}`);
    }
  }

  async function addRenderedWavToTimeline(base64Wav, clipName) {
    const ctx = ensureAudioCtx();
    const bin = atob(base64Wav);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const audioBuffer = await ctx.decodeAudioData(bytes.buffer);

    let ampleTrack = state.tracks.find(t => t.role === 'ample_rendered');
    if (!ampleTrack) {
      ampleTrack = {
        id: `trk-${state.nextTrackNum++}`,
        name: 'Ample Guitar M (Rendered)',
        role: 'ample_rendered',
        armed: false,
        muted: false,
        solo: false,
        volume: 0.95,
        clips: [],
      };
      state.tracks.push(ampleTrack);
    }
    const clipId = `clip-${state.nextClipNum++}`;
    ampleTrack.clips.push({
      id: clipId,
      name: `${clipName}_Ample`,
      startBeats: 0, // Bar-1 aligned from Reaper render
      durationSec: audioBuffer.duration,
      audioBuffer,
      recording: false,
    });
    state.selectedClipId = clipId;
    renderTracks();
    updateInspector();
    log(`Loaded real Ample Guitar M audio onto "${ampleTrack.name}" (${audioBuffer.duration.toFixed(2)}s)! Hit Play to listen.`);
  }

  // --- AI Music Studio (ACE-Step 1.5 + MIDI -> AI) ---
  const aiState = {
    mode: 'midi2ai',
    uploadedMidiBase64: null,
    uploadedMidiName: null,
  };

  async function addAudioBase64ToTrack(base64Data, clipName, trackName, trackRole, startBeats = 0, relPath = null) {
    const ctx = ensureAudioCtx();
    const bin = atob(base64Data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const audioBuffer = await ctx.decodeAudioData(bytes.buffer);

    let trk = state.tracks.find(t => t.role === trackRole);
    if (!trk) {
      trk = {
        id: `trk-${state.nextTrackNum++}`,
        name: trackName,
        role: trackRole,
        armed: false,
        muted: false,
        solo: false,
        volume: 0.92,
        clips: [],
      };
      state.tracks.push(trk);
    }
    const clipId = `clip-${state.nextClipNum++}`;
    trk.clips.push({
      id: clipId,
      name: clipName,
      sourceRelPath: relPath,
      startBeats,
      durationSec: audioBuffer.duration,
      audioBuffer,
      recording: false,
    });
    state.selectedClipId = clipId;
    renderTracks();
    updateInspector();
    const scroller = $('tracksScroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
    return { trk, audioBuffer };
  }

  async function loadAiStudioInfo() {
    if (!state.serverConnected) return;
    try {
      const res = await fetch(`/api/ai/info?project=${encodeURIComponent(state.projectName)}`);
      if (!res.ok) return;
      const data = await res.json();
      const sel = $('aiScoreSelect');
      if (sel && Array.isArray(data.scoreFiles)) {
        const prev = sel.value;
        sel.innerHTML = '<option value="">-- Pick workspace MIDI / MusicXML --</option>';
        for (const f of data.scoreFiles) {
          const opt = document.createElement('option');
          opt.value = f;
          opt.textContent = f;
          sel.appendChild(opt);
        }
        if (prev && data.scoreFiles.includes(prev)) sel.value = prev;
        else if (data.scoreFiles.length > 0) sel.value = data.scoreFiles[0];
      }
      const pill = $('aiTokenStatus');
      if (pill) {
        if (data.hasSavedToken || ($('aiHfTokenInput')?.value || '').trim()) {
          pill.textContent = 'Token Saved';
          pill.classList.add('ok');
        } else {
          pill.textContent = 'Free Token Needed';
          pill.classList.remove('ok');
        }
      }
    } catch {}
  }

  function updateAiModeUI() {
    const m = aiState.mode;
    document.querySelectorAll('#aiModeTabs .ai-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === m);
    });
    if ($('aiMidiSection')) $('aiMidiSection').style.display = m === 'midi2ai' ? 'flex' : 'none';
    if ($('aiRepaintSection')) $('aiRepaintSection').style.display = m === 'repaint' ? 'flex' : 'none';
    if ($('aiFidelityWrap')) $('aiFidelityWrap').style.display = (m === 'midi2ai' || m === 'cover') ? 'inline-flex' : 'none';
    if ($('aiPreviewMidiBtn')) $('aiPreviewMidiBtn').style.display = m === 'midi2ai' ? 'inline-flex' : 'none';

    const genBtn = $('aiGenerateBtn');
    if (genBtn) {
      const labels = {
        midi2ai: '✨ Render MIDI → AI Studio Audio',
        cover: '✨ Cover Selected Clip with AI Band',
        text2music: '✨ Generate AI Song (Suno Mode)',
        repaint: '✨ Repaint Selected Clip Range',
      };
      genBtn.textContent = labels[m] || '✨ Generate AI Studio Audio';
    }
  }

  async function runMidiGuideSynth() {
    if (!state.serverConnected) {
      log('Start Suite Server (node tools/daw-recorder/server.mjs) to synthesize MIDI/MusicXML.');
      return;
    }
    const scorePath = $('aiScoreSelect')?.value || '';
    if (!scorePath && !aiState.uploadedMidiBase64) {
      log('Pick a workspace MIDI/MusicXML from the dropdown or upload a .mid/.musicxml file first.');
      return;
    }
    const btn = $('aiPreviewMidiBtn');
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ Synthesizing MIDI Guide...';
    try {
      const res = await fetch('/api/ai/synth-midi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: state.projectName,
          scorePath: aiState.uploadedMidiBase64 ? null : scorePath,
          fileBase64: aiState.uploadedMidiBase64,
          filename: aiState.uploadedMidiName,
          timbre: $('aiTimbreSelect')?.value || 'ensemble',
          bpm: state.bpm,
          durationSec: Number($('aiDurationInput')?.value || 60),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'MIDI synth failed');
      const { audioBuffer } = await addAudioBase64ToTrack(
        data.audioBase64,
        data.clipName,
        'MIDI Guide Synth',
        'midi_guide',
        0,
        data.relPath
      );
      log(`MIDI Guide rendered (${data.noteCount} notes, ${data.bpm} BPM, ${audioBuffer.duration.toFixed(2)}s) → ${data.relPath}. Hit Play to audition!`);
    } catch (err) {
      log(`MIDI Guide error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  }

  function setAiBanner(text, kind = '') {
    const el = $('aiStatusBanner');
    if (!el) return;
    if (!text) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.className = `ai-status-banner ${kind}`.trim();
    el.textContent = text;
  }

  async function runAiGeneration() {
    if (!state.serverConnected) {
      setAiBanner('Start Suite Server (node tools/daw-recorder/server.mjs) to run AI Music Studio.', 'err');
      log('Start Suite Server (node tools/daw-recorder/server.mjs) to run AI Music Studio.');
      return;
    }
    const mode = aiState.mode;
    const backend = $('aiBackendSelect')?.value || 'custom';
    const customUrl = ($('aiCustomUrlInput')?.value || '').trim();
    if (backend === 'custom' && !customUrl) {
      setAiBanner('Paste your Free Google Colab Gradio URL (https://xxxx.gradio.live) above, or switch Backend to "ACE-Step Jam Turbo" for New Song!', 'err');
      return;
    }
    if (customUrl) {
      try { localStorage.setItem('daw_ai_custom_url', customUrl); } catch {}
    }
    const payload = {
      projectName: state.projectName,
      mode,
      backend,
      customUrl,
      hfToken: ($('aiHfTokenInput')?.value || '').trim(),
      prompt: ($('aiPromptInput')?.value || '').trim(),
      lyrics: ($('aiLyricsInput')?.value || '').trim(),
      instrumental: Boolean($('aiInstrumentalCheck')?.checked),
      bpm: state.bpm,
      key: state.key,
      timeSignature: state.timeSig,
      durationSec: Number($('aiDurationInput')?.value || 20),
      coverStrength: Number($('aiCoverStrength')?.value || 0.78),
      timbre: $('aiTimbreSelect')?.value || 'ensemble',
      repaintStartSec: Number($('aiRepaintStart')?.value || 0),
      repaintEndSec: Number($('aiRepaintEnd')?.value || 8),
    };

    let targetStartBeats = 0;
    if (mode === 'cover' || mode === 'repaint') {
      const found = findSelectedClip();
      if (!found) {
        setAiBanner('Click/select a clip on the timeline first before running Cover Clip or Repaint!', 'err');
        log('Select a recorded/imported clip on the timeline first for Cover or Repaint mode.');
        return;
      }
      targetStartBeats = found.clip.startBeats || 0;
      const { samples, sampleRate } = clipToFloat32(found.clip, false);
      payload.sourceAudioBase64 = await blobToBase64(encodeWavFromFloat32(samples, sampleRate));
      payload.clipName = found.clip.name;
      payload.durationSec = Math.min(120, Math.max(8, Math.ceil(found.clip.durationSec)));
    } else if (mode === 'midi2ai') {
      const scorePath = $('aiScoreSelect')?.value || '';
      if (!scorePath && !aiState.uploadedMidiBase64) {
        setAiBanner('Pick a workspace MIDI/MusicXML from the dropdown or upload one first.', 'err');
        log('Pick a workspace MIDI/MusicXML from the dropdown or upload one for MIDI → AI mode.');
        return;
      }
      payload.scorePath = aiState.uploadedMidiBase64 ? null : scorePath;
      payload.fileBase64 = aiState.uploadedMidiBase64;
      payload.filename = aiState.uploadedMidiName;
    }

    const genBtn = $('aiGenerateBtn');
    const orig = genBtn.textContent;
    genBtn.disabled = true;
    genBtn.textContent = '⏳ Generating AI Audio on GPU (15–60s)...';
    setAiBanner(`⏳ Running [${mode}] on ${backend} (${payload.bpm} BPM, Key ${payload.key}, ${payload.durationSec}s)...`);
    log(`AI Studio [${mode}] starting via ${payload.backend} (${payload.bpm} BPM, Key ${payload.key}, ${payload.durationSec}s)...`);

    try {
      const res = await fetch('/api/ai/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI generation failed');

      const { audioBuffer } = await addAudioBase64ToTrack(
        data.audioBase64,
        data.clipName,
        'AI Studio (ACE-Step)',
        'ai_generated',
        targetStartBeats,
        data.relPath
      );
      if (payload.hfToken) {
        const pill = $('aiTokenStatus');
        if (pill) { pill.textContent = 'Token Saved'; pill.classList.add('ok'); }
      }
      setAiBanner(`✅ Done! Added "${data.clipName}" (${audioBuffer.duration.toFixed(1)}s) onto the AI Studio track.`, 'ok');
      log(`✨ AI Studio audio ready (${audioBuffer.duration.toFixed(2)}s) → ${data.relPath}`);
      if (data.guideRelPath) log(`   MIDI guide saved: ${data.guideRelPath}`);
    } catch (err) {
      setAiBanner(`❌ ${err.message}`, 'err');
      log(`AI Studio error: ${err.message}`);
      const det = document.querySelector('.ai-settings');
      if (det) det.open = true;
    } finally {
      genBtn.disabled = false;
      genBtn.textContent = orig;
    }
  }

  async function saveClipAndCallServer(endpoint) {
    const found = findSelectedClip();
    if (!found) return;
    if (!state.serverConnected) {
      log('Standalone HTML mode: run "node tools/daw-recorder/server.mjs" and open http://localhost:3456 for one-click Ample Guitar generation, or use Download WAV buttons above.');
      return;
    }
    const { track, clip } = found;
    const bb = beatsToBarBeat(clip.startBeats);
    const { samples, sampleRate } = clipToFloat32(clip, false);
    const wavBlob = encodeWavFromFloat32(samples, sampleRate);
    const wavBase64 = await blobToBase64(wavBlob);

    log(`Uploading "${clip.name}" (Bar ${bb.bar}.${bb.beat}, ${state.bpm} BPM) to ${endpoint}...`);
    const btns = [$('saveAnalyzeBtn'), $('genRifferBtn'), $('renderAmpleBtn')];
    const origRenderText = $('renderAmpleBtn').textContent;
    btns.forEach(b => { if (b) b.disabled = true; });
    if (endpoint === '/api/render-ample') {
      $('renderAmpleBtn').textContent = '⏳ Rendering via Reaper + Ample...';
    }
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: state.projectName,
          bpm: state.bpm,
          timeSignature: state.timeSig,
          key: state.key,
          trackName: track.name,
          trackRole: track.role,
          clipName: clip.name,
          startBar: bb.bar,
          startBeat: bb.beatFloat,
          startTimeSec: beatsToSec(clip.startBeats),
          scorePath: $('scorePathInput').value.trim() || null,
          nuanceOptions: {
            slapSensitivity: Number($('slapSensInput')?.value || 1.0),
            dynamics: Number($('dynInput')?.value || 1.0),
            legatoSensitivity: Number($('legatoSensInput')?.value || 1.0),
            fxLevel: Number($('fxLevelInput')?.value || 1.0),
          },
          wavBase64,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        log(`Server error: ${data.error || res.statusText}`);
        alert(`Ample Render Error:\n${data.error || res.statusText}`);
        return;
      }
      if (data.markers) {
        clip.markers = data.markers;
        updateInspector();
      }
      if (data.analysis) {
        const c = data.analysis.counts;
        const vp = data.analysis.velocityProfile;
        log(`DSP Analysis Complete for "${clip.name}" (Vel: ${vp.min}–${vp.max}, med ${vp.median}):`);
        log(`  Onsets=${c.totalOnsets} | Pitched=${c.pitchedNotes} | Slaps=${c.slaps} | BodyHits=${c.bodyHits} | Scratches=${c.scratches} | SilentPress=${c.silentPresses} | PM=${c.palmMutes} | Bends=${c.bends} | Slides=${c.slides} | HP=${c.hammerPulls} | Vibrato=${c.vibratos}`);
        log(`  Saved WAV: ${data.wavPath}`);
      }
      if (data.outputs) {
        log(`Generated Ample Guitar M Files:`);
        if (data.outputs.griff) log(`  .griff:    ${data.outputs.griff}`);
        if (data.outputs.agmstate) log(`  .agmstate: ${data.outputs.agmstate}`);
        if (data.outputs.midi) log(`  .mid:      ${data.outputs.midi}`);
        if (data.outputs.decisions) log(`  decisions: ${data.outputs.decisions}`);
        if (data.outputs.renderedWav) log(`  rendered:  ${data.outputs.renderedWav}`);
      }
      if (data.renderedWavBase64) {
        await addRenderedWavToTimeline(data.renderedWavBase64, clip.name);
      }
    } catch (err) {
      log(`Request failed: ${err.message}`);
    } finally {
      btns.forEach(b => { if (b) b.disabled = false; });
      $('renderAmpleBtn').textContent = origRenderText;
    }
  }

  async function saveFullSessionToWorkspace() {
    if (!state.serverConnected) {
      log('Standalone mode: downloading session.json manifest instead. Run server.mjs to save directly to workspace.');
      const manifest = buildSessionManifest();
      downloadBlob(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), `${state.projectName}_session.json`);
      return;
    }
    const manifest = buildSessionManifest();
    const files = [];
    for (const trk of state.tracks) {
      for (const clip of trk.clips) {
        if (!clip.audioBuffer) continue;
        const raw = clipToFloat32(clip, false);
        const aligned = clipToFloat32(clip, true);
        files.push({
          filename: `${clip.name}.wav`,
          wavBase64: await blobToBase64(encodeWavFromFloat32(raw.samples, raw.sampleRate)),
        });
        if (clip.startBeats > 0.001) {
          files.push({
            filename: `${clip.name}_Bar1Aligned.wav`,
            wavBase64: await blobToBase64(encodeWavFromFloat32(aligned.samples, aligned.sampleRate)),
          });
        }
      }
    }
    log(`Saving session "${state.projectName}" (${files.length} WAV files + session.json)...`);
    const res = await fetch('/api/save-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectName: state.projectName, manifest, files }),
    });
    const data = await res.json();
    if (!res.ok) log(`Save error: ${data.error}`);
    else log(`Saved session to: ${data.sessionDir}`);
  }

  // --- Wire Up UI Events ---
  $('projectName').addEventListener('change', (e) => { state.projectName = e.target.value.trim() || 'Untitled'; });
  $('bpmInput').addEventListener('change', (e) => {
    state.bpm = Math.max(40, Math.min(240, Number(e.target.value) || 80));
    e.target.value = state.bpm;
    renderTracks();
    formatLcd(state.playheadBeats);
  });
  $('tapTempoBtn').addEventListener('click', () => {
    const now = performance.now();
    state.tapTimes = state.tapTimes.filter(t => now - t < 2500);
    state.tapTimes.push(now);
    if (state.tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < state.tapTimes.length; i++) sum += state.tapTimes[i] - state.tapTimes[i - 1];
      const avgMs = sum / (state.tapTimes.length - 1);
      state.bpm = Math.max(40, Math.min(240, Math.round(60000 / avgMs)));
      $('bpmInput').value = state.bpm;
      renderTracks();
    }
  });
  $('timeSigSelect').addEventListener('change', (e) => { state.timeSig = e.target.value; renderTracks(); });
  $('keySelect').addEventListener('change', (e) => { state.key = e.target.value; });
  $('countInSelect').addEventListener('change', (e) => { state.countInBars = Number(e.target.value); });
  $('latencyInput').addEventListener('change', (e) => { state.latencyMs = Math.max(0, Number(e.target.value) || 0); });
  $('zoomRange').addEventListener('input', (e) => { state.pxPerBeat = Number(e.target.value); renderTracks(); });

  $('metroToggle').addEventListener('click', () => {
    state.metronomeOn = !state.metronomeOn;
    const el = $('metroToggle');
    el.classList.toggle('on', state.metronomeOn);
    el.textContent = state.metronomeOn ? '🔔 Click: ON' : '🔕 Click: OFF';
  });

  $('enableMicBtn').addEventListener('click', () => enableMic($('micSelect').value || null));
  $('micSelect').addEventListener('change', (e) => { if (e.target.value) enableMic(e.target.value); });

  $('jumpStartBtn').addEventListener('click', () => {
    state.startBar = Math.max(1, Number($('startBarInput').value) || 1);
    state.startBeat = Math.max(1, Number($('startBeatInput').value) || 1);
    state.playheadBeats = barBeatToBeats(state.startBar, state.startBeat);
    formatLcd(state.playheadBeats);
    renderRuler();
    updatePlayheadVisual();
    $('tracksScroll').scrollLeft = Math.max(0, state.playheadBeats * state.pxPerBeat - 80);
  });

  $('startBarInput').addEventListener('change', () => $('jumpStartBtn').click());
  $('startBeatInput').addEventListener('change', () => $('jumpStartBtn').click());

  $('rewindBtn').addEventListener('click', () => {
    state.startBar = 1; state.startBeat = 1;
    $('startBarInput').value = 1; $('startBeatInput').value = 1;
    state.playheadBeats = 0;
    formatLcd(0); renderRuler(); updatePlayheadVisual();
    $('tracksScroll').scrollLeft = 0;
  });

  $('playBtn').addEventListener('click', () => {
    if (state.isPlaying) stopTransport();
    else startPlayback(barBeatToBeats(state.startBar, state.startBeat));
  });
  $('recBtn').addEventListener('click', () => startRecording());
  $('stopBtn').addEventListener('click', () => stopTransport());

  // Click ruler to jump playhead & set Start Bar/Beat
  $('rulerScroll').addEventListener('mousedown', (e) => {
    const rect = $('rulerScroll').getBoundingClientRect();
    const x = e.clientX - rect.left + $('tracksScroll').scrollLeft;
    const clickedBeats = Math.max(0, Math.round(x / state.pxPerBeat));
    const bb = beatsToBarBeat(clickedBeats);
    state.startBar = bb.bar;
    state.startBeat = bb.beat;
    state.playheadBeats = clickedBeats;
    $('startBarInput').value = bb.bar;
    $('startBeatInput').value = bb.beat;
    formatLcd(clickedBeats);
    renderRuler();
    updatePlayheadVisual();
  });

  // Sync horizontal scrolling between ruler & tracks
  $('tracksScroll').addEventListener('scroll', () => {
    $('rulerScroll').scrollLeft = $('tracksScroll').scrollLeft;
  });

  $('addTrackBtn').addEventListener('click', () => {
    const n = state.nextTrackNum++;
    state.tracks.push({
      id: `trk-${n}`, name: `Track ${n}`, role: 'acoustic_guitar_lead',
      armed: false, muted: false, solo: false, volume: 0.9, clips: [],
    });
    renderTracks();
  });

  $('clipWaveCanvas').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    auditionSelectedClip(frac);
  });

  // Inspector clip edits & downloads
  $('clipNameInput').addEventListener('change', (e) => {
    const found = findSelectedClip();
    if (found) { found.clip.name = e.target.value.trim() || found.clip.name; renderTracks(); }
  });
  const updateClipPos = () => {
    const found = findSelectedClip();
    if (!found) return;
    const bar = Math.max(1, Number($('clipStartBarInput').value) || 1);
    const beat = Math.max(1, Number($('clipStartBeatInput').value) || 1);
    found.clip.startBeats = barBeatToBeats(bar, beat);
    renderTracks();
  };
  $('clipStartBarInput').addEventListener('change', updateClipPos);
  $('clipStartBeatInput').addEventListener('change', updateClipPos);

  $('dlClipRawBtn').addEventListener('click', () => {
    const found = findSelectedClip();
    if (!found) return;
    const { samples, sampleRate } = clipToFloat32(found.clip, false);
    downloadBlob(encodeWavFromFloat32(samples, sampleRate), `${found.clip.name}.wav`);
    log(`Downloaded ${found.clip.name}.wav`);
  });

  $('dlClipAlignedBtn').addEventListener('click', () => {
    const found = findSelectedClip();
    if (!found) return;
    const { samples, sampleRate } = clipToFloat32(found.clip, true);
    downloadBlob(encodeWavFromFloat32(samples, sampleRate), `${found.clip.name}_Bar1Aligned.wav`);
    log(`Downloaded Bar-1 aligned ${found.clip.name}_Bar1Aligned.wav (Reaper ready).`);
  });

  // Nuance slider live readouts
  for (const [inp, lbl] of [['slapSensInput', 'slapSensVal'], ['dynInput', 'dynVal'], ['legatoSensInput', 'legatoSensVal'], ['fxLevelInput', 'fxLevelVal']]) {
    $(inp)?.addEventListener('input', (e) => { $(lbl).textContent = Number(e.target.value).toFixed(1); });
  }

  $('saveAnalyzeBtn').addEventListener('click', () => saveClipAndCallServer('/api/analyze-clip'));
  $('genRifferBtn').addEventListener('click', () => saveClipAndCallServer('/api/generate-ample'));
  $('renderAmpleBtn').addEventListener('click', () => saveClipAndCallServer('/api/render-ample'));

  $('deleteClipBtn').addEventListener('click', () => {
    const found = findSelectedClip();
    if (!found) return;
    found.track.clips = found.track.clips.filter(c => c.id !== found.clip.id);
    state.selectedClipId = null;
    renderTracks();
    updateInspector();
  });

  $('loadWorkspaceBtn').addEventListener('click', () => loadWorkspaceFiles(false));
  $('saveSessionBtn').addEventListener('click', saveFullSessionToWorkspace);

  // AI Music Studio listeners
  document.querySelectorAll('#aiModeTabs .ai-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      aiState.mode = btn.dataset.mode;
      updateAiModeUI();
    });
  });
  document.querySelectorAll('.ai-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      if ($('aiPromptInput')) $('aiPromptInput').value = chip.dataset.prompt || '';
      if ((chip.dataset.prompt || '').toLowerCase().includes('vocal')) {
        if ($('aiInstrumentalCheck')) $('aiInstrumentalCheck').checked = false;
        if ($('aiLyricsWrap')) $('aiLyricsWrap').style.display = 'flex';
      }
    });
  });
  $('aiInstrumentalCheck')?.addEventListener('change', (e) => {
    if ($('aiLyricsWrap')) $('aiLyricsWrap').style.display = e.target.checked ? 'none' : 'flex';
  });
  $('aiCoverStrength')?.addEventListener('input', (e) => {
    if ($('aiCoverStrengthVal')) $('aiCoverStrengthVal').textContent = Number(e.target.value).toFixed(2);
  });
  const syncBackendFields = () => {
    const val = $('aiBackendSelect')?.value || 'custom';
    if ($('aiCustomUrlWrap')) $('aiCustomUrlWrap').style.display = val === 'custom' ? 'flex' : 'none';
    if ($('aiHfTokenWrap')) $('aiHfTokenWrap').style.display = val !== 'custom' ? 'flex' : 'none';
  };
  $('aiBackendSelect')?.addEventListener('change', syncBackendFields);
  try {
    const savedUrl = localStorage.getItem('daw_ai_custom_url');
    if (savedUrl && $('aiCustomUrlInput')) $('aiCustomUrlInput').value = savedUrl;
  } catch {}
  syncBackendFields();
  $('aiMidiFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    aiState.uploadedMidiBase64 = await blobToBase64(file);
    aiState.uploadedMidiName = file.name;
    const badge = $('aiMidiFileBadge');
    if (badge) {
      badge.style.display = 'block';
      badge.textContent = `Uploaded score: ${file.name} (ready for MIDI Guide or MIDI → AI)`;
    }
    log(`Loaded "${file.name}" into AI Studio MIDI → AI slot.`);
    e.target.value = '';
  });
  $('aiScoreSelect')?.addEventListener('change', () => {
    if ($('aiScoreSelect').value) {
      aiState.uploadedMidiBase64 = null;
      aiState.uploadedMidiName = null;
      if ($('aiMidiFileBadge')) $('aiMidiFileBadge').style.display = 'none';
    }
  });
  $('aiPreviewMidiBtn')?.addEventListener('click', runMidiGuideSynth);
  $('aiGenerateBtn')?.addEventListener('click', runAiGeneration);
  updateAiModeUI();
  $('dlSessionJsonBtn').addEventListener('click', () => {
    const manifest = buildSessionManifest();
    downloadBlob(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), `${state.projectName}_session.json`);
  });

  // Import existing backing WAV/MP3 onto the armed track at the current Start Bar!
  $('importAudioInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ctx = ensureAudioCtx();
      const arrBuf = await file.arrayBuffer();
      const audioBuffer = await ctx.decodeAudioData(arrBuf);
      const armed = state.tracks.find(t => t.armed) || state.tracks[0];
      const startBeats = barBeatToBeats(state.startBar, state.startBeat);
      const clipId = `clip-${state.nextClipNum++}`;
      const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
      armed.clips.push({
        id: clipId, name: baseName, startBeats, durationSec: audioBuffer.duration, audioBuffer, recording: false,
      });
      state.selectedClipId = clipId;
      renderTracks();
      updateInspector();
      log(`Imported "${file.name}" (${audioBuffer.duration.toFixed(2)}s) onto "${armed.name}" at Bar ${state.startBar}.${state.startBeat}.`);
    } catch (err) {
      log(`Import error: ${err.message}`);
    }
    e.target.value = '';
  });

  // Keyboard shortcuts (Space = Play/Stop, R = Record, Home = Bar 1, Backspace/Delete = Delete Selected Clip)
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); $('playBtn').click(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); $('recBtn').click(); }
    else if (e.code === 'Home') { e.preventDefault(); $('rewindBtn').click(); }
    else if (e.key === 'Backspace' || e.key === 'Delete') {
      const found = findSelectedClip();
      if (found && !found.clip.recording) {
        e.preventDefault();
        $('deleteClipBtn').click();
        log(`Deleted clip "${found.clip.name}".`);
      }
    }
  });

  // Initial render
  renderTracks();
  formatLcd(0);
  checkServer();
})();

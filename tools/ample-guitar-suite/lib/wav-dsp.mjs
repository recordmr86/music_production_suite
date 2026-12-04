import fs from 'fs';

/**
 * Pure-Node.js Acoustic Guitar WAV DSP Analyzer.
 * Zero external dependencies — parses 16/24/32-bit PCM & 32-bit float WAVs,
 * computes STFT multi-band spectral features, YIN pitch contours, onset flux,
 * and classifies acoustic guitar articulations & noises for Ample Guitar M.
 */

export function readWav(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Not a valid RIFF/WAVE file: ${filePath}`);
  }

  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(offset + 8),
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        byteRate: buf.readUInt32LE(offset + 16),
        blockAlign: buf.readUInt16LE(offset + 20),
        bitsPerSample: buf.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(size, buf.length - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }

  if (!fmt || dataOffset < 0) {
    throw new Error(`Missing fmt or data chunk in WAV: ${filePath}`);
  }

  const bytesPerSample = fmt.bitsPerSample / 8;
  const numFrames = Math.floor(dataSize / fmt.blockAlign);
  const mono = new Float32Array(numFrames);
  const ch = fmt.channels;

  for (let i = 0; i < numFrames; i++) {
    let sum = 0;
    const framePos = dataOffset + i * fmt.blockAlign;
    for (let c = 0; c < ch; c++) {
      const p = framePos + c * bytesPerSample;
      let sample = 0;
      if (fmt.audioFormat === 3 && fmt.bitsPerSample === 32) {
        sample = buf.readFloatLE(p);
      } else if (fmt.bitsPerSample === 16) {
        sample = buf.readInt16LE(p) / 32768;
      } else if (fmt.bitsPerSample === 24) {
        let v = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sample = v / 8388608;
      } else if (fmt.bitsPerSample === 32) {
        sample = buf.readInt32LE(p) / 2147483648;
      } else {
        throw new Error(`Unsupported WAV format: format=${fmt.audioFormat}, bits=${fmt.bitsPerSample}`);
      }
      sum += sample;
    }
    mono[i] = sum / ch;
  }

  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    durationSec: numFrames / fmt.sampleRate,
    samples: mono,
  };
}

// Precomputed Radix-2 Cooley-Tukey FFT
function createFFT(size) {
  const cosTable = new Float64Array(size / 2);
  const sinTable = new Float64Array(size / 2);
  const bitRev = new Uint32Array(size);
  const bits = Math.log2(size) | 0;

  for (let i = 0; i < size / 2; i++) {
    const angle = (-2 * Math.PI * i) / size;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }
  for (let i = 0; i < size; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }

  const re = new Float64Array(size);
  const im = new Float64Array(size);

  return function magnitudeSpectrum(windowedFrame, outMag) {
    for (let i = 0; i < size; i++) {
      const j = bitRev[i];
      re[j] = windowedFrame[i];
      im[j] = 0;
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1;
      const step = size / len;
      for (let i = 0; i < size; i += len) {
        for (let k = 0; k < half; k++) {
          const idx = k * step;
          const wr = cosTable[idx];
          const wi = sinTable[idx];
          const uRe = re[i + k];
          const uIm = im[i + k];
          const vRe = re[i + k + half] * wr - im[i + k + half] * wi;
          const vIm = re[i + k + half] * wi + im[i + k + half] * wr;
          re[i + k] = uRe + vRe;
          im[i + k] = uIm + vIm;
          re[i + k + half] = uRe - vRe;
          im[i + k + half] = uIm - vIm;
        }
      }
    }
    const halfN = size >> 1;
    for (let i = 0; i < halfN; i++) {
      outMag[i] = Math.hypot(re[i], im[i]);
    }
  };
}

// Fast YIN fundamental frequency estimator (guitar range 75 Hz – 1100 Hz)
function estimatePitchYIN(samples, start, frameLen, sampleRate) {
  const minFreq = 75;
  const maxFreq = 1100;
  const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxTau = Math.min(Math.floor(frameLen / 2), Math.floor(sampleRate / minFreq));
  if (maxTau <= minTau) return { f0: 0, confidence: 0 };

  const diff = new Float64Array(maxTau + 1);
  const halfLen = frameLen - maxTau;
  for (let tau = 1; tau <= maxTau; tau++) {
    let sum = 0;
    for (let j = 0; j < halfLen; j++) {
      const d = samples[start + j] - samples[start + j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float64Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 1e-12 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Find first local minimum below threshold (0.22) or global minimum in guitar range
  const threshold = 0.22;
  let bestTau = -1;
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmndf[tau] < threshold && cmndf[tau] <= cmndf[tau - 1] && cmndf[tau] <= cmndf[tau + 1]) {
      bestTau = tau;
      break;
    }
  }
  if (bestTau < 0) {
    let minVal = 1.0;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
  }

  if (bestTau <= 0) return { f0: 0, confidence: 0 };

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > 1 && bestTau < maxTau) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-12) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  const confidence = Math.max(0, Math.min(1, 1 - cmndf[bestTau]));
  return { f0: sampleRate / refinedTau, confidence };
}

function hzToMidi(hz) {
  return hz > 0 ? 69 + 12 * Math.log2(hz / 440) : 0;
}

function midiToName(midi) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const r = Math.round(midi);
  return `${names[((r % 12) + 12) % 12]}${Math.floor(r / 12) - 1}`;
}

const KEY_TO_SCALE_PCS = (() => {
  const roots = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  const maj = [0, 2, 4, 5, 7, 9, 11];
  const min = [0, 2, 3, 5, 7, 8, 10];
  const map = {};
  for (const [k, r] of Object.entries(roots)) {
    map[k] = new Set(maj.map(i => (r + i) % 12));
    map[`${k}m`] = new Set(min.map(i => (r + i) % 12));
  }
  return map;
})();

/**
 * Polyphonic Acoustic Guitar Pitch Detector (MIDI 40 E2 .. MIDI 74 D5)
 * Uses 8192-point FFT (5.38 Hz bin resolution!) + exact FFT-bin local peak check +
 * separate Bass-String Pass (raw spectrum) + Treble-Compensated Matching Pursuit
 * so bass C3/F2, inner E3/F3/G3/A3, and treble C4/D4/E4 all come through accurately
 * without octave-up (C5/D5/E5) or subharmonic (G2/A2) ghosts!
 */
function detectPolyphonicGuitarPitches(samples, onsetSample, sampleRate, fft8192, hann8192, keyScalePcs = null) {
  const N = 8192;
  const start = Math.max(0, Math.min(samples.length - N, onsetSample + Math.round(0.006 * sampleRate)));
  if (start < 0 || start + N > samples.length) return [];

  const winFrame = new Float64Array(N);
  for (let i = 0; i < N; i++) winFrame[i] = samples[start + i] * hann8192[i];

  const rawMag = new Float64Array(N >> 1);
  fft8192(winFrame, rawMag);

  const binHz = sampleRate / N; // 5.38 Hz @ 44.1 kHz
  const halfN = N >> 1;

  // Parabolic-interpolated local FFT peak finder with strict cent tolerance.
  // Eliminates bin-bleeding between adjacent low-string semitones (e.g. E2/F2, E3/F3)
  // AND rejects acoustic guitar Helmholtz soundhole resonance (~107.7 Hz sitting between G#2 & A2)!
  const peakNear = (arr, hz, maxCents = 34, requireLocalMax = true) => {
    const lo = Math.max(2, Math.floor((hz * 0.955) / binHz));
    const hi = Math.min(halfN - 2, Math.ceil((hz * 1.045) / binHz));
    let best = 0;
    for (let k = lo; k <= hi; k++) {
      const yL = arr[k - 1], yC = arr[k], yR = arr[k + 1];
      if (requireLocalMax && !(yC >= yL && yC >= yR)) continue;
      const denom = yL - 2 * yC + yR;
      const delta = (yC >= yL && yC >= yR && Math.abs(denom) > 1e-12)
        ? Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / denom))
        : 0;
      const trueHz = (k + delta) * binHz;
      const centsOff = Math.abs(1200 * Math.log2(trueHz / hz));
      if (centsOff > maxCents) continue;
      // Smooth Gaussian tuning weight: dead-on string gets 1.0, edge of tolerance gets ~0.6
      const tuneWeight = Math.exp(-0.5 * Math.pow(centsOff / (maxCents * 0.85), 2));
      const weighted = yC * (0.45 + 0.55 * tuneWeight);
      if (weighted > best) best = weighted;
    }
    return best;
  };

  let rawMax = 0;
  for (let k = 1; k < halfN; k++) {
    const hz = k * binHz;
    if (hz >= 75 && hz <= 1800 && rawMag[k] > rawMax) rawMax = rawMag[k];
  }
  if (rawMax < 1e-4) return [];

  // Gentle treble pre-emphasis (only up to ~1.75x so C4/D4/E4 shine without creating C5/D5/E5 harmonic ghosts!)
  const workMag = new Float64Array(halfN);
  let maxSpec = 0;
  for (let k = 1; k < halfN; k++) {
    const hz = k * binHz;
    const preEmph = hz < 200 ? 1.0 : Math.min(1.75, Math.pow(hz / 200, 0.35));
    workMag[k] = rawMag[k] * preEmph;
    if (hz >= 75 && hz <= 2000 && workMag[k] > maxSpec) maxSpec = workMag[k];
  }

  // Partial overtone subtraction (subtracts expected harmonic share, preserving genuine octave strings!)
  const subtractHarmonics = (arr, f0, f0Amp) => {
    const weights = [1.0, 0.55, 0.42, 0.28, 0.16];
    for (let h = 1; h <= weights.length; h++) {
      const hz = f0 * h;
      const lo = Math.max(1, Math.floor((hz * 0.978) / binHz));
      const hi = Math.min(halfN - 1, Math.ceil((hz * 1.022) / binHz));
      const sub = f0Amp * weights[h - 1];
      for (let k = lo; k <= hi; k++) {
        arr[k] = Math.max(0, arr[k] - sub);
      }
    }
  };

  const detected = [];
  const usedMidis = new Set();
  let topScore = 0;

  // PASS 0 — Dedicated Bass-String Pass (E2..D#3, MIDI 40..51) on RAW un-emphasized spectrum.
  // Requires parabolic-accurate fundamental AND true local-max overtone support (a2 or a3),
  // which rejects soundhole Helmholtz cavity booms (~100-116 Hz) & subharmonic ghosts while nailing real C3 & F2!
  let bestBass = null;
  for (let m = 40; m <= 51; m++) {
    const f0 = 440 * Math.pow(2, (m - 69) / 12);
    const a1 = peakNear(rawMag, f0, 32, true);
    if (a1 < rawMax * 0.075) continue;
    const a2 = peakNear(rawMag, f0 * 2, 36, true);
    const a3 = peakNear(rawMag, f0 * 3, 38, true);
    // Reject guitar Helmholtz air-cavity band (98-118 Hz: G2/G#2/A2/A#2) unless coherent 2nd+3rd harmonic series confirms a plucked string!
    if (m >= 43 && m <= 46 && (a2 < a1 * 0.35 || a3 < a1 * 0.08)) continue;
    // Reject subharmonic ghost: if 2*f0 is > 3.6x larger than f0, the real plucked note is an octave up!
    if (a1 < a2 * 0.28) continue;
    if ((a2 + a3 * 0.7) < a1 * 0.08) continue;
    let score = a1 * 1.15 + a2 * 0.55 + a3 * 0.35;
    if (keyScalePcs) score *= keyScalePcs.has(m % 12) ? 1.18 : 0.78;
    if (!bestBass || score > bestBass.score) bestBass = { midi: m, f0, a1, score };
  }
  if (bestBass) {
    detected.push(bestBass);
    usedMidis.add(bestBass.midi);
    topScore = bestBass.score;
    subtractHarmonics(workMag, bestBass.f0, peakNear(workMag, bestBass.f0, 34, false));
  }

  // PASS 1 — Iterative Polyphonic Matching Pursuit across core guitar range (E2..C5, MIDI 40..72)
  for (let iter = 0; iter < 4 && detected.length < 4; iter++) {
    let best = null;
    for (let m = 40; m <= 72; m++) {
      if (usedMidis.has(m)) continue;
      if (usedMidis.has(m - 1) || usedMidis.has(m + 1)) continue;
      if (m >= 68 && usedMidis.has(m - 19)) continue; // suppress 3rd-harmonic ghost (+19st)

      const f0 = 440 * Math.pow(2, (m - 69) / 12);
      const a1 = peakNear(workMag, f0, 34, true);
      if (a1 < maxSpec * 0.075) continue;
      const a2 = peakNear(workMag, f0 * 2, 38, true);
      const a3 = peakNear(workMag, f0 * 3, 40, true);
      const a4 = peakNear(workMag, f0 * 4, 42, false);

      // Anti-subharmonic & Helmholtz cavity check on low strings
      if (m <= 51 && a1 < a2 * 0.28) continue;
      if (m >= 43 && m <= 46 && (a2 < a1 * 0.35 || a3 < a1 * 0.08)) continue;

      const harmonicSupport = a2 + a3 * 0.7;
      if (m < 48 && harmonicSupport < a1 * 0.14) continue;
      if (m >= 48 && harmonicSupport < a1 * 0.08) continue;

      let score = a1 * 1.0 + a2 * 0.62 + a3 * 0.35 + a4 * 0.15;
      // Favor natural acoustic guitar register (C3..G4) over high harmonic overtones (A4..C5)
      if (m >= 60 && m <= 67) score *= 1.18;
      else if (m >= 70) score *= 0.70;
      if (keyScalePcs) score *= keyScalePcs.has(m % 12) ? 1.18 : 0.80;

      if (!best || score > best.score) {
        best = { midi: m, f0, a1, score };
      }
    }

    if (!best) break;
    if (best.score > topScore) topScore = best.score;
    const minRatio = (best.midi >= 60 && best.midi <= 69) ? 0.18 : 0.24;
    if (best.score < topScore * minRatio) break;

    detected.push(best);
    usedMidis.add(best.midi);
    subtractHarmonics(workMag, best.f0, best.a1);
  }

  // PASS 2 — Dedicated Treble Melody & Passing-Tone Pass (C4..G4, MIDI 60..69, catches C4, D4, E4, F4, G4!)
  if (detected.length > 0 && detected.length < 4 && !detected.some(d => d.midi >= 60 && d.midi <= 69)) {
    let bestHigh = null;
    for (let m = 60; m <= 69; m++) {
      if (usedMidis.has(m) || usedMidis.has(m - 1) || usedMidis.has(m + 1) || usedMidis.has(m - 19)) continue;
      const f0 = 440 * Math.pow(2, (m - 69) / 12);
      const a1 = peakNear(workMag, f0, 34, true);
      if (a1 < maxSpec * 0.065) continue;
      const a2 = peakNear(workMag, f0 * 2, 38, true);
      const a3 = peakNear(workMag, f0 * 3, 40, false);
      if ((a2 + a3) < a1 * 0.10) continue;
      let score = a1 * 1.0 + a2 * 0.60 + a3 * 0.30;
      if (keyScalePcs) score *= keyScalePcs.has(m % 12) ? 1.18 : 0.80;
      if (!bestHigh || score > bestHigh.score) bestHigh = { midi: m, f0, a1, score };
    }
    if (bestHigh && bestHigh.score >= topScore * 0.13) {
      detected.push(bestHigh);
    }
  }

  // Normalize relEnergy strictly to [0, 1] against the strongest string in this onset
  // so soft bass notes don't artificially inflate upper-string velocities past 1.0!
  const maxDetectedScore = detected.reduce((mx, d) => Math.max(mx, d.score), 1e-6);
  return detected.map(d => ({
    midi: d.midi,
    relEnergy: +Math.min(1, d.score / maxDetectedScore).toFixed(2),
  }));
}

function estimateTempoFromOnsets(onsetTimes, durationSec) {
  if (onsetTimes.length < 8) return { bpm: 90, confidence: 0 };
  // Build 10ms onset impulse train & autocorrelate in 60–170 BPM range
  const step = 0.01;
  const n = Math.min(Math.ceil(durationSec / step), 18000); // up to 180s window
  const env = new Float32Array(n);
  for (const t of onsetTimes) {
    const idx = Math.round(t / step);
    if (idx >= 0 && idx < n) env[idx] += 1;
  }

  const minLag = Math.round(60 / 175 / step); // 175 BPM
  const maxLag = Math.round(60 / 60 / step);  // 60 BPM
  let bestLag = minLag;
  let bestScore = -1;
  let sumScore = 0;
  let count = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let acc = 0;
    for (let i = 0; i < n - lag; i++) {
      if (env[i] > 0 && env[i + lag] > 0) acc += env[i] * env[i + lag];
    }
    // Slight preference for typical acoustic fingerstyle tempo (70–135 BPM)
    const bpmCand = 60 / (lag * step);
    const prior = bpmCand >= 68 && bpmCand <= 138 ? 1.15 : 1.0;
    const score = acc * prior;
    sumScore += score;
    count++;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const bpm = Math.round((60 / (bestLag * step)) * 2) / 2;
  const meanScore = count > 0 ? sumScore / count : 1;
  const confidence = Math.min(1, meanScore > 0 ? (bestScore / meanScore - 1) / 4 : 0);
  return { bpm, confidence: +confidence.toFixed(2) };
}

export function analyzeAcousticGuitarWav(filePath, options = {}) {
  const wav = readWav(filePath);
  const { samples, sampleRate, durationSec } = wav;

  const fftSize = 2048;
  const hopSize = 512; // ~11.6 ms @ 44.1 kHz (fast & crisp)
  const numFrames = Math.max(0, Math.floor((samples.length - fftSize) / hopSize) + 1);
  const binHz = sampleRate / fftSize;

  const hann = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const fft = createFFT(fftSize);
  const fft8192 = createFFT(8192);
  const hann8192 = new Float64Array(8192);
  for (let i = 0; i < 8192; i++) {
    hann8192[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / 8191));
  }
  const keyScalePcs = options.key ? (KEY_TO_SCALE_PCS[options.key] || null) : null;
  const windowed = new Float64Array(fftSize);
  const mag = new Float64Array(fftSize >> 1);
  const prevMag = new Float64Array(fftSize >> 1);

  const binOf = (hz) => Math.max(1, Math.min((fftSize >> 1) - 1, Math.round(hz / binHz)));
  const b50 = binOf(50), b220 = binOf(220), b700 = binOf(700),
        b2500 = binOf(2500), b6000 = binOf(6000), b15000 = binOf(15000);

  const frameTime = new Float32Array(numFrames);
  const rms = new Float32Array(numFrames);
  const flux = new Float32Array(numFrames);
  const hfc = new Float32Array(numFrames);
  const zcr = new Float32Array(numFrames);
  const flatness = new Float32Array(numFrames);
  const bodyRatio = new Float32Array(numFrames);    // 50–220 Hz
  const fundRatio = new Float32Array(numFrames);    // 80–700 Hz
  const scratchRatio = new Float32Array(numFrames); // 2500–7500 Hz
  const airRatio = new Float32Array(numFrames);     // 6000–15000 Hz
  const centroid = new Float32Array(numFrames);
  const f0Arr = new Float32Array(numFrames);
  const f0Conf = new Float32Array(numFrames);

  let maxRms = 1e-9;

  for (let f = 0; f < numFrames; f++) {
    const pos = f * hopSize;
    frameTime[f] = pos / sampleRate;

    let sumSq = 0;
    let zeroCross = 0;
    for (let i = 0; i < fftSize; i++) {
      const s = samples[pos + i];
      sumSq += s * s;
      if (i > 0 && ((s >= 0) !== (samples[pos + i - 1] >= 0))) zeroCross++;
      windowed[i] = s * hann[i];
    }
    const r = Math.sqrt(sumSq / fftSize);
    rms[f] = r;
    if (r > maxRms) maxRms = r;
    zcr[f] = zeroCross / fftSize;

    fft(windowed, mag);

    let totalE = 1e-12;
    let bodyE = 0, fundE = 0, scratchE = 0, airE = 0;
    let flx = 0, hfcVal = 0, centNum = 0;
    let logGeoSum = 0, arithSum = 0, flatCount = 0;

    for (let k = 1; k < mag.length; k++) {
      const m = mag[k];
      const e = m * m;
      totalE += e;
      if (k >= b50 && k <= b220) bodyE += e;
      if (k >= b50 && k <= b700) fundE += e;
      if (k >= b2500 && k <= b6000) scratchE += e;
      if (k >= b6000 && k <= b15000) airE += e;

      const diff = m - prevMag[k];
      if (diff > 0) flx += diff;
      hfcVal += e * k;
      centNum += (k * binHz) * m;

      if (k >= b220 && k <= b15000) {
        logGeoSum += Math.log(m + 1e-9);
        arithSum += m + 1e-9;
        flatCount++;
      }
      prevMag[k] = m;
    }

    flux[f] = flx;
    hfc[f] = hfcVal;
    bodyRatio[f] = bodyE / totalE;
    fundRatio[f] = fundE / totalE;
    scratchRatio[f] = scratchE / totalE;
    airRatio[f] = airE / totalE;
    centroid[f] = centNum / (Math.sqrt(totalE) + 1e-9);
    const geoMean = Math.exp(logGeoSum / Math.max(1, flatCount));
    const arithMean = arithSum / Math.max(1, flatCount);
    flatness[f] = arithMean > 1e-9 ? geoMean / arithMean : 0;

    // Run YIN pitch tracker on non-silent frames (every 2nd frame for speed, interpolate)
    if (r > 0.008 && (f % 2 === 0)) {
      const pitch = estimatePitchYIN(samples, pos, fftSize, sampleRate);
      f0Arr[f] = pitch.f0;
      f0Conf[f] = pitch.confidence;
    } else if (f > 0 && r > 0.008) {
      f0Arr[f] = f0Arr[f - 1];
      f0Conf[f] = f0Conf[f - 1];
    }
  }

  // Adaptive onset detection via spectral flux peak picking (sensitive enough for soft passing tones like D4!)
  const sortedRmsAll = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = Math.max(0.0025, sortedRmsAll[Math.floor(sortedRmsAll.length * 0.12)] || 0.003);
  const minNoteRms = Math.max(noiseFloor * 1.65, maxRms * 0.022);

  const win = 12; // ~140ms local mean window
  const onsets = [];
  const minGapFrames = Math.max(3, Math.round(0.045 / (hopSize / sampleRate))); // 45ms min inter-onset
  let lastOnsetFrame = -minGapFrames;
  // Capture immediate attack at frame 0 if recording starts directly on a note
  if (numFrames > 2 && rms[0] > minNoteRms) {
    onsets.push(0);
    lastOnsetFrame = 0;
  }

  for (let f = 2; f < numFrames - 2; f++) {
    if (rms[f] < minNoteRms) continue;
    let localSum = 0;
    let cnt = 0;
    for (let j = Math.max(0, f - win); j <= Math.min(numFrames - 1, f + win); j++) {
      localSum += flux[j];
      cnt++;
    }
    const localMean = localSum / cnt;
    const isPeak = flux[f] > flux[f - 1] && flux[f] >= flux[f + 1];
    // Reject micro-ripples during a loudly decaying strum tail unless flux spike is very clear
    const isDecayRipple = f >= 3 && rms[f] < rms[f - 3] * 0.90 && rms[f + 1] < rms[f] * 0.98 && flux[f] < localMean * 2.35;
    if (isPeak && !isDecayRipple && flux[f] > localMean * 1.45 && (f - lastOnsetFrame) >= minGapFrames) {
      onsets.push(f);
      lastOnsetFrame = f;
    }
  }

  const onsetTimes = onsets.map(f => frameTime[f]);
  const tempoEst = options.bpm
    ? { bpm: Number(options.bpm), confidence: 1.0, source: 'user/score' }
    : { ...estimateTempoFromOnsets(onsetTimes, durationSec), source: 'audio-estimated' };

  // Dynamic statistics across musical onsets (using peak loudness over +15..+90ms body window)
  const hopSec = hopSize / sampleRate;
  const onsetBodyRms = (fIdx) => {
    let pk = rms[fIdx];
    const endI = Math.min(numFrames - 1, fIdx + 6);
    for (let j = fIdx; j <= endI; j++) if (rms[j] > pk) pk = rms[j];
    return pk;
  };
  const onsetRmsList = onsets.map(f => onsetBodyRms(f)).sort((a, b) => a - b);
  const p05 = onsetRmsList[Math.floor(onsetRmsList.length * 0.05)] || 0.005;
  const p10 = onsetRmsList[Math.floor(onsetRmsList.length * 0.1)] || 0.01;
  const p50 = onsetRmsList[Math.floor(onsetRmsList.length * 0.5)] || 0.05;
  const p90 = onsetRmsList[Math.floor(onsetRmsList.length * 0.9)] || 0.2;
  const p98 = onsetRmsList[Math.floor(onsetRmsList.length * 0.98)] || maxRms;

  // Nuance sensitivity options (1.0 = calibrated default; >1 = more sensitive; <1 = stricter)
  const slapSens = Number(options.slapSensitivity ?? 1.0);
  const dynContrast = Number(options.dynamics ?? 1.0); // 0.6 = gentle, 1.0 = natural, 1.4 = wide
  const legatoSens = Number(options.legatoSensitivity ?? 1.0);
  const fxScale = Number(options.fxLevel ?? 1.0);

  // Perceptual Acoustic Guitar Velocity Mapper:
  // Combines 70% log-dB loudness + 30% attack brightness/crest across AGM Finger layers (32 / 64 / 96, max 116)
  function computeAcousticVelocity(r, brightNorm = 0.4, crest = 2.5, isFx = false) {
    const dbNorm = Math.max(0, Math.min(1,
      (Math.log10(r + 1e-6) - Math.log10(p05 + 1e-6)) /
      Math.max(0.35, Math.log10(p98 + 1e-6) - Math.log10(p05 + 1e-6))
    ));
    const crestNorm = Math.max(0, Math.min(1, (crest - 1.8) / 2.8));
    const combined = Math.max(0, Math.min(1, dbNorm * 0.70 + brightNorm * 0.18 + crestNorm * 0.12));
    // Apply dynamic contrast around midpoint 0.5
    const shaped = Math.max(0, Math.min(1, 0.5 + (combined - 0.5) * dynContrast));
    if (isFx) {
      return Math.max(14, Math.min(54, Math.round((20 + shaped * 22) * fxScale)));
    }
    // Maps smoothly across AGM Finger velocity layers: pp(28-38), mp(40-64), mf(65-92), f(93-112)
    return Math.max(28, Math.min(114, Math.round(32 + shaped * 74)));
  }

  // Classify each onset + track sustain/pitch behaviors between consecutive onsets
  const events = {
    slaps: [],
    bodyHits: [],
    scratches: [],
    silentPresses: [],
    palmMutes: [],
    naturalHarmonics: [],
    slideIns: [],
    bends: [],
    slides: [],
    hammerPulls: [],
    vibratos: [],
    notes: [],
  };

  for (let idx = 0; idx < onsets.length; idx++) {
    const f = onsets[idx];
    const nextF = idx + 1 < onsets.length ? onsets[idx + 1] : Math.min(numFrames - 1, f + 80);
    const segEnd = Math.min(nextF, f + Math.round(1.5 / hopSec));
    const segLen = Math.max(1, segEnd - f);
    const t = +frameTime[f].toFixed(3);
    const peakRms = onsetBodyRms(f);

    // Measure true 40ms peak-to-RMS attack crest factor
    const s0 = f * hopSize;
    const crestLen = Math.min(samples.length - s0, Math.round(0.045 * sampleRate));
    let cPeak = 0, cSumSq = 0;
    for (let i = 0; i < crestLen; i++) {
      const v = samples[s0 + i];
      cSumSq += v * v;
      if (Math.abs(v) > cPeak) cPeak = Math.abs(v);
    }
    const attackCrest = cPeak / (Math.sqrt(cSumSq / Math.max(1, crestLen)) + 1e-9);

    // Average onset window features (first ~35ms = 3 frames)
    const winEnd = Math.min(numFrames - 1, f + 3);
    let avgFlat = 0, avgBody = 0, avgScratch = 0, avgAir = 0, avgZcr = 0, avgConf = 0, avgCent = 0;
    for (let j = f; j <= winEnd; j++) {
      avgFlat += flatness[j];
      avgBody += bodyRatio[j];
      avgScratch += scratchRatio[j];
      avgAir += airRatio[j];
      avgZcr += zcr[j];
      avgConf += f0Conf[j];
      avgCent += centroid[j];
    }
    const wN = winEnd - f + 1;
    avgFlat /= wN; avgBody /= wN; avgScratch /= wN; avgAir /= wN; avgZcr /= wN; avgConf /= wN; avgCent /= wN;
    const brightNorm = Math.max(0, Math.min(1, (avgCent - 700) / 3000));

    // Decay ratios at +45ms, +70ms, +115ms, +150ms (critical for separating Slap string-kill vs ringing notes!)
    const fastDecayRatio = rms[Math.min(numFrames - 1, f + 4)] / (peakRms + 1e-9);
    const decayRatio = rms[Math.min(numFrames - 1, f + 6)] / (peakRms + 1e-9);
    const choke115Ratio = rms[Math.min(numFrames - 1, f + 10)] / (peakRms + 1e-9);
    const choke150Ratio = rms[Math.min(numFrames - 1, f + 13)] / (peakRms + 1e-9);
    const minChoke = Math.min(choke115Ratio, choke150Ratio);
    const midSnapRatio = Math.max(0, 1 - avgBody);

    // Pre-onset energy (to detect string choke / silent press or legato continuity)
    const preRms = f >= 2 ? (rms[f - 1] + rms[f - 2]) / 2 : 0;

    // 1. ACOUSTIC GUITAR SLAP (MIDI 90 F#5):
    // Two real-world slap signatures:
    //  (a) Bright/mastered broadband snap (high flatness + HF snap + fast decay)
    //  (b) Raw-mic percussive thumb slap (sharp transient OR low pitch clarity + unmistakable post-slap string-kill choke + string/fret midrange snap)
    const slapChokeThresh = Math.min(0.55, 0.34 * slapSens);
    const isBrightSlap = avgFlat > (0.24 / slapSens) && (avgAir + avgScratch) > (0.18 / slapSens) && fastDecayRatio < 0.62 && avgConf < 0.72;
    const isThumbChokeSlap =
      t > 0.25 &&
      peakRms > p05 * 1.4 &&
      avgConf < Math.min(0.78, 0.68 * slapSens) &&
      minChoke < slapChokeThresh &&
      midSnapRatio >= (0.12 / slapSens) &&
      (attackCrest >= (2.15 / slapSens) || avgFlat > (0.14 / slapSens));

    if ((isBrightSlap || isThumbChokeSlap) && peakRms > maxRms * 0.05) {
      events.slaps.push({
        time: t,
        ampleFx: 'Slap',
        midiNote: 90,
        velocity: Math.min(54, Math.max(24, computeAcousticVelocity(peakRms, brightNorm, attackCrest, true) + 6)),
        confidence: +Math.min(0.99, Math.max(0.65, (1 - minChoke) * 0.75 + avgFlat * 0.9)).toFixed(2),
        metrics: { flatness: +avgFlat.toFixed(3), midSnap: +midSnapRatio.toFixed(3), choke: +minChoke.toFixed(2), crest: +attackCrest.toFixed(2) },
      });
      continue;
    }

    // 2. BODY HIT (Hit Top Open / Mute): heavy pure wood-cavity thump, low HF, percussive decay
    if (avgBody > 0.60 && avgAir < 0.04 && avgZcr < 0.06 && avgConf < 0.62 && choke115Ratio < 0.76 && peakRms > p10 * 1.4) {
      const isOpen = decayRatio > 0.48;
      events.bodyHits.push({
        time: t,
        ampleFx: isOpen ? 'Hit Top(Open)' : 'Hit Top(Mute)',
        midiNote: isOpen ? 101 : 102,
        velocity: computeAcousticVelocity(peakRms, brightNorm, attackCrest, true),
        confidence: +Math.min(0.98, avgBody * 1.3).toFixed(2),
        metrics: { bodyRatio: +avgBody.toFixed(3), decayRatio: +decayRatio.toFixed(2), choke115: +choke115Ratio.toFixed(2) },
      });
      continue;
    }

    // 3. FRET SCRATCH / STRING SQUEAK (MIDI 89 F5): friction noise 2.5–7.5 kHz, elevated ZCR, lower RMS
    if (avgScratch > (0.18 / slapSens) && avgZcr > 0.10 && avgConf < 0.70 && peakRms < p90 * 0.85) {
      events.scratches.push({
        time: t,
        ampleFx: 'Scratch',
        midiNote: 89,
        velocity: Math.min(34, computeAcousticVelocity(peakRms, brightNorm, attackCrest, true)),
        confidence: +Math.min(0.97, avgScratch * 2.2 + avgZcr * 1.2).toFixed(2),
        metrics: { scratchRatio: +avgScratch.toFixed(3), zcr: +avgZcr.toFixed(3) },
      });
      continue;
    }

    // 4. SILENT PRESS / STRING CHOKE (MIDI 91 G5): soft damp right after ringing notes
    if (preRms > peakRms * 0.55 && fastDecayRatio < 0.52 && peakRms < p50 * 0.95 && avgConf < 0.72) {
      events.silentPresses.push({
        time: t,
        ampleFx: 'Silent Press',
        midiNote: 91,
        velocity: Math.min(28, computeAcousticVelocity(peakRms, brightNorm, attackCrest, true)),
        confidence: +Math.min(0.95, (1 - fastDecayRatio) * 1.1).toFixed(2),
        metrics: { preRms: +preRms.toFixed(4), fastDecayRatio: +fastDecayRatio.toFixed(2) },
      });
      continue;
    }

    // Otherwise: PITCHED NOTE — analyze articulation, palm mute, natural harmonic, slide-in, bend, slide, HP, vibrato!
    const segPitches = [];
    for (let j = f + 1; j < segEnd; j++) {
      if (f0Conf[j] >= 0.70 && f0Arr[j] >= 75 && f0Arr[j] <= 1050 && rms[j] > maxRms * 0.03) {
        segPitches.push({ frame: j, time: frameTime[j], midi: hzToMidi(f0Arr[j]), conf: f0Conf[j] });
      }
    }

    const medianMidi = segPitches.length
      ? segPitches.map(p => p.midi).sort((a, b) => a - b)[Math.floor(segPitches.length / 2)]
      : (f0Arr[f] > 0 ? hzToMidi(f0Arr[f]) : 0);

    const vel = computeAcousticVelocity(peakRms, brightNorm, attackCrest, false);
    const durSec = +(segLen * hopSec).toFixed(3);

    // 5a. PALM MUTE (MIDI 26 D0): pitched fundamental present, damped rapidly & dark upper spectrum
    const isPalmMute = medianMidi > 0 && avgConf >= 0.62 && choke115Ratio < 0.36 && avgAir < 0.03 && avgScratch < 0.08;
    if (isPalmMute) {
      events.palmMutes.push({
        time: t,
        midi: Math.round(medianMidi),
        noteName: midiToName(medianMidi),
        ampleArticulation: 'PM',
        midiKeyswitch: 26,
        velocity: vel,
        decayRatio: +choke115Ratio.toFixed(2),
      });
    }

    // 5b. NATURAL HARMONIC (MIDI 25 C#0): pure bell-like tone >= E4 (64), very low flatness, slow decay
    const isNaturalHarmonic = medianMidi >= 64 && avgConf >= 0.88 && avgFlat < 0.035 && avgAir < 0.015 && choke150Ratio > 0.65 && attackCrest < 2.2;
    if (isNaturalHarmonic) {
      events.naturalHarmonics.push({
        time: t,
        midi: Math.round(medianMidi),
        noteName: midiToName(medianMidi),
        ampleArticulation: 'NH',
        midiKeyswitch: 25,
        velocity: vel,
      });
    }

    // 6. PITCH CONTOUR ANALYSIS (Slide-In, Bend, Legato Slide, Vibrato) on sustained pitched segments
    let detectedBend = null;
    let detectedSlide = null;
    let detectedSlideIn = null;
    let detectedVibrato = null;

    if (segPitches.length >= 5) {
      const smooth = [];
      for (let i = 0; i < segPitches.length; i++) {
        const vals = [
          segPitches[Math.max(0, i - 1)].midi,
          segPitches[i].midi,
          segPitches[Math.min(segPitches.length - 1, i + 1)].midi,
        ].sort((a, b) => a - b);
        smooth.push({ time: segPitches[i].time, midi: vals[1] });
      }

      const startMidi = smooth[0].midi;
      const endMidi = smooth[smooth.length - 1].midi;
      let minM = Infinity, maxM = -Infinity, maxIdx = 0;
      for (let i = 0; i < smooth.length; i++) {
        if (smooth[i].midi < minM) minM = smooth[i].midi;
        if (smooth[i].midi > maxM) { maxM = smooth[i].midi; maxIdx = i; }
      }
      const riseCents = (maxM - startMidi) * 100;
      const netShiftCents = (endMidi - startMidi) * 100;
      const releaseCents = (maxM - endMidi) * 100;
      let maxFrameJumpCents = 0;
      for (let i = 1; i <= maxIdx; i++) {
        const jump = Math.abs(smooth[i].midi - smooth[i - 1].midi) * 100;
        if (jump > maxFrameJumpCents) maxFrameJumpCents = jump;
      }
      const riseDurSec = smooth[maxIdx].time - smooth[0].time;

      // SLIDE-IN (MIDI 27 D#0): rapid initial pitch glide (+75 to +350 cents) in first 65ms settling onto steady note
      const earlyIdx = Math.min(smooth.length - 1, 4);
      const earlyGlideCents = (smooth[earlyIdx].midi - smooth[0].midi) * 100;
      const tailStable = Math.abs(smooth[smooth.length - 1].midi - smooth[earlyIdx].midi) * 100 < 35;
      if (earlyGlideCents >= (80 / legatoSens) && earlyGlideCents <= 380 && tailStable && smooth.length >= 6) {
        detectedSlideIn = {
          time: t,
          targetMidi: Math.round(smooth[earlyIdx].midi),
          noteName: midiToName(smooth[earlyIdx].midi),
          glideCents: Math.round(earlyGlideCents),
          ampleArticulation: 'SI',
          midiKeyswitch: 27,
        };
        events.slideIns.push(detectedSlideIn);
      }
      // BEND: smooth continuous rise (45–240 cents, no abrupt chord-tone jumps, upper strings >= E3=52)
      else if (startMidi >= 52 && riseCents >= 45 && riseCents <= 240 && maxIdx >= 3 && riseDurSec >= 0.035 && maxFrameJumpCents < 65) {
        const isBendRelease = releaseCents >= 35 && Math.abs(netShiftCents) < riseCents * 0.55;
        const bendSemitones = +(riseCents / 100).toFixed(2);
        detectedBend = {
          time: t,
          baseMidi: Math.round(startMidi),
          noteName: midiToName(startMidi),
          bendSemitones,
          bendType: isBendRelease ? 'Bend & Release' : 'Bend',
          peakTime: +smooth[maxIdx].time.toFixed(3),
          ampleBendType: isBendRelease ? 'Bend & Release' : 'Bend',
          midiPitchBendPeak: Math.min(16383, Math.round(8192 + (bendSemitones / 2) * 8191)),
        };
        events.bends.push(detectedBend);
      }
      // LEGATO SLIDE (MIDI 28 E0): clear shift >= 90 cents (1–5 semitones) that settles on a new pitch
      else if (Math.abs(netShiftCents) >= (90 / legatoSens) && Math.abs(netShiftCents) <= 550 && Math.abs(releaseCents) < 40) {
        detectedSlide = {
          time: t,
          fromMidi: Math.round(startMidi),
          toMidi: Math.round(endMidi),
          semitones: Math.round(netShiftCents / 100),
          ampleLegato: 'Legato Slide',
          midiKeyswitch: 28,
        };
        events.slides.push(detectedSlide);
      }

      // VIBRATO: sustained note (>= 0.25s, >= 14 frames) with periodic 4–7.5 Hz pitch oscillation
      if (smooth.length >= 14 && Math.abs(netShiftCents) < 60 && riseCents < 85) {
        const mid = smooth.map(p => p.midi).sort((a, b) => a - b)[Math.floor(smooth.length / 2)];
        const devCents = smooth.map(p => (p.midi - mid) * 100);
        let crossings = 0;
        let peakAbs = 0;
        for (let i = 1; i < devCents.length; i++) {
          if (Math.abs(devCents[i]) > peakAbs) peakAbs = Math.abs(devCents[i]);
          if ((devCents[i] >= 0) !== (devCents[i - 1] >= 0)) crossings++;
        }
        const spanSec = smooth[smooth.length - 1].time - smooth[0].time;
        const vibHz = spanSec > 0.15 ? (crossings / 2) / spanSec : 0;
        const p2pCents = peakAbs * 2;
        if (vibHz >= 3.8 && vibHz <= 8.0 && p2pCents >= 14 && p2pCents <= 90) {
          const vibPct = Math.max(22, Math.min(72, Math.round(p2pCents * 1.1)));
          detectedVibrato = {
            time: t,
            midi: Math.round(mid),
            noteName: midiToName(mid),
            rateHz: +vibHz.toFixed(1),
            depthCents: +p2pCents.toFixed(1),
            ampleVibratoPct: vibPct,
            midiCC1: Math.round((vibPct / 100) * 127),
          };
          events.vibratos.push(detectedVibrato);
        }
      }
    }

    // 7. HAMMER-ON / PULL-OFF (MIDI 29 F0): soft attack crest relative to ringing previous note + 1–3 st move
    const prevNote = events.notes[events.notes.length - 1];
    if (
      prevNote &&
      medianMidi > 0 &&
      prevNote.midi > 0 &&
      (t - prevNote.time) > 0.05 &&
      (t - prevNote.time) < (0.38 * legatoSens) &&
      Math.abs(Math.round(medianMidi) - prevNote.midi) >= 1 &&
      Math.abs(Math.round(medianMidi) - prevNote.midi) <= 3 &&
      preRms > peakRms * (0.42 / legatoSens) &&
      attackCrest < (3.0 * legatoSens) &&
      avgAir < 0.05
    ) {
      events.hammerPulls.push({
        time: t,
        fromMidi: prevNote.midi,
        toMidi: Math.round(medianMidi),
        direction: Math.round(medianMidi) > prevNote.midi ? 'Hammer-On' : 'Pull-Off',
        ampleLegato: 'Hammer-On/Pull-Off',
        midiKeyswitch: 29,
      });
    }

    // Noise-floor gate (preserves soft acoustic passing tones like D4 @ 0.008 RMS while rejecting room noise!)
    if (peakRms < minNoteRms) continue;

    // Polyphonic Guitar Pitch Extraction (8192-pt FFT captures bass C3/F2 + inner + C4/D4/E4 treble strings!)
    const polyPitches = detectPolyphonicGuitarPitches(
      samples,
      f * hopSize,
      sampleRate,
      fft8192,
      hann8192,
      keyScalePcs
    );

    const emittedPitches = polyPitches.length > 0
      ? polyPitches
      : (medianMidi >= 40 && medianMidi <= 76 ? [{ midi: Math.round(medianMidi), relEnergy: 1.0 }] : []);

    for (const p of emittedPitches) {
      // Preserve true per-string dynamic balance inside chords (strongest string gets full vel, softer inner strings scale smoothly)
      const noteVel = Math.max(28, Math.min(114, Math.round(vel * (0.72 + 0.28 * p.relEnergy))));
      const art = isNaturalHarmonic && p.midi >= 64
        ? 'NH'
        : isPalmMute && p.midi < 58
          ? 'PM'
          : (detectedSlideIn && Math.abs(p.midi - detectedSlideIn.targetMidi) <= 1)
            ? 'SI'
            : 'Sus';
      events.notes.push({
        time: t,
        durationSec: durSec,
        midi: p.midi,
        noteName: midiToName(p.midi),
        velocity: noteVel,
        rms: +peakRms.toFixed(4),
        crest: +attackCrest.toFixed(2),
        articulation: art,
        bend: (detectedBend && Math.abs(p.midi - detectedBend.baseMidi) <= 2) ? detectedBend.ampleBendType : 'No Bend',
        vibratoPct: (detectedVibrato && p.midi >= 58) ? detectedVibrato.ampleVibratoPct : 0,
      });
    }
  }

  // Build reusable Style Profile summary (for Parameter #1: Prior Work & Parameter #4: References)
  const totalNotes = Math.max(1, events.notes.length);
  const vels = events.notes.map(n => n.velocity).sort((a, b) => a - b);
  const styleProfile = {
    sourceFile: filePath,
    durationSec: +durationSec.toFixed(2),
    sampleRate,
    estimatedBpm: tempoEst.bpm,
    tempoConfidence: tempoEst.confidence,
    velocityProfile: {
      min: vels[0] || 36,
      p25: vels[Math.floor(vels.length * 0.25)] || 48,
      median: vels[Math.floor(vels.length * 0.5)] || 60,
      p75: vels[Math.floor(vels.length * 0.75)] || 70,
      max: vels[vels.length - 1] || 84,
    },
    techniqueRatesPerMinute: {
      slaps: +((events.slaps.length / durationSec) * 60).toFixed(2),
      bodyHits: +((events.bodyHits.length / durationSec) * 60).toFixed(2),
      scratches: +((events.scratches.length / durationSec) * 60).toFixed(2),
      silentPresses: +((events.silentPresses.length / durationSec) * 60).toFixed(2),
      palmMutes: +((events.palmMutes.length / durationSec) * 60).toFixed(2),
      bends: +((events.bends.length / durationSec) * 60).toFixed(2),
      slides: +((events.slides.length / durationSec) * 60).toFixed(2),
      hammerPulls: +((events.hammerPulls.length / durationSec) * 60).toFixed(2),
      vibratos: +((events.vibratos.length / durationSec) * 60).toFixed(2),
    },
    counts: {
      totalOnsets: onsets.length,
      pitchedNotes: events.notes.length,
      slaps: events.slaps.length,
      bodyHits: events.bodyHits.length,
      scratches: events.scratches.length,
      silentPresses: events.silentPresses.length,
      palmMutes: events.palmMutes.length,
      bends: events.bends.length,
      slides: events.slides.length,
      hammerPulls: events.hammerPulls.length,
      vibratos: events.vibratos.length,
    },
    fxPerNoteRatio: +(((events.slaps.length + events.bodyHits.length + events.scratches.length + events.silentPresses.length) / totalNotes)).toFixed(3),
  };

  return { styleProfile, events };
}

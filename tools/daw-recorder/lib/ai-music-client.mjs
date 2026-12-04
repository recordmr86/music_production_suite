import fs from 'fs';
import path from 'path';

/**
 * Zero-dependency ACE-Step 1.5 AI Music Generation Client.
 * Supports:
 *  1. Hugging Face ACE-Step v1.5 Space (Text-to-Song, Audio Cover, MIDI-to-AI, Repaint)
 *  2. Hugging Face ACE-Step Jam Turbo Space (Fast 8-step Text+Lyrics -> WAV)
 *  3. Custom / Local / Free Google Colab ACE-Step Gradio or REST URL
 */

export const AI_BACKENDS = {
  custom: {
    id: 'custom',
    name: 'Free Google Colab / Local ACE-Step 1.5 URL (Recommended — All Modes)',
    baseUrl: 'http://127.0.0.1:8001',
    kind: 'auto',
  },
  'acestep-hf-jam': {
    id: 'acestep-hf-jam',
    name: 'ACE-Step Jam Turbo (HF Free GPU — Verified New Song WAV)',
    baseUrl: 'https://victor-ace-step-jam.hf.space',
    kind: 'gradio-jam',
  },
  'acestep-hf-v15': {
    id: 'acestep-hf-v15',
    name: 'ACE-Step v1.5 (HF Space — Cover / MIDI→AI)',
    baseUrl: 'https://ace-music-ace-step-v1-5.hf.space',
    kind: 'gradio-v15',
  },
};

const configCache = new Map();

function buildHeaders(hfToken, extra = {}) {
  const h = { ...extra };
  if (hfToken && hfToken.trim()) {
    h.Authorization = `Bearer ${hfToken.trim()}`;
  }
  return h;
}

async function getGradioConfig(baseUrl, hfToken) {
  if (configCache.has(baseUrl)) return configCache.get(baseUrl);
  const res = await fetch(`${baseUrl}/config`, { headers: buildHeaders(hfToken) });
  if (!res.ok) throw new Error(`Failed to fetch Gradio config from ${baseUrl} (HTTP ${res.status})`);
  const cfg = await res.json();
  configCache.set(baseUrl, cfg);
  return cfg;
}

async function uploadToGradio(baseUrl, audioBuffer, filename, hfToken) {
  const form = new FormData();
  const blob = new Blob([audioBuffer], { type: 'audio/wav' });
  form.append('files', blob, filename || 'source.wav');
  const res = await fetch(`${baseUrl}/gradio_api/upload`, {
    method: 'POST',
    headers: buildHeaders(hfToken),
    body: form,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Gradio file upload failed (HTTP ${res.status}): ${txt.slice(0, 200)}`);
  }
  const uploaded = await res.json();
  const serverPath = Array.isArray(uploaded) ? uploaded[0] : uploaded;
  return {
    path: serverPath,
    url: `${baseUrl}/gradio_api/file=${serverPath}`,
    size: audioBuffer.length,
    orig_name: filename || 'source.wav',
    mime_type: 'audio/wav',
    is_stream: false,
    meta: { _type: 'gradio.FileData' },
  };
}

function extractAudioRefFromItem(item) {
  if (!item) return null;
  if (typeof item === 'string' && (item.startsWith('http') || item.startsWith('/') || item.startsWith('data:audio'))) {
    return { url: item.startsWith('http') || item.startsWith('data:') ? item : null, path: item.startsWith('/') ? item : null, orig_name: path.basename(item) };
  }
  if (Array.isArray(item)) {
    for (const sub of item) {
      const found = extractAudioRefFromItem(sub);
      if (found) return found;
    }
    return null;
  }
  if (typeof item === 'object') {
    if (item.url || item.path) return item;
    if (item.value !== undefined) return extractAudioRefFromItem(item.value);
    if (item.data !== undefined) return extractAudioRefFromItem(item.data);
  }
  return null;
}

function extractFirstAudioFromOutputs(outputs) {
  if (!Array.isArray(outputs)) return null;
  // Check generated_audio_1..8 and generated_audio_batch (indices 0..8)
  for (let i = 0; i < Math.min(9, outputs.length); i++) {
    const ref = extractAudioRefFromItem(outputs[i]);
    if (ref) return ref;
  }
  return null;
}

async function runGradioQueue(baseUrl, fnIndex, data, hfToken, timeoutMs = 300000, existingSessionHash = null) {
  const sessionHash = existingSessionHash || `daw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const joinRes = await fetch(`${baseUrl}/gradio_api/queue/join`, {
    method: 'POST',
    headers: buildHeaders(hfToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ data, fn_index: fnIndex, session_hash: sessionHash }),
  });
  if (!joinRes.ok) {
    const txt = await joinRes.text().catch(() => '');
    throw new Error(`Gradio queue join failed (HTTP ${joinRes.status}): ${txt.slice(0, 220)}`);
  }

  const sseRes = await fetch(`${baseUrl}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`, {
    headers: buildHeaders(hfToken),
  });
  if (!sseRes.ok || !sseRes.body) {
    throw new Error(`Gradio queue stream failed (HTTP ${sseRes.status})`);
  }

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  let capturedAudio = null;

  while (Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      let msg;
      try { msg = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (msg.msg === 'process_generating' && Array.isArray(msg.output?.data)) {
        const ref = extractFirstAudioFromOutputs(msg.output.data);
        if (ref) capturedAudio = ref;
      }
      if (msg.msg === 'process_completed') {
        reader.cancel().catch(() => {});
        if (!msg.success) {
          const errText = msg.output?.error || msg.title || 'AI generation failed on remote GPU';
          throw new Error(errText);
        }
        const finalData = msg.output?.data || [];
        const finalAudio = extractFirstAudioFromOutputs(finalData) || capturedAudio;
        return { data: finalData, audioRef: finalAudio };
      }
      if (msg.msg === 'queue_full') {
        reader.cancel().catch(() => {});
        throw new Error('Remote GPU queue is currently full. Please retry in a few seconds.');
      }
    }
  }
  reader.cancel().catch(() => {});
  throw new Error('AI music generation timed out waiting for GPU response.');
}

function formatKeyForAceStep(key) {
  if (!key) return '';
  if (key.endsWith('m')) return `${key.slice(0, -1)} minor`;
  return `${key} major`;
}

function formatMeterForAceStep(timeSig) {
  if (!timeSig) return '';
  const top = String(timeSig).split('/')[0];
  return ['2', '3', '4'].includes(top) ? top : '';
}

async function generateViaGradioV15(baseUrl, req, hfToken) {
  const cfg = await getGradioConfig(baseUrl, hfToken);
  const dep = cfg.dependencies.find(d => d.api_name === 'generation_wrapper');
  if (!dep) throw new Error(`Target Gradio app at ${baseUrl} does not expose /generation_wrapper.`);

  const comps = new Map(cfg.components.map(c => [c.id, c]));
  const inputComps = dep.inputs.map(cid => comps.get(cid) || null);
  const data = inputComps.map(c => {
    if (!c) return null;
    if (c.type === 'textbox' && c.props?.value === undefined) return '';
    return c.props?.value ?? null;
  });

  // Upload source audio if running Cover / MIDI-to-AI / Repaint
  let srcFileData = null;
  if (req.sourceAudioBuffer) {
    srcFileData = await uploadToGradio(baseUrl, req.sourceAudioBuffer, req.sourceFilename || 'guide.wav', hfToken);
  }

  const mode = req.mode || 'text2music'; // 'text2music' | 'cover' | 'midi2ai' | 'repaint'
  const isCover = mode === 'cover' || mode === 'midi2ai';
  const isRepaint = mode === 'repaint';
  const taskType = isCover ? 'cover' : isRepaint ? 'repaint' : 'text2music';
  const promptVal = req.prompt || 'warm acoustic guitar fingerstyle, indie folk, studio quality';
  const lyricsVal = req.instrumental ? '[Instrumental]' : (req.lyrics || '[Instrumental]');
  const keyVal = formatKeyForAceStep(req.key);
  const meterVal = formatMeterForAceStep(req.timeSignature);
  const langVal = req.instrumental ? 'unknown' : (req.vocalLanguage || 'en');
  const randomSeed = req.seed == null || Number(req.seed) < 0;
  const seedVal = randomSeed ? '-1' : String(req.seed);

  // Safe setter that clamps numeric sliders to component [minimum, maximum] and checks dropdown choices
  const setAt = (idx, val) => {
    if (idx < 0 || idx >= data.length) return;
    const c = inputComps[idx];
    if (!c) { data[idx] = val; return; }
    if ((c.type === 'slider' || c.type === 'number') && typeof val === 'number') {
      let v = val;
      if (typeof c.props?.minimum === 'number') v = Math.max(c.props.minimum, v);
      if (typeof c.props?.maximum === 'number') v = Math.min(c.props.maximum, v);
      data[idx] = v;
      return;
    }
    if ((c.type === 'dropdown' || c.type === 'radio') && Array.isArray(c.props?.choices)) {
      const allowed = c.props.choices.map(ch => (Array.isArray(ch) ? ch[1] : ch));
      if (allowed.includes(val)) data[idx] = val;
      return;
    }
    data[idx] = val;
  };

  // Detect schema variant dynamically:
  // Variant A: Official GitHub / Colab ACE-Step 1.5 (input[0] is Captions/Prompt textbox, ~78 inputs)
  // Variant B: Hugging Face 2-model Space (input[0] is models dropdown, ~54 inputs)
  const isGithubColabSchema = inputComps[0]?.type === 'textbox';
  const sessionHash = `daw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  if (isGithubColabSchema) {
    // CRITICAL FOR GRADIO 5: `task_type` (slot 20) is a server-side `gr.State`!
    // In Gradio 5, the client CANNOT override a `gr.State` directly in `generation_wrapper`;
    // we MUST trigger `_handle_mode_change` ("Remix" for Cover, "Repaint" for Repaint) on the
    // SAME `sessionHash` first so the server flips `task_type` from "text2music" -> "cover"!
    if (isCover || isRepaint) {
      const targetUiMode = isCover ? 'Remix' : 'Repaint';
      const taskTypeCid = dep.inputs[20];
      const modeDep = cfg.dependencies.find(d =>
        d.outputs?.includes(taskTypeCid) &&
        d.inputs?.length >= 1 &&
        comps.get(d.inputs[0])?.type === 'radio'
      ) || cfg.dependencies.find(d => d.api_name === '_handle_mode_change' || d.api_name === 'handle_generation_mode_change');

      if (modeDep) {
        const modeArgs = modeDep.inputs.map((cid, i) => {
          if (i === 0) return targetUiMode;
          const c = comps.get(cid);
          return c?.props?.value ?? 'Custom';
        });
        await runGradioQueue(baseUrl, modeDep.id, modeArgs, hfToken, 30000, sessionHash);
      }
    }

    const coverStrength = Number(req.coverStrength ?? 0.78);
    // Keep cover_noise_strength at 0.0 (pure clean semantic Cover) up to 0.80 so raw room-mic
    // acoustics don't bleed into the diffusion latents and sound phasey/warbly; only blend tiny
    // latent noise above 0.80 if the user specifically wants ultra-tight acoustic tracking.
    const coverNoiseStrength = isCover && coverStrength > 0.80
      ? +((coverStrength - 0.80) * 1.0).toFixed(2)
      : 0.0;
    const taskInstruction = isCover
      ? 'Generate audio semantic tokens based on the given conditions:'
      : isRepaint
        ? 'Repaint the mask area based on the given conditions:'
        : 'Fill the audio semantic mask based on the given conditions:';

    // Exact mapping from ace-step/ACE-Step-1.5 generation_run_wiring.py
    // Per docs/en/INFERENCE.md: turbo models MUST set shift=3.0 (slot 25) to avoid grainy/warbly artifacts!
    // In Cover mode, leave key_scale empty so ACE-Step locks cleanly to the source audio's true key instead of clashing if the DAW key dropdown differs.
    setAt(0, promptVal);                                       // captions
    setAt(1, lyricsVal);                                       // lyrics
    setAt(2, Number(req.bpm || 0));                            // bpm
    setAt(3, isCover ? '' : keyVal);                           // key_scale (auto from source audio in Cover!)
    setAt(4, meterVal);                                        // time_signature
    setAt(5, langVal);                                         // vocal_language
    setAt(6, Number(req.steps || 12));                         // inference_steps (12 gives noticeably cleaner turbo Cover than 8)
    setAt(8, randomSeed);                                      // random_seed_checkbox
    setAt(9, seedVal);                                         // seed
    setAt(11, isCover ? -1 : Number(req.durationSec || 20));   // audio_duration (-1 = exact source clip length!)
    setAt(12, 1);                                              // batch_size_input
    setAt(13, srcFileData);                                    // src_audio
    setAt(15, isRepaint ? Number(req.repaintStartSec || 0) : 0);     // repainting_start
    setAt(16, isRepaint ? Number(req.repaintEndSec ?? -1) : -1);     // repainting_end
    setAt(17, taskInstruction);                                // instruction_display_gen
    setAt(18, coverStrength);                                  // audio_cover_strength
    setAt(19, coverNoiseStrength);                             // cover_noise_strength
    setAt(20, taskType);                                       // task_type (gr.State, updated above!)
    setAt(21, false);                                          // no_fsq=false uses clean semantic FSQ codebook (crisp studio audio!)
    setAt(25, 3.0);                                            // shift=3.0 (CRITICAL for crisp ACE-Step 1.5 turbo quality!)
    setAt(36, req.audioFormat || 'flac');                      // audio_format (lossless studio audio!)
    if (isCover || isRepaint) setAt(40, false);                // think_checkbox
  } else {
    // Hugging Face 2-model Space layout (input[0] = selected_model dropdown)
    setAt(0, req.model || 'acestep-v15-xl-turbo');
    setAt(1, isCover ? 'cover' : isRepaint ? 'repaint' : 'custom');
    setAt(2, '');
    setAt(3, req.vocalLanguage || 'en');
    setAt(4, promptVal);
    setAt(5, lyricsVal);
    setAt(6, Number(req.bpm || 0));
    setAt(7, keyVal);
    setAt(8, meterVal);
    setAt(9, langVal);
    setAt(10, Number(req.steps || 8));
    setAt(12, randomSeed);
    setAt(13, seedVal);
    setAt(15, Number(req.durationSec || 20));
    setAt(16, 1);
    setAt(17, srcFileData);
    setAt(19, isRepaint ? Number(req.repaintStartSec || 0) : 0);
    setAt(20, isRepaint ? Number(req.repaintEndSec ?? -1) : -1);
    setAt(21, isCover ? 'Generate audio semantic tokens based on the given conditions:' : 'Fill the audio semantic mask based on the given conditions:');
    setAt(22, Number(req.coverStrength ?? 0.78));
    setAt(23, taskType);
    setAt(30, req.audioFormat || 'mp3');
    if (isCover || isRepaint) setAt(32, false);
  }

  const { data: out, audioRef } = await runGradioQueue(baseUrl, dep.id, data, hfToken, 300000, sessionHash);
  const firstAudio = audioRef || extractFirstAudioFromOutputs(out);
  const statusRaw = out[10];
  const statusMsg = typeof statusRaw === 'string'
    ? statusRaw
    : (statusRaw && typeof statusRaw.value === 'string' ? statusRaw.value : '');

  if (!firstAudio || (!firstAudio.url && !firstAudio.path)) {
    const sampleShape = JSON.stringify(out.slice(0, 3)).slice(0, 220);
    throw new Error(`${statusMsg || 'ACE-Step v1.5 did not return an audio file.'} [raw: ${sampleShape}]`);
  }

  let audioBuffer;
  if (firstAudio.url && firstAudio.url.startsWith('data:audio')) {
    audioBuffer = Buffer.from(firstAudio.url.split(',')[1], 'base64');
  } else {
    const candidates = [];
    if (firstAudio.url) candidates.push(firstAudio.url);
    if (firstAudio.path) {
      candidates.push(`${baseUrl}/gradio_api/file=${firstAudio.path}`);
      candidates.push(`${baseUrl}/file=${firstAudio.path}`);
    }
    let audioRes = null;
    for (const u of candidates) {
      const r = await fetch(u, { headers: buildHeaders(hfToken) });
      if (r.ok) { audioRes = r; break; }
    }
    if (!audioRes) throw new Error(`Failed to download generated audio from ${candidates[0]}`);
    audioBuffer = Buffer.from(await audioRes.arrayBuffer());
  }

  const ext = path.extname(firstAudio.orig_name || firstAudio.path || '.mp3').toLowerCase() || `.${req.audioFormat || 'mp3'}`;
  return {
    audioBuffer,
    ext,
    mimeType: ext === '.wav' ? 'audio/wav' : ext === '.flac' ? 'audio/flac' : 'audio/mpeg',
    statusMsg,
    seed: out[11] || null,
  };
}

async function generateViaGradioJam(baseUrl, req, hfToken) {
  const cfg = await getGradioConfig(baseUrl, hfToken);
  const dep = cfg.dependencies.find(d => d.api_name === 'generate');
  if (!dep) throw new Error(`Target Gradio app at ${baseUrl} does not expose /generate.`);

  const promptParts = [req.prompt || 'warm acoustic guitar, studio quality'];
  if (req.bpm) promptParts.push(`${req.bpm} bpm`);
  if (req.key) promptParts.push(formatKeyForAceStep(req.key));

  const data = [
    promptParts.join(', '),
    req.instrumental ? '[Instrumental]' : (req.lyrics || '[Instrumental]'),
    Number(req.durationSec || 20),
    Number(req.steps || 8),
    7.0,
    req.seed != null && Number(req.seed) >= 0 ? Number(req.seed) : -1,
    '',
    0.8,
  ];
  const { data: out, audioRef } = await runGradioQueue(baseUrl, dep.id, data, hfToken);
  const first = out[0];
  if (typeof first === 'string' && first.startsWith('data:audio')) {
    const b64 = first.split(',')[1];
    return {
      audioBuffer: Buffer.from(b64, 'base64'),
      ext: first.includes('wav') ? '.wav' : '.mp3',
      mimeType: first.includes('wav') ? 'audio/wav' : 'audio/mpeg',
      statusMsg: 'Generated via ACE-Step Jam Turbo',
      seed: null,
    };
  }
  const ref = audioRef || extractAudioRefFromItem(first);
  if (ref && (ref.url || ref.path)) {
    const u = ref.url || `${baseUrl}/gradio_api/file=${ref.path}`;
    const r = await fetch(u, { headers: buildHeaders(hfToken) });
    return {
      audioBuffer: Buffer.from(await r.arrayBuffer()),
      ext: '.wav',
      mimeType: 'audio/wav',
      statusMsg: 'Generated via ACE-Step Jam Turbo',
      seed: null,
    };
  }
  throw new Error('ACE-Step Jam did not return audio data.');
}

async function generateViaLocalRestApi(baseUrl, req) {
  // Compatible with official ACE-Step 1.5 local REST server (http://127.0.0.1:8001)
  const form = new FormData();
  const mode = req.mode === 'midi2ai' ? 'cover' : (req.mode || 'text2music');
  form.append('task_type', mode);
  form.append('prompt', req.prompt || 'warm acoustic guitar, studio quality');
  form.append('lyrics', req.instrumental ? '[Instrumental]' : (req.lyrics || '[Instrumental]'));
  if (req.bpm) form.append('bpm', String(req.bpm));
  if (req.key) form.append('key_scale', formatKeyForAceStep(req.key));
  if (req.durationSec) form.append('audio_duration', String(req.durationSec));
  form.append('audio_cover_strength', String(req.coverStrength ?? 0.78));
  form.append('batch_size', '1');
  if (req.sourceAudioBuffer) {
    form.append('src_audio', new Blob([req.sourceAudioBuffer], { type: 'audio/wav' }), req.sourceFilename || 'guide.wav');
  }

  const res = await fetch(`${baseUrl}/release_task`, { method: 'POST', body: form });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Local ACE-Step REST error (HTTP ${res.status}): ${txt.slice(0, 200)}`);
  }
  const j = await res.json();
  const taskId = j.data?.task_id || j.task_id;
  if (!taskId) throw new Error('Local ACE-Step server did not return task_id.');

  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1500));
    const poll = await fetch(`${baseUrl}/query_result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id_list: [taskId] }),
    });
    if (!poll.ok) continue;
    const pj = await poll.json();
    const item = pj.data?.[0];
    if (!item) continue;
    if (item.status === 2) throw new Error(item.error || 'Local ACE-Step task failed.');
    if (item.status === 1 && item.result) {
      const parsed = typeof item.result === 'string' ? JSON.parse(item.result) : item.result;
      const fileUrl = parsed[0]?.file || parsed.file;
      const fullUrl = fileUrl.startsWith('http') ? fileUrl : `${baseUrl}${fileUrl.startsWith('/') ? '' : '/'}${fileUrl}`;
      const ar = await fetch(fullUrl);
      const ext = path.extname(fileUrl).toLowerCase() || '.mp3';
      return {
        audioBuffer: Buffer.from(await ar.arrayBuffer()),
        ext,
        mimeType: ext === '.wav' ? 'audio/wav' : 'audio/mpeg',
        statusMsg: 'Generated via local ACE-Step REST server',
        seed: parsed[0]?.seed_value || null,
      };
    }
  }
  throw new Error('Local ACE-Step REST task timed out.');
}

export async function generateAiMusic(req) {
  const backendKey = req.backend || 'acestep-hf-v15';
  const preset = AI_BACKENDS[backendKey] || AI_BACKENDS['acestep-hf-v15'];
  const baseUrl = (backendKey === 'custom' && req.customUrl ? req.customUrl : preset.baseUrl).replace(/\/+$/, '');
  const hfToken = req.hfToken || process.env.HF_TOKEN || '';

  if (backendKey === 'acestep-hf-jam') {
    if (req.sourceAudioBuffer) {
      throw new Error('ACE-Step Jam Turbo only supports Text-to-Song. Switch backend to ACE-Step v1.5 for Cover / MIDI→AI.');
    }
    return generateViaGradioJam(baseUrl, req, hfToken);
  }

  if (backendKey === 'custom') {
    // Auto-detect Gradio vs ACE-Step REST server
    try {
      const cfg = await getGradioConfig(baseUrl, hfToken);
      if (cfg.dependencies?.some(d => d.api_name === 'generation_wrapper')) {
        return generateViaGradioV15(baseUrl, req, hfToken);
      }
      if (cfg.dependencies?.some(d => d.api_name === 'generate')) {
        return generateViaGradioJam(baseUrl, req, hfToken);
      }
    } catch {
      // Fall through to ACE-Step REST API
    }
    return generateViaLocalRestApi(baseUrl, req);
  }

  return generateViaGradioV15(baseUrl, req, hfToken);
}

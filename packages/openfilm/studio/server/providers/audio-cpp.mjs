// @ts-check
/**
 * The person's audio.cpp server as a service: voice-over, voice changing, music, sound effects and transcription, run
 * on their own machine or network (https://github.com/0xShug0/audio.cpp). It takes no API key; the person says where
 * it is and which of its models makes each kind of audio. Kept in `<studio home>/audio-cpp.json`.
 *
 * audio.cpp's API: GET /v1/models lists what it has (family, task, configured); POST /v1/tasks/run runs a task and
 * returns an audio base64 WAV in `result.audio` (or a named audio output); POST /v1/audio/speech speaks; POST
 * /v1/audio/transcriptions transcribes a WAV form.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, json, readJson } from '../http.mjs';
import { studioHome } from '../projects.mjs';
import { call, landing, needed, number, speechUpload, text, wavSeconds } from './common.mjs';

/** @typedef {import('./contract.mjs').Provider} Provider @typedef {import('./contract.mjs').Verb} Verb */
/** @typedef {'tts' | 'vc' | 'music' | 'sfx' | 'asr'} Slot */
/** @typedef {{ id: string, name?: string, family?: string, task?: string, mode?: string, loaded?: boolean, configured?: boolean, path?: string }} AudioModel */
/** @typedef {{ url: string, models: Partial<Record<Slot, string>>, voices: Partial<Record<Slot, string>> }} AudioConfig */

const NAME = 'audio.cpp';
const SLOTS = /** @type {Slot[]} */ (['tts', 'vc', 'music', 'sfx', 'asr']);
const SLOT_VERB = /** @type {Record<Slot, Verb>} */ ({ tts: 'tts', vc: 'sts', music: 'music', sfx: 'sfx', asr: 'asr' });
const VERB_SLOT = /** @type {Partial<Record<Verb, Slot>>} */ ({ tts: 'tts', sts: 'vc', music: 'music', sfx: 'sfx', asr: 'asr' });
const SLOT_TASK = /** @type {Record<Slot, string>} */ ({ tts: 'tts', vc: 'vc', music: 'gen', sfx: 'gen', asr: 'asr' });

const settingsFile = () => join(studioHome(), 'audio-cpp.json');
const empty = () => ({ url: '', models: /** @type {Partial<Record<Slot, string>>} */ ({}), voices: /** @type {Partial<Record<Slot, string>>} */ ({}) });

/** The saved address and model choices. @returns {AudioConfig} */
export function readConfig() {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    const models = /** @type {Partial<Record<Slot, string>>} */ ({});
    const voices = /** @type {Partial<Record<Slot, string>>} */ ({});
    for (const slot of SLOTS) if (text(raw?.models?.[slot])) models[slot] = text(raw.models[slot]);
    for (const slot of SLOTS) if (text(raw?.voices?.[slot])) voices[slot] = text(raw.voices[slot]);
    return { url: text(raw?.url).replace(/\/+$/, ''), models, voices };
  } catch { return empty(); }
}

/** @param {AudioConfig} config */
function saveConfig(config) {
  mkdirSync(studioHome(), { recursive: true });
  writeFileSync(settingsFile(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** An address as kept: http(s), no credentials, query or fragment, no trailing slash. @param {unknown} value */
export function cleanUrl(value) {
  let raw = text(value);
  if (raw && !/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try { url = new URL(raw); } catch { throw new HttpError(400, 'Where audio.cpp is is an address, e.g. http://127.0.0.1:8080'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HttpError(400, 'Where audio.cpp is is an address, e.g. http://127.0.0.1:8080');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** The models audio.cpp offers now. @param {string} base @param {AbortSignal} [signal] @returns {Promise<AudioModel[]>} */
export async function remoteModels(base, signal) {
  const res = await fetch(`${base}/v1/models`, { signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]) });
  const body = /** @type {any} */ (await res.json().catch(() => null));
  if (!res.ok) throw new Error(text(body?.error?.message) || `audio.cpp answered ${res.status}`);
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
  return rows
    .filter((/** @type {any} */ m) => m && text(m.id))
    .map((/** @type {any} */ m) => ({
      id: text(m.id), name: text(m.name) || text(m.id), family: text(m.family), task: text(m.task),
      mode: text(m.mode), loaded: Boolean(m.loaded), configured: m.configured !== false, path: text(m.path),
    }));
}

/** The voices a selected model offers (its presets and the server's voice library). @param {string} base @param {string} model @param {AbortSignal} [signal] @returns {Promise<string[]>} */
export async function remoteVoices(base, model, signal) {
  if (!model) return [];
  const res = await fetch(`${base}/v1/audio/voices?model=${encodeURIComponent(model)}`, { signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]) });
  const body = /** @type {any} */ (await res.json().catch(() => null));
  if (!res.ok) throw new Error(text(body?.error?.message) || `audio.cpp answered ${res.status}`);
  const rows = Array.isArray(body?.voices) ? body.voices : Array.isArray(body?.data) ? body.data : [];
  return [...new Set(rows.map((/** @type {any} */ v) => typeof v === 'string' ? text(v) : text(v?.id ?? v?.name)).filter(Boolean))];
}

/** Models that can fill a slot: tts models speak text, vc models change a voice, gen models make music or effects,
 * asr models transcribe. @param {AudioModel[]} models @returns {Record<Slot, AudioModel[]>} */
export function bySlot(models) {
  const ok = (/** @type {AudioModel} */ m) => m.configured !== false;
  return {
    tts: models.filter((m) => ok(m) && (m.task === 'tts' || m.task === 'clon' || m.task === 'clone')),
    vc: models.filter((m) => ok(m) && m.task === 'vc'),
    music: models.filter((m) => ok(m) && m.task === 'gen'),
    sfx: models.filter((m) => ok(m) && m.task === 'gen'),
    asr: models.filter((m) => ok(m) && m.task === 'asr'),
  };
}

/** The models selected for each kind, as Studio's provider contract names them. @param {AudioConfig} config */
function modelsOf(config) {
  /** @type {Partial<Record<Verb, { id: string, name: string }[]>>} */
  const models = {};
  for (const slot of SLOTS) {
    const id = config.models[slot];
    if (!id) continue;
    const verb = SLOT_VERB[slot];
    (models[verb] ??= []).push({ id, name: id });
  }
  return models;
}

/** @param {AudioConfig} config */
function verbsOf(config) {
  return SLOTS.filter((slot) => config.models[slot]).map((slot) => SLOT_VERB[slot]);
}

const now = () => readConfig();

/** @type {Provider} */
const provider = {
  id: 'audio-cpp',
  name: NAME,
  env: '',
  keysUrl: '',
  billingUrl: '',
  keyless: true,
  get verbs() { return verbsOf(now()); },
  get models() { return modelsOf(now()); },
  ready: () => { const c = now(); return Boolean(c.url && SLOTS.some((slot) => c.models[slot])); },
  refresh: async function () { /* the choices are read from disk each time */ },
  async run(verb, args, ctx) {
    const config = readConfig();
    const slot = VERB_SLOT[verb];
    const model = slot ? config.models[slot] : '';
    if (!config.url) throw new Error('audio.cpp is not connected: add its address in Studio (Settings → Services → audio.cpp).');
    if (!slot || !model) throw new Error(`${NAME} has no model chosen for ${verb}: choose one in Settings → Services → audio.cpp.`);

    if (verb === 'tts') {
      const said = needed(args, 'text');
      const path = landing('audio/vo', args.out, 'wav');
      const info = await modelOf(config.url, model, ctx).catch(() => ({ family: '', task: '' }));
      const clone = info.task === 'clon' || info.task === 'clone';
      const sample = text(args['voice-sample']);
      const referenceText = text(args['reference-text']) || text(args.reference_text);
      const language = text(args.language) || undefined;
      const request = /** @type {Record<string, unknown>} */ ({ model, input: said, response_format: 'json' });
      let named = 'default';
      if (sample) {
        const bytesIn = await ctx.read(sample);
        if (!bytesIn.length) throw new Error('The voice reference recording is empty.');
        if (bytesIn.length > 5 * 1024 * 1024) throw new Error('audio.cpp accepts reference audio up to 5 MiB.');
        request.voice_ref = { type: 'base64', data: `data:audio/wav;base64,${Buffer.from(bytesIn).toString('base64')}` };
        if (referenceText) request.reference_text = referenceText;
        named = 'sample';
      } else {
        /* the command names a voice, else the one kept for the selected model; Qwen3's custom-voice model starts with these presets */
        const voice = text(args.voice) || text(config.voices.tts) || (!clone && info.family === 'qwen3_tts' ? 'aiden' : '');
        if (!voice && clone) throw new Error('The chosen audio.cpp clone model needs a voice: choose one in Settings → Services → audio.cpp, or give a reference recording.');
        if (voice) { request.voice = voice; named = voice; }
      }
      if (language) request.language = language;
      /** @type {Record<string, unknown>} */
      const options = {};
      if (text(args.instruct)) options.instruct = text(args.instruct);
      if (Object.keys(options).length) request.options = options;
      const result = await speak(config.url, request, ctx);
      const bytes = audioFrom(result);
      const dur = wavSeconds(bytes);
      return {
        files: [{ path, bytes }],
        index: [{ src: path, kind: 'audio', ...(dur !== null ? { dur } : {}), text: said, voice: named, from: { mode: 'synth', text: said, voice: named, provider: 'audio-cpp', model } }],
        receipt: { provider: 'audio-cpp', model, src: path, dur, voice: named },
      };
    }

    if (verb === 'sts') {
      const src = needed(args, 'src');
      const bytesIn = await ctx.read(src);
      const data = `data:audio/wav;base64,${Buffer.from(bytesIn).toString('base64')}`;
      const path = landing('audio/vo', args.out, 'wav');
      const voice = text(args.voice) || undefined;
      const request = /** @type {Record<string, unknown>} */ ({ task: 'vc', audio_base64: data });
      if (voice) request.voice_id = voice;
      const result = await task(config.url, model, request, ctx);
      const bytes = audioFrom(result);
      const dur = wavSeconds(bytes);
      const from = wavSeconds(bytesIn);
      const named = voice ?? 'default';
      const part = { ...(number(args.from) ? { from: number(args.from) } : {}), ...(number(args.to) !== null ? { to: number(args.to) } : {}) };
      return {
        files: [{ path, bytes }],
        index: [{ src: path, kind: 'audio', dur: dur ?? undefined, voice: named, from: { mode: 'sts', src, ...part, voice: named, provider: 'audio-cpp', model } }],
        receipt: { provider: 'audio-cpp', model, src: path, dur, voice: named, of: src, ...(from !== null ? { inDur: from } : {}) },
      };
    }

    if (verb === 'music' || verb === 'sfx') {
      const prompt = needed(args, 'prompt');
      const sec = number(args.sec);
      const path = landing(verb === 'sfx' ? 'audio/sfx' : 'audio/music', args.out, 'wav');
      /** @type {Record<string, unknown>} */
      const request = { task: verb, prompt };
      const info = await modelOf(config.url, model, ctx).catch(() => ({ family: '', task: '' }));
      const family = info.family ?? '';
      if (family === 'yue2' && verb === 'music') {
        request.style = prompt;
        if (text(args.lyrics)) request.lyrics = text(args.lyrics);
      } else if (family === 'moss_soundeffect' || family === 'moss-soundeffect') {
        request.task = 'sfx';
        request.duration_sec = Math.min(30, Math.max(0.1, sec ?? 10));
      } else {
        if (sec !== null) request.duration_sec = verb === 'sfx' ? Math.min(30, Math.max(0.1, sec)) : Math.max(0.5, sec);
        if (text(args.lyrics)) request.lyrics = text(args.lyrics);
        if (text(args.negative_prompt)) request.options = { negative_prompt: text(args.negative_prompt) };
      }
      const result = await task(config.url, model, request, ctx);
      const bytes = audioFrom(result);
      const dur = wavSeconds(bytes);
      return {
        files: [{ path, bytes }],
        index: [{ src: path, kind: 'audio', ...(dur !== null ? { dur } : {}), from: { mode: 'generate', prompt, ...(sec !== null ? { sec } : {}), provider: 'audio-cpp', model } }],
        receipt: { provider: 'audio-cpp', model, src: path, dur },
      };
    }

    if (verb === 'asr') {
      const src = needed(args, 'src');
      const upload = await speechUpload(src, ctx);
      const form = new FormData();
      form.set('model', model);
      form.set('file', upload.blob, upload.name);
      if (text(args.language)) form.set('language', text(args.language));
      const res = await call(NAME, `${config.url}/v1/audio/transcriptions`, { method: 'POST', body: form }, ctx, { retryThrottle: true });
      const body = /** @type {any} */ (await res.json().catch(() => ({})));
      const result = body?.result ?? body;
      const said = text(result?.text ?? body?.text);
      const rawWords = Array.isArray(result?.words) ? result.words : Array.isArray(body?.words) ? body.words : [];
      const words = rawWords
        .filter((/** @type {any} */ w) => Number.isFinite(w?.start) && text(w.word ?? w.token ?? w.text))
        .map((/** @type {any} */ w) => ({ token: text(w.word ?? w.token ?? w.text), start: w.start, end: Number.isFinite(w.end) ? w.end : w.start }));
      return {
        files: [],
        index: [{ src, text: said, words, transcribed: true }],
        receipt: { provider: 'audio-cpp', model, src, text: said, words: words.length, ...(text(result?.language ?? body?.language) ? { language: text(result?.language ?? body?.language) } : {}) },
      };
    }
    throw new Error(`${NAME} does not do ${verb}.`);
  },
};

/** The audio bytes in a task's answer: base64 in `audio`, or its first named audio output. @param {any} result */
function audioFrom(result) {
  const raw = text(result?.audio) || text(result?.named_audio_outputs?.[0]?.audio);
  if (!raw) throw new Error('audio.cpp returned no audio.');
  const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (!bytes.length) throw new Error('audio.cpp returned empty audio.');
  return bytes;
}

/** Runs one task on audio.cpp and gives its result object. @param {string} base @param {string} model @param {Record<string, unknown>} request @param {import('./contract.mjs').RunContext} ctx */
async function task(base, model, request, ctx) {
  const res = await call(NAME, `${base}/v1/tasks/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, request }),
  }, ctx, { retryThrottle: true });
  const body = /** @type {any} */ (await res.json().catch(() => ({})));
  return body?.result ?? body;
}

/** Speaks through audio.cpp's speech endpoint, which resolves presets, library voices and reference recordings alike. @param {string} base @param {Record<string, unknown>} request @param {import('./contract.mjs').RunContext} ctx */
async function speak(base, request, ctx) {
  const res = await call(NAME, `${base}/v1/audio/speech`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  }, ctx, { retryThrottle: true });
  const body = /** @type {any} */ (await res.json().catch(() => ({})));
  return body?.result ?? body;
}

/** The selected model's family and task, to shape a request and recognise clone models. @param {string} base @param {string} model @param {import('./contract.mjs').RunContext} ctx */
async function modelOf(base, model, ctx) {
  const res = await call(NAME, `${base}/v1/models`, {}, ctx);
  const body = /** @type {any} */ (await res.json().catch(() => ({})));
  const rows = Array.isArray(body?.data) ? body.data : [];
  const row = rows.find((/** @type {any} */ m) => m?.id === model);
  return /** @type {{ family?: string, task?: string }} */ ({ family: text(row?.family), task: text(row?.task) });
}

export default provider;

/* ── Settings → Services → audio.cpp ─────────────────────────────────────── */

/** What the card shows: the address, whether it answers, its models, and the choices. */
export async function cardState() {
  const config = readConfig();
  /** @type {{ reachable: boolean, error?: string, models: AudioModel[], selected: Partial<Record<Slot, string>>, voices: string[], voice: string }} */
  const out = { reachable: false, models: [], selected: { ...config.models }, voices: [], voice: config.voices.tts ?? '' };
  if (!config.url) return { url: '', saved: false, ...out };
  try {
    out.models = await remoteModels(config.url);
    out.reachable = true;
    if (config.models.tts) out.voices = await remoteVoices(config.url, config.models.tts).catch(() => []);
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return { url: config.url, saved: true, ...out };
}

/** @param {import('../http.mjs').Req} req @param {import('../http.mjs').Res} res @param {string[]} parts @param {() => Promise<void>} changed */
export async function audioCppRoute(req, res, parts, changed) {
  if (parts.length) throw new HttpError(404, 'no such audio.cpp request');
  if (req.method === 'GET') return json(res, 200, await cardState());
  if (req.method !== 'PUT') throw new HttpError(405, 'GET or PUT audio.cpp settings');
  const input = /** @type {{ url?: unknown, models?: Record<string, unknown>, voice?: unknown }} */ (await readJson(req));
  const before = readConfig();
  const config = { url: before.url, models: { ...before.models }, voices: { ...before.voices } };
  if (input.url !== undefined) config.url = text(input.url) ? cleanUrl(input.url) : '';
  let models = null;
  if (config.url) {
    try { models = await remoteModels(config.url); } catch (e) {
      if (input.url !== undefined) {
        saveConfig(config);
        await changed();
        return json(res, 200, await cardState());
      }
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
  }
  if (input.models !== undefined) {
    const rows = models ? bySlot(models) : null;
    const wanted = input.models && typeof input.models === 'object' ? input.models : {};
    for (const slot of SLOTS) {
      if (!(slot in wanted)) continue;
      const id = text(wanted[slot]);
      if (!id) { delete config.models[slot]; delete config.voices[slot]; continue; }
      if (!rows || !rows[slot].some((m) => m.id === id)) {
        throw new HttpError(400, `That model cannot be used for ${slot === 'vc' ? 'voice changing' : slot === 'music' ? 'music' : slot === 'sfx' ? 'sound effects' : slot}.`);
      }
      config.models[slot] = id;
    }
  } else if (models) {
    const rows = bySlot(models);
    for (const slot of SLOTS) {
      const id = config.models[slot];
      if (id && !rows[slot].some((m) => m.id === id)) { delete config.models[slot]; delete config.voices[slot]; }
    }
  }
  if (!config.models.tts) delete config.voices.tts;
  /* the voices the chosen voice-over model offers; an unreachable list leaves a voice typed by hand in place */
  let voices = null;
  if (config.models.tts) {
    try { voices = await remoteVoices(config.url, config.models.tts); } catch { voices = null; }
  }
  if (input.voice !== undefined) {
    if (!config.models.tts) throw new HttpError(400, 'Choose a voice-over model before choosing its voice.');
    const voice = text(input.voice).slice(0, 200);
    if (!voice) delete config.voices.tts;
    else {
      if (voices && voices.length && !voices.includes(voice)) throw new HttpError(400, 'That voice is not offered by the selected audio.cpp model.');
      config.voices.tts = voice;
    }
  } else if (config.models.tts && before.models.tts !== config.models.tts && voices && voices.length && config.voices.tts && !voices.includes(config.voices.tts)) {
    delete config.voices.tts;
  }
  saveConfig(config);
  await changed();
  return json(res, 200, await cardState());
}

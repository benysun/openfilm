import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import audioCpp, { audioCppRoute, bySlot, cleanUrl } from './audio-cpp.mjs';
import { json } from '../http.mjs';

/** A short mono 16-bit WAV of `seconds`. */
function wav(seconds = 0.1) {
  const n = Math.round(8000 * seconds);
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8000, 24); out.writeUInt32LE(16000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  return out;
}

async function fakeAudio(t) {
  const sent = { tasks: [], speeches: [], transcriptions: 0 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const reply = (status, value) => json(res, status, value);
    if (url.pathname === '/v1/models') {
      return reply(200, { data: [
        { id: 'qwen3-custom', family: 'qwen3_tts', task: 'tts', configured: true },
        { id: 'qwen3-clone', family: 'qwen3_tts', task: 'clon', configured: true },
        { id: 'rvc-vc', family: 'rvc', task: 'vc', configured: true },
        { id: 'music', family: 'stable_audio', task: 'gen', configured: true },
        { id: 'song', family: 'yue2', task: 'gen', configured: true },
        { id: 'stt', family: 'qwen3_asr', task: 'asr', configured: true },
        { id: 'missing', family: 'x', task: 'tts', configured: false },
      ] });
    }
    if (url.pathname === '/v1/audio/voices') {
      const voices = { 'qwen3-custom': ['aiden', 'serena'], 'qwen3-clone': ['dafei', 'haoran'] }[url.searchParams.get('model') ?? ''] ?? [];
      return reply(200, { voices });
    }
    if (url.pathname === '/v1/audio/speech') {
      const asked = JSON.parse(body.toString('utf8'));
      sent.speeches.push(asked);
      return reply(200, { audio: wav(0.25).toString('base64'), format: 'wav', timing: { wall_ms: 1 } });
    }
    if (url.pathname === '/v1/tasks/run') {
      const asked = JSON.parse(body.toString('utf8'));
      sent.tasks.push(asked);
      return reply(200, { audio: wav(0.25).toString('base64'), sample_rate: 8000, channels: 1, timing: { wall_ms: 1 } });
    }
    if (url.pathname === '/v1/audio/transcriptions') {
      sent.transcriptions += 1;
      return reply(200, { text: 'hello there', words: [{ word: 'hello', start: 0, end: 0.2 }, { word: 'there', start: 0.2, end: 0.4 }] });
    }
    reply(404, { error: { message: 'not found' } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, sent };
}

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'of-audiocpp-'));
  const before = process.env.OPENFILM_HOME;
  process.env.OPENFILM_HOME = dir;
  t.after(() => { if (before === undefined) delete process.env.OPENFILM_HOME; else process.env.OPENFILM_HOME = before; rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

test('addresses are kept as http(s) origins and models are sorted by task', () => {
  assert.equal(cleanUrl('172.22.22.222:8080/'), 'http://172.22.22.222:8080');
  assert.equal(cleanUrl('https://audio.example/api/'), 'https://audio.example/api');
  assert.throws(() => cleanUrl('ftp://x'), /address/);
  assert.throws(() => cleanUrl('http://user:pw@x'), /address/);
  const rows = [
    { id: 'a', task: 'tts' }, { id: 'clon', task: 'clon' }, { id: 'clon2', task: 'clone' }, { id: 'b', task: 'vc' }, { id: 'c', task: 'gen' },
    { id: 'd', task: 'asr' }, { id: 'e', task: 'align', configured: true }, { id: 'off', task: 'tts', configured: false },
  ];
  assert.deepEqual(bySlot(rows).tts.map((m) => m.id), ['a', 'clon', 'clon2']);
  assert.deepEqual(bySlot(rows).vc.map((m) => m.id), ['b']);
  assert.deepEqual(bySlot(rows).music.map((m) => m.id), ['c']);
  assert.deepEqual(bySlot(rows).sfx.map((m) => m.id), ['c']);
  assert.deepEqual(bySlot(rows).asr.map((m) => m.id), ['d']);
});

test('Settings reads models, saves a valid choice for each kind and refuses the wrong kind', async (t) => {
  const audio = await fakeAudio(t);
  home(t);
  let changes = 0;
  const server = createServer((req, res) => {
    const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean);
    audioCppRoute(req, res, parts, async () => { changes += 1; }).catch((e) => json(res, e.status ?? 500, { error: e.message }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const api = (method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

  let state = await (await api()).json();
  assert.deepEqual(state, { url: '', saved: false, reachable: false, models: [], selected: {}, voices: [], voice: '' });

  state = await (await api('PUT', { url: audio.url, models: { tts: 'qwen3-custom', vc: 'rvc-vc', music: 'music', sfx: 'music', asr: 'stt' } })).json();
  assert.equal(state.reachable, true);
  assert.deepEqual(state.selected, { tts: 'qwen3-custom', vc: 'rvc-vc', music: 'music', sfx: 'music', asr: 'stt' });
  assert.deepEqual(state.voices, ['aiden', 'serena']);
  assert.equal(state.voice, '');
  assert.equal(changes, 1);

  state = await (await api('PUT', { voice: 'serena' })).json();
  assert.equal(state.voice, 'serena');
  state = await (await api('PUT', { models: { tts: 'qwen3-clone' } })).json();
  assert.equal(state.selected.tts, 'qwen3-clone');
  assert.deepEqual(state.voices, ['dafei', 'haoran']);
  assert.equal(state.voice, '');
  state = await (await api('PUT', { voice: 'dafei' })).json();
  assert.equal(state.voice, 'dafei');

  let res = await api('PUT', { voice: 'nobody' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not offered/);
  res = await api('PUT', { models: { tts: 'rvc-vc' } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /cannot be used/);

  res = await api('PUT', { models: { tts: 'missing' } });
  assert.equal(res.status, 400);
  state = await (await api()).json();
  assert.equal(state.selected.tts, 'qwen3-clone');
  assert.equal(state.voice, 'dafei');
  assert.equal(providerReady(), true);
  function providerReady() { return audioCpp.ready(); }
  assert.deepEqual(audioCpp.verbs, ['tts', 'sts', 'music', 'sfx', 'asr']);
  assert.deepEqual(Object.keys(audioCpp.models).sort(), ['asr', 'music', 'sfx', 'sts', 'tts']);
});

test('a run asks its selected model for speech, voice change, music, sound and text', async (t) => {
  const audio = await fakeAudio(t);
  home(t);
  const server = createServer((req, res) => {
    audioCppRoute(req, res, [], async () => {}).catch((e) => json(res, e.status ?? 500, { error: e.message }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const api = `http://127.0.0.1:${server.address().port}/`;
  const putJson = async (body) => {
    const res = await fetch(api, { method: 'PUT', body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return res.json();
  };
  await putJson({ url: audio.url, models: { tts: 'qwen3-custom', vc: 'rvc-vc', music: 'song', sfx: 'music', asr: 'stt' } });

  const ctx = { signal: new AbortController().signal, read: async () => wav(0.2) };

  const tts = await audioCpp.run('tts', { text: 'Hello there', out: 'hello.wav', language: 'en', instruct: 'calm' }, ctx);
  assert.equal(tts.index[0].voice, 'aiden');
  assert.equal(tts.index[0].text, 'Hello there');
  assert.equal(tts.index[0].dur, 0.25);
  assert.deepEqual(audio.sent.speeches.at(-1), {
    model: 'qwen3-custom', input: 'Hello there', response_format: 'json', voice: 'aiden', language: 'en', options: { instruct: 'calm' },
  });

  await putJson({ voice: 'serena' });
  const keptVoice = await audioCpp.run('tts', { text: 'Again', out: 'again.wav' }, ctx);
  assert.equal(keptVoice.receipt.voice, 'serena');
  assert.equal(audio.sent.speeches.at(-1).voice, 'serena');
  assert.equal(audio.sent.speeches.at(-1).language, undefined);

  await putJson({ models: { tts: 'qwen3-clone' }, voice: 'dafei' });
  const cloned = await audioCpp.run('tts', { text: 'Cloned', out: 'clone.wav' }, ctx);
  assert.equal(cloned.receipt.voice, 'dafei');
  assert.equal(audio.sent.speeches.at(-1).voice, 'dafei');
  assert.equal(audio.sent.speeches.at(-1).voice_ref, undefined);

  const sampled = await audioCpp.run('tts', { text: 'Sampled', out: 'sample.wav', 'voice-sample': 'assets/audio/vo/ref.wav', 'reference-text': 'A sample line.' }, ctx);
  assert.equal(sampled.receipt.voice, 'sample');
  assert.equal(audio.sent.speeches.at(-1).model, 'qwen3-clone');
  assert.equal(audio.sent.speeches.at(-1).voice, undefined);
  assert.equal(audio.sent.speeches.at(-1).reference_text, 'A sample line.');
  assert.deepEqual(audio.sent.speeches.at(-1).voice_ref, { type: 'base64', data: `data:audio/wav;base64,${wav(0.2).toString('base64')}` });

  await putJson({ voice: '' });
  await assert.rejects(audioCpp.run('tts', { text: 'No voice', out: 'none.wav' }, ctx), /needs a voice/);

  const sts = await audioCpp.run('sts', { src: 'assets/audio/vo/in.wav', out: 'changed.wav', voice: 'serena' }, ctx);
  assert.equal(sts.receipt.of, 'assets/audio/vo/in.wav');
  assert.equal(sts.receipt.voice, 'serena');
  assert.equal(audio.sent.tasks.at(-1).request.task, 'vc');
  assert.match(audio.sent.tasks.at(-1).request.audio_base64, /^data:audio\/wav;base64,/);
  assert.equal(audio.sent.tasks.at(-1).request.voice_id, 'serena');

  const music = await audioCpp.run('music', { prompt: 'a calm piano', lyrics: 'la la', sec: 4, out: 'song.wav' }, ctx);
  assert.equal(music.index[0].from.prompt, 'a calm piano');
  assert.deepEqual(audio.sent.tasks.at(-1), {
    model: 'song', request: { task: 'music', prompt: 'a calm piano', style: 'a calm piano', lyrics: 'la la' },
  });

  const sfx = await audioCpp.run('sfx', { prompt: 'door knock', sec: 99, out: 'knock.wav' }, ctx);
  assert.equal(sfx.index[0].from.sec, 99);
  assert.deepEqual(audio.sent.tasks.at(-1), {
    model: 'music', request: { task: 'sfx', prompt: 'door knock', duration_sec: 30 },
  });

  const asr = await audioCpp.run('asr', { src: 'assets/audio/vo/hello.wav', language: 'en' }, ctx);
  assert.equal(asr.index[0].text, 'hello there');
  assert.equal(asr.index[0].words.length, 2);
  assert.equal(asr.index[0].transcribed, true);
  assert.equal(audio.sent.transcriptions, 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pexels from './pexels-proxy.mjs';
import { pexelsProxyRoute } from './pexels-proxy.mjs';
import { json } from '../http.mjs';

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'of-pexels-'));
  const before = process.env.OPENFILM_HOME;
  process.env.OPENFILM_HOME = dir;
  t.after(() => { if (before === undefined) delete process.env.OPENFILM_HOME; else process.env.OPENFILM_HOME = before; rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

async function startSettings(t, fn) {
  const server = createServer((req, res) => {
    const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean);
    Promise.resolve(fn(req, res, parts)).catch((e) => json(res, e.status ?? 500, { error: e.message }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('a Pexels proxy is configured with an address and its auth header, and keeps the value private', async (t) => {
  home(t);
  const seen = [];
  const app = await startSettings(t, (req, res, parts) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/photos/search') {
      seen.push({ path: url.pathname, auth: req.headers['x-auth-token'], query: url.searchParams.get('query') });
      return json(res, 200, { results: [{ id: 1, link: 'https://pexels.com/p/1', image: { large: 'https://img/1.jpg' }, photographer: { name: 'Ada' } }] });
    }
    return pexelsProxyRoute(req, res, parts, async () => {});
  });
  const api = async (method = 'GET', body) => fetch(`${app}/`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

  let state = await (await api('GET')).json();
  assert.equal(state.headerName, 'X-Auth-Token');
  assert.equal(state.hasHeaderValue, false);

  state = await (await api('PUT', { url: app, headerName: 'X-Auth-Token', headerValue: 'secret-value' })).json();
  assert.equal(state.url, app);
  assert.equal(state.headerName, 'X-Auth-Token');
  assert.equal(state.hasHeaderValue, true);
  assert.equal(state.last4, 'alue');
  assert.equal(state.reachable, true);
  assert.equal('headerValue' in state, false);
  assert.deepEqual(seen[0], { path: '/photos/search', auth: 'secret-value', query: 'nature' });

  let res = await api('PUT', { headerName: 'bad header' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /header name/);

  res = await api('PUT', { headerName: 'Host' });
  assert.equal(res.status, 400);

  state = await (await api('DELETE')).json();
  assert.equal(state.saved, false);
  assert.equal(state.hasHeaderValue, false);
  assert.equal(pexels.ready(), false);
});

test('image search sends the configured header and reads the proxy answer into credit and page', async (t) => {
  home(t);
  let auth = null;
  let searchUrl = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/photos/search') {
      auth = req.headers['x-auth-token'];
      searchUrl = req.url;
      return json(res, 200, {
        results: [{
          id: 7, type: 'photo', link: 'https://www.pexels.com/photo/7/',
          image: { large: `http://127.0.0.1:${server.address().port}/photo.jpg` },
          photographer: { name: 'Tuba Duran' },
        }],
      });
    }
    if (url.pathname === '/photo.jpg') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])); }
    json(res, 404, { error: 'nope' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const app = `http://127.0.0.1:${server.address().port}`;
  const settings = await startSettings(t, (req, res, parts) => pexelsProxyRoute(req, res, parts, async () => {}));
  const put = await fetch(`${settings}/`, { method: 'PUT', body: JSON.stringify({ url: app, headerName: 'X-Auth-Token', headerValue: 'token-123' }) });
  assert.equal(put.status, 200);

  const out = await pexels.run('image-search', { prompt: 'cat', n: 1, out: 'cat.jpg', orientation: 'portrait' }, { signal: new AbortController().signal });
  assert.equal(auth, 'token-123');
  assert.match(searchUrl, /query=cat/);
  assert.match(searchUrl, /orientation=portrait/);
  assert.equal(out.files.length, 1);
  assert.equal(out.index[0].kind, 'image');
  assert.equal(out.index[0].from.provider, 'pexels-proxy');
  assert.equal(out.index[0].from.credit, 'Tuba Duran');
  assert.equal(out.index[0].from.sourceUrl, 'https://www.pexels.com/photo/7/');
});

test('video search takes the clearest MP4 file and the proxy metadata', async (t) => {
  home(t);
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/videos/search') {
      const base = `http://127.0.0.1:${server.address().port}`;
      return json(res, 200, {
        results: [{
          id: 9, link: 'https://www.pexels.com/video/9/', width: 1080, height: 1920,
          photographer: { name: 'Sam Lee' },
          video: {
            duration_seconds: 12,
            files: [
              { width: 720, height: 1280, file_type: 'video/mp4', link: `${base}/small.mp4` },
              { width: 1080, height: 1920, file_type: 'video/mp4', link: `${base}/large.mp4` },
            ],
          },
        }],
      });
    }
    if (url.pathname === '/large.mp4' || url.pathname === '/small.mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(Buffer.from('fake mp4')); }
    json(res, 404, { error: 'nope' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const app = `http://127.0.0.1:${server.address().port}`;
  const settings = await startSettings(t, (req, res, parts) => pexelsProxyRoute(req, res, parts, async () => {}));
  await fetch(`${settings}/`, { method: 'PUT', body: JSON.stringify({ url: app, headerName: 'X-Auth-Token', headerValue: 'token-123' }) });

  const out = await pexels.run('video-search', { prompt: 'sea', n: 1, out: 'sea.mp4' }, { signal: new AbortController().signal });
  assert.equal(out.files.length, 1);
  assert.equal(out.index[0].kind, 'video');
  assert.equal(out.index[0].dur, 12);
  assert.equal(out.index[0].w, 1080);
  assert.equal(out.index[0].h, 1920);
  assert.equal(out.index[0].from.credit, 'Sam Lee');
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import anysearch from './anysearch.mjs';

const KEY = 'as-test-key-0123456789';
/** A fake AnySearch on 127.0.0.1: `reply` answers each request; `seen` keeps them. */
let server;
let reply = () => [404, {}];
const seen = [];

before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const call = { method: req.method, url: new URL(req.url, 'http://x'), headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') };
    seen.push(call);
    const [status, body] = await reply(call);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  process.env.OPENFILM_ANYSEARCH_URL = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const ctx = (key = '') => ({ key, root: '/project', signal: new AbortController().signal, say: () => {}, read: async () => new Uint8Array() });

test('with no key, each query is one anonymous search; the results come from data.results', async () => {
  reply = () => [200, { code: 0, data: { results: [{ title: 'GSAP Docs', url: 'https://gsap.com/docs', snippet: 'Timelines let you sequence…', published_at: '2026-10-01T00:00:00Z' }] } }];
  const one = await anysearch.run('web-search', { query: 'gsap' }, ctx());
  const search = seen.at(-1);
  assert.equal(search.method, 'POST');
  assert.equal(search.url.pathname, '/v1/search');
  assert.equal(search.headers.authorization, undefined);
  assert.deepEqual(search.body, { query: 'gsap', max_results: 8, format: 'json' });
  assert.deepEqual(one.receipt, { provider: 'anysearch', query: 'gsap', hits: [{ title: 'GSAP Docs', url: 'https://gsap.com/docs', excerpt: 'Timelines let you sequence…', publishedAt: '2026-10-01T00:00:00Z' }] });
  assert.equal(one.cost, undefined, 'nothing is billed without a key');
  const many = await anysearch.run('web-search', { query: ['a', 'b', 'c', 'd'] }, ctx());
  assert.deepEqual(many.receipt.searches.map((s) => s.query), ['a', 'b', 'c']);
  assert.deepEqual(many.receipt.ignored, ['d']);
});

test('with a key, the bearer token is sent and the search is billed to it', async () => {
  reply = () => [200, { code: 0, data: { results: [{ title: 'Blender', url: 'https://blender.org', content: 'Free and open source.' }] } }];
  const result = await anysearch.run('web-search', { query: 'blender' }, ctx(KEY));
  const search = seen.at(-1);
  assert.equal(search.headers.authorization, `Bearer ${KEY}`);
  assert.equal(result.receipt.hits[0].excerpt, 'Free and open source.');
  assert.deepEqual(result.cost, { note: 'billed by AnySearch to your key' });
});

test('pages are extracted one request each; a page it could not read is said beside the rest', async () => {
  seen.length = 0;
  reply = (call) => {
    const url = call.body.url;
    if (url === 'https://gsap.com/docs') return [200, { code: 0, data: { url, title: 'GSAP', content: 'Animate anything.' } }];
    if (url === 'https://y.com/empty') return [200, { code: 0, data: { url, title: 'Empty', content: '' } }];
    return [422, { code: 422, message: 'extract_failed' }];
  };
  const result = await anysearch.run('web-fetch', { url: ['https://gsap.com/docs', 'https://x.com/a', 'https://y.com/empty', 'https://z.com/four'] }, ctx());
  assert.deepEqual(seen.map((c) => [c.method, c.url.pathname, c.body.url]).sort(), [
    ['POST', '/v1/extract', 'https://gsap.com/docs'], ['POST', '/v1/extract', 'https://x.com/a'], ['POST', '/v1/extract', 'https://y.com/empty'],
  ]);
  assert.ok(seen.every((c) => c.headers.authorization === undefined));
  assert.equal(result.files.length, 1);
  assert.match(Buffer.from(result.files[0].bytes).toString(), /<!-- source: https:\/\/gsap\.com\/docs -->[\s\S]*# GSAP\n\nAnimate anything\.\n$/);
  assert.equal(result.receipt.pages[0].title, 'GSAP');
  assert.deepEqual(result.receipt.failed, [
    { url: 'https://x.com/a', why: 'AnySearch answered 422: extract_failed' },
    { url: 'https://y.com/empty', why: 'AnySearch read no text from it.' },
  ]);
  assert.deepEqual(result.receipt.ignored, ['https://z.com/four']);

  await anysearch.run('web-fetch', { url: 'https://gsap.com/docs' }, ctx(KEY));
  assert.equal(seen.at(-1).headers.authorization, `Bearer ${KEY}`);
});

test('out of allowance is an empty balance, the same as every provider', async () => {
  reply = () => [402, { code: 402, message: 'quota_exhausted' }];
  await assert.rejects(anysearch.run('web-search', { query: 'x' }, ctx()), (e) => e.code === 'balance');
});

test('a key that is not accepted is said, and nothing is retried without it', async () => {
  seen.length = 0;
  reply = () => [401, { code: 401, message: 'invalid_api_key' }];
  await assert.rejects(anysearch.run('web-search', { query: 'x' }, ctx(KEY)), /did not accept your key/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.authorization, `Bearer ${KEY}`);
});

// @ts-check
/**
 * A Pexels search proxy (https://github.com/omkarcloud/pexels-scraper) as a service: pictures and clips found by the
 * proxy the person runs, with the auth header it asks for. Kept in `<studio home>/pexels-proxy.json`.
 *   settings.json  { url, headerName, headerValue }
 * Its search answers /photos/search and /videos/search, with `results` (or `data`) in Pexels' shape; this reads both
 * and the README's nested `{ data: [{ attributes }] }` shape.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, json, readJson } from '../http.mjs';
import { studioHome } from '../projects.mjs';
import { call, foundClips, foundPictures, needed, number, text } from './common.mjs';

/** @typedef {import('./contract.mjs').Provider} Provider */

const NAME = 'Pexels proxy';
const settingsFile = () => join(studioHome(), 'pexels-proxy.json');

/** @typedef {{ url: string, headerName: string, headerValue: string }} PexelsConfig */

/** @returns {PexelsConfig} */
export function readConfig() {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    return { url: text(raw?.url).replace(/\/+$/, ''), headerName: text(raw?.headerName), headerValue: text(raw?.headerValue) };
  } catch { return { url: '', headerName: '', headerValue: '' }; }
}

/** @param {PexelsConfig} config */
function saveConfig(config) {
  mkdirSync(studioHome(), { recursive: true });
  writeFileSync(settingsFile(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

/** An address as kept: http(s), no credentials, query or fragment, no trailing slash. @param {unknown} value */
export function cleanUrl(value) {
  let raw = text(value);
  if (raw && !/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let url;
  try { url = new URL(raw); } catch { throw new HttpError(400, 'Where the Pexels proxy is is an address, e.g. http://127.0.0.1:8000'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HttpError(400, 'Where the Pexels proxy is is an address, e.g. http://127.0.0.1:8000');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** A header name and value as kept. @param {unknown} name @param {unknown} value */
function cleanHeader(name, value) {
  const n = text(name);
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(n)) throw new HttpError(400, 'The auth header name has letters, digits or "-_", nothing else.');
  if (/^(host|content-length|transfer-encoding|connection)$/i.test(n)) throw new HttpError(400, 'That header cannot be the auth header.');
  const v = text(value);
  if (!v || v.length > 4096 || /[\r\n\u0000]/.test(v)) throw new HttpError(400, 'Give the auth header value, on one line.');
  return { name: n, value: v };
}

/** @param {string} base @param {PexelsConfig} config @param {string} kind @param {string} query @param {number} page @param {string} orientation @param {import('./contract.mjs').RunContext} ctx */
async function search(base, config, kind, query, page, orientation, ctx) {
  const params = new URLSearchParams({ query, page: String(page) });
  if (orientation && ['landscape', 'portrait', 'square'].includes(orientation)) params.set('orientation', orientation);
  const res = await call(NAME, `${base}/${kind}/search?${params}`, { headers: { [config.headerName]: config.headerValue } }, ctx);
  const body = /** @type {any} */ (await res.json().catch(() => null));
  const rows = Array.isArray(body?.results) ? body.results : Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
  return rows.map((/** @type {any} */ r) => (r && typeof r === 'object' && r.attributes ? r.attributes : r));
}

/** A run context for the settings probe: no signal of a run. */
const ctxOf = () => /** @type {import('./contract.mjs').RunContext} */ (/** @type {unknown} */ ({ signal: AbortSignal.timeout(15_000), door: undefined }));

/** @param {any} r */
function photoHit(r) {
  const raw = r?.attributes && typeof r.attributes === 'object' ? r.attributes : r;
  const image = raw?.image ?? raw?.src ?? {};
  const url = text(image?.large) || text(image?.original) || text(image?.large2x) || text(raw?.download_link) || text(raw?.url);
  const page = text(raw?.link) || text(raw?.url) || '';
  const credit = text(raw?.photographer?.name) || text(raw?.user?.name) || [text(raw?.user?.first_name), text(raw?.user?.last_name)].filter(Boolean).join(' ') || 'Pexels';
  return { url, page, credit };
}

/** @param {any} r */
function videoHit(r) {
  const raw = r?.attributes && typeof r.attributes === 'object' ? r.attributes : r;
  const video = raw?.video && typeof raw.video === 'object' ? raw.video : {};
  const files = Array.isArray(video.files) ? video.files : Array.isArray(video.video_files) ? video.video_files : Array.isArray(raw?.video_files) ? raw.video_files : [];
  const usable = files.filter((/** @type {any} */ f) => text(f?.link ?? f?.url) && /mp4/i.test(text(f?.file_type ?? f?.type ?? 'mp4')));
  const score = (/** @type {any} */ f) => {
    const w = Number(f?.width) || 0;
    const h = Number(f?.height) || 0;
    return Math.abs(Math.min(w, h) - 1080) + Math.abs(Math.max(w, h) - 1920);
  };
  usable.sort((/** @type {any} */ a, /** @type {any} */ b) => score(a) - score(b));
  const pick = usable[0];
  const url = text(pick?.link) || text(pick?.url) || text(video?.source_link) || text(raw?.download_link) || text(raw?.url);
  const page = text(raw?.link) || text(raw?.url) || '';
  const credit = text(raw?.photographer?.name) || text(raw?.user?.name) || [text(raw?.user?.first_name), text(raw?.user?.last_name)].filter(Boolean).join(' ') || 'Pexels';
  const dur = number(video?.duration_seconds) ?? number(raw?.duration_seconds) ?? number(raw?.duration);
  const w = number(pick?.width) ?? number(raw?.width);
  const h = number(pick?.height) ?? number(raw?.height);
  return { url, page, credit, dur, w, h };
}

/** @type {Provider} */
const provider = {
  id: 'pexels-proxy',
  name: NAME,
  env: '',
  keysUrl: '',
  billingUrl: '',
  keyless: true,
  verbs: ['image-search', 'video-search'],
  models: {},
  ready: () => { const c = readConfig(); return Boolean(c.url && c.headerName && c.headerValue); },
  refresh: async function () { /* config is read from disk each time */ },
  async run(verb, args, ctx) {
    if (verb !== 'image-search' && verb !== 'video-search') throw new Error(`${NAME} does not do ${verb}.`);
    const config = readConfig();
    if (!config.url || !config.headerName || !config.headerValue) throw new Error('Pexels proxy is not configured: set its address and auth header in Studio (Settings → Services → Pexels proxy).');
    const prompt = needed(args, 'prompt');
    const asked = Math.max(1, Math.round(number(args.n) ?? 1));
    const pages = Math.min(10, Math.ceil(asked / 24) + 1);
    const orientation = text(args.orientation).toLowerCase();
    const hits = [];
    for (let page = 1; page <= pages && hits.length < asked + 4; page += 1) {
      const rows = await search(config.url, config, verb === 'video-search' ? 'videos' : 'photos', prompt, page, orientation, ctx);
      for (const row of rows) {
        const hit = verb === 'video-search' ? videoHit(row) : photoHit(row);
        if (hit.url) hits.push(hit);
      }
      if (rows.length < 20) break;
    }
    const found = verb === 'video-search'
      ? await foundClips({ service: NAME, provider: 'pexels-proxy', args, hits: /** @type {any} */ (hits), notes: [] }, ctx)
      : await foundPictures({ service: NAME, provider: 'pexels-proxy', args, hits, notes: [] }, ctx);
    return found;
  },
};

export default provider;

/* ── Settings → Services → Pexels proxy ──────────────────────────────────── */

/** What the card shows: where it is, its auth header (not the secret), and whether it answers. */
export async function cardState() {
  const config = readConfig();
  const out = {
    url: config.url,
    saved: Boolean(config.url),
    headerName: config.headerName || 'X-Auth-Token',
    hasHeaderValue: Boolean(config.headerValue),
    last4: config.headerValue ? config.headerValue.slice(-4) : '',
    reachable: false,
    error: '',
  };
  if (config.url && config.headerName && config.headerValue) {
    try {
      const rows = await search(config.url, config, 'photos', 'nature', 1, '', ctxOf());
      if (!rows.length) throw new Error('The proxy answered, but found nothing.');
      out.reachable = true;
    } catch (e) {
      out.error = e instanceof Error ? e.message : String(e);
    }
  }
  return out;
}

/** @param {import('../http.mjs').Req} req @param {import('../http.mjs').Res} res @param {string[]} parts @param {() => Promise<void>} changed */
export async function pexelsProxyRoute(req, res, parts, changed) {
  if (parts.length) throw new HttpError(404, 'no such Pexels proxy request');
  if (req.method === 'GET') return json(res, 200, await cardState());
  if (req.method === 'DELETE') {
    rmSync(settingsFile(), { force: true });
    await changed();
    return json(res, 200, await cardState());
  }
  if (req.method !== 'PUT') throw new HttpError(405, 'GET, PUT or DELETE Pexels proxy settings');
  const input = /** @type {{ url?: unknown, headerName?: unknown, headerValue?: unknown }} */ (await readJson(req));
  const before = readConfig();
  const config = /** @type {PexelsConfig} */ ({
    url: input.url === undefined ? before.url : cleanUrl(input.url),
    headerName: text(input.headerName) || before.headerName || 'X-Auth-Token',
    headerValue: before.headerValue,
  });
  const value = text(input.headerValue);
  config.headerValue = value || before.headerValue;
  const header = cleanHeader(config.headerName, config.headerValue);
  config.headerName = header.name;
  config.headerValue = header.value;
  saveConfig(config);
  await changed();
  return json(res, 200, await cardState());
}

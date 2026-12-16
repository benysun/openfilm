// @ts-check
/**
 * AnySearch: web search and page reading, with no key or with the person's own. REST API
 * (https://www.anysearch.com/docs). With no key it answers anonymously, a daily allowance from each address; a key, as
 * a bearer token, lifts that. Each query is one `/v1/search`; each page one `/v1/extract`. Running out of allowance
 * answers 402 (common.mjs `outOfBalance`).
 */
import { billedBy, call, fetched, hitOf, HITS, queriesOf, searched, service, serviceUrl, text, urlsOf } from 'openfilm/service';

/** @typedef {import('openfilm/service').Provider} Provider */

const NAME = 'AnySearch';
const MODELS = { 'web-search': [{ id: 'search', name: 'Search' }] };

/** @type {Provider} */
const definition = {
  id: 'anysearch',
  name: NAME,
  env: 'ANYSEARCH_API_KEY',
  key: { hosts: ['api.anysearch.com'], urls: ['OPENFILM_ANYSEARCH_URL'] },
  keysUrl: 'https://www.anysearch.com/',
  billingUrl: 'https://www.anysearch.com/',
  pricingUrl: 'https://www.anysearch.com/',
  verbs: ['web-search', 'web-fetch'],
  models: MODELS,
  keyless: true,
  async run(verb, args, ctx) {
    const base = serviceUrl('ANYSEARCH', 'https://api.anysearch.com');
    /* no key: anonymous, with no authorization header at all */
    const headers = { ...(ctx.door.keyless ? {} : { authorization: 'Bearer {key}' }) };
    const cost = ctx.door.keyless ? {} : { cost: billedBy(NAME) };

    if (verb === 'web-search') {
      const { queries, ignored } = queriesOf(args);
      const rows = await Promise.all(queries.map(async (query) => {
        const body = /** @type {any} */ (await (await call(NAME, `${base}/v1/search`, {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ query, max_results: Math.min(HITS, 10), format: 'json' }),
        }, ctx)).json());
        const results = Array.isArray(body?.data?.results) ? body.data.results : [];
        return { query, hits: results.map((/** @type {any} */ r) => hitOf({ title: r?.title, url: r?.url, excerpt: r?.snippet || r?.content, publishedAt: r?.published_at })) };
      }));
      return { ...searched('anysearch', rows, ignored), ...cost };
    }
    if (verb === 'web-fetch') {
      const { urls, ignored } = urlsOf(args);
      /* one request a page, in the order asked; a page it cannot read does not stop the others */
      const read = await Promise.all(urls.map(async (url) => {
        try {
          const body = /** @type {any} */ (await (await call(NAME, `${base}/v1/extract`, {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ url }),
          }, ctx)).json());
          const page = { url: text(body?.data?.url) || url, title: text(body?.data?.title), text: text(body?.data?.content) };
          return page.text ? { url, page, why: '' } : { url, page: null, why: 'AnySearch read no text from it.' };
        } catch (e) {
          if (ctx.signal.aborted || /** @type {{ code?: string }} */ (e)?.code === 'balance') throw e;
          return { url, page: null, why: /** @type {Error} */ (e).message };
        }
      }));
      const pages = read.flatMap((r) => r.page ? [r.page] : []);
      const failed = read.flatMap((r) => r.page ? [] : [{ url: r.url, why: r.why }]);
      return { ...fetched('anysearch', pages, failed, ignored), ...cost };
    }
    throw new Error(`${NAME} does not do ${verb}.`);
  },
};

export default service(definition);

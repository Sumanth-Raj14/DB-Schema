/** Elasticsearch and OpenSearch for scripts/verify-translate-other.mjs: PLC_NOSQL_ELASTIC is one address, or several with spaces between. */
import { flatten } from '../../server/drivers/nosql.js';
import { queries } from './elasticsearchQueries.mjs';

export { queries };

// For this script's own requests, not the app's: test servers sign their certificates themselves.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const MARK = 'made by verify-translate-other';

const inside = (a) => a?.aggs ?? a?.aggregations ?? {};
const read = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
/** One row of the app for an aggregation, as the rows it means: with the group under the name of the aggregation, the totals under theirs, and what is listed inside it as rows of its own. */
function spread(name, asked, row) {
  const single = asked.filter ?? asked.missing, total = !('doc_count' in row), own = total ? {} : single ? { [name]: row.doc_count } : { doc_count: row.doc_count };
  if ('key' in row) own[name] = ['true', 'false'].includes(row.key_as_string) ? row.key : row.key_as_string ?? row.key;
  let lists;
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith('key.')) { own[k.slice(4)] = v; continue; }
    const path = (total || single) && k !== 'doc_count' && k !== 'aggregation' ? `${name}.${k}` : k, of = path.split('.')[0], list = /^(.+)\.(buckets|hits\.hits)$/.exec(k);
    if (list) lists = read(v).flatMap((b) => (list[2] === 'buckets' ? spread(list[1], inside(asked)[list[1]], flatten(b)) : [b._source]));
    else if (path.includes('.') && (of === name || inside(asked)[of]) && !/_(population|bounds.*|squares|upper_bound|doc_count)$|\.after_key|\.hits\./.test(path)) {
      const as = path.replace(/_as_string$/, '').replace(/\.values(\.\d+)\.0$/, '$1').replace('.values.', '.').replace(/\.(value|doc_count)$/, '').replaceAll('.', '_');
      if (!(as in own) || path.endsWith('_as_string')) own[as] = v;
    }
  }
  if (lists && single) delete own[name];
  return lists ? lists.map((r) => ({ ...own, ...r })) : [own];
}
/** The table that the app's answer means. Behind each row is still the one of the app, for the queries that name its columns. */
export function rows(list, text) {
  if (!('aggregation' in (list[0] ?? {}))) return list.map((row) => { const { _id, _score, ...own } = row; return Object.assign(Object.create(row), own); });
  const asked = inside(JSON.parse(text)), out = list.flatMap((row) => spread(row.aggregation, asked[row.aggregation], row).map((own) => Object.assign(Object.create(row), own)));
  return out.some((r) => Object.hasOwn(r, 'doc_count')) || out.length < 2 || !list.every((r, i) => list.findIndex((q) => q.aggregation === r.aggregation) === i) ? out : [Object.assign({}, ...out)];
}
/** The order of the groups counts; that of documents only with a sort. */
export const sorted = (text) => /"sort"|"aggs"|"aggregations"/.test(text) && !/"collapse"/.test(text);

export async function start({ TABLES, objects, stops }) {
  const addresses = process.env.PLC_NOSQL_ELASTIC?.trim().split(/\s+/);
  if (!addresses?.[0]) throw new Error('PLC_NOSQL_ELASTIC is not set: the address of an Elasticsearch that may be written to');
  return Promise.all(addresses.map(async (address) => {
    const url = new URL(address), [username, password] = [url.username, url.password].map(decodeURIComponent);
    const ask = async (method, path, body) => {
      const r = await fetch(new URL(path, `${url.protocol}//${url.host}`), {
        method, body, headers: { 'Content-Type': path.startsWith('/_bulk') ? 'application/x-ndjson' : 'application/json', ...(username ? { Authorization: `Basic ${btoa(`${username}:${password}`)}` } : {}) },
      });
      const json = await r.json();
      if ((!r.ok && r.status !== 404) || json.errors) throw new Error(`${method} ${path}: ${JSON.stringify(json).slice(0, 400)}`);
      return json;
    };
    const drop = (t) => ask('DELETE', `/${t}`), limit = (rate) => ask('PUT', '/_cluster/settings', JSON.stringify({ persistent: { 'script.max_compilations_rate': rate } }));
    for (const t in TABLES) {
      const old = (await ask('GET', `/${t}/_mapping`))[t];
      if (old && old.mappings._meta?.note !== MARK) throw new Error(`${url.host} has an index ${t} that this script did not make`);
      if (old) await drop(t);
      // Two shards, as what is put together from several parts can go wrong there. Without a type, the first number to arrive decides, and 40 would make whole numbers of all.
      const properties = Object.fromEntries(Object.entries(TABLES[t]).filter(([, type]) => /^(decimal|double)/.test(type)).map(([c]) => [c, { type: 'float' }]));
      await ask('PUT', `/${t}`, JSON.stringify({ settings: { number_of_shards: 2, number_of_replicas: 0 }, mappings: { _meta: { note: MARK }, properties } }));
      stops.push(() => drop(t));
    }
    // Hundreds of different scripts in a minute are more than a server takes by itself.
    await limit('100000/1m'); stops.push(() => limit(null));
    const iso = (v) => (v instanceof Date ? v.toISOString().replace(/T00:00:00\.000Z$/, '').replace('.000Z', '') : v);
    await ask('POST', '/_bulk?refresh=true', Object.keys(TABLES).flatMap((t) => objects(t, true).flatMap((row) => [{ index: { _index: t } }, Object.fromEntries(Object.entries(row).map(([k, v]) => [k, iso(v)]))])).map((x) => `${JSON.stringify(x)}\n`).join(''));
    const { version } = await ask('GET', '/');
    return { type: version.distribution ?? 'elasticsearch', host: url.hostname, port: Number(url.port), username, password, ssl: url.protocol === 'https:', database: `${version.distribution ?? 'elasticsearch'} ${version.number}` };
  }));
}

/**
 * nosql.js — Redis, Elasticsearch, Cassandra and Neo4j as live connections.
 *
 * Connecting to them means answering the question each one dodges — "what is a
 * table here?" — because the whole UI (tree, ERD, grid) is built on tables and
 * columns.
 *
 *   Redis          → one "table" per key prefix, columns key/type/ttl/value
 *   Elasticsearch  → one table per index or data stream, columns from the mapping
 *   Cassandra      → keyspaces are schemas, tables are tables (it has real ones)
 *   Neo4j          → one table per node label, columns from sampled properties
 *
 * Each mapping is a deliberate lie in the same way the Mongo one is: useful,
 * documented, and never pretending to be a relational schema underneath.
 *
 * The same code serves what speaks the same protocol: Valkey, OpenSearch and
 * ScyllaDB. Elasticsearch is asked over plain HTTP, because its own client
 * refuses OpenSearch and every server of another major version. The other
 * drivers are ordinary dependencies, imported when first used.
 */
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { writesAllowed } from '../writeGate.js';
import { sslOptions } from '../sslConfig.js';
import { DEEPEST, esColumns } from '../esColumns.js';
import { likePattern, matches, sortRows } from '../rowFilter.js';
import { basic, getJson, timeRange } from './timeseries.js';

const PACKAGE = { redis: 'redis', cassandra: 'cassandra-driver', neo4j: 'neo4j-driver' };

async function load(engine) {
  try {
    const mod = await import(PACKAGE[engine]);
    return mod.default || mod;
  } catch {
    throw Object.assign(new Error(`The ${engine} driver is not installed. Run: npm install ${PACKAGE[engine]}`), { code: 'DRIVER_MISSING' });
  }
}

const refuse = (reason) => Object.assign(new Error(reason), { code: 'READ_ONLY' });

// Only a code of our own is a diagnosis. Everything else is classified by its text.
const fail = (err) => ({
  success: false,
  error: err.message || err.errors?.[0]?.message || err.code || String(err),
  ...(err.code === 'READ_ONLY' ? { code: err.code } : {}),
  ...(err.code === 'READ_ONLY' || err.code === 'DRIVER_MISSING' ? { diagnostics: { code: err.code } } : {}),
});

/** How long to wait for a connection. The app stores seconds. */
const connectMs = (conn, fallback = 8) => Math.min(Math.max(Number(conn.timeout) || fallback, 1), 120) * 1000;

/** TLS options for a driver that opens its own sockets, or false. */
function tlsOf(conn) {
  const options = sslOptions('nosql', conn, (path) => readFileSync(path));
  return options && { ...(conn.host && !isIP(conn.host) ? { servername: conn.host } : {}), ...options };
}

// How many rows are read here to filter or sort them, where the server cannot.
const MOST = 100000;
const most = MOST.toLocaleString('en');

/** Until a person sorts, the grid asks for the first key column, ascending. */
const unsorted = (terms, key) => terms.every((t) => t.col === key && t.dir === 'ASC');

/** Refuse an answer that would need the rows that were not read. */
function needsAll({ filters, terms }, key, found) {
  if (!unsorted(terms, key)) throw new Error(`There are more than ${most} rows, too many to sort here. Filter them first.`);
  if (filters.length && !found) throw new Error(`Nothing was found in the first ${most} rows, and there are more. Filter by ${key || 'the key'}, which finds a row directly.`);
}

const columnsOf = (list) => list.map((c, ordinal) => ({ nullable: true, ...c, ordinal }));
const asTable = (t) => ({ type: 'TABLE', rowCount: null, primaryKey: [], foreignKeys: [], indices: [], uniques: [], checks: [], ...t });
const schemaOf = (engine, database, schemas, defaultSchema, tables, more) => ({
  success: true, engine, database, schemas, defaultSchema, tables, routines: [], sequences: [], enums: [], ...more,
});

/* ── Redis ─────────────────────────────────────────────────────────────────
   Redis has no schema at all. The useful abstraction is the key NAMESPACE:
   `user:1`, `user:2` become a "user" table. SCAN is used rather than KEYS,
   because KEYS blocks the server and this is a tool people will point at
   production. */

async function withRedis(conn, fn) {
  const { createClient } = await load('redis');
  const host = conn.host || '127.0.0.1';
  const port = Number(conn.port) || 6379;
  const database = Number(conn.database || 0);
  if (!Number.isInteger(database) || database < 0) throw new Error(`Redis databases have numbers, from 0, so there is no "${conn.database}".`);
  const tls = tlsOf(conn);
  const client = createClient({
    // RESP 3 needs Redis 6, and answers in other shapes than redisTypeOps.js reads.
    RESP: 2,
    ...(conn.password ? { username: conn.username || undefined, password: conn.password } : {}),
    database,
    // The default is to retry forever: a wrong host then never returned.
    socket: { host, port, connectTimeout: connectMs(conn), reconnectStrategy: false, ...(tls ? { ...tls, tls: true } : {}) },
  });
  client.on('error', () => { /* surfaced by the awaits below */ });

  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await fn(client);
  } catch (err) {
    if (/WRONGPASS|NOAUTH|\bAUTH\b|invalid password/i.test(err.message)) throw new Error(`authentication failed: ${err.message}`);
    throw connected ? err : new Error(`Could not reach Redis at ${host}:${port} — ${fail(err).error}`);
  } finally {
    if (client.isOpen) client.destroy();
  }
}

/* One line of a watch is cut here: a published message can be megabytes. */
const WATCH_LINE = 4000;
const clip = (text) => (text.length > WATCH_LINE ? `${text.slice(0, WATCH_LINE)} …` : text);
// The server hides AUTH itself; a proxy or an older one may not, and these carry passwords.
const hideSecrets = (line) => line.replace(/("(?:auth|hello|acl|config|migrate)")\s.*$/i, '$1 (hidden)');

/**
 * Watch what other clients do: the messages on channels that match a pattern, or
 * every command the server runs. `onEvent` gets one line at a time until
 * `stopped` settles or the server hangs up, and the connection is then closed.
 */
export async function watchRedis(conn, { mode, pattern }, onEvent, stopped) {
  return withRedis(conn, async (c) => {
    const lost = new Promise((_, reject) => {
      const gone = () => reject(new Error('The Redis server closed the connection.'));
      c.once('end', gone);
      c.once('error', gone);
    });
    if (mode === 'commands') await c.monitor((line) => onEvent({ type: 'line', text: clip(hideSecrets(String(line))) }));
    else await c.pSubscribe(String(pattern || '*'), (message, channel) => onEvent({ type: 'line', channel: clip(String(channel)), text: clip(String(message)) }));
    onEvent({ type: 'ready' });
    await Promise.race([stopped, lost]);
  });
}

/** Keys that match a pattern, until there are `limit`. A Set, because SCAN may name a key twice. */
async function scanKeys(c, pattern, limit, keep = () => true) {
  const keys = new Set();
  for await (const batch of c.scanIterator({ MATCH: pattern, COUNT: 1000 })) {
    for (const key of batch) if (keep(key)) keys.add(key);
    if (keys.size >= limit) break;
  }
  return [...keys];
}

export async function testRedis(conn) {
  try {
    return await withRedis(conn, async (c) => {
      const info = await c.info('server');
      const valkey = /valkey_version:([^\r\n]+)/.exec(info)?.[1];
      const version = valkey || /redis_version:([^\r\n]+)/.exec(info)?.[1] || 'unknown';
      return { success: true, version, info: `${valkey ? 'Valkey' : 'Redis'} ${version}` };
    });
  } catch (err) { return fail(err); }
}

const ROOT = '(root)';
/** The table a key is in. From the second character on: Django writes its keys as ":1:name". */
const namespaceOf = (key) => { const at = key.indexOf(':', 1); return at < 0 ? ROOT : key.slice(0, at); };

/** Group keys by their namespace prefix, sampling values for a type. */
export async function introspectRedis(conn) {
  try {
    return await withRedis(conn, async (c) => {
      // Bounded: a production Redis can hold millions of keys, and the tree
      // only needs enough to show the shape.
      const keys = await scanKeys(c, '*', MOST);
      const groups = new Map();
      for (const key of keys) {
        const name = namespaceOf(key);
        if (!groups.has(name)) groups.set(name, { count: 0, sample: key });
        groups.get(name).count++;
      }
      const largest = [...groups].sort(([, a], [, b]) => b.count - a.count).slice(0, 1000);
      const schema = String(Number(conn.database || 0));
      const tables = await Promise.all(largest.map(async ([name, g]) => {
        const type = await c.type(g.sample).catch(() => 'string');
        const text = { type: 'string', rawType: 'string' };
        return asTable({
          name, schema, rowCount: g.count, primaryKey: ['key'],
          comment: `${g.count} key${g.count === 1 ? '' : 's'} ${name === ROOT ? 'without a namespace' : `matching ${name}:*`} — Redis ${type}`,
          columns: columnsOf([
            { name: 'key', ...text, nullable: false, isPk: true },
            { name: 'type', ...text, nullable: false },
            { name: 'ttl', type: 'integer', rawType: 'integer' },
            // What the grid shows of a hash or a list is its JSON.
            { name: 'value', type: 'string', rawType: type === 'string' ? type : `${type} as text` },
          ]),
        });
      }));
      return schemaOf('redis', schema, [schema], schema, tables, { truncated: keys.length >= MOST || groups.size > largest.length });
    });
  } catch (err) { return fail(err); }
}

/** A command line as redis-cli reads it: words, "text with \n and \x20", 'text as it is'. */
export function redisArgs(text) {
  const src = String(text ?? '').trim();
  const word = /"((?:\\[\s\S]|[^"\\])*)"(?=\s|$)|'((?:\\'|[^'])*)'(?=\s|$)|([^\s"']\S*)/y;
  const special = { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' };
  const args = [];
  for (let at = 0; at < src.length;) {
    word.lastIndex = at;
    const m = word.exec(src);
    if (!m) throw new Error('A quote in that command is not closed, or is followed by more text.');
    args.push(m[3] ?? m[2]?.replace(/\\'/g, "'")
      ?? m[1].replace(/\\(?:x([0-9a-f]{2})|([\s\S]))/gi, (_, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : special[c] ?? c)));
    at = word.lastIndex + /^\s*/.exec(src.slice(word.lastIndex))[0].length;
  }
  return args;
}

/**
 * The commands that only read. Redis has no read-only mode for a client, so
 * anything that is not on this list is taken for a write. CONFIG GET and ACL
 * are left out on purpose: they show passwords.
 */
const REDIS_READS = new Set(`GET MGET GETRANGE SUBSTR STRLEN LCS GETBIT BITCOUNT BITPOS BITFIELD_RO PFCOUNT
  TYPE TTL PTTL EXPIRETIME PEXPIRETIME EXISTS SCAN KEYS DBSIZE RANDOMKEY DUMP SORT_RO
  HGET HMGET HGETALL HKEYS HVALS HLEN HEXISTS HSTRLEN HSCAN HRANDFIELD HTTL HPTTL HEXPIRETIME HPEXPIRETIME
  LRANGE LINDEX LLEN LPOS SMEMBERS SISMEMBER SMISMEMBER SCARD SSCAN SRANDMEMBER SINTER SUNION SDIFF SINTERCARD
  ZRANGE ZREVRANGE ZRANGEBYSCORE ZREVRANGEBYSCORE ZRANGEBYLEX ZREVRANGEBYLEX ZSCORE ZMSCORE ZCARD ZCOUNT ZLEXCOUNT
  ZRANK ZREVRANK ZSCAN ZRANDMEMBER ZINTER ZUNION ZDIFF ZINTERCARD
  XRANGE XREVRANGE XLEN XPENDING XINFO XREAD GEOPOS GEODIST GEOHASH GEOSEARCH GEORADIUS_RO GEORADIUSBYMEMBER_RO
  INFO TIME LASTSAVE PING ECHO ROLE COMMAND
  JSON.GET JSON.MGET JSON.TYPE JSON.OBJKEYS JSON.OBJLEN JSON.ARRLEN JSON.STRLEN FT.SEARCH FT.INFO FT._LIST TS.GET TS.RANGE TS.REVRANGE TS.INFO`.split(/\s+/)
  .concat(['OBJECT ENCODING', 'OBJECT IDLETIME', 'OBJECT FREQ', 'OBJECT REFCOUNT', 'MEMORY USAGE', 'MEMORY STATS', 'SLOWLOG GET', 'SLOWLOG LEN',
    'CLIENT LIST', 'CLIENT INFO', 'CLUSTER INFO', 'CLUSTER NODES', 'CLUSTER SLOTS', 'CLUSTER SHARDS', 'PUBSUB CHANNELS', 'PUBSUB NUMSUB', 'LATENCY LATEST', 'MODULE LIST']));

/** Redis "queries" are commands. `GET foo`, `HGETALL bar`, `SCAN user:*`. */
export async function execRedis(conn, text, readOnly = true) {
  try {
    const args = redisArgs(text);
    if (!args.length) throw new Error('Enter a Redis command, for example: SCAN user:*');
    const [cmd, sub] = args.map((a) => a.toUpperCase());
    if (readOnly && !REDIS_READS.has(cmd) && !REDIS_READS.has(`${cmd} ${sub}`)) {
      throw refuse(`${cmd} can modify data, and this connection is open read-only.`);
    }
    return await withRedis(conn, async (c) => {
      // SCAN with a pattern is the common case and the raw command is awkward.
      if (cmd === 'SCAN' && args.length === 2 && !/^\d+$/.test(sub)) {
        const keys = await scanKeys(c, args[1], MOST);
        if (keys.length >= MOST) throw new Error(`More than ${most} keys match. Use a narrower pattern.`);
        return { success: true, rows: keys.map((key) => ({ key })), fields: ['key'], rowCount: keys.length };
      }
      const { parseValue } = await import('../redisTypeOps.js');
      const out = await c.sendCommand(args);
      const shape = cmd === 'HGETALL' ? 'hash' : /^X(REV)?RANGE$/.test(cmd) ? 'stream' : args.some((a) => /^WITHSCORES$/i.test(a)) ? 'zset' : null;
      const rows = !Array.isArray(out) ? [{ result: stringify(out) }]
        : shape ? parseValue(shape, out).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, stringify(v)])))
          : out.map((v, i) => ({ '#': i, value: stringify(v) }));
      return { success: true, rows, fields: Object.keys(rows[0] || {}), rowCount: rows.length };
    });
  } catch (err) { return fail(err); }
}

/**
 * Per-type Redis operations for the key editor, on top of redisTypeOps.js.
 *
 *   keys     SCAN a pattern; each key with its TYPE and TTL (bounded)
 *   read     one key's whole value, parsed by its type's reply shape
 *   edit     one edit; the type is read from the server, never trusted from
 *            the client, unless the key does not exist yet (then body.type)
 *   ttl      EXPIRE n / PERSIST
 *   slowlog  SLOWLOG GET, parsed and sorted slowest-first
 *
 * edit/ttl are writes and are refused unless readOnly is false.
 */
export async function redisTypeOp(conn, body = {}, readOnly = true) {
  const t = await import('../redisTypeOps.js');
  const { op, key } = body;
  const writes = op === 'edit' || op === 'ttl';
  try {
    if (writes && (readOnly || !writesAllowed())) {
      const e = new Error(`"${op}" changes data, and this server is read-only.`);
      e.code = 'READ_ONLY';
      throw e;
    }
    return await withRedis(conn, async (c) => {
      const send = (cmd) => c.sendCommand(cmd.map(String));
      switch (op) {
        case 'keys': {
          const limit = Math.min(1000, Math.max(1, Number(body.limit) || 200));
          const keys = await scanKeys(c, body.pattern || '*', limit);
          const rows = [];
          for (const k of keys.slice(0, limit)) {
            rows.push({ key: k, type: String(await send(['TYPE', k])), ttl: Number(await send(['TTL', k])) });
          }
          return { success: true, keys: rows.sort((a, b) => a.key.localeCompare(b.key)), truncated: keys.length >= limit };
        }
        case 'read': {
          if (!key) throw new Error('A key is required.');
          const type = String(await send(['TYPE', key]));
          if (type === 'none') return { success: false, code: 'NO_SUCH_KEY', error: `Key "${key}" does not exist.` };
          const value = t.parseValue(type, await send(t.readCommand(type, key)));
          return { success: true, key, type, ttl: Number(await send(['TTL', key])), value };
        }
        case 'edit': {
          if (!key) throw new Error('A key is required.');
          let type = String(await send(['TYPE', key]));
          // A list position means nothing on its own, as items move: the change says what was
          // there (body.old) and is made only if it still is.
          const byPosition = body.edit?.index !== undefined;
          if (byPosition && typeof body.old !== 'string') throw new Error('Reload the key: a list item is changed only together with the value it had.');
          const changed = async () => {
            const now = String(await send(['TYPE', key]));
            const kept = now === 'none' ? 'list' : now;
            return {
              success: false, code: 'CHANGED', error: 'The list changed since it was read, so nothing was changed.',
              key, type: kept, value: now === 'none' ? [] : t.parseValue(now, await send(t.readCommand(now, key))),
            };
          };
          if (byPosition && type !== 'list') return changed();
          if (type === 'none') type = body.type;           // a brand-new key
          if (!type || type === 'none') throw new Error('New keys need a type.');
          // Sequential, not Promise.all: a list delete is LSET-marker then LREM,
          // and running them concurrently can remove before the marker is set.
          for (const cmd of t.editCommands(type, key, { ...body.edit, old: byPosition ? body.old : undefined })) {
            if (await send(cmd) === 0 && byPosition) return changed();
          }
          return { success: true, key, type, value: t.parseValue(type, await send(t.readCommand(type, key))) };
        }
        case 'ttl': {
          if (!key) throw new Error('A key is required.');
          await send(t.ttlCommand(key, body.seconds));
          return { success: true, key, ttl: Number(await send(['TTL', key])) };
        }
        case 'slowlog':
          return { success: true, entries: t.parseSlowlog(await send(['SLOWLOG', 'GET', String(body.count || 128)])) };
        default:
          throw new Error(`Unknown Redis operation "${op}".`);
      }
    });
  } catch (err) { return fail(err); }
}

const stringify = (v) => (v === undefined ? null : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

/** One page of a namespace; type, expiry and value only of the keys that are needed. */
async function browseRedis(conn, req) {
  const { readCommand, parseValue } = await import('../redisTypeOps.js');
  const { table, filters, terms, limit, offset } = req;
  const byKey = filters.filter((f) => f.col === 'key');
  const byRow = filters.filter((f) => f.col !== 'key');
  return withRedis(conn, async (c) => {
    const pattern = table === ROOT ? '*' : `${table.replace(/[*?[\]\\^]/g, '\\$&')}:*`;
    const wanted = Math.max(MOST, offset + limit);
    const keys = await scanKeys(c, pattern, wanted, (key) => namespaceOf(key) === table && byKey.every((f) => matches({ key }, f)));
    const complete = keys.length < wanted;

    const read = async ({ key }) => {
      const [type, ttl] = await Promise.all([c.sendCommand(['TYPE', key]), c.sendCommand(['TTL', key])]);
      let value = null;
      // A key can expire between two of these, and a module's own type has no reader here.
      try { value = parseValue(type, await c.sendCommand(readCommand(type, key))); } catch { /* shown without its value */ }
      return { key, type, ttl: ttl < 0 ? null : ttl, value: stringify(value) };
    };
    const readAll = async (list) => {
      const rows = [];
      for (let i = 0; i < list.length; i += 1000) rows.push(...await Promise.all(list.slice(i, i + 1000).map(read)));
      return rows;
    };

    const keysOnly = !byRow.length && terms.every((t) => t.col === 'key');
    let rows = keys.map((key) => ({ key }));
    if (!keysOnly) rows = (await readAll(rows)).filter((r) => byRow.every((f) => matches(r, f)));
    if (!complete) needsAll({ filters: byRow, terms }, 'key', rows.length);
    sortRows(rows, terms.length ? terms : [{ col: 'key', dir: 'ASC' }]);
    const shown = rows.slice(offset, offset + limit);
    return {
      success: true, rows: keysOnly ? await readAll(shown) : shown, fields: ['key', 'type', 'ttl', 'value'],
      rowCount: shown.length, total: complete ? rows.length : undefined,
    };
  });
}

/* ── Elasticsearch and OpenSearch ──────────────────────────────────────────
   An index is a table and its mapping is the column list, which is an honest
   fit: unlike Redis, Elasticsearch really does have a declared schema. */

/** One request. A user signs in with a password; a password without a user is an API key. */
const es = (conn, path, body, { method = body ? 'POST' : 'GET', ...more } = {}) => getJson({ ...conn, port: conn.port || 9200 }, {
  path, method, ...more,
  headers: {
    ...(conn.username ? basic(conn.username, conn.password ?? '') : conn.password ? { Authorization: `ApiKey ${conn.password}` } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

const esPath = (index, rest) => `${index ? `/${encodeURIComponent(index)}` : ''}/${rest}`;

const PAGED = 10000;   // as far as from + size reaches, unless an index says otherwise

/** A search. Past the first 10,000 hits it reads on with a scroll, which both products have. */
async function esSearch(conn, index, { from = 0, size = 100, ...body }) {
  const end = from + size;
  // The same copies of the data each time, or two pages would not fit together.
  if (end <= PAGED) return es(conn, esPath(index, '_search?preference=workbench'), { from, size, ...body });
  let res = await es(conn, esPath(index, '_search?preference=workbench&scroll=1m'), { size: 5000, ...body });
  const first = res;
  const hits = [];
  try {
    for (let at = 0; res.hits.hits.length;) {
      hits.push(...res.hits.hits.slice(Math.max(0, from - at), Math.max(0, end - at)));
      at += res.hits.hits.length;
      if (at >= end) break;
      res = await es(conn, '/_search/scroll', { scroll: '1m', scroll_id: res._scroll_id });
    }
  } finally { await es(conn, '/_search/scroll', { scroll_id: res._scroll_id }, { method: 'DELETE' }).catch(() => { /* it expires by itself */ }); }
  return { ...first, hits: { ...first.hits, hits } };
}

export async function testElasticsearch(conn) {
  try {
    const { version, cluster_name: cluster } = await es(conn, '/', undefined, { wholeTimeout: true });
    if (!version?.number) throw new Error('This address does not answer as Elasticsearch or OpenSearch. Is the port right?');
    return { success: true, version: version.number, info: `${version.distribution === 'opensearch' ? 'OpenSearch' : 'Elasticsearch'} ${version.number} (${cluster})` };
  } catch (err) { return fail(err); }
}

export async function introspectElasticsearch(conn) {
  try {
    const [mappings, stats, streams] = await Promise.all([
      es(conn, '/_mapping'),
      es(conn, '/_stats/docs').catch(() => ({})),
      es(conn, '/_data_stream').catch(() => ({})),
    ]);
    // The server counts each nested object as a document too, so then the number is not known.
    const count = (index) => (/"type":"nested"/.test(JSON.stringify(mappings[index])) ? undefined : stats.indices?.[index]?.primaries?.docs?.count);
    const table = (name, indices) => asTable({
      name, schema: 'indices',
      rowCount: indices.every((i) => count(i) !== undefined) ? indices.reduce((n, i) => n + count(i), 0) : null,
      columns: columnsOf([{ name: '_id', type: 'text', rawType: '_id', nullable: false }, ...esColumns(mappings[indices.at(-1)]?.mappings?.properties)]),
    });
    // A data stream is stored in indices of its own, whose names start with a
    // dot like the server's own. Those are left out.
    const tables = [
      ...Object.keys(mappings).filter((n) => !n.startsWith('.')).map((n) => table(n, [n])),
      ...(streams.data_streams || []).filter((s) => !s.name.startsWith('.')).map((s) => table(s.name, s.indices.map((i) => i.index_name))),
    ].sort((a, b) => a.name.localeCompare(b.name));
    return schemaOf('elasticsearch', 'cluster', ['indices'], 'indices', tables);
  } catch (err) { return fail(err); }
}

/** A query is an ES query DSL body, or a bare index name to sample it. Nothing but a search is ever sent. */
export async function execElasticsearch(conn, text, readOnly = true) {
  try {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('Enter an index name, or a JSON search body like {"index":"logs","query":{"match_all":{}}}');
    let body = { index: raw };
    if (raw.startsWith('{')) {
      try { body = JSON.parse(raw); } catch (e) { throw new Error(`That is not valid JSON: ${e.message}`); }
    } else if (/\s/.test(raw)) {
      const said = 'Only a search can run here: an index name, or a JSON search body like {"index":"logs","query":{"match_all":{}}}.';
      throw readOnly && /^(PUT|POST|DELETE|PATCH)\s/i.test(raw) ? refuse(said) : new Error(said);
    }
    const { index, ...search } = body;
    const res = await esSearch(conn, index, search);
    const rows = res.hits.hits.map((h) => ({ _id: h._id, _score: h._score, ...flatten(h._source) }));
    // An aggregation is usually asked with "size": 0, and its answer is in the buckets.
    if (!rows.length) {
      for (const [aggregation, a] of Object.entries(res.aggregations || {})) {
        const buckets = Array.isArray(a.buckets) ? a.buckets : a.buckets ? Object.entries(a.buckets).map(([key, b]) => ({ key, ...b })) : [a];
        rows.push(...buckets.map((b) => ({ aggregation, ...flatten(b) })));
      }
    }
    return { success: true, rows, fields: fieldsOf(rows), rowCount: rows.length };
  } catch (err) { return fail(err); }
}

/**
 * Nested documents flatten to dotted columns so the grid can show them. With
 * the columns of the mapping, a value stops where its column does (a point is
 * one value), and a list of objects gives each column its list of values.
 */
export function flatten(obj, columns, prefix = '', out = {}, depth = 0) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    const isObject = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (columns?.has(key) || depth >= DEEPEST) out[key] = stringify(v);
    else if (isObject(v)) flatten(v, columns, key, out, depth + 1);
    else if (columns && Array.isArray(v) && v.some(isObject)) {
      const parts = v.map((x) => (isObject(x) ? flatten(x, columns, key, {}, depth + 1) : {}));
      for (const name of fieldsOf(parts)) out[name] = stringify(parts.map((p) => p[name] ?? null));
    } else out[key] = stringify(v);
  }
  return out;
}

function fieldsOf(rows) {
  const names = new Set();
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) names.add(k);
  return [...names];
}

/** The search a grid page is. Pure: test/browse.test.mjs reads it. */
export function esBrowseBody(properties, { filters, terms, limit, offset }) {
  const typeOf = (col) => {
    const def = col.split('.').reduce((d, part) => d?.properties?.[part] ?? d?.fields?.[part], { properties });
    if (!def?.type || def.type === 'nested' || def.type === 'object') throw new Error(`"${col}" is not indexed as one value, so it cannot be searched or sorted.`);
    return def;
  };
  // Text is stored in words. Its exact form, where it has one, is a field below
  // it, and usually leaves out what is longer than 256 characters.
  const exact = (col, value = '') => {
    const def = typeOf(col);
    const sub = /text$/.test(def.type) && Object.entries(def.fields || {}).find(([, d]) => d.type === 'keyword');
    return sub && String(value).length <= (sub[1].ignore_above ?? Infinity) ? `${col}.${sub[0]}` : col;
  };
  const any = (...should) => ({ bool: { should, minimum_should_match: 1 } });
  const clause = ({ col, op, value }) => {
    if (col === '_id') {
      if (/NULL/.test(op)) return { match_all: {} };
      if (/[<>]/.test(op)) throw new Error('_id can be compared with = only.');
      return { ids: { values: [String(value).replace(/^%|%$/g, '')] } };
    }
    if (/NULL/.test(op)) return { exists: { field: typeOf(col) && col } };
    if (op === '=' || op === '!=') return { match_phrase: { [exact(col, value)]: value } };
    if (op !== 'LIKE') return { range: { [exact(col)]: { [{ '<': 'lt', '>': 'gt', '<=': 'lte', '>=': 'gte' }[op]]: value } } };
    const text = String(value).replace(/^%|%$/g, '');
    const { type } = typeOf(col);
    if (/^date/.test(type)) {
      const [gte, lt] = timeRange(text);
      return { range: { [col]: { gte, lt, format: 'strict_date_optional_time' } } };
    }
    const part = { wildcard: { [exact(col)]: { value: `*${text.replace(/[*?\\]/g, '\\$&')}*`, case_insensitive: true } } };
    return /text$/.test(type) ? any(part, { match_phrase_prefix: { [col]: text } }) : part;
  };
  // As in SQL, a missing value is not "different" from the one asked about.
  const filter = filters.flatMap((f) => (f.op === 'IS NULL' ? [] : f.op === '!=' ? (f.col === '_id' ? [] : [clause({ ...f, op: 'IS NOT NULL' })]) : [clause(f)]));
  const sort = terms.map(({ col, dir }) => {
    if (col === '_id') throw new Error('Elasticsearch cannot sort by _id.');
    if (exact(col) === col && /text$/.test(typeOf(col).type)) throw new Error(`"${col}" is stored as words only, so it cannot be sorted by.`);
    return { [exact(col)]: { order: dir.toLowerCase() } };
  });
  return {
    from: offset, size: limit, track_total_hits: true,
    query: { bool: { filter, must_not: filters.filter((f) => f.op === '!=' || f.op === 'IS NULL').map(clause) } },
    sort: sort.length ? sort : ['_doc'],
  };
}

async function browseElasticsearch(conn, req) {
  // A data stream has several indices; the last one has the newest fields.
  const properties = Object.values(await es(conn, esPath(req.table, '_mapping'))).at(-1)?.mappings?.properties || {};
  const res = await esSearch(conn, req.table, esBrowseBody(properties, req));
  const columns = new Set(esColumns(properties).map((c) => c.name));
  const rows = res.hits.hits.map((h) => ({ _id: h._id, ...flatten(h._source, columns) }));
  return { success: true, rows, fields: [...new Set(['_id', ...columns, ...fieldsOf(rows)])], rowCount: rows.length, total: res.hits.total.value };
}

/* ── Cassandra ─────────────────────────────────────────────────────────────
   The only one of the four with genuine tables and columns, so the mapping is
   nearly one-to-one. Keyspaces are schemas. */

async function withCassandra(conn, fn) {
  const cassandra = await load('cassandra');
  const { AllowListPolicy, RoundRobinPolicy } = cassandra.policies.loadBalancing;
  const port = Number(conn.port) || 9042;
  const hosts = String(conn.host || '127.0.0.1').split(',').map((h) => h.trim());
  const found = (await Promise.all(hosts.map((h) => lookup(h, { all: true })))).flat();
  const client = new cassandra.Client({
    contactPoints: found.map(({ address, family }) => `${family === 6 ? `[${address}]` : address}:${port}`),
    // Only the servers that were named: the others announce addresses that a
    // tunnel or a container does not reach. Any one of them answers for all.
    policies: { loadBalancing: new AllowListPolicy(new RoundRobinPolicy(), found.map(({ address }) => `${address}:${port}`)) },
    protocolOptions: { port },
    socketOptions: { connectTimeout: connectMs(conn) },
    ...(conn.database ? { keyspace: conn.database } : {}),
    ...(conn.username ? { credentials: { username: conn.username, password: conn.password || '' } } : {}),
    sslOptions: tlsOf({ ...conn, host: hosts[0] }) || undefined,
  });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await fn(client, cassandra);
  } catch (err) {
    // One name can have two addresses, and often only one of them is in use.
    const causes = Object.values(err.innerErrors || {});
    const cause = causes.find((e) => e.code !== 'ECONNREFUSED') || causes[0] || err;
    if (/authenti/i.test(`${cause.name} ${cause.message}`)) throw new Error(`authentication failed: ${cause.message}`);
    throw connected || cause === err ? cause : new Error(`Could not reach Cassandra at ${hosts[0]}:${port} — ${cause.message}`);
  } finally {
    await client.shutdown().catch(() => { /* already down */ });
  }
}

export async function testCassandra(conn) {
  try {
    return await withCassandra(conn, async (client) => {
      const version = (await client.execute('SELECT release_version FROM system.local')).rows[0]?.release_version || 'unknown';
      return { success: true, version, info: `Cassandra ${version}` };
    });
  } catch (err) { return fail(err); }
}

const CQL_TYPE = {
  ascii: 'text', varchar: 'text', counter: 'bigint', varint: 'numeric', timeuuid: 'uuid', timestamp: 'timestamp with time zone',
  float: 'real', double: 'double precision', inet: 'text', duration: 'text', blob: 'text',
};
const KEY_ORDER = { partition_key: 0, clustering: 1, static: 2, regular: 3 };

export async function introspectCassandra(conn) {
  try {
    return await withCassandra(conn, async (client) => {
      const system = /^system(_|$)/;
      const read = async (cql) => { const rows = []; for await (const r of await client.execute(cql)) if (!system.test(r.keyspace_name)) rows.push(r); return rows; };
      const [keyspaces, columns, views] = await Promise.all([
        read('SELECT keyspace_name FROM system_schema.keyspaces'),
        read('SELECT keyspace_name, table_name, column_name, type, kind, position FROM system_schema.columns'),
        read('SELECT keyspace_name, view_name FROM system_schema.views').catch(() => []),
      ]);
      const nameOf = (r) => `${r.keyspace_name}.${r.table_name ?? r.view_name}`;
      const viewNames = new Set(views.map(nameOf));
      const byTable = new Map();
      for (const r of columns) byTable.set(nameOf(r), [...(byTable.get(nameOf(r)) || []), r]);
      const tables = [...byTable].map(([name, rows]) => {
        // The order SELECT * uses: partition key, clustering columns, the rest.
        rows.sort((a, b) => KEY_ORDER[a.kind] - KEY_ORDER[b.kind] || a.position - b.position || (a.column_name < b.column_name ? -1 : 1));
        const isPk = (r) => KEY_ORDER[r.kind] < 2;
        return asTable({
          name: rows[0].table_name, schema: rows[0].keyspace_name, type: viewNames.has(name) ? 'MATERIALIZED VIEW' : 'TABLE',
          columns: columnsOf(rows.map((r) => ({
            name: r.column_name, type: CQL_TYPE[r.type] ?? (r.type.includes('<') ? 'json' : r.type), rawType: r.type, nullable: !isPk(r), isPk: isPk(r),
          }))),
          primaryKey: rows.filter(isPk).map((r) => r.column_name),
        });
      });
      const names = keyspaces.map((r) => r.keyspace_name).sort();
      return schemaOf('cassandra', conn.database || names[0] || '', names, conn.database || names[0] || '', tables);
    });
  } catch (err) { return fail(err); }
}

/** The first word of a statement, after comments. They end where Cassandra ends them: at \r as well. */
const cqlVerb = (cql) => /^(?:\s|--[^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*([a-z]+)/i.exec(cql)?.[1].toUpperCase();

// The protocol takes one statement at a time, so its first word says what it does.
export async function execCassandra(conn, cql, readOnly = true) {
  try {
    if (readOnly && !['SELECT', 'DESCRIBE', 'DESC', 'LIST'].includes(cqlVerb(cql))) {
      throw refuse('That statement can modify data, and this connection is open read-only.');
    }
    return await withCassandra(conn, async (client) => {
      const r = await client.execute(`${cql}\n`);   // to Cassandra, a comment only ends with its line
      const rows = [];
      if (r.rows) {
        for await (const row of r) {
          if (rows.length === MOST) throw new Error(`This query returns more than ${most} rows. Add a LIMIT.`);
          rows.push(plainRow(row));
        }
      }
      return { success: true, rows, fields: r.columns?.map((c) => c.name) || [], rowCount: rows.length };
    });
  } catch (err) { return fail(err); }
}

/** The driver's own classes (Uuid, Long, LocalDate, …) as text, and numbers where a number holds them. */
function plain(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
  if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array || v instanceof Int8Array) return `0x${Buffer.from(v).toString('hex')}`;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v, plain);
  if (v.constructor === Object || !v.constructor) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  const text = v.toString();
  return /^-?\d{1,15}$/.test(text) ? Number(text) : text;
}
const plainRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, stringify(plain(v))]));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Cassandra finds rows by partition key only, so everything else is done here.
 * ponytail: over the first 100,000 rows. Beyond them it says so instead of
 * giving half an answer; ALLOW FILTERING could be asked for =, < and >.
 */
const browseCassandra = (conn, req) => withCassandra(conn, async (client, { types }) => {
  const { table, filters, terms, limit, offset } = req;
  const id = (n) => `"${String(n).replace(/"/g, '""')}"`;
  const keyspace = req.schema || conn.database;
  const about = (await client.metadata.getTable(keyspace, table)) ?? (await client.metadata.getMaterializedView(keyspace, table));
  if (!about) throw new Error(`There is no table "${table}"${keyspace ? ` in "${keyspace}"` : ''}.`);

  // The grid asks for text with LIKE '%…%', also when a whole UUID was typed.
  const keyValue = ({ name, type }) => {
    for (const f of filters.filter((x) => x.col === name)) {
      const value = f.op === 'LIKE' ? String(f.value).replace(/^%|%$/g, '') : f.value;
      if (f.op === '=' || (f.op === 'LIKE' && UUID.test(value) && [types.dataTypes.uuid, types.dataTypes.timeuuid].includes(type.code))) {
        return type.code === types.dataTypes.boolean ? value === 'true' : value;
      }
    }
    return undefined;
  };
  const keys = about.partitionKeys.map(keyValue);
  const known = keys.length > 0 && keys.every((v) => v !== undefined);
  const from = `SELECT * FROM ${keyspace ? `${id(keyspace)}.` : ''}${id(table)}${known ? ` WHERE ${about.partitionKeys.map((k) => `${id(k.name)} = ?`).join(' AND ')}` : ''}`;

  let fields;
  const scan = async (max) => {
    const r = await client.execute(`${from} LIMIT ${max}`, known ? keys : [], { prepare: known, fetchSize: Math.min(max, 5000) });
    fields = r.columns.map((c) => c.name);
    const rows = [];
    let seen = 0;
    for await (const raw of r) {
      seen++;
      const row = plainRow(raw);
      if (filters.every((f) => matches(row, f))) rows.push(row);
    }
    return { rows, complete: seen < max };
  };
  const answer = ({ rows, complete }) => {
    const shown = rows.slice(offset, offset + limit);
    return { success: true, rows: shown, fields, rowCount: shown.length, total: complete ? rows.length : undefined };
  };

  const key = about.partitionKeys[0]?.name;
  if (!filters.length && unsorted(terms, key)) {
    // A small table is shown by its key. A larger one in the server's own
    // order, which is the only one that it can give a page of.
    const small = terms.length ? await scan(PAGED) : { complete: false };
    return answer(small.complete ? { ...small, rows: sortRows(small.rows, terms) } : await scan(offset + limit));
  }
  const all = await scan(MOST);
  if (!all.complete) needsAll(req, key, all.rows.length);
  else sortRows(all.rows, terms);
  return answer(all);
});

/* ── Neo4j ─────────────────────────────────────────────────────────────────
   A node LABEL is the closest thing to a table, and relationship types are the
   closest thing to foreign keys — so unlike the others, Neo4j can actually
   populate the ERD with edges. */

// Neo4j reads \uXXXX inside a quoted name too, so a backslash is written that way itself.
const cypherId = (n) => `\`${String(n).replace(/\\/g, '\\u005c').replace(/`/g, '``')}\``;

async function withNeo(conn, fn, { readOnly = true } = {}) {
  const neo4j = await load('neo4j');
  const address = `${conn.host || 'localhost'}:${conn.port || 7687}`;
  const tls = tlsOf(conn);
  // The driver knows three ways to check a certificate: not at all (+ssc),
  // against the CAs of this computer (+s), or against a file.
  if (tls?.checkServerIdentity) throw new Error('The Neo4j driver always checks the name in the certificate. Choose verify-full with the host name that the certificate is for, or require.');
  const check = !tls || tls.ca ? '' : tls.rejectUnauthorized ? '+s' : '+ssc';
  const open = (scheme) => neo4j.driver(`${scheme}${check}://${address}`, neo4j.auth.basic(conn.username || 'neo4j', conn.password || ''), {
    useBigInt: true,
    connectionTimeout: connectMs(conn), connectionAcquisitionTimeout: connectMs(conn) + 5000,
    ...(tls && tls.ca ? { encrypted: true, trust: tls.rejectUnauthorized ? 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES' : 'TRUST_ALL_CERTIFICATES', trustedCertificates: [conn.ssl_ca ?? conn.sslCa] } : {}),
  });
  const driver = open('neo4j');
  // In a READ session the SERVER refuses a write, whatever the text looks like.
  const session = driver.session({ database: conn.database || undefined, defaultAccessMode: readOnly ? neo4j.session.READ : neo4j.session.WRITE });
  try {
    return await fn(session, neo4j);
  } catch (err) {
    if (/Security\.(Unauthorized|AuthenticationRateLimit|CredentialsExpired|TokenExpired)/.test(err.code)) throw new Error(`authentication failed: ${err.message}`);
    if (err.code === 'ServiceUnavailable') {
      // Looking for the members of a cluster hides why the server was not reached. One direct attempt tells.
      const direct = open('bolt');
      const why = await direct.getServerInfo().then(() => err, (e) => e).finally(() => direct.close());
      throw new Error(`Could not reach Neo4j at ${address} — ${why.message.split('Caused by: ').at(-1)}`);
    }
    if (readOnly && err.code === 'Neo.ClientError.Statement.AccessMode') throw refuse(`That Cypher can modify the graph, and this connection is open read-only. ${err.message}`);
    throw err;
  } finally {
    await session.close().catch(() => {});
    await driver.close().catch(() => {});
  }
}

export async function testNeo4j(conn) {
  try {
    return await withNeo(conn, async (s) => {
      const rec = (await s.run('CALL dbms.components() YIELD name, versions RETURN name, versions[0] AS version')).records[0];
      const version = rec?.get('version') || 'unknown';
      return { success: true, version, info: `${rec?.get('name') || 'Neo4j'} ${version}` };
    });
  } catch (err) { return fail(err); }
}

/** What Neo4j calls the type of a value, and what SQL does. */
function neoType(neo4j, v) {
  if (typeof v === 'string') return ['STRING', 'text'];
  if (typeof v === 'bigint') return ['INTEGER', 'bigint'];
  if (typeof v === 'number') return ['FLOAT', 'double precision'];
  if (typeof v === 'boolean') return ['BOOLEAN', 'boolean'];
  if (Array.isArray(v)) return ['LIST as text', 'json'];
  if (neo4j.isDate(v)) return ['DATE', 'date'];
  if (neo4j.isDateTime(v)) return ['ZONED DATETIME', 'timestamp with time zone'];
  if (neo4j.isLocalDateTime(v)) return ['LOCAL DATETIME', 'timestamp'];
  if (neo4j.isLocalTime(v)) return ['LOCAL TIME', 'time'];
  if (neo4j.isTime(v)) return ['ZONED TIME', 'text'];
  return [neo4j.isPoint(v) ? 'POINT' : neo4j.isDuration(v) ? 'DURATION' : 'BYTES', 'text'];
}

export async function introspectNeo4j(conn) {
  try {
    return await withNeo(conn, async (s, neo4j) => {
      const labels = (await s.run('CALL db.labels() YIELD label RETURN label ORDER BY label')).records.map((r) => r.get('label'));
      const schema = conn.database || 'neo4j';
      const tables = [];
      for (const label of labels) {
        // Sample rather than scan: a property that appears on 1 node in 10
        // million is not a column anyone needs in the tree.
        const sample = (await s.run(`MATCH (n:${cypherId(label)}) RETURN properties(n) AS p LIMIT 100`)).records.map((r) => r.get('p'));
        const rowCount = plain((await s.run(`MATCH (n:${cypherId(label)}) RETURN count(n) AS c`)).records[0].get('c'));
        const names = [...new Set(sample.flatMap(Object.keys))].sort();
        tables.push(asTable({
          name: label, schema, rowCount,
          columns: columnsOf(names.map((name) => {
            const seen = new Map(sample.filter((p) => p[name] != null).map((p) => neoType(neo4j, p[name])));
            return { name, type: seen.size === 1 ? [...seen.values()][0] : 'text', rawType: [...seen.keys()].join(' | ') };
          })),
        }));
      }
      // Relationship types become foreign keys, so the ERD draws real edges.
      // From the server's statistics: matching them would read the whole graph.
      const graph = (await s.run('CALL db.schema.visualization()')).records[0];
      const nameOf = new Map((graph?.get('nodes') || []).map((n) => [n.elementId, n.labels[0]]));
      for (const r of graph?.get('relationships') || []) {
        const from = tables.find((t) => t.name === nameOf.get(r.startNodeElementId));
        const refTable = nameOf.get(r.endNodeElementId);
        if (from && refTable) from.foreignKeys.push({ name: r.type, columns: [], refTable, refColumns: [] });
      }
      return schemaOf('neo4j', schema, [schema], schema, tables);
    });
  } catch (err) { return fail(err); }
}

/**
 * What a read session does not stop, because it leaves the graph as it is:
 * ending the work of others and changing how the server runs.
 */
const NEO_ACTS = /\bTERMINATE\s+TRANSACTIONS?\b|\bCALL\s+db(?:ms)?(?:\s*\.\s*\w+)*?\s*\.\s*(?:kill|set|clear|checkpoint|resample|prepare|collect|stop)\w*/i;
/** Cypher without its texts and comments. A name in backticks stays, as a procedure can be written so. */
const bareCypher = (text) => String(text)
  .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  .replace(/`([^`]*)`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (_, name = '') => (/^[\w.]+$/.test(name) ? name : ' '));

export async function execNeo4j(conn, cypher, readOnly = true) {
  try {
    if (readOnly && NEO_ACTS.test(bareCypher(cypher))) throw refuse('That Cypher acts on the server itself, and this connection is open read-only.');
    return await withNeo(conn, async (s) => {
      const { records } = await s.run(String(cypher));
      const rows = records.map((rec) => Object.fromEntries(rec.keys.map((k) => [String(k), stringify(neoValue(rec.get(k)))])));
      return { success: true, rows, fields: records[0]?.keys.map(String) || [], rowCount: rows.length };
    }, { readOnly });
  } catch (err) { return fail(err); }
}

/** A node as its properties, a relationship as its type and properties, a path as both in turn. */
function neoValue(v) {
  if (Array.isArray(v)) return v.map(neoValue);
  if (v?.segments) return [neoValue(v.start), ...v.segments.flatMap((x) => [neoValue(x.relationship), neoValue(x.end)])];
  if (v?.properties) return v.type ? { [v.type]: plain(v.properties) } : plain(v.properties);
  if (v && typeof v === 'object' && v.constructor === Object) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, neoValue(x)]));
  return plain(v);
}

/** The Cypher a grid page is, and its parameters. Pure: test/browse.test.mjs reads it. */
export function cypherBrowse({ table, filters, terms, limit, offset }) {
  const params = {};
  const where = filters.map(({ col, op, value }, i) => {
    const prop = `n.${cypherId(col)}`;
    if (/NULL/.test(op)) return `${prop} ${op}`;
    params[`p${i}`] = op === 'LIKE' ? `(?is)${likePattern(value)}` : String(value);
    // [] + x is a list whether x is one or not, so a word in a list is found too.
    if (op === 'LIKE') return `any(x IN [] + ${prop} WHERE toStringOrNull(x) =~ $p${i})`;
    // Any type can be typed in the grid, so it is compared as text and, if it
    // is a number, as a number: 2.0 is 2. A wrong type is null, never an error.
    const number = /\S/.test(value) && Math.abs(Number(value)) <= Number.MAX_SAFE_INTEGER;
    if (number) params[`n${i}`] = Number(value);
    const compare = (sign) => {
      const text = `${sign === '=' || /^\d{4}-\d\d/.test(value) ? `toStringOrNull(${prop})` : prop} ${sign} $p${i}`;
      return number ? `(${text} OR ${prop} ${sign} $n${i})` : text;
    };
    return op === '!=' ? `NOT ${compare('=')}` : compare(op);
  });
  const match = `MATCH (n:${cypherId(table)})${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
  const order = terms.length ? ` ORDER BY ${terms.map((t) => `n.${cypherId(t.col)} ${t.dir}`).join(', ')}` : '';
  return { rows: `${match} RETURN properties(n) AS p${order} SKIP ${offset} LIMIT ${limit}`, count: `${match} RETURN count(n) AS c`, params };
}

const browseNeo4j = (conn, req) => withNeo(conn, async (s) => {
  const q = cypherBrowse(req);
  const rows = (await s.run(q.rows, q.params)).records.map((rec) => plainRow(rec.get('p')));
  const count = (await s.run(q.count, q.params)).records[0].get('c');
  return { success: true, rows, fields: fieldsOf(rows), rowCount: rows.length, total: plain(count) };
});

/* ── The data grid ─────────────────────────────────────────────────────────
   One page of a "table" for each engine: { table, schema, filters, terms,
   limit, offset } → { success, rows, fields, total }. */

const caught = (fn) => (conn, req) => fn(conn, req).catch(fail);
/** For the Server info window (serverInfo.js), which asks only what it has written down itself. */
export const ASK = {
  redis: (conn, fn) => withRedis(conn, (c) => fn((...words) => c.sendCommand(words))),
  elasticsearch: (conn, fn) => fn((path) => es(conn, path)),
};

export const BROWSE = { redis: caught(browseRedis), elasticsearch: caught(browseElasticsearch), cassandra: caught(browseCassandra), neo4j: caught(browseNeo4j) };

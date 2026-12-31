/**
 * timeseries.js — time-series databases that answer over HTTP.
 *
 *   influxdb    InfluxDB 1.x, 2.x and 3.x (InfluxQL, Flux, SQL)
 *   prometheus  Prometheus and what copies its API: VictoriaMetrics, Thanos,
 *               Mimir, Cortex, M3 (PromQL)
 *   opentsdb    OpenTSDB's own query strings and JSON
 *   graphite    Graphite render targets
 *
 * The workbench thinks in tables, so: an InfluxDB measurement is a table in its
 * retention policy, and a metric is a table with a time, its labels and a value.
 *
 * node:http rather than fetch(): fetch cannot take the connection's own CA or
 * client certificate, and cannot say which server name to expect through a tunnel.
 */
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { sslOptions } from '../sslConfig.js';
import { readOnlyStatement } from '../writeGate.js';
import { parseDelimited } from '../../src/utils/delimitedText.js';
import { facts } from './pgTimeseries.js';
import { likePattern, matches, sortRows } from '../rowFilter.js';

const MAX_ANSWER = 128 * 1024 * 1024;

const refuse = (reason) => Object.assign(new Error(reason), { code: 'READ_ONLY' });
const unsafeInteger = /^-?\d{16,}$/;

/** JSON whose integers past 2^53 stay exact, as text. */
const parseJson = (text) => JSON.parse(text, (_key, v, ctx) => (
  typeof v === 'number' && !Number.isSafeInteger(v) && unsafeInteger.test(ctx?.source ?? '') ? ctx.source : v));

/** One HTTP request. `io` carries the running request, so a cancel can end it. */
function send(conn, { path, query, method = 'GET', headers = {}, body, io = {}, wholeTimeout }) {
  const tls = sslOptions('http', conn, (p) => readFileSync(p));
  const search = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== ''))}` : '';
  const seconds = Number(conn.timeout) > 0 ? Math.min(Number(conn.timeout), 120) : 10;
  return new Promise((resolve, reject) => {
    const req = (tls ? https : http).request({
      host: conn.host || '127.0.0.1', port: conn.port, path: path + search, method, ...(tls || {}),
      headers: { Accept: 'application/json', ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_ANSWER) { req.destroy(new Error('The answer is larger than 128 MB. Ask for a shorter time range or add a LIMIT.')); return; }
        chunks.push(c);
      });
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', reject);
    });
    // Like the SQL drivers: the limit is on connecting. A query may take long,
    // and has a Cancel button; only a connection test limits the whole answer.
    const timer = setTimeout(() => req.destroy(new Error(`connect ETIMEDOUT ${conn.host}:${conn.port}`)), seconds * 1000);
    if (!wholeTimeout) req.on('socket', (s) => (s.connecting ? s.once('connect', () => clearTimeout(timer)) : clearTimeout(timer)));
    req.on('error', (err) => { clearTimeout(timer); reject(err); });
    io.req = req;
    if (io.cancelled) req.destroy(new Error('cancelled'));
    req.end(body);
  });
}

/** What a failed answer says, in the server's own words where it has any. */
function failure({ status, text }) {
  let said = '';
  try {
    const j = JSON.parse(text);
    said = [j.message, j.error?.message, j.error?.root_cause?.[0]?.reason, j.error?.reason, j.error, j.errors?.[0]].find((v) => typeof v === 'string' && v) || '';
  } catch { if (!/^\s*</.test(text)) said = text.trim().slice(0, 500); }
  if (status === 401 || status === 403) return new Error(`authentication failed (HTTP ${status})${said ? `: ${said}` : ''}`);
  return new Error(said || `The server answered HTTP ${status}.`);
}

export const getJson = (conn, req) => send(conn, req).then(asJson);

function asJson(res) {
  if (res.status >= 400) throw failure(res);
  try { return parseJson(res.text); } catch { throw new Error('The server did not answer with JSON. Is the port right?'); }
}

/** Run `fn(io)`; turn what it throws into the drivers' result shape. */
async function attempt(fn, cancelToken, registerCancel, engine) {
  const io = { cancelled: false };
  registerCancel?.(cancelToken, engine, async () => { io.cancelled = true; io.req?.destroy(new Error('cancelled')); });
  try { return await fn(io); } catch (err) {
    if (io.cancelled) return { success: false, error: 'Query cancelled', cancelled: true };
    return { success: false, error: err.message, ...(err.code === 'READ_ONLY' ? { code: 'READ_ONLY' } : {}) };
  }
}

export const basic = (user, password) => ({ Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });
const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
const table = (rows, fields) => ({ success: true, rows, fields: fields ?? columnsOf(rows), rowCount: rows.length });

/** Every column of rows that do not all have the same ones, `value` last. */
function columnsOf(rows) {
  const names = new Set();
  for (const r of rows) for (const k of Object.keys(r)) names.add(k);
  if (names.delete('value')) names.add('value');
  return [...names];
}

// Named as SQL names them, so a copy into another database gets columns that
// hold the values: InfluxDB's integer has 64 bits.
const SQL_TYPE = { float: 'double precision', integer: 'bigint', unsigned: 'numeric(20,0)', string: 'text', boolean: 'boolean' };
const column = (name, type, nullable = true) => ({ name, type: SQL_TYPE[type] ?? (type.includes('|') ? 'text' : type), rawType: type, nullable, isPk: false, isFk: false, isUnique: false, default: null });
const asTable = (t) => ({ type: 'BASE TABLE', rowCount: null, comment: null, definition: null, primaryKey: [], foreignKeys: [], indices: [], uniques: [], checks: [], ...t, columns: t.columns.map((c, i) => ({ ...c, ordinal: i + 1 })) });
const schemaOf = (engine, database, schemas, tables, more = {}) => ({ success: true, engine, database, schemas, defaultSchema: schemas[0], tables, routines: [], sequences: [], enums: [], ...more });

/** Run `fn` over `items`, a few at a time. */
async function eachOf(items, fn, atOnce = 8) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/* ── InfluxDB ────────────────────────────────────────────────────────────── */

const OWN_DATABASES = new Set(['_internal', '_monitoring', '_tasks']);
const influxId = (n) => `"${String(n).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const influxText = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/**
 * Which InfluxDB this is, and how to sign in to it. Asked every time: behind a
 * tunnel, host and port do not identify a server.
 */
async function influxServer(conn, io, wholeTimeout) {
  const token = conn.password ? { Authorization: `Token ${conn.password}` } : {};
  const ping = await send(conn, { path: '/ping', headers: token, io, wholeTimeout });
  const version = ping.headers['x-influxdb-version'];
  if (!version && !ping.headers['x-influxdb-build']) {
    throw ping.status >= 400 && ping.status !== 404 ? failure(ping) : new Error('This address does not answer as InfluxDB. Is the port right?');
  }
  // InfluxDB Cloud names no number; it has the 2.x interface.
  const major = Number(/\d+/.exec(version || '')?.[0]) || 2;
  const auth = major === 1 && conn.username ? basic(conn.username, conn.password ?? '') : token;
  return { conn, io, major, auth, db: conn.database || '' };
}

/** Run InfluxQL and return its statements' series. Reads go out as GET, which InfluxDB 1.x limits to reads. */
async function influxQl(s, q, method = 'GET') {
  const j = await getJson(s.conn, { path: '/query', method, query: { db: s.db, q }, headers: s.auth, io: s.io });
  const failed = j.error || j.results?.find((r) => r.error)?.error;
  if (failed) throw new Error(failed);
  return (j.results || []).map((r) => r.series || []);
}

/** InfluxQL series as rows: grouping tags become columns, and so does the measurement when there are several. */
export function influxRows(series) {
  const named = new Set(series.map((s) => s.name)).size > 1;
  const fields = [...new Set(series.flatMap((s) => [...(named ? ['measurement'] : []), ...Object.keys(s.tags || {}), ...s.columns]))];
  const rows = series.flatMap((s) => (s.values || []).map((v) => ({
    ...(named ? { measurement: s.name } : {}), ...s.tags, ...Object.fromEntries(s.columns.map((c, i) => [c, v[i]])),
  })));
  return table(rows, fields);
}

/** InfluxDB 3's SQL. Its times are UTC and it does not say so. */
async function influxSql(s, text) {
  const rows = await getJson(s.conn, {
    path: '/api/v3/query_sql', method: 'POST', headers: { ...s.auth, 'Content-Type': 'application/json' }, io: s.io,
    body: JSON.stringify({ db: s.db, q: text.replace(/[;\s]+$/, ''), format: 'json' }),
  });
  for (const r of rows) if (/^\d{4}-\d\d-\d\dT[\d:.]+$/.test(r.time)) r.time += 'Z';
  return rows;
}

async function influxDatabases(s) {
  const [series] = await influxQl(s, 'SHOW DATABASES');
  return (series[0]?.values || []).map((v) => v[0]).filter((n) => !OWN_DATABASES.has(n));
}

/** Flux's annotated CSV: blocks of rows, each with its own types and header. */
export function fluxRows(csv) {
  const rows = [];
  let types = [], defaults = [], header = null;
  for (const line of parseDelimited(csv, { skipBlankLines: false, nullLiteral: '' })) {
    if (line.length <= 1) { header = null; continue; }
    if (line[0]?.startsWith('#')) {
      if (line[0] === '#datatype') { types = line; header = null; }
      if (line[0] === '#default') defaults = line;
      continue;
    }
    if (!header) { header = line; continue; }
    const row = {};
    header.forEach((name, i) => {
      if (!name) return;
      const v = line[i] || defaults[i] || null;
      const n = /^(double|long|unsignedLong)$/.test(types[i] || '') && v !== null && !unsafeInteger.test(v) ? Number(v) : NaN;
      row[name] = Number.isFinite(n) ? n : types[i] === 'boolean' && v !== null ? v === 'true' : v;
    });
    // Flux reports an error found mid-way as a row of its own.
    if ('error' in row && 'reference' in row) throw new Error(row.error);
    rows.push(row);
  }
  // Which result and which group a row came from says nothing when there is one.
  for (const k of ['result', 'table']) if (new Set(rows.map((r) => r[k])).size <= 1) rows.forEach((r) => delete r[k]);
  return table(rows);
}

/** Which language is this text in? Quoted text is ignored. */
export function influxLanguage(text, major) {
  const bare = String(text).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  if (/^\s*INSERT\s/i.test(bare)) return 'line';
  if (/\|>|^\s*import\s+(?:\w+\s+)?""|^\s*(?:\w+\s*=\s*)?(?:from|buckets)\s*\(/m.test(bare)) return 'flux';
  if (major < 3) return 'influxql';
  // Version 3 takes SQL too. A length of time without quotes and these functions are only in InfluxQL; a comment settles the rest.
  if (/^\s*\/\*\s*InfluxQL\s*\*\//i.test(bare) || /\b\d+(?:ns|ms|[uµsmhdw])\b|\b(?:first|last|top|bottom|spread|percentile|integral|elapsed|(?:non_negative_)?(?:derivative|difference)|moving_average|cumulative_sum)\s*\(/i.test(bare)) return 'influxql';
  return /^\s*SHOW\s+(?:MEASUREMENTS|FIELD|TAG|SERIES|DATABASES|RETENTION)|\btime\s*\(|\bfill\s*\(|=~|!~|\bS(?:LIMIT|OFFSET)\b/i.test(bare) ? 'influxql' : 'sql';
}

/**
 * Is this InfluxQL plainly one read? Judged on the raw text, quotes and all:
 * InfluxQL has /regular expressions/ in which a lone quote is ordinary, so no
 * reading of the quotes can be trusted. A value that contains `;` or the word
 * INTO is refused with it, which is the safe side to be wrong on.
 */
export function influxQlReadOnly(text) {
  const src = String(text).replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '').replace(/[;\s]+$/, '');
  const verb = (/^[A-Za-z]+/.exec(src)?.[0] || 'That statement').toUpperCase();
  if (!/^(SELECT|SHOW|EXPLAIN)$/.test(verb)) return `${verb} is not a read, and this server is read-only.`;
  if (src.includes(';')) return 'Only one statement can run here while the server is read-only.';
  if (/\bINTO\b/i.test(src)) return 'That statement contains INTO, which stores its result, and this server is read-only.';
  return null;
}

/** Flux packages that only compute or read. Everything else may write or reach out. */
const FLUX_READS = new Set(['array', 'bitwise', 'date', 'date/boundaries', 'dict', 'influxdata/influxdb/sample',
  'influxdata/influxdb/schema', 'influxdata/influxdb/v1', 'interpolate', 'join', 'json', 'math', 'regexp', 'runtime',
  'strings', 'system', 'timezone', 'types', 'universe', 'experimental/aggregate', 'experimental/date/boundaries']);

/** Is this Flux plainly a read? `to` is the built-in that writes; packages can do anything. */
export function fluxReadOnly(text) {
  const src = String(text);
  const imports = [...src.matchAll(/\bimport\s+(?:\w+\s+)?"([^"]*)"/g)].map((m) => m[1]);
  if ((src.match(/\bimport\b/g) || []).length !== imports.length) return 'An import in this Flux script cannot be read, and this server is read-only.';
  const other = imports.find((p) => !FLUX_READS.has(p));
  if (other !== undefined) return `The Flux package "${other}" may change something, and this server is read-only.`;
  if (/(?<![.\w])to\b(?!\s*:)/.test(src)) return 'This Flux script uses "to", which writes, and this server is read-only.';
  return null;
}

export const testInflux = (conn) => attempt(async (io) => {
  const s = await influxServer(conn, io, true);
  const names = await influxDatabases(s);
  if (conn.database && !names.includes(conn.database)) {
    throw new Error(`There is no database or bucket "${conn.database}" that this sign-in can read.${names.length ? ` It can read: ${names.slice(0, 20).join(', ')}.` : ''}`);
  }
  return { success: true };
});

/** 1, 2 or 3, asked of the server: InfluxDB 3 takes SQL, and the translator writes for it accordingly. */
export const influxMajor = (conn) => attempt(async (io) => ({ success: true, major: (await influxServer(conn, io, true)).major }));

export const listInfluxDatabases = (conn) => attempt(async (io) => ({ success: true, databases: await influxDatabases(await influxServer(conn, io)) }));

export const execInflux = (conn, text, readOnly = true, cancelToken, registerCancel) => attempt(async (io) => {
  const s = await influxServer(conn, io);
  const lang = influxLanguage(text, s.major);
  if (readOnly) {
    if (lang === 'line') throw refuse('INSERT is not a read, and this server is read-only.');
    const sql = lang === 'sql' ? readOnlyStatement(text) : null;
    const reason = lang === 'flux' ? fluxReadOnly(text) : lang === 'influxql' ? influxQlReadOnly(text) : sql.ok ? null : sql.reason;
    if (reason) throw refuse(reason);
  }
  const json = { ...s.auth, 'Content-Type': 'application/json' };
  if (lang === 'line') {
    const [, rp, lines] = /^\s*INSERT\s+(?:INTO\s+("(?:\\.|[^"\\])*"|\S+)\s+)?([\s\S]*)$/i.exec(text);
    const res = await send(conn, { path: '/write', method: 'POST', query: { db: s.db, rp: rp?.replace(/^"|"$/g, ''), precision: 'ns' }, headers: s.auth, body: lines.trim(), io });
    if (res.status >= 400) throw failure(res);
    return { success: true, rows: [], fields: [], rowCount: lines.trim().split('\n').length };
  }
  if (lang === 'flux') {
    if (s.major === 2 && !conn.username) throw new Error('Flux needs the organisation: enter it in the connection, in "User or organisation".');
    const res = await send(conn, {
      path: '/api/v2/query', method: 'POST', query: { org: s.major === 2 ? conn.username : '' }, io,
      headers: { ...json, Accept: 'application/csv', ...(s.major === 1 && conn.username ? { Authorization: `Token ${conn.username}:${conn.password ?? ''}` } : {}) },
      body: JSON.stringify({ query: text, type: 'flux', dialect: { annotations: ['datatype', 'group', 'default'], header: true } }),
    });
    if (res.status >= 400) throw failure(res);
    return fluxRows(res.text);
  }
  if (lang === 'sql') return table(await influxSql(s, text));
  const results = await influxQl(s, text, readOnly ? 'GET' : 'POST');
  return influxRows(results.findLast((r) => r.length) || []);
}, cancelToken, registerCancel, 'influxdb');

/** A connection without a database looks at the first one, as the tree would. */
async function influxWithDb(conn, io) {
  const s = await influxServer(conn, io);
  s.db ||= (await influxDatabases(s))[0] || '';
  if (!s.db) throw new Error('This server has no database or bucket yet.');
  return s;
}

/** Field name → type, and tag names, per measurement. 3.x has no retention policies to name. */
async function influxKeys(s, rp, measurement) {
  const from = measurement === undefined ? (s.major < 3 && rp ? ` FROM ${influxId(rp)}./.*/` : '')
    : ` FROM ${s.major < 3 && rp ? `${influxId(rp)}.` : ''}${influxId(measurement)}`;
  const out = new Map();
  const at = (name) => out.get(name) || out.set(name, { fields: {}, tags: [] }).get(name);
  for (const f of (await influxQl(s, `SHOW FIELD KEYS ON ${influxId(s.db)}${from}`))[0] || []) {
    // One field may be stored with two types, in different shards.
    for (const [name, type] of f.values) at(f.name).fields[name] = [at(f.name).fields[name], type].filter(Boolean).join('|');
  }
  for (const t of (await influxQl(s, `SHOW TAG KEYS ON ${influxId(s.db)}${from}`))[0] || []) {
    // Tags are indexed per database, so a measurement of another policy shows up here.
    if (out.has(t.name)) at(t.name).tags = t.values.map((v) => v[0]);
  }
  return out;
}

export const introspectInflux = (conn) => attempt(async (io) => {
  const s = await influxWithDb(conn, io);
  let policies = [{ name: 'iox', default: true }];
  if (s.major < 3) {
    const [[series]] = await influxQl(s, `SHOW RETENTION POLICIES ON ${influxId(s.db)}`);
    policies = (series?.values || []).map((v) => Object.fromEntries(series.columns.map((c, i) => [c, v[i]])));
    policies.sort((a, b) => Number(b.default) - Number(a.default));
  }
  const tables = [];
  for (const p of policies) {
    for (const [name, { fields, tags }] of await influxKeys(s, p.name)) {
      tables.push(asTable({
        name, schema: p.name,
        columns: [column('time', 'timestamptz', false), ...tags.map((t) => column(t, 'string')), ...Object.entries(fields).map(([f, type]) => column(f, type))],
        timeSeries: facts({
          timeColumn: 'time', tags,
          partition: s.major < 3 ? String(p.shardGroupDuration ?? '').replace(/(?<=h)0m0s$/, '') : null,
          retention: p.duration && p.duration !== '0s' ? p.duration : null,
        }),
      }));
    }
  }
  return schemaOf('influxdb', s.db, policies.map((p) => p.name), tables);
});

/** The time range that text such as "2026", "2026-01-05" or "2026-01-05T10:3" names: [from, to). */
export function timeRange(text) {
  const parts = /^(\d{4})(?:-(\d\d)(?:-(\d\d)(?:[T ](\d\d)(?::(\d\d)(?::(\d\d))?)?)?)?)?/.exec(text.trim())?.slice(1).filter((p) => p !== undefined).map(Number);
  if (!parts) throw new Error('Type a time as it is written here, for example 2026-01-05 or 2026-01-05T10:30.');
  const at = (extra) => { const p = [...parts]; p[p.length - 1] += extra; if (p.length > 1) p[1] -= 1; return new Date(Date.UTC(p[0], p[1] ?? 0, ...p.slice(2))).toISOString(); };
  return [at(0), at(1)];
}

function influxFilter({ col, op, value }, { fields, tags }) {
  const type = col === 'time' ? 'time' : tags.includes(col) ? 'tag' : fields[col];
  if (!type) throw new Error(`There is no column "${col}".`);
  const id = col === 'time' ? 'time' : influxId(col);
  if (/NULL/.test(op)) {
    if (type !== 'tag') throw new Error('InfluxDB can only look for a missing value in a tag.');
    return `${id} ${op === 'IS NULL' ? '=' : '!='} ''`;
  }
  if (op === 'LIKE' && type === 'time') {
    const [from, to] = timeRange(String(value).replace(/%/g, ''));
    return `time >= '${from}' AND time < '${to}'`;
  }
  if (op === 'LIKE') {
    if (type !== 'tag' && type !== 'string') throw new Error(`"${col}" is not text, so it cannot be searched for a part of it.`);
    return `${id} =~ /(?i)${likePattern(value).replace(/[\r\n]+/g, '.')}/`;
  }
  if (type === 'time' || type === 'tag' || type === 'string') return `${id} ${op} ${influxText(value)}`;
  if (!(type === 'boolean' ? /^(true|false)$/i : /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i).test(String(value))) throw new Error(`"${value}" is not a ${type} value for "${col}".`);
  return `${id} ${op} ${String(value).toLowerCase()}`;
}

const sqlId = (n) => `"${String(n).replace(/"/g, '""')}"`;
const sqlText = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** InfluxDB 3: in SQL, because its InfluxQL applies LIMIT to each field on its own. */
async function browseInflux3(s, keys, { table: name, filters, terms, limit, offset, oldestFirst }) {
  const from = `FROM ${sqlId(name)}${filters.length ? ` WHERE ${filters.map(({ col, op, value }) => (
    /NULL/.test(op) ? `${sqlId(col)} ${op}` : op === 'LIKE' ? `CAST(${sqlId(col)} AS VARCHAR) ILIKE ${sqlText(value)}` : `${sqlId(col)} ${op} ${sqlText(value)}`)).join(' AND ')}` : ''}`;
  const order = (terms.length ? terms : [{ col: 'time', dir: oldestFirst ? 'ASC' : 'DESC' }]).map((t) => `${sqlId(t.col)} ${t.dir}`).join(', ');
  const rows = await influxSql(s, `SELECT * ${from} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`);
  const [count] = await influxSql(s, `SELECT COUNT(*) AS n ${from}`);
  return { ...table(rows, ['time', ...keys.tags, ...Object.keys(keys.fields)]), total: Number(count.n) };
}

async function browseInflux(conn, req, io) {
  const { schema, table: name, filters, terms, limit, offset, oldestFirst } = req;
  const s = await influxWithDb(conn, io);
  const keys = (await influxKeys(s, schema, name)).get(name);
  if (!keys) throw new Error(`There is no measurement "${name}"${schema ? ` in "${schema}"` : ''}.`);
  if (s.major >= 3) return browseInflux3(s, keys, req);
  if (terms.some((t) => t.col !== 'time')) throw new Error('InfluxDB can only sort by time.');
  const from = `${schema ? `${influxId(schema)}.` : ''}${influxId(name)}`;
  const where = filters.length ? ` WHERE ${filters.map((f) => influxFilter(f, keys)).join(' AND ')}` : '';
  const [series] = await influxQl(s, `SELECT * FROM ${from}${where} ORDER BY time ${terms[0]?.dir ?? (oldestFirst ? 'ASC' : 'DESC')} LIMIT ${limit} OFFSET ${offset}`);
  // COUNT(*) counts each field on its own, so it is the number of rows only
  // when there is one field. With more, no total is better than a wrong one.
  let total;
  if (Object.keys(keys.fields).length === 1) {
    const [count] = await influxQl(s, `SELECT COUNT(*) FROM ${from}${where}`);
    total = Number(count[0]?.values?.[0]?.[1] ?? 0);
  }
  return { ...influxRows(series), total };
}

/* ── Engines that hold samples: a time, labels, a value ──────────────────── */

const iso = (seconds) => new Date(seconds * 1000).toISOString();
/** 1.5 for "1.5", and "NaN" or "+Inf" as they are: JSON has no such numbers. */
const sample = (v) => (v !== null && Number.isFinite(Number(v)) ? Number(v) : v);

const HOUR = 3600;
const WINDOWS = [HOUR, 24 * HOUR, 30 * 24 * HOUR, 3650 * 24 * HOUR];

/** The rows without the column that names the table they came from. */
const without = (rows, name) => rows.map((r) => { const rest = { ...r }; delete rest[name]; return rest; });

/** The earliest time a filter lets through, as a number; -Infinity where it does not say. */
function startOf({ col, op, value }) {
  if (col !== 'time' || !['=', '>', '>=', 'LIKE'].includes(op)) return -Infinity;
  try { return Date.parse(timeRange(String(value).replace(/%/g, ''))[0]); } catch { return -Infinity; }
}

/**
 * One page of raw samples. These engines have no "newest rows" query, so look
 * back an hour, then further, until the page is full.
 * ponytail: every page reads its window again; keep the samples between pages
 * if scrolling far back in a busy metric turns out to be slow.
 */
async function browseSamples(read, io, { filters, terms, limit, offset, oldestFirst }, rollsUp = false) {
  const newestFirst = (!terms.length && !oldestFirst) || (terms.length === 1 && terms[0].col === 'time' && terms[0].dir === 'DESC');
  const order = terms.length ? terms : [{ col: 'time', dir: oldestFirst ? 'ASC' : 'DESC' }];
  let rows = [], complete = false, oldest = Infinity;
  // A filter on the time says how far back there is anything to find.
  const since = Math.max(...filters.map(startOf));
  const all = Math.min(WINDOWS.at(-1), Math.max(60, Math.ceil((Date.now() - since) / 1000) + 1));
  for (const seconds of newestFirst || rollsUp ? [...WINDOWS.filter((w) => w < all), all] : [all]) {
    // Only what is older than the rows already here: Graphite answers a longer
    // look back from coarser samples, where the recent ones may be missing.
    let older;
    try { older = (await read(seconds)).filter((r) => !(Date.parse(r.time) >= oldest)); } catch (err) {
      if (rows.length && newestFirst) break;   // the longer look back was too much for the server
      if (!io?.cancelled) err.message += ' A filter on the time column makes it read less.';
      throw err;
    }
    for (const r of older) oldest = Math.min(oldest, Date.parse(r.time));
    rows = rows.concat(older.filter((r) => filters.every((f) => matches(r, f))));
    complete = seconds === all;
    if (newestFirst && rows.length >= offset + limit) break;
  }
  sortRows(rows, order);
  return { ...table(rows.slice(offset, offset + limit), columnsOf(rows)), total: complete ? rows.length : undefined };
}

const metricTable = (name, labels, more = {}) => asTable({
  name, schema: 'metrics', comment: more.help || null,
  columns: [column('time', 'timestamptz', false), ...labels.map((l) => column(l, 'string')), column('value', 'float')],
  timeSeries: facts({ timeColumn: 'time', kind: more.type, tags: labels }),
});

/* ── Prometheus ──────────────────────────────────────────────────────────── */

// The labels of each metric are one request each, so a server with a great many
// metrics lists the rest without them.
const MAX_LABELLED = 1000;

function promSend(conn, path, req) {
  const prefix = String(conn.database || '').replace(/^\/*|\/+$/g, '');
  const { username: user, password } = conn;
  // User and password: Basic. A password alone is a token. A user alone names
  // the tenant, as Mimir, Cortex and Loki expect it.
  const headers = user && password ? basic(user, password) : password ? { Authorization: `Bearer ${password}` } : user ? { 'X-Scope-OrgID': user } : {};
  return send(conn, { ...req, path: `${prefix ? `/${prefix}` : ''}${path}`, headers: { ...headers, ...req.headers } });
}

function promRequest(conn, path, { io, wholeTimeout, ...query }) {
  return promSend(conn, `/api/v1/${path}`, {
    headers: query.query ? form : {}, io, wholeTimeout,
    ...(query.query ? { method: 'POST', body: String(new URLSearchParams(query)) } : { query }),
  }).then(asJson).then((j) => {
    if (j.status !== 'success') throw new Error(j.error || 'The server did not answer as Prometheus. Is the port right?');
    return j.data;
  });
}

/** A PromQL answer as rows. A label called time or value would hide the real one. */
export function promRows({ resultType, result }) {
  if (resultType === 'scalar' || resultType === 'string') return table([{ time: iso(result[0]), value: resultType === 'string' ? result[1] : sample(result[1]) }]);
  const rows = result.flatMap((r) => {
    const labels = Object.fromEntries(Object.entries(r.metric || {}).map(([k, v]) => [k === '__name__' ? 'metric' : k === 'time' || k === 'value' ? `label_${k}` : k, v]));
    const points = [...(r.value ? [r.value] : r.values || []), ...(r.histogram ? [r.histogram] : r.histograms || [])];
    return points.map(([t, v]) => ({ time: iso(t), ...labels, value: typeof v === 'object' && v !== null ? JSON.stringify(v) : sample(v) }));
  });
  return table(rows);
}

export const testPrometheus = (conn) => attempt(async (io) => { await promRequest(conn, 'query', { query: '1', io, wholeTimeout: true }); return { success: true }; });

export const execPrometheus = (conn, text, _readOnly, cancelToken, registerCancel) => attempt(
  async (io) => promRows(await promRequest(conn, 'query', { query: String(text).replace(/[;\s]+$/, ''), io })), cancelToken, registerCancel, 'prometheus');

const promText = (v) => JSON.stringify(String(v));

export const introspectPrometheus = (conn) => attempt(async (io) => {
  // start=0: VictoriaMetrics otherwise names only what it saw today.
  const names = await promRequest(conn, 'label/__name__/values', { start: 0, io });
  const about = await promRequest(conn, 'metadata', { io }).catch(() => ({}));
  const labels = await eachOf(names.slice(0, MAX_LABELLED), (n) => promRequest(conn, 'labels', { 'match[]': `{__name__=${promText(n)}}`, start: 0, io }).catch(() => []));
  return schemaOf('prometheus', conn.database || '', ['metrics'],
    names.map((n, i) => metricTable(n, (labels[i] || []).filter((l) => l !== '__name__').map((l) => (l === 'time' || l === 'value' ? `label_${l}` : l)), about[n]?.[0])));
});

function browsePrometheus(conn, req, io) {
  // The server narrows by label where it can; the rest is done here.
  const exact = req.filters.filter((f) => (f.op === '=' || f.op === '!=') && !['time', 'value', 'label_time', 'label_value'].includes(f.col) && /^\w+$/.test(f.col));
  const selector = `{${[`__name__=${promText(req.table)}`, ...exact.map((f) => `${f.col}${f.op}${promText(f.value)}`)].join(',')}}`;
  return browseSamples(async (seconds) => without(promRows(await promRequest(conn, 'query', { query: `${selector}[${seconds}s]`, io })).rows, 'metric'), io, req);
}

/* ── OpenTSDB ────────────────────────────────────────────────────────────── */

const MAX_METRICS = 10000;
const maybeBasic = (conn) => (conn.username ? basic(conn.username, conn.password ?? '') : {});

/** OpenTSDB's answer: one entry per series, its points keyed by time. */
export function tsdbRows(series) {
  return table(series.flatMap((s) => Object.entries(s.dps || {}).map(([t, v]) => ({
    time: iso(t.length > 11 ? Number(t) / 1000 : Number(t)), metric: s.metric, ...s.tags, value: sample(v),
  }))));
}

export const testOpentsdb = (conn) => attempt(async (io) => {
  const v = await getJson(conn, { path: '/api/version', headers: maybeBasic(conn), io, wholeTimeout: true });
  if (!v.version) throw new Error('This address does not answer as OpenTSDB. Is the port right?');
  return { success: true };
});

export const execOpentsdb = (conn, text, readOnly = true, cancelToken, registerCancel) => attempt(async (io) => {
  const q = String(text).trim().replace(/;$/, '');
  // A query with delete set removes what it returns.
  if (readOnly && /delete/i.test(q)) throw refuse('A query that mentions delete can remove the data it reads, and this server is read-only.');
  const headers = maybeBasic(conn);
  return tsdbRows(await getJson(conn, q.startsWith('{')
    ? { path: '/api/query', method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: q, io }
    : { path: `/api/query?${new URLSearchParams(q)}`, headers, io }));
}, cancelToken, registerCancel, 'opentsdb');

export const introspectOpentsdb = (conn) => attempt(async (io) => {
  const headers = maybeBasic(conn);
  const names = await getJson(conn, { path: '/api/suggest', query: { type: 'metrics', max: MAX_METRICS }, headers, io });
  // The index of tags is off unless the owner turned it on. Without it, ask for
  // the last hour as one series: the answer names the tags it was made from.
  const tags = await eachOf(names.slice(0, MAX_LABELLED), async (n) => {
    const known = await getJson(conn, { path: '/api/search/lookup', query: { m: n, limit: 100 }, headers, io }).then((r) => r.results || [], () => []);
    const from = known.length ? known : await getJson(conn, { path: '/api/query', query: { start: '1h-ago', m: `sum:1h-avg:${n}` }, headers, io }).catch(() => []);
    return [...new Set(from.flatMap((x) => [...Object.keys(x.tags || {}), ...(x.aggregateTags || [])]))].sort();
  });
  return schemaOf('opentsdb', '', ['metrics'], names.map((n, i) => metricTable(n, tags[i] || [])));
});

const browseOpentsdb = (conn, req, io) => browseSamples(async (seconds) => without(tsdbRows(await getJson(conn, {
  // "none" returns every series as stored; any other name would combine them.
  path: '/api/query', query: { start: `${seconds}s-ago`, m: `none:${req.table}`, ms: 'true' }, headers: maybeBasic(conn), io,
})).rows, 'metric'), io, req);

/* ── Graphite ────────────────────────────────────────────────────────────── */

export const graphiteRows = (series) => table(series.flatMap((s) => (s.datapoints || []).filter(([v]) => v !== null)
  .map(([v, t]) => ({ time: iso(t), series: s.target, value: sample(v) }))));

export const testGraphite = (conn) => attempt(async (io) => {
  const found = await getJson(conn, { path: '/metrics/find', query: { query: '*' }, headers: maybeBasic(conn), io, wholeTimeout: true });
  if (!Array.isArray(found)) throw new Error('This address does not answer as Graphite. Is the port right?');
  return { success: true };
});

/** One target per line, or a render query string: target=…&from=-2d. */
export const execGraphite = (conn, text, _readOnly, cancelToken, registerCancel) => attempt(async (io) => {
  const q = String(text).trim().replace(/;$/, '');
  const params = new URLSearchParams(/(^|&)target=/.test(q) ? q : q.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => ['target', l]));
  if (!params.has('from')) params.set('from', '-24h');
  params.set('format', 'json');
  return graphiteRows(await getJson(conn, { path: '/render', method: 'POST', headers: { ...maybeBasic(conn), ...form }, body: String(params), io }));
}, cancelToken, registerCancel, 'graphite');

export const introspectGraphite = (conn) => attempt(async (io) => {
  const names = await getJson(conn, { path: '/metrics/index.json', headers: maybeBasic(conn), io });
  return schemaOf('graphite', '', ['metrics'], names.slice(0, MAX_METRICS).map((n) => metricTable(n, [])));
});

const browseGraphite = (conn, req, io) => browseSamples(async (seconds) => without(graphiteRows(await getJson(conn, {
  path: '/render', query: { target: req.table, from: `-${seconds}s`, format: 'json' }, headers: maybeBasic(conn), io,
})).rows, 'series'), io, req, true);

/* ── The data grid ───────────────────────────────────────────────────────── */

const BROWSE = { influxdb: browseInflux, prometheus: browsePrometheus, opentsdb: browseOpentsdb, graphite: browseGraphite };

/** One page of a table, newest first unless sorted: { success, rows, fields, total }. */
export const browseTimeseries = (kind, conn, req) => attempt((io) => BROWSE[kind](conn, req, io));

/** For the Server info window (serverInfo.js), which asks only what it has written down itself. */
export const ASK = {
  influxdb: async (conn, fn) => {
    const s = await influxServer(conn, {});
    const at = (path) => ({ path, headers: s.auth });
    return fn({
      major: Math.min(s.major, 3),
      ql: async (q) => (await influxQl(s, q)).flat(),
      // SQL needs a database, whichever: this is about the server.
      sql: async (q) => influxSql({ ...s, db: s.db || (await influxDatabases(s))[0] || '_internal' }, q),
      json: (path) => getJson(conn, at(path)),
      text: async (path) => { const res = await send(conn, at(path)); if (res.status >= 400) throw failure(res); return res.text; },
    });
  },
  prometheus: (conn, fn) => fn(Object.assign((path) => promRequest(conn, path, {}), {
    text: async (path) => { const res = await promSend(conn, path, {}); if (res.status >= 400) throw failure(res); return res.text; },
  })),
  opentsdb: (conn, fn) => fn((path) => getJson(conn, { path, headers: maybeBasic(conn) })),
  graphite: (conn, fn) => fn((path) => getJson(conn, { path, headers: maybeBasic(conn) })),
};

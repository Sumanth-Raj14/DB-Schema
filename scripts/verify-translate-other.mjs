/**
 * Translation to and from engines without SQL, judged by the databases: the same
 * data in PostgreSQL and in the other engine, and both queries have to give the
 * same rows. Refusing by name is allowed, other rows without a warning are not,
 * and refusing everything is no way to pass: MIN is how many have to be right.
 *
 *   node scripts/verify-translate-other.mjs mongodb
 *   SET=main,held,blind,probes,exam,own   which SQL queries (default: all)
 *   RESULTS=file     every single result as JSON;  QUIET=1  only the totals
 *   COLUMNS=0        without telling the translator the column types
 *   ONLY=postgresql  no other SQL database than this one
 *   TO=mongodb,elasticsearch,neo4j   its queries in these engines instead of the SQL databases, on the same data
 *   VIA=neo4j,redis  the SQL queries by way of these: SQL to Cypher, and that to the engine
 *   COLUMNS=app      with the columns as the app itself finds them
 *   MYSQL_BIN_DIR    the folder of an unpacked MySQL that contains bin/, to include it
 *   WAY=to|from      one direction only;  FAST=1  PostgreSQL, SQLite and DuckDB only
 *   CASES=file       cases from this file: export const cases = [{ from, sql }]
 *                    or, in the other engine's language, export const queries = [text]
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases, heldOut } from './translateCases.mjs';
import { probes } from './translateProbes.mjs';
import { exam } from './translateExam.mjs';
import { freePort, servers, sleep } from './translateServers.mjs';

process.env.ALLOW_DB_WRITES = '1'; process.env.TZ = 'UTC';
const { executeQuery, introspectSchema } = await import('../server/drivers.js');
const { translateAny } = await import('../server/translateOther.js');
const { dialectOf } = await import('../src/utils/translateDialects.js');
const blind = existsSync(new URL('./translateBlind.mjs', import.meta.url)) ? (await import('./translateBlind.mjs')).blind : [];

const engine = process.argv[2] ?? 'mongodb';
/** { start, queries, cases?, rows?, flat?, sorted?, always?, TABLES?, ROWS? } of the engine. `always` is what is said with every query, and so excuses nothing. With tables of its own, only its own SQL queries are used. */
const other = await import(`./translateOther/${engine}.mjs`);
// The unseen exam: queries by a writer who had not seen the translator. Each file tells how the first run went.
const unseen = await import(`./translateOther/${engine === 'victoriametrics' ? 'prometheus' : engine}Exam.mjs`).catch((e) => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; return { cases: [], queries: [] }; });
const flat = other.flat ?? ((row) => row), answer = other.rows ?? ((rows) => rows);
const MIN = Number(process.env.MIN ?? 0);
const dir = mkdtempSync(join(tmpdir(), 'translate-'));
const stops = [];
const start = servers(dir, stops);
let failures = 0, right = 0;

const TABLES = other.TABLES ?? {
  machines: { id: 'int', name: 'varchar(40)', line: 'varchar(10)', speed: 'decimal(8,2)', running: 'boolean', installed: 'date', seen: 'timestamp' },
  faults: { id: 'int', machine_id: 'int', code: 'varchar(10)', minutes: 'int', happened: 'timestamp' },
  work: { id: 'int', v: 'varchar(40)', n: 'int' },
};
const ROWS = other.ROWS ?? {
  machines: [[1, 'Press A', 'L1', 120.5, true, '2024-01-15', '2026-03-01 08:30:00'], [2, 'press B', 'L1', 98.25, false, '2024-02-29', '2026-03-01 09:45:10'], [3, 'Mixer', 'L2', null, true, '2025-06-30', '2026-02-27 23:59:59'], [4, 'Oven_1', 'L2', 40, true, '2023-12-31', null], [5, 'Oven 2', null, 41.75, false, '2025-06-01', '2026-01-31 00:00:00']],
  faults: [[1, 1, 'E10', 5, '2026-03-01 08:00:00'], [2, 1, 'E11', 15, '2026-03-01 08:20:00'], [3, 2, 'E10', null, '2026-02-28 10:05:00'], [4, 3, 'W01', 60, '2026-02-27 11:00:00'], [5, 3, 'E10', 7, '2026-01-31 12:00:00'], [6, 9, 'X99', 1, '2025-12-31 23:00:00']],
  work: [[1, 'a', 10], [2, 'b', 20], [3, 'c', null]],
};
const columns = process.env.COLUMNS === '0' ? [] : Object.entries(TABLES).flatMap(([t, cols]) => Object.entries(cols).map(([c, type]) => [c, type, t, ...(c === 'id' || c === 'time' || (t === 'machines' && c === 'name') ? ['required'] : [])]));
/** What the Translate window sends, from what the app reads out of the database. */
async function asTheApp(conn) {
  const r = await introspectSchema(conn); assert.ok(r.success, r.error);
  return r.tables.flatMap((t) => t.columns.map((c) => [String(c.name), String((t.timeSeries?.tags?.includes(c.name) ? 'tag' : c.rawType === 'objectid' ? c.rawType : c.type) ?? ''), String(t.name), ...(c.isPk || c.nullable === false ? ['required'] : [])]));
}
/** Each row as an object of real dates, with or without the fields that are NULL. */
const objects = (table, nulls) => ROWS[table].map((row) => Object.fromEntries(Object.entries(TABLES[table]).map(([c, type], i) => [c, row[i] !== null && /date|time/.test(type) ? new Date(`${row[i].replace(' ', 'T')}${type === 'date' ? 'T00:00:00' : ''}Z`) : row[i]]).filter(([, v]) => nulls || v !== null)));

/** The SQL databases, all with the same tables. MySQL and SQL Server where they can be started. */
async function sqlServers(all) {
  const list = (await Promise.all([start.postgresql(['-c', 'timezone=UTC']), ...(all ? [{ type: 'sqlite', filepath: join(dir, 't.sqlite') }, { type: 'duckdb', filepath: join(dir, 't.duckdb') }, ...(process.env.FAST ? [] : [start.mysqlServer(), start.mssql()])] : [])])).filter(Boolean);
  const as = { sqlite: { timestamp: 'text', date: 'text' }, mysql: { timestamp: 'datetime' }, mssql: { timestamp: 'datetime2', boolean: 'bit' } };
  const q = (v, type) => (v === null ? 'NULL' : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : typeof v === 'boolean' && type !== 'postgresql' ? String(Number(v)) : String(v));
  const id = (conn, n) => (conn.type === 'mysql' ? `\`${n}\`` : `"${n}"`);
  await Promise.all(list.map(async (conn) => {
    for (const t in TABLES) for (const sql of [`CREATE TABLE ${id(conn, t)} (${Object.entries(TABLES[t]).map(([c, x]) => `${id(conn, c)} ${as[conn.type]?.[x] ?? x}`).join(', ')})`, `INSERT INTO ${id(conn, t)} VALUES ${ROWS[t].map((r) => `(${r.map((v) => q(v, conn.type)).join(', ')})`).join(', ')}`]) {
      const r = await executeQuery(conn, sql, { readOnly: false }); assert.ok(r.success, r.error);
    }
  }));
  if (all) for (const t of ['mysql', 'mssql']) if (!list.some((c) => c.type === t)) console.log(`NOT TESTED  ${t}`);
  return list;
}

const byKey = (v) => (Array.isArray(v) ? v.map(byKey) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, byKey(v[k])])) : v);
/** One spelling for the values the engines spell differently. */
function simple(v) {
  if (v == null) return null;
  if (typeof v === 'boolean') return Number(v);
  if (v instanceof Date) v = v.toISOString();
  if (typeof v === 'object') return JSON.stringify(byKey(JSON.parse(JSON.stringify(v), (k, x) => (typeof x === 'string' || typeof x === 'number' ? simple(x) : x))));
  const s = String(v).trim();
  if (/^[[{]/.test(s)) try { return simple(JSON.parse(s)); } catch { return s; }
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return Math.round(Number(s) * 1000) / 1000;
  return s.replace(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(Z|\+00(:00)?)?$/, '$1 $2').replace(/ 00:00:00$/, '').replace(/^(\d\d:\d\d:\d\d)\.0+$/, '$1');
}
// The data is in UTC. These two only have a clock in the computer's own time zone; the others are started in UTC.
const CLOCK = { duckdb: (s) => s.replace(/\b(CURRENT_TIMESTAMP\b|now\(\))/gi, "(now() AT TIME ZONE 'UTC')"), mssql: (s) => s.replace(/\bGETDATE\(\)/gi, 'GETUTCDATE()').replace(/\bSYSDATETIME\(\)/gi, 'SYSUTCDATETIME()') };
const run = async (conn, text) => { const r = await executeQuery(conn, CLOCK[conn.type]?.(text) ?? text, { readOnly: true }); if (!r.success) throw new Error(r.error); return r.rows; };
const sorted = (sql) => { let deep = 0, last = false; for (const [m] of sql.replace(/'[^']*'/g, "''").matchAll(/[()]|ORDER\s+BY/gi)) { if (m === '(') deep++; else if (m === ')') deep--; else if (!deep) last = true; } return last; };
const order = (rows, keep) => (keep ? rows : [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));

const show = (results, title, score) => {
  results.sort((x, y) => x.i - y.i);
  if (process.env.QUIET !== '1') for (const r of results) if (!r.verdict.startsWith('right')) console.log(`${r.verdict}  ${r.set}\n      ${r.sql.replace(/\s+/g, ' ')}\n      ${(r.out ?? '').replace(/\s+/g, ' ').slice(0, 900)}\n      ${r.bad.slice(0, 500)}`);
  console.log(`\n${title}, ${results.length} queries`);
  for (const [k, n] of Object.entries(score)) console.log(`  ${k.padEnd(26)}${n}`);
  right += score.right + score['right, with a warning'];
};
/** What is said with every query, by any of the languages on the way: it excuses nothing. */
const always = (await Promise.all([engine, ...(process.env.VIA ?? '').split(','), ...(process.env.TO ?? '').split(',')].filter(Boolean).map((name) => import(`./translateOther/${name}.mjs`)))).map((m) => m.always).filter(Boolean);
/** `judge(case)` gives { t: the translation, bad: what is wrong with its rows } or nothing when the case itself does not run. */
async function compare(title, all, judge) {
  const score = { right: 0, 'right, with a warning': 0, refused: 0, 'wrong, with a warning': 0, 'other rows, with a hint': 0, 'WRONG WITHOUT A WARNING': 0 }, results = [];
  let left = 0;
  for (let i = 0; i < all.length; i += 8) {
    await Promise.all(all.slice(i, i + 8).map(async (c, j) => {
      // Both sides look at their own clock, so a sample can leave the time range in between.
      let done = await judge(c); if (done?.bad && /now|ago|\[\d|CURRENT_TIMESTAMP/i.test(c.sql)) { await sleep(1500); done = await judge(c); }
      if (!done) { left++; return; }
      const { t, bad } = done; for (const k of ['notes', 'hints']) t[k] = t[k].filter((h) => !always.some((re) => re.test(h)));
      // A hint tells of other rows. It is no excuse for a query that does not even run.
      const verdict = !t.success ? 'refused' : bad ? (t.notes.length ? 'wrong, with a warning' : t.hints.length && /: other rows /.test(bad) ? 'other rows, with a hint' : 'WRONG WITHOUT A WARNING') : t.notes.length ? 'right, with a warning' : 'right';
      score[verdict]++;
      if (verdict.startsWith('WRONG') || (c.refuse && t.success && !process.env.VIA)) failures++;
      results.push({ i: i + j, set: c.set, sql: c.sql, out: t.sql, verdict, bad: bad || t.error, notes: t.notes, hints: t.hints });
    }));
  }
  show(results, title, score);
  if (left) console.log(`  not judged, as the query itself did not run: ${left}`);
  return results;
}
// Two engines add up in another order, so the last of the three decimals may be one off.
const near = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.0011 : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => near(x, b[i])) : a === b);
assert.ok(near([[1, 'a', 108.851]], [[1, 'a', 108.852]]) && !near([[108.85]], [[108.852]]) && !near([[1], [2]], [[1]]) && !near([['1']], [[1]]) && !near([[null]], [[0]]));
const differ = (where, got, want) => { try { if (!near(got, want)) assert.deepEqual(got, want); return ''; } catch { return `${where}: other rows ${JSON.stringify(got).slice(0, 200)} wanted ${JSON.stringify(want).slice(0, 200)}`; } };

try {
  const way = process.env.WAY;
  const [bases, targets] = await Promise.all([sqlServers(process.env.ONLY !== 'postgresql'), other.start({ dir, stops, sleep, freePort, TABLES, ROWS, objects })]);
  const [pg] = bases;
  const own = process.env.CASES && await import(pathToFileURL(resolve(process.env.CASES)));
  const sets = (process.env.SET ?? (other.TABLES ? 'own' : 'main,held,blind,probes,exam,own')).split(',');
  const results = [];
  const given = process.env.COLUMNS === 'app' ? { to: await asTheApp(pg), from: await asTheApp(targets[0]) } : { to: columns, from: columns };
  if (way !== 'from' && (!own || own.cases)) for (const via of process.env.VIA?.split(',') ?? ['']) for (const base of bases) {
    const all = (own ? own.cases.map((c) => ({ ...c, set: 'own' })) : Object.entries({ main: cases, held: heldOut, blind, probes, exam, own: [...(other.cases ?? []), ...unseen.cases] }).flatMap(([set, list]) => (sets.includes(set) ? list.map((c) => ({ ...c, set })) : [])))
      .filter((c) => c.from === base.type && !c.then);
    if (!all.length) continue;
    results.push(...await compare(`${base.type} to ${via && `${via} to `}${engine}`, all, async (c) => {
      const want = await run(base, c.sql).catch(() => null); if (!want) return undefined;
      const first = via ? translateAny(c.sql, dialectOf(base.type), dialectOf(via), { columns: given.to }) : { success: true, sql: c.sql, notes: [] }; if (!first.success) return undefined;
      const t = translateAny(first.sql, dialectOf(via || base.type), dialectOf(engine), { columns: given.to, ...other.server }); t.notes.push(...first.notes); t.hints.push(...first.hints ?? []); if (via) t.sql = `${first.sql}\n=> ${t.sql}`;
      let bad = '';
      if (t.success) for (const conn of targets) {
        try {
          const text = via ? t.sql.slice(first.sql.length + 4) : t.sql, list = await run(conn, text), got = t.fields ? list : answer(list, text); const names = via ? Object.keys(want[0] ?? {}) : t.fields ?? Object.keys(want[0] ?? {}); const keep = sorted(c.sql);
          bad ||= differ(conn.database, order(got.map(other.flat && !t.fields ? other.flat : (r) => r).map((r) => ((via || other.server?.influx) && names.some((n) => !(n in r)) ? (t.fields?.length === names.length ? t.fields.map((f) => r[f]) : Object.keys(r).length === names.length ? Object.values(r) : names.map((n) => r[Object.keys(r).find((k) => k.endsWith(`_${n}`)) ?? n])) : names.map((n) => r[n])).map(simple)), keep), order(want.map((r) => (!via && t.fields && Object.keys(r).length === t.fields.length ? Object.values(r) : names.map((n) => r[n])).map(simple)), keep));
        } catch (e) { bad ||= `${conn.database}: ${e.message}`; }
      }
      return { t, bad };
    }));
  }
  const into = await Promise.all((process.env.TO?.split(',') ?? []).map(async (name) => {
    const it = await import(`./translateOther/${name}.mjs`), [to] = await it.start({ dir, stops, sleep, freePort, TABLES, ROWS, objects });
    // Where the engine has its own names for the columns, `fields` tells which they are, in the order of the SQL in the middle.
    const names = async (text) => Object.keys((await run(pg, translateAny(text, dialectOf(engine), dialectOf('postgresql'), { columns: given.from }).sql))[0] ?? {});
    // InfluxDB sends a column time with every answer: not one more column where none was asked for.
    return { ...to, timed: name === 'influxdb', read: async (list, t, text) => (t.fields ? ((n) => list.map((r) => Object.fromEntries(t.fields.map((f, i) => [n[i] ?? f, r[f]]))))(await names(text)) : (it.rows ?? ((l) => l))(list, t.sql).map(it.flat ?? ((r) => r))) };
  }));
  if (way !== 'to' && (!own || own.queries)) for (const to of into.length ? into : bases) {
    results.push(...await compare(`${engine} to ${to.type}`, (own?.queries ?? [...other.queries, ...unseen.queries.map(other.mark ?? ((q) => q))]).map((c) => ({ set: to.type, ...(typeof c === 'string' ? { sql: c } : c) })), async (c) => {
      const wants = [];
      if (!c.refuse) for (const conn of targets) if (!c.only || c.only === conn.database) { try { wants.push([conn.database, answer(await run(conn, c.sql), c.sql).map(flat)]); } catch (e) { console.log(`Does not run in ${engine}: ${c.sql}\n      ${e.message}`); failures++; return undefined; } }
      const t = translateAny(c.sql, dialectOf(engine), dialectOf(to.type), { columns: given.from, ...other.server });
      if (!t.success || c.refuse) return { t, bad: t.success ? 'had to be refused' : '' };
      try {
        const list = await run(to, t.sql), got = to.read ? await to.read(list, t, c.sql) : list;
        const keep = other.sorted?.(c.sql) ?? sorted(c.sql);
        for (const [name, want] of wants) {
          // In MongoDB, a field without a value is not there at all.
          const names = [...new Set([...want, ...got].flatMap(Object.keys))].filter((n) => !(to.timed && n === 'time' && !want.some((r) => 'time' in r))).sort(), rows = (l) => order(l.map((r) => names.map((n) => simple(r[n]))), keep);
          const bad = differ(name, rows(got), rows(want)); if (bad) return { t, bad: `${names} ${bad}` };
        }
        return { t, bad: '' };
      } catch (e) { return { t, bad: e.message }; }
    }));
  }
  if (right < MIN) { failures++; console.log(`${right} are right, and it has to be ${MIN}.`); }
  if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify(results));
} catch (e) { failures++; console.log(`FATAL ${e?.stack || e}`); }
for (const s of stops.reverse()) await Promise.race([Promise.resolve().then(s).catch(() => {}), sleep(15000)]);
await sleep(200);
try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`Left behind: ${dir} (${e.code})`); }
console.log(failures ? `OTHER FAILED (${failures})` : 'OTHER OK');
process.exit(failures ? 1 : 0);

/**
 * Query translation, judged by the databases: the same data in each, a query
 * written for one of them, and the translation has to give the same rows in the
 * others. A translation that says it needs a look may fail; one that does not
 * may not.
 *
 *   MYSQL_BIN_DIR    the folder of an unpacked MySQL that contains bin/, to include it
 *   ONLY=mysql>pg    one pair, with the SQL printed
 *   SET=main,held,blind,probes,warehouse  which sets of cases (default: all); QUIET=1 prints totals only
 *   RECORD=1         rewrites server/translateSeen.js from the right results
 *   CASES=file       cases from this file instead of the sets: export const cases = [{ from, sql, … }]
 *   SOURCES=1        only runs each case on its own database and prints the rows, translating nothing
 *   RESULTS=file     also writes every single result there, as JSON
 *   COLUMNS=0        without telling the translator the column types
 * SQL Server is included on Windows with LocalDB. PostgreSQL, SQLite and DuckDB always are.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { cases, heldOut } from './translateCases.mjs';
import { probes } from './translateProbes.mjs';
import { exam } from './translateExam.mjs';
const blind = existsSync(new URL('./translateBlind.mjs', import.meta.url)) ? (await import('./translateBlind.mjs')).blind : [];

process.env.ALLOW_DB_WRITES = '1';
const { executeQuery } = await import('../server/drivers.js');
const { PLAIN, shapes, translate } = await import('../server/translate.js');
const { parse } = await import('../server/translateTree.js');
const mysql = createRequire(new URL('../server/index.js', import.meta.url))('mysql2/promise');

const dir = mkdtempSync(join(tmpdir(), 'translate-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const freePort = () => new Promise((ok, no) => { const s = createServer().on('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const stops = [];
let failures = 0;
process.on('exit', () => { if (failures) process.exitCode = 1; });

/* ── the databases ───────────────────────────────────────────────────────── */

async function postgresql() {
  const port = await freePort();
  const pg = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port, persistent: false, onLog() {}, onError() {} });
  await pg.initialise(); await pg.start();
  stops.push(() => pg.stop());
  await pg.createDatabase('t');
  return { type: 'postgresql', host: '127.0.0.1', port, username: 'v', password: 'v', database: 't' };
}
async function mysqlServer() {
  const bin = process.env.MYSQL_BIN_DIR && ['mysqld.exe', 'mysqld'].map((n) => join(process.env.MYSQL_BIN_DIR, 'bin', n)).find(existsSync);
  if (!bin) return null;
  const data = `--datadir=${join(dir, 'my')}`;
  await new Promise((ok, no) => { spawn(bin, ['--no-defaults', '--initialize-insecure', data], { stdio: 'ignore' }).on('exit', (c) => (c ? no(new Error(`mysqld ${c}`)) : ok())); });
  const port = await freePort();
  const p = spawn(bin, ['--no-defaults', data, `--port=${port}`, '--bind-address=127.0.0.1', '--mysqlx=OFF', ...(process.platform === 'win32' ? ['--no-monitor'] : [`--socket=${join(dir, 's.sock')}`])], { stdio: 'ignore' });
  const open = () => mysql.createConnection({ host: '127.0.0.1', port, user: 'root' });
  stops.push(async () => { const gone = new Promise((r) => { p.on('exit', r); }); await open().then((c) => c.query('SHUTDOWN')).catch(() => p.kill()); await Promise.race([gone, sleep(10000)]); });
  for (let i = 0; ; i++) { try { const c = await open(); await c.query("CREATE DATABASE t; ".trim().replace(/;$/, '')); await c.end(); break; } catch (e) { if (i > 100) throw e; await sleep(200); } }
  return { type: 'mysql', host: '127.0.0.1', port, username: 'root', password: '', database: 't' };
}
async function mssql() {
  const root = 'C:/Program Files/Microsoft SQL Server';
  const exe = existsSync(root) && readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => b - a).map((v) => join(root, v, 'Tools/Binn/SqlLocalDB.exe')).find(existsSync);
  if (!exe) return null;
  const name = `plc_t${Math.random().toString(36).slice(2, 8)}`;
  const run = (...a) => execFileSync(exe, a, { encoding: 'utf8' });
  run('create', name);
  stops.push(() => { run('stop', name, '-k'); run('delete', name); rmSync(join(process.env.LOCALAPPDATA, 'Microsoft/Microsoft SQL Server Local DB/Instances', name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  run('start', name);
  execFileSync('powershell', ['-NoProfile', '-Command', `$c = New-Object System.Data.SqlClient.SqlConnection 'Server=(localdb)\\${name};Integrated Security=true'; $c.Open(); $q = $c.CreateCommand(); $q.CommandText = "CREATE LOGIN t_sa WITH PASSWORD = 'Throwaway-1', CHECK_POLICY = OFF; ALTER SERVER ROLE sysadmin ADD MEMBER t_sa"; [void]$q.ExecuteNonQuery()`]);
  return { type: 'mssql', host: run('info', name).match(/np:(\S+)/)[1], port: 1433, username: 't_sa', password: 'Throwaway-1', database: 'tempdb' };
}
const TYPES = { postgresql: ['timestamp', 'boolean'], mysql: ['datetime', 'boolean'], mssql: ['datetime2', 'bit'], sqlite: ['text', 'boolean'], duckdb: ['timestamp', 'boolean'] };
const sets = (process.env.SET ?? 'main,held,blind,probes,exam,warehouse').split(',');
const real = sets.join() !== 'warehouse';   // the warehouses need PostgreSQL only
const started = await Promise.all([postgresql(), real && mysqlServer(), real && mssql(), { type: 'sqlite', filepath: join(dir, 't.sqlite') }, { type: 'duckdb', filepath: join(dir, 't.duckdb') }]);
const on = Object.fromEntries(started.filter(Boolean).map((c) => [c.type, c]));
for (const t of Object.keys(TYPES)) if (!on[t] && real) console.log(`NOT TESTED  ${t}`);

const run = async (type, sql) => {
  const r = await executeQuery(on[type], sql, { readOnly: false });
  if (!r.success) throw new Error(r.error);
  return r.rows.map((row) => Object.values(row).map(plain));
};
const byKey = (v) => (Array.isArray(v) ? v.map(byKey) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, byKey(v[k])])) : v);
/** One spelling for the values the drivers spell differently. */
function plain(v) {
  if (v == null) return null;
  if (typeof v === 'boolean') return Number(v);
  if (v instanceof Date) v = v.toISOString();
  if (typeof v === 'object') v = Array.isArray(v) || v.constructor === Object ? JSON.stringify(v) : v.toString();
  const s = String(v).trim();
  if (/^[[{]/.test(s)) try { return JSON.stringify(byKey(JSON.parse(s))); } catch { return s; }
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return Math.round(Number(s) * 1000) / 1000;
  return s.replace(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(Z|\+00(:00)?)?$/, '$1 $2').replace(/ 00:00:00$/, '').replace(/^(\d\d:\d\d:\d\d)\.0+$/, '$1');
}

/* ── the comparison ──────────────────────────────────────────────────────── */

try {
  await Promise.all(Object.keys(on).map(async (t) => {
    const [ts, bool] = TYPES[t];
    for (const s of [
      `CREATE TABLE machines (id int PRIMARY KEY, name varchar(40) NOT NULL, line varchar(10), speed decimal(8,2), running ${bool}, installed ${t === 'sqlite' ? 'text' : 'date'}, seen ${ts})`,
      `CREATE TABLE faults (id int PRIMARY KEY, machine_id int, code varchar(10), minutes int, happened ${ts})`,
      "INSERT INTO machines (id, name, line, speed, running, installed, seen) VALUES (1, 'Press A', 'L1', 120.50, 1, '2024-01-15', '2026-03-01 08:30:00'), (2, 'press B', 'L1', 98.25, 0, '2024-02-29', '2026-03-01 09:45:10'), (3, 'Mixer', 'L2', NULL, 1, '2025-06-30', '2026-02-27 23:59:59'), (4, 'Oven_1', 'L2', 40.00, 1, '2023-12-31', NULL), (5, 'Oven 2', NULL, 41.75, 0, '2025-06-01', '2026-01-31 00:00:00')".replace(/(\d\d), ([01]), '/g, (m, a, b) => (t === 'postgresql' || t === 'duckdb' ? `${a}, ${b === '1'}, '` : m)).replace(/NULL, ([01]), '/g, (m, b) => (t === 'postgresql' || t === 'duckdb' ? `NULL, ${b === '1'}, '` : m)),
      'CREATE TABLE work (id int PRIMARY KEY, v varchar(40), n int)',
      "INSERT INTO faults (id, machine_id, code, minutes, happened) VALUES (1, 1, 'E10', 5, '2026-03-01 08:00:00'), (2, 1, 'E11', 15, '2026-03-01 08:20:00'), (3, 2, 'E10', NULL, '2026-02-28 10:05:00'), (4, 3, 'W01', 60, '2026-02-27 11:00:00'), (5, 3, 'E10', 7, '2026-01-31 12:00:00'), (6, 9, 'X99', 1, '2025-12-31 23:00:00')",
    ]) { const r = await executeQuery(on[t], s, { readOnly: false }); assert.ok(r.success, `${t}: ${r.error}`); }
  }));

  // Statements that change rows go one at a time in each database, the others six at a time.
  const queue = {};
  const alone = (type, job) => { const p = (queue[type] ?? Promise.resolve()).then(job); queue[type] = p.catch(() => {}); return p; };
  const busy = {};
  const free = async (type, job) => {
    const q = busy[type] ??= { n: 0, wait: [] };
    if (q.n >= 6) await new Promise((r) => { q.wait.push(r); });
    q.n++;
    try { return await job(); } finally { q.n--; q.wait.shift()?.(); }
  };
  /** The rows a case gives on one database. */
  const rowsOf = (type, sql, c) => (c.then ? alone : free)(type, async () => {
    if (!c.then) return run(type, sql);
    await run(type, 'DELETE FROM work');
    await run(type, "INSERT INTO work (id, v, n) VALUES (1, 'a', 10), (2, 'b', 20), (3, 'c', NULL)");
    try {
      for (const s of sql.split(/;\n(?=[A-Z]+ )/)) await run(type, s);
      for (const s of c.after ?? []) await run(type, s);
      return await run(type, c.then);
    } finally {
      if (c.drop) { await run(type, `DROP TABLE ${c.drop}`).catch(() => {}); if (type === 'duckdb') await run(type, `DROP SEQUENCE IF EXISTS ${c.drop}_id_seq`).catch(() => {}); }
    }
  });

  const only = process.env.ONLY?.split('>');
  const quiet = process.env.QUIET === '1';
  const lines = [], score = {};
const results = [];
  const own = process.env.CASES && (await import(pathToFileURL(resolve(process.env.CASES)))).cases;
  const all = own ? own.map((c) => ({ ...c, set: 'own' })) : Object.entries({ main: cases, held: heldOut, blind, probes, exam }).flatMap(([set, list]) => (sets.includes(set) ? list.map((c) => ({ ...c, set })) : []));
  // With the column types, as in the app when the query's own database is connected, and without.
  const columnsOf = (t) => (process.env.COLUMNS === '0' ? [] : Object.entries({
    machines: { id: 'int', name: 'varchar(40)', line: 'varchar(10)', speed: 'decimal(8,2)', running: TYPES[t]?.[1] ?? 'boolean', installed: t === 'sqlite' ? 'text' : 'date', seen: TYPES[t]?.[0] ?? 'timestamp' },
    faults: { id: 'int', machine_id: 'int', code: 'varchar(10)', minutes: 'int', happened: TYPES[t]?.[0] ?? 'timestamp' }, work: { id: 'int', v: 'varchar(40)', n: 'int' },
  }).flatMap(([table, cols]) => Object.entries(cols).map(([c, type]) => [c, type, table])));
  /** Without an ORDER BY of its own a query promises no order. */
  const inOrder = ({ sql, then }, rows) => {
    let deep = 0, sorted = false;
    for (const [m] of (then ?? sql).replace(/'[^']*'/g, "''").matchAll(/[()]|ORDER\s+(SIBLINGS\s+)?BY/gi)) { if (m === '(') deep++; else if (m === ')') deep--; else if (!deep) sorted = true; }
    return sorted ? rows : [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  };
  await Promise.all(all.map(async (c, i) => {
    const { from, sql, same } = c;
    if (only && from !== only[0]) return;
    if (!on[from] && !same) return;
    // Oracle cannot be started here: its cases say in PostgreSQL what they mean.
    let want;
    try { want = await rowsOf(same ? 'postgresql' : from, same ?? sql, c); }
    catch (e) { failures++; lines.push([i, `FAIL  the case itself, ${from}: ${sql}\n      ${e.message}`]); return; }
    if (process.env.SOURCES) { lines.push([i, `${i} ${from}: ${want.length} rows  ${JSON.stringify(want).slice(0, 260)}`]); return; }
    await Promise.all(Object.keys(on).map(async (to) => {
      if (to === from || (only && !to.startsWith(only[1]))) return;
      const t = translate(sql, from, to, { columns: columnsOf(from) });
      let bad = t.success ? '' : t.error;
      if (t.success) {
        try { assert.deepEqual(inOrder(c, await rowsOf(to, t.sql, c)), inOrder(c, want)); } catch (e) { bad = e.code === 'ERR_ASSERTION' ? `other rows: ${JSON.stringify(e.actual).slice(0, 150)}  wanted ${JSON.stringify(want).slice(0, 150)}` : e.message; }
      }
      const warned = !t.success || t.notes.length > 0;
      // A hint stands beside every translation it is true of, so it counts as said when the rows differ and not as a doubt when they do not.
      const verdict = bad ? (warned || t.hints?.length ? 'SAYS SO' : 'FAIL') : (warned ? 'WARNED' : 'PASS');
      const k = `${from}>${to}`; score[k] ??= [0, 0, 0, 0]; score[k][['PASS', 'WARNED', 'SAYS SO', 'FAIL'].indexOf(verdict)]++;
      if (verdict === 'FAIL') failures++;
      results.push({ set: c.set, from, to, sql, out: t.sql, verdict, bad, notes: t.notes, hints: t.hints });
      if (!quiet && (verdict !== 'PASS' || only)) lines.push([i, `${verdict}  ${k}\n      ${sql}\n      ${t.sql ?? ''}\n      ${bad.replace(/\s+/g, ' ').slice(0, 320)}${t.notes?.length ? `\n      notes: ${t.notes.join(' | ')}` : ''}`]);
    }));
  }));
  // Warehouses that cannot be started here: there and back again must still give the same rows.
  if (sets.includes('warehouse') && !own) {
    for (const via of ['snowflake', 'redshift', 'bigquery', 'databricks', 'trino', 'clickhouse']) {
      await Promise.all([...cases, ...heldOut, ...blind].filter((c) => c.from === 'postgresql' && !c.then).map(async (c, i) => {
        const want = await rowsOf('postgresql', c.sql, c).catch(() => null);
        if (!want) return;
        const there = translate(c.sql, 'postgresql', via, { columns: columnsOf('postgresql') });
        const back = there.success ? translate(there.sql, via, 'postgresql', { columns: columnsOf('postgresql') }) : there;
        let bad = back.success ? '' : back.error;
        if (!bad) try { assert.deepEqual(await rowsOf('postgresql', back.sql, c), want); } catch (e) { bad = e.code === 'ERR_ASSERTION' ? `other rows: ${JSON.stringify(e.actual).slice(0, 120)}  wanted ${JSON.stringify(want).slice(0, 120)}` : e.message; }
        const warned = !there.success || !back.success || there.notes.length + back.notes.length > 0;
        const k = `there and back: ${via}`; score[k] ??= [0, 0, 0, 0]; score[k][bad ? (warned ? 2 : 3) : (warned ? 1 : 0)]++;
        if (bad && !warned) failures++;
        if (bad && !quiet) lines.push([9000 + i, `${warned ? 'SAYS SO' : 'FAIL'}  ${via}\n      ${c.sql}\n      ${there.sql ?? ''}\n      ${back.sql ?? ''}\n      ${bad.replace(/\s+/g, ' ').slice(0, 260)}`]);
      }));
    }
  }
  if (process.env.RECORD) {
    const seen = {};
    for (const x of results) if (/PASS|WARNED/.test(x.verdict)) { const t = x.to === 'mssql' ? 'tsql' : x.to; seen[t] ??= new Set(); for (const k of shapes(parse(x.out.replace(/^IF OBJECT_ID\(.*?\) IS NULL /, ''), t))) if (!PLAIN.test(k)) seen[t].add(k); }
    writeFileSync(new URL('../server/translateSeen.js', import.meta.url), `/* Written by RECORD=1 node scripts/verify-translate.mjs: what translations that gave\n * the right rows on each real database were made of. Anything else gets a note. */\nconst set = (words) => new Set(words.trim().split(/\\s+/));\nexport const SEEN = {\n${Object.keys(seen).sort().map((t) => `${t}: set(\`\n${[...seen[t]].sort().join(' ').replace(/(.{1,150})( |$)/g, '$1\n')}\`),\n`).join('')}};\n`);
  }
  if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify(results));
  for (const [, l] of lines.sort((a, b) => a[0] - b[0])) console.log(l);
  console.log('\nsame rows / same rows but warned / wrong and says so / wrong without saying so');
  const total = [0, 0, 0, 0];
  for (const [k, v] of Object.entries(score).sort()) { v.forEach((n, i) => { total[i] += n; }); console.log(`  ${k.padEnd(30)}${v.join(' / ')}`); }
  console.log(`  ${'all'.padEnd(30)}${total.join(' / ')}`);
} catch (e) { failures++; console.log(`FATAL ${e?.stack || e}`); }
for (const s of stops.reverse()) await Promise.race([Promise.resolve().then(s).catch(() => {}), sleep(15000)]);
await sleep(200);
try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`Left behind: ${dir} (${e.code})`); }
console.log(failures ? `TRANSLATE FAILED (${failures})` : 'TRANSLATE OK');
process.exit(failures ? 1 : 0);

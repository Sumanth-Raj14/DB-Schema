/**
 * verify-readonly.mjs — the read-only promise against a REAL PostgreSQL.
 *
 * A throwaway embedded PostgreSQL (never the one on 5432), a real server with
 * ALLOW_DB_WRITES unset, and the calls that can change data. After each call
 * the database is read back directly: rows, a column comment, and a session
 * that must still be alive. Then a server with the switch ON must be able to
 * do the same things — otherwise "refused" could just mean "broken".
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { startServer } from '../test/helpers/gateServer.mjs';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d = '') => { failures++; console.log('  FAIL  ' + l + (d ? ` — ${d}` : '')); };
const check = (l, cond, d) => (cond ? ok(l) : bad(l, d));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

const dir = mkdtempSync(join(tmpdir(), 'verify-ro-'));
const stops = [];

async function main() {
  const port = await freePort();
  if (port === 5432) throw new Error('refusing to use port 5432');
  const pgDb = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port, persistent: false });
  await pgDb.initialise();
  await pgDb.start();
  stops.push(() => pgDb.stop());
  await pgDb.createDatabase('ro');
  const db = new pg.Client({ host: '127.0.0.1', port, user: 'v', password: 'v', database: 'ro' });
  await db.connect();
  stops.push(() => db.end());
  await db.query("CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t VALUES (1,'a'),(2,'b'),(3,'c'); COMMENT ON COLUMN t.v IS 'original';");

  const state = async () => {
    const rows = (await db.query('SELECT id, v FROM t ORDER BY id')).rows;
    const comment = (await db.query("SELECT col_description('t'::regclass, 2) AS c")).rows[0].c;
    const tables = (await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'")).rows[0].n;
    return JSON.stringify({ rows, comment, tables });
  };
  // A separate session that "kill" must not be able to end while read-only.
  const bystander = new pg.Client({ host: '127.0.0.1', port, user: 'v', password: 'v', database: 'ro' });
  await bystander.connect();
  stops.push(() => bystander.end().catch(() => {}));
  const bystanderPid = (await bystander.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  const alive = async () => (await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1', [bystanderPid])).rows[0].n === 1;

  const conn = { name: 'pg', type: 'postgresql', host: '127.0.0.1', port, username: 'v', password: 'v', database: 'ro' };
  const addPg = async (srv) => {
    await srv.call('POST', '/connections', conn);
    return (await srv.call('GET', '/connections')).json.connections.find((c) => c.name === 'pg').id;
  };

  /* ── writes OFF ─────────────────────────────────────────────────────── */
  const off = await startServer({ port: await freePort(), appDb: join(dir, 'app-off.db'), writes: false });
  stops.push(() => off.stop());
  const id = await addPg(off);
  const start = await state();

  const calls = [
    ['row update', 'POST', '/data/update', { connectionId: id, table: 't', schema: 'public', pk: { id: 1 }, changes: { v: 'x' } }],
    ['row delete', 'POST', '/data/delete', { connectionId: id, table: 't', schema: 'public', pk: { id: 2 } }],
    ['bulk insert', 'POST', '/data/bulk-insert', { connectionId: id, table: 't', schema: 'public', columns: ['id', 'v'], rows: [[9, 'n']] }],
    ['column comment', 'POST', '/schema/comment', { connectionId: id, table: 'public.t', column: 'v', comment: 'changed' }],
    ['console write', 'POST', '/query', { connectionId: id, sql: 'UPDATE t SET v = 1', allowWrite: true }],
    ['EXPLAIN ANALYZE of a write', 'POST', '/query/explain', { connectionId: id, sql: 'UPDATE t SET v = 2', analyze: true }],
    ['killing another session', 'POST', '/admin/kill', { connectionId: id, pid: bystanderPid }],
  ];
  for (const [label, method, path, body] of calls) {
    const r = await off.call(method, path, body);
    check(`writes off: ${label} is refused`, r.json?.success === false || r.status >= 400, r.text.slice(0, 160));
  }
  const job = await off.call('POST', '/jobs', { name: 'j', schedule: '0 3 * * *', connectionId: id, sql: 'DELETE FROM t', allowWrite: true, enabled: false });
  if (job.json?.id) await off.call('POST', `/jobs/${job.json.id}/run`);
  const dbg = await off.call('POST', '/debug/start', { connectionId: id, sql: 'SELECT 1;\nDELETE FROM t;' });
  check('writes off: the debugger still starts (for reading)', !!dbg.json?.id, dbg.text.slice(0, 160));
  if (dbg.json?.id) {
    await off.call('POST', `/debug/${dbg.json.id}/run`);
    await off.call('POST', `/debug/${dbg.json.id}/end`, { action: 'commit' });
  }
  const exp = (sql) => off.call('GET', `/export/stream?connectionId=${id}&format=csv&sql=${encodeURIComponent(sql)}`);
  const plain = await exp('SELECT * FROM t ORDER BY id');
  check('writes off: a normal export still works', plain.status === 200 && /\ba\b/.test(plain.text), plain.text.slice(0, 120));
  const second = await exp('SELECT 1) AS a; UPDATE t SET v = 3; SELECT * FROM (SELECT 1');
  check('writes off: an export with a second statement is refused', second.status >= 400 || second.json?.success === false, second.text.slice(0, 160));

  check('writes off: the database is exactly as it was', (await state()) === start, await state());
  check('writes off: the other session is still alive', await alive());

  /* ── writes ON (positive control) ───────────────────────────────────── */
  const on = await startServer({ port: await freePort(), appDb: join(dir, 'app-on.db'), writes: true });
  stops.push(() => on.stop());
  const idOn = await addPg(on);
  const up = await on.call('POST', '/data/update', { connectionId: idOn, table: 't', schema: 'public', pk: { id: 1 }, changes: { v: 'x' } });
  check('writes on: a row update goes through', up.json?.success === true, up.text.slice(0, 160));
  const com = await on.call('POST', '/schema/comment', { connectionId: idOn, table: 'public.t', column: 'v', comment: 'changed' });
  check('writes on: a column comment goes through', com.json?.success === true, com.text.slice(0, 160));
  const after = JSON.parse(await state());
  check('writes on: the database really changed', after.rows[0].v === 'x' && after.comment === 'changed', JSON.stringify(after));
  const plan = await on.call('POST', '/query/explain', { connectionId: idOn, sql: 'SELECT * FROM t', analyze: true });
  check('writes on: EXPLAIN ANALYZE of a read works', plan.json?.success === true, plan.text.slice(0, 160));
}

try {
  await main();
} catch (e) {
  bad('setup', e?.message || 'the test server did not start');
} finally {
  for (const s of stops.reverse()) { try { await s(); } catch { /* already down */ } }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* released later */ }
}
if (failures) { console.log(`\n${failures} failed\nREAD-ONLY GATE FAILED`); process.exit(1); }
console.log('\nREAD-ONLY GATE VERIFIED');
process.exit(0);

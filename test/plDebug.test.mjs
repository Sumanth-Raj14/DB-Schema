/**
 * Stepping through a PL/pgSQL function, against a real throwaway PostgreSQL with the
 * debugger that ships in embedded-postgres. Nothing here touches a server of the user's.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import {
  describeRoutine, startRoutine, moveRoutine, setRoutineBreakpoint, stopRoutine, reapIdleRoutines,
} from '../server/plDebug.js';
import { asCaller } from '../server/sessionOwner.js';
import { asReadOnly } from '../server/writeGate.js';
import { freePort as appPort, startServer } from './helpers/gateServer.mjs';
import { reapEmbeddedPostgres } from './helpers/reapEmbeddedPostgres.mjs';

process.env.ALLOW_DB_WRITES = '1';

// Not every embedded-postgres platform package ships the debugger (the Windows one does);
// without it there is no real server to step through, so those tests skip.
const platform = `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
let files = [];
try { files = readdirSync(join('node_modules', '@embedded-postgres', platform, 'native'), { recursive: true }); } catch { /* no package */ }
const real = { skip: files.some((f) => /plugin_debugger\.(dll|so|dylib)$/.test(String(f))) ? false : 'this embedded PostgreSQL has no pldebugger' };

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

let server; let dir; let admin; let conn;

before(async () => {
  if (real.skip) return;
  dir = mkdtempSync(join(tmpdir(), 'pldebug-'));
  const port = await freePort();
  server = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync', '-c', 'shared_preload_libraries=plugin_debugger'],
    databaseDir: join(dir, 'data'), user: 'v', password: 'v', port, persistent: true,
    onLog: () => {}, onError: () => {},
  });
  await server.initialise();
  await server.start();
  conn = { type: 'postgresql', host: '127.0.0.1', port, username: 'v', password: 'v', database: 'postgres', ssl: false };
  admin = new pg.Client({ host: '127.0.0.1', port, user: 'v', password: 'v', database: 'postgres' });
  await admin.connect();
  await admin.query('CREATE DATABASE bare');
  await admin.query('CREATE EXTENSION pldbgapi');
  await admin.query('CREATE TABLE t (v int)');
  await admin.query('CREATE SEQUENCE s');
  await admin.query(`CREATE FUNCTION dbl(x int) RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  RETURN x * 2;
END $$`);
  await admin.query(`CREATE FUNCTION f(n int, note text DEFAULT 'hi') RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  total int := 0;
BEGIN
  INSERT INTO t VALUES (n);
  total := dbl(n);
  RAISE NOTICE 'total is %', total;
  total := total + 1;
  RETURN total;
END $$`);
  await admin.query(`CREATE PROCEDURE keeper(n int) LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t VALUES (n);
  COMMIT;
END $$`);
  await admin.query(`CREATE FUNCTION slow() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t VALUES (99);
  PERFORM pg_sleep(60);
END $$`);
  await admin.query('CREATE FUNCTION plain() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
});

after(async () => {
  await admin?.end();
  await server?.stop();
  reapEmbeddedPostgres();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {}); // Windows can hold PostgreSQL's files after it stops
});

const count = async () => Number((await admin.query('SELECT count(*) FROM t')).rows[0].count);
/** Connections other than this test's own, and locks anyone holds on the table. */
async function held() {
  const backends = (await admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`)).rows[0].n;
  const locks = (await admin.query(`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
    WHERE c.relname = 't' AND l.pid <> pg_backend_pid()`)).rows[0].n;
  return { backends, locks };
}
/** A connection just closed takes the server a moment to clear away. */
async function assertNothingHeld() {
  let now;
  for (let i = 0; i < 100; i++) {
    now = await held();
    if (!now.backends && !now.locks) return;
    await new Promise((r) => { setTimeout(r, 30); });
  }
  assert.deepEqual(now, { backends: 0, locks: 0 });
}
const variable = (view, name) => view.variables.find((v) => v.name === name)?.value;
const currentLine = (view) => view.source.split('\n')[view.line - 1].trim();
const call = (name, args, extra = {}) => ({ schema: 'public', name, args, ...extra });

test('describes a routine, with a template for its arguments', real, async () => {
  const d = await describeRoutine(conn, { schema: 'public', name: 'f' });
  assert.equal(d.success, true, d.error);
  assert.equal(d.candidates[0].template, 'n => NULL'); // note has a default
  assert.match(d.candidates[0].source, /total := dbl\(n\)/);
  const sql = await describeRoutine(conn, { schema: 'public', name: 'plain' });
  assert.match(sql.candidates[0].reason, /Only PL\/pgSQL/);
  await assertNothingHeld();
});

test('steps into, over and on, showing line, variables, stack and messages; rolls back', real, async () => {
  let v = await startRoutine(conn, call('f', 'n => 5'));
  assert.equal(v.success, true, v.error);
  assert.equal(currentLine(v), 'INSERT INTO t VALUES (n);');
  assert.equal(variable(v, 'n'), '5');
  assert.equal(variable(v, 'total'), '0');
  assert.deepEqual(v.stack.map((f) => f.name), ['f(integer,text)']);

  v = await moveRoutine(v.id, 'over');
  assert.equal(currentLine(v), 'total := dbl(n);');
  v = await moveRoutine(v.id, 'into');
  assert.equal(currentLine(v), 'RETURN x * 2;');
  assert.deepEqual(v.stack.map((f) => f.name), ['dbl(integer)', 'f(integer,text)']);
  assert.equal(variable(v, 'x'), '5');
  v = await moveRoutine(v.id, 'over');
  if (v.stack.length > 1) v = await moveRoutine(v.id, 'over'); // the END of dbl
  assert.equal(v.stack.length, 1);
  assert.equal(variable(v, 'total'), '10');

  v = await moveRoutine(v.id, 'continue');
  assert.equal(v.state, 'finished');
  assert.equal(v.error, null);
  assert.equal(v.kept, false);
  assert.deepEqual(v.rows, [{ f: 11 }]);
  assert.ok(v.notices.some((n) => n.includes('total is 10')));
  assert.equal(await count(), 0);
  await assertNothingHeld();
});

test('a breakpoint stops where it was set, and a cleared one does not', real, async () => {
  let v = await startRoutine(conn, call('f', '5'));
  const line = v.source.split('\n').findIndex((l) => l.includes('total := total + 1')) + 1;
  v = await setRoutineBreakpoint(v.id, v.func, line, true);
  assert.deepEqual(v.breakpoints, [{ func: v.func, line }]);
  v = await moveRoutine(v.id, 'continue');
  assert.equal(v.line, line);
  await stopRoutine(v.id);

  v = await startRoutine(conn, call('f', '5'));
  await setRoutineBreakpoint(v.id, v.func, line, true);
  v = await setRoutineBreakpoint(v.id, v.func, line, false);
  assert.deepEqual(v.breakpoints, []);
  v = await moveRoutine(v.id, 'continue');
  assert.equal(v.state, 'finished');
  await assertNothingHeld();
});

test('keeping the changes is a choice made at the start', real, async () => {
  let v = await startRoutine(conn, call('f', '1', { keep: true }));
  v = await moveRoutine(v.id, 'continue');
  assert.equal(v.kept, true, v.error);
  assert.equal(await count(), 1);
  await admin.query('TRUNCATE t');
});

test('a procedure that commits inside itself only runs when its changes are kept', real, async () => {
  let v = await startRoutine(conn, call('keeper', '1'));
  v = await moveRoutine(v.id, 'continue');
  assert.match(v.error, /cannot be run and undone/);
  assert.equal(await count(), 0);
  v = await startRoutine(conn, call('keeper', '1', { keep: true }));
  v = await moveRoutine(v.id, 'continue');
  assert.equal(v.error, null);
  assert.equal(await count(), 1);
  await admin.query('TRUNCATE t');
  await assertNothingHeld();
});

test('stop, while paused or while running, leaves no connection or lock', real, async () => {
  let v = await startRoutine(conn, call('f', '5'));
  v = await moveRoutine(v.id, 'over'); // past the INSERT: the table is now locked
  assert.ok((await held()).locks > 0);
  const stopped = await stopRoutine(v.id);
  assert.equal(stopped.state, 'stopped');
  assert.equal((await held()).locks, 0);
  await assertNothingHeld();
  assert.equal((await moveRoutine(v.id, 'over')).code, 'ENDED');

  v = await startRoutine(conn, call('slow', ''));
  const running = moveRoutine(v.id, 'continue');
  await new Promise((r) => { setTimeout(r, 500); });
  assert.equal((await moveRoutine(v.id, 'over')).code, 'BUSY');
  await stopRoutine(v.id);
  assert.equal((await running).state, 'stopped');
  await assertNothingHeld();
  assert.equal(await count(), 0);
});

test('a request that goes away mid-step ends the session', real, async () => {
  const v = await startRoutine(conn, call('slow', ''));
  const browser = new AbortController();
  const running = moveRoutine(v.id, 'continue', browser.signal);
  setTimeout(() => browser.abort(), 500);
  assert.equal((await running).state, 'stopped');
  await assertNothingHeld();
});

test('an abandoned session is rolled back; another user cannot drive it', real, async () => {
  let v = await asCaller(1, () => startRoutine(conn, call('f', '5')));
  assert.equal((await asCaller(2, () => moveRoutine(v.id, 'over'))).code, 'ENDED');
  assert.equal((await asCaller(2, () => stopRoutine(v.id))).code, 'ENDED');
  v = await asCaller(1, () => moveRoutine(v.id, 'over'));
  assert.deepEqual(await reapIdleRoutines(), []);
  assert.deepEqual(await reapIdleRoutines(Date.now() + 10 * 60 * 1000), [v.id]);
  assert.equal((await held()).locks, 0);
  await assertNothingHeld();
});

test('a failed start leaves nothing open and says why', real, async () => {
  const wrong = await startRoutine(conn, call('f', "'not a number'"));
  assert.equal(wrong.success, false);
  assert.match(wrong.error, /invalid input syntax|does not exist/);
  const two = await startRoutine(conn, call('f', '1); SELECT (1'));
  assert.equal(two.success, false);
  assert.equal(await count(), 0);
  await assertNothingHeld();
});

test('writes off, a viewer, or another engine: refused before anything is opened', async () => {
  const nowhere = { type: 'postgresql', host: '127.0.0.1', port: 1, username: 'v', password: 'v', database: 'postgres' };
  const viewer = await asReadOnly(() => startRoutine(nowhere, call('f', '1')));
  assert.equal(viewer.code, 'READ_ONLY');
  process.env.ALLOW_DB_WRITES = '0';
  try {
    assert.equal((await describeRoutine(nowhere, { schema: 'public', name: 'f' })).code, 'READ_ONLY');
  } finally { process.env.ALLOW_DB_WRITES = '1'; }
  assert.equal((await startRoutine({ ...nowhere, type: 'mysql' }, call('f', '1'))).code, 'UNSUPPORTED');
  assert.equal((await startRoutine({ ...nowhere, type: 'cockroachdb' }, call('f', '1'))).code, 'UNSUPPORTED');
});

test('a database without the extension says how to enable it', real, async () => {
  const bare = await describeRoutine({ ...conn, database: 'bare' }, { schema: 'public', name: 'f' });
  assert.equal(bare.code, 'NO_DEBUGGER');
  assert.match(bare.error, /shared_preload_libraries.*CREATE EXTENSION pldbgapi/);
  await assertNothingHeld();
});

test('over HTTP: the routes work, and a request the browser drops ends the session', real, async () => {
  const port = await appPort();
  const app = await startServer({ port, appDb: join(dir, 'app.db'), writes: true });
  try {
    await app.call('POST', '/connections', {
      name: 'dbg', type: 'postgresql', host: '127.0.0.1', port: conn.port, username: 'v', password: 'v',
      database: 'postgres', sslMode: 'disable',
    });
    const connectionId = (await app.call('GET', '/connections')).json.connections.find((c) => c.name === 'dbg').id;
    const info = await app.call('POST', '/debug/routine/info', { connectionId, schema: 'public', name: 'slow' });
    assert.equal(info.json.success, true, info.text);
    const start = await app.call('POST', '/debug/routine/start', { connectionId, ...call('slow', '') });
    assert.equal(start.json.state, 'paused', start.text);
    const id = start.json.id;
    const bp = await app.call('POST', `/debug/routine/${id}/breakpoint`, { func: start.json.func, line: 4 });
    assert.deepEqual(bp.json.breakpoints, [{ func: start.json.func, line: 4 }]);
    const step = await app.call('POST', `/debug/routine/${id}/step`, { how: 'over' });
    assert.equal(step.json.state, 'paused', step.text);

    // Continue into the long sleep, then hang up.
    const hangUp = new AbortController();
    const running = fetch(`http://127.0.0.1:${port}/api/debug/routine/${id}/step`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ how: 'continue' }), signal: hangUp.signal,
    });
    setTimeout(() => hangUp.abort(), 500);
    await assert.rejects(running);
    await assertNothingHeld();
    assert.equal((await app.call('POST', `/debug/routine/${id}/stop`)).json.code, 'ENDED');
  } finally {
    app.stop();
  }
});

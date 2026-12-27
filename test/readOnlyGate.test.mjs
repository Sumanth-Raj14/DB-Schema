// The read-only promise, tested as it is made: a real server started without
// ALLOW_DB_WRITES, a real SQLite database behind a saved connection, and every
// data-changing route called against it. The file must not change. The same
// calls against a server WITH the switch on are the positive control.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { makeUserDb, snapshot, startServer } from './helpers/gateServer.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ro-gate-'));
const f = (n) => join(dir, n);
let off; let on;
const ids = {};

before(async () => {
  for (const n of ['off.db', 'off-target.db', 'off-debug.db', 'off-export.db', 'on.db']) makeUserDb(f(n));
  off = await startServer({ port: 3197, appDb: f('app-off.db'), writes: false });
  on = await startServer({ port: 3199, appDb: f('app-on.db'), writes: true });
  ids.off = await off.addSqlite('user', f('off.db'));
  ids.offTarget = await off.addSqlite('target', f('off-target.db'));
  // Their own databases: a result must not depend on what earlier tests did.
  ids.offDebug = await off.addSqlite('debug', f('off-debug.db'));
  ids.offExport = await off.addSqlite('export', f('off-export.db'));
  ids.on = await on.addSqlite('user', f('on.db'));
});

after(() => {
  off?.stop(); on?.stop();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* released a moment later on Windows */ }
});

/** The data-changing calls a client can make, for connection `c`. */
const changes = (c, target) => [
  ['POST', '/data/update', { connectionId: c, table: 't', pk: { id: 1 }, changes: { v: 'x' } }],
  ['POST', '/data/insert', { connectionId: c, table: 't', values: { id: 9, v: 'n' } }],
  ['POST', '/data/delete', { connectionId: c, table: 't', pk: { id: 2 } }],
  ['POST', '/data/bulk-insert', { connectionId: c, table: 't', columns: ['id', 'v'], rows: [[10, 'z']] }],
  ['POST', '/data/transfer', { sourceConnectionId: c, sourceTable: 't', targetConnectionId: target, targetTable: 't', columnMap: { id: 'id', v: 'v' }, truncate: true }],
  ['POST', '/query', { connectionId: c, sql: 'DELETE FROM t WHERE id = 3', allowWrite: true }],
  ['POST', '/schema/table-op', { connectionId: c, table: 't', op: 'truncate', confirm: 't' }],
  ['POST', '/backup/restore', { connectionId: c, sql: 'DELETE FROM t;', confirm: 'user' }],
];

const refused = (r) => r.json?.success === false || r.status >= 400;

test('writes OFF: every data-changing call is refused, and neither database changes', async () => {
  const before0 = snapshot(f('off.db'));
  const target0 = snapshot(f('off-target.db'));
  for (const [method, path, body] of changes(ids.off, ids.offTarget)) {
    const r = await off.call(method, path, body);
    assert.ok(refused(r), `${path} was not refused: ${r.text.slice(0, 200)}`);
  }
  assert.equal(snapshot(f('off.db')), before0, 'the user database changed');
  assert.equal(snapshot(f('off-target.db')), target0, 'the transfer target changed');
});

test('writes OFF: a refusal says why, with a code the UI recognises', async () => {
  const r = await off.call('POST', '/data/update', { connectionId: ids.off, table: 't', pk: { id: 1 }, changes: { v: 'x' } });
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'READ_ONLY');
  assert.match(r.json.error, /ALLOW_DB_WRITES=1/);
});

test('writes OFF: no writable transaction can be opened', async () => {
  const before0 = snapshot(f('off.db'));
  const r = await off.call('POST', '/txn/begin', { connectionId: ids.off });
  assert.ok(refused(r), r.text);
  assert.equal(snapshot(f('off.db')), before0);
});

test('writes OFF: a scheduled job marked "allow writes" still cannot write', async () => {
  const before0 = snapshot(f('off.db'));
  const job = await off.call('POST', '/jobs', { name: 'j', schedule: '0 3 * * *', connectionId: ids.off, sql: 'DELETE FROM t', allowWrite: true, enabled: false });
  assert.ok(job.json?.success, job.text);
  await off.call('POST', `/jobs/${job.json.id}/run`);
  assert.equal(snapshot(f('off.db')), before0);
});

test('writes OFF: the debugger runs in a read-only session — even "commit" changes nothing', async () => {
  const before0 = snapshot(f('off-debug.db'));
  const s = await off.call('POST', '/debug/start', { connectionId: ids.offDebug, sql: 'SELECT count(*) FROM t;\nDELETE FROM t;' });
  // Must actually start — a session that never opened would pass vacuously.
  assert.ok(s.json?.id, `debug session did not start: ${s.text.slice(0, 200)}`);
  await off.call('POST', `/debug/${s.json.id}/run`);
  await off.call('POST', `/debug/${s.json.id}/end`, { action: 'commit' });
  assert.equal(snapshot(f('off-debug.db')), before0);
});

test('writes OFF: an export runs one read-only statement, and cannot change anything', async () => {
  const before0 = snapshot(f('off-export.db'));
  const q = (sql) => `/export/stream?connectionId=${ids.offExport}&format=csv&sql=${encodeURIComponent(sql)}`;
  const ok = await off.call('GET', q('SELECT * FROM t'));
  assert.equal(ok.status, 200, ok.text.slice(0, 200));
  assert.match(ok.text, /\ba\b/, 'a normal export still returns the rows');
  const two = await off.call('GET', q('SELECT 1; DELETE FROM t'));
  assert.ok(two.status >= 400 || two.json?.success === false, 'a two-statement export was accepted');
  assert.equal(snapshot(f('off-export.db')), before0);
});

test('writes OFF: a script cannot end its read-only session and then write', async () => {
  // The adversarial review's central finding: a READ ONLY transaction protects
  // nothing once the script's own COMMIT runs, because what follows runs in a
  // fresh, writable one. Every one of these must be refused.
  const before0 = snapshot(f('off-debug.db'));
  const s = await off.call('POST', '/debug/start', { connectionId: ids.offDebug, sql: 'COMMIT;\nDELETE FROM t;' });
  assert.ok(s.json?.id, s.text.slice(0, 200));
  const stepped = await off.call('POST', `/debug/${s.json.id}/run`);
  await off.call('POST', `/debug/${s.json.id}/end`, { action: 'commit' });
  assert.match(JSON.stringify(stepped.json ?? stepped.text), /read-only|READ_ONLY/i, 'the COMMIT was not refused');
  assert.equal(snapshot(f('off-debug.db')), before0);
});

test('writes OFF: the console cannot change the session before writing', async () => {
  const before0 = snapshot(f('off.db'));
  for (const sql of ['PRAGMA query_only = 0', 'COMMIT', 'BEGIN']) {
    const r = await off.call('POST', '/query', { connectionId: ids.off, sql });
    assert.ok(refused(r), `${sql} was accepted: ${r.text.slice(0, 160)}`);
  }
  assert.equal(snapshot(f('off.db')), before0);
});

test('writes OFF: reads and the learning sandbox still work', async () => {
  const rows = await off.call('POST', '/data/rows', { connectionId: ids.off, table: 't', page: 0, pageSize: 10 });
  assert.equal(rows.json?.success, true, rows.text);
  const sel = await off.call('POST', '/query', { connectionId: ids.off, sql: 'SELECT count(*) AS n FROM t' });
  assert.equal(sel.json?.success, true, sel.text);
  const plan = await off.call('POST', '/query/explain', { connectionId: ids.off, sql: 'SELECT * FROM t' });
  assert.equal(plan.json?.success, true, plan.text);
  // The sandbox is a disposable in-memory database, not the user's — it must keep working.
  const graded = await off.call('POST', '/sandbox/grade', {
    userSql: 'CREATE TABLE z (a INT); INSERT INTO z VALUES (1);',
    solutionSql: 'CREATE TABLE z (a INT); INSERT INTO z VALUES (1);',
    verifySql: 'SELECT * FROM z',
  });
  assert.equal(graded.json?.success, true, graded.text);
});

test('writes ON (positive control): the same kinds of change go through', async () => {
  const before0 = snapshot(f('on.db'));
  const up = await on.call('POST', '/data/update', { connectionId: ids.on, table: 't', pk: { id: 1 }, changes: { v: 'x' } });
  assert.equal(up.json?.success, true, up.text);
  const ins = await on.call('POST', '/data/bulk-insert', { connectionId: ids.on, table: 't', columns: ['id', 'v'], rows: [[10, 'z']] });
  assert.equal(ins.json?.success, true, ins.text);
  // The debugger flow really commits when writes are on — without this, the
  // writes-OFF debugger test could pass merely because the flow never ran.
  const d = await on.call('POST', '/debug/start', { connectionId: ids.on, sql: 'SELECT count(*) FROM t;\nDELETE FROM t WHERE id = 2;' });
  assert.ok(d.json?.id, d.text);
  const ran = await on.call('POST', `/debug/${d.json.id}/run`);
  const ended = await on.call('POST', `/debug/${d.json.id}/end`, { action: 'commit' });
  assert.ok(!snapshot(f('on.db')).includes('"id":2,"v":"b"'), `debug commit did not apply: run=${ran.text.slice(0, 200)} end=${ended.text.slice(0, 200)}`);
  const txn = await on.call('POST', '/txn/begin', { connectionId: ids.on });
  assert.equal(txn.json?.success, true, txn.text);
  await on.call('POST', '/txn/end', { sessionId: txn.json.sessionId, action: 'rollback' });
  assert.notEqual(snapshot(f('on.db')), before0, 'with writes on, the database should have changed');
});

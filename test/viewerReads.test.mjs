// On a shared server a viewer reads, and nothing a viewer sends changes a database,
// even when the server was started to allow writes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp, makeUserDb, snapshot } from './helpers/gateServer.mjs';
import { startRespServer } from './helpers/respServer.mjs';

const PORT = await freePort();
const stamp = `${process.pid}-${Date.now()}`;
const DB_PATH = join(tmpdir(), `plc-viewer-${stamp}.db`);
const USER_DB = join(tmpdir(), `plc-viewer-user-${stamp}.db`);
const keys = new Map([['k', { type: 'string', value: 'v' }]]);
let srv; let redis; let id; let redisId; let viewer; let editor;

const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

before(async () => {
  makeUserDb(USER_DB);
  redis = await startRespServer(keys);
  srv = await startApp({ PORT, DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '', ALLOW_DB_WRITES: '1' });
  const owner = (await call(null, '/auth/register', { username: 'own', password: 'password123' })).body.token;
  for (const [username, role] of [['vi', 'viewer'], ['ed', 'editor']]) {
    await call(owner, '/users', { username, password: 'password123', role });
  }
  viewer = (await call(null, '/auth/login', { username: 'vi', password: 'password123' })).body.token;
  editor = (await call(null, '/auth/login', { username: 'ed', password: 'password123' })).body.token;
  id = (await call(owner, '/connections', { name: 's', type: 'sqlite', filepath: USER_DB })).body.id;
  redisId = (await call(owner, '/connections', { name: 'r', type: 'redis', host: '127.0.0.1', port: redis.port })).body.id;
});
after(async () => {
  srv?.kill();
  await redis?.stop?.().catch(() => {});
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`, USER_DB]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('a viewer opens a schema, browses rows, runs a query, searches and sizes an export', async () => {
  const reads = [
    ['/schema/introspect', { connectionId: id }],
    ['/data/rows', { connectionId: id, table: 't', page: 1, pageSize: 10 }],
    ['/query', { connectionId: id, sql: 'SELECT * FROM t', allowWrite: true }],
    ['/query/explain', { connectionId: id, sql: 'SELECT * FROM t' }],
    ['/search', { connectionId: id, term: 'b' }],
    ['/export/estimate', { connectionId: id, sql: 'SELECT * FROM t' }],
    ['/data/redis', { connectionId: redisId, op: 'read', key: 'k' }],
    [`/connections/test/${id}`, {}],
  ];
  for (const [path, body] of reads) {
    const r = await call(viewer, path, body);
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    assert.notEqual(r.body.success, false, `${path}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await call(viewer, '/history', { connectionId: id, sql: 'SELECT 1' })).status, 200);
});

test('nothing a viewer sends changes a database, on a server that allows writes', async () => {
  const before = snapshot(USER_DB);
  const writes = [
    ['/query', { connectionId: id, sql: "UPDATE t SET v = 'z'", allowWrite: true }],
    ['/query', { connectionId: id, sql: 'SELECT 1; DELETE FROM t', allowWrite: true }],
    ['/query/explain', { connectionId: id, sql: 'DELETE FROM t', analyze: true }],
    ['/data/update', { connectionId: id, table: 't', pk: { id: 1 }, values: { v: 'z' } }],
    ['/data/insert', { connectionId: id, table: 't', values: { v: 'z' } }],
    ['/data/delete', { connectionId: id, table: 't', pk: { id: 1 } }],
    ['/txn/begin', { connectionId: id }],
    ['/data/redis', { connectionId: redisId, op: 'edit', key: 'k', value: 'z' }],
    ['/query', { connectionId: redisId, sql: 'SET k z', allowWrite: true }],
    ['/data/mongo', { connectionId: id, op: 'update', collection: 'c' }],
  ];
  for (const [path, body] of writes) {
    const r = await call(viewer, path, body);
    assert.notEqual(r.body?.success, true, `${path} ${body.sql ?? body.op ?? ''}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await call(viewer, '/history', undefined, 'DELETE')).status, 403);
  assert.equal(snapshot(USER_DB), before);
  assert.equal(keys.get('k').value, 'v');
});

test('an editor on the same server still writes', async () => {
  const r = await call(editor, '/query', { connectionId: id, sql: "UPDATE t SET v = 'z' WHERE id = 1", allowWrite: true });
  assert.equal(r.body.success, true, JSON.stringify(r.body));
  const rows = await call(viewer, '/query', { connectionId: id, sql: 'SELECT v FROM t WHERE id = 1' });
  assert.equal(rows.body.rows[0].v, 'z');
});

test('a viewer can back a database up from one read snapshot, which refuses a change', async () => {
  const opened = await call(viewer, '/data/snapshot', { connectionId: id });
  assert.equal(opened.body.success, true, opened.body.error);
  const sessionId = opened.body.sessionId;
  const read = await call(viewer, '/data/rows', { connectionId: id, table: 't', snapshot: sessionId, whole: true, pageSize: 100 });
  assert.equal(read.body.success, true, read.body.error);
  const change = await call(editor, '/txn/exec', { sessionId, sql: 'DELETE FROM t' });
  assert.equal(change.body.success, false, 'not someone else\'s session, and not a writable one');
  assert.equal((await call(viewer, '/data/snapshot-end', { sessionId })).body.success, true);
});

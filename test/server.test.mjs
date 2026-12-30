import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp } from './helpers/gateServer.mjs';

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/api`;
const DB_PATH = join(tmpdir(), `plc-test-${process.pid}-${Date.now()}.db`);
let srv;

before(async () => {
  srv = await startApp({ PORT, DB_PATH });
});

after(() => {
  if (srv) srv.kill();
  for (const f of [DB_PATH, DB_PATH + '-shm', DB_PATH + '-wal']) {
    if (existsSync(f)) { try { rmSync(f); } catch { /* ignore */ } }
  }
});

const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const put = (path, body) => fetch(`${BASE}${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const get = (path) => fetch(`${BASE}${path}`).then(async r => ({ status: r.status, body: await r.json() }));

test('schema versions: save → list (newest first) → latest', async () => {
  assert.equal((await post('/schemas/default/versions', { doc: { measurements: [{ id: 'a' }], rows: [] }, message: 'v1' })).success, true);
  const r2 = await post('/schemas/default/versions', { doc: { measurements: [{ id: 'a' }, { id: 'b' }], rows: [] }, message: 'v2' });
  assert.equal(r2.success, true);
  const list = await get('/schemas/default/versions');
  assert.equal(list.body.versions[0].message, 'v2'); // newest first
  assert.equal(list.body.versions.length, 2);
  const latest = await get('/schemas/default/latest');
  assert.deepEqual(latest.body.version.doc.measurements.map(m => m.id), ['a', 'b']);
});

test('working doc: PUT then GET round-trips and overwrites', async () => {
  await put('/schemas/default/working', { doc: { measurements: [{ id: 'live' }], rows: [], config: {} } });
  let w = await get('/schemas/default/working');
  assert.deepEqual(w.body.doc.measurements.map(m => m.id), ['live']);
  await put('/schemas/default/working', { doc: { measurements: [{ id: 'live' }, { id: 'two' }], rows: [], config: {} } });
  w = await get('/schemas/default/working');
  assert.equal(w.body.doc.measurements.length, 2);
});

test('working doc: a save based on a copy that has been saved over is refused', async () => {
  const url = '/schemas/shared/working';
  const doc = (id) => ({ measurements: [{ id }], rows: [], config: {} });
  assert.equal((await get(url)).body.rev, 0);
  assert.equal((await put(url, { doc: doc('first'), base: 0 })).rev, 1);

  // The other person also started from nothing: told, and given what is there now.
  const late = await put(url, { doc: doc('late'), base: 0 });
  assert.equal(late.success, false);
  assert.equal(late.code, 'CONFLICT');
  assert.equal(late.rev, 1);
  assert.deepEqual(late.doc, doc('first'));
  assert.deepEqual((await get(url)).body.doc, doc('first'));

  // A committed version is not a save of the working copy.
  await post('/schemas/shared/versions', { doc: doc('version') });
  assert.equal((await put(url, { doc: doc('second'), base: 1 })).rev, 2);
  assert.equal((await put(url, { doc: doc('stale'), base: 1 })).code, 'CONFLICT');
  assert.deepEqual((await get(url)).body.doc, doc('second'));

  // A tab that never saw the reply to its own save may still save again; no other may.
  assert.equal((await put(url, { doc: doc('third'), base: 2, writer: 'tab-a' })).rev, 3);
  assert.equal((await put(url, { doc: doc('other'), base: 2, writer: 'tab-b' })).code, 'CONFLICT');
  assert.equal((await put(url, { doc: doc('fourth'), base: 2, writer: 'tab-a' })).rev, 4);
  assert.equal((await get(url)).body.writer, 'tab-a');
});

test('connections: rejects unsupported engine type, accepts a supported one', async () => {
  const bad = await post('/connections', { name: 'x', type: 'nosuchdb' });
  assert.equal(bad.success, false);
  const ok = await post('/connections', { name: 'local', type: 'sqlite', filepath: '/tmp/x.db' });
  assert.equal(ok.success, true);
});

test('connections listing never returns passwords', async () => {
  await post('/connections', { name: 'pg1', type: 'postgresql', host: 'h', port: 5432, database: 'd', username: 'u', password: 'secret' });
  const list = await get('/connections');
  const conn = list.body.connections.find(c => c.name === 'pg1');
  assert.equal(conn.password, undefined);   // never exposed
  assert.equal(conn.hasPassword, true);      // flag instead
});

test('query route: blocks write/DDL in read-only mode', async () => {
  // No real DB, but the guard runs before connecting — a DROP must be refused with 403/false.
  const conn = await post('/connections', { name: 'sq', type: 'sqlite', filepath: DB_PATH });
  const res = await post('/query', { connectionId: conn.id, sql: 'DROP TABLE schemas' });
  assert.equal(res.success, false);
  assert.match(res.error, /read-only|blocked/i);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3097;
const BASE = `http://127.0.0.1:${PORT}/api`;
const DB_PATH = join(tmpdir(), `plc-test-${Date.now()}.db`);
let srv;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

before(async () => {
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH },
    stdio: 'ignore',
  });
  // Wait for the server to accept connections.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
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

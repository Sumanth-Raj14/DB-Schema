import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3095;
const BASE = `http://127.0.0.1:${PORT}/api`;
const DB_PATH = join(tmpdir(), `plc-audit-${Date.now()}.db`);
let srv;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

before(async () => {
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH }, stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* wait */ }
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

const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const getJson = (path) => fetch(`${BASE}${path}`).then(r => r.json());

test('mutating requests are recorded in the audit log; reads are not', async () => {
  await post('/schemas/default/versions', { doc: { measurements: [], rows: [] }, message: 'm' });
  await post('/connections', { name: 'c', type: 'sqlite', filepath: '/tmp/x.db' });
  await getJson('/connections'); // GET — should NOT be audited

  const { entries } = await getJson('/audit');
  assert.ok(entries.length >= 2, 'expected at least 2 audit entries');
  assert.ok(entries.some(e => /POST .*\/schemas\/default\/versions/.test(e.action)));
  assert.ok(entries.some(e => /POST .*\/connections/.test(e.action)));
  assert.ok(!entries.some(e => e.action.startsWith('GET')), 'GET requests must not be audited');
  // newest-first ordering + status captured
  assert.ok(entries[0].status >= 200);
  assert.equal(entries[0].actor, 'anonymous'); // no auth in this run
});

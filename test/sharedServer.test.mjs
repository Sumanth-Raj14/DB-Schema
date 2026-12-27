// What changes once several people share one server: administrators own the
// shared pieces, sessions end when an account changes, guessing is slowed, and
// learner SQL cannot stall everybody else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { needsAdmin } from '../server/auth.js';
import { runSandboxed, blockedStatement } from '../server/sandboxRunner.js';
import { exportSVGString } from '../src/utils/diagramExport.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3216;
const DB_PATH = join(tmpdir(), `plc-shared-${process.pid}.db`);
let srv;
let owner;
const j = async (path, { token, method = 'GET', body, headers } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method, body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  });
  return { status: r.status, type: r.headers.get('content-type'), body: await r.json().catch(() => null) };
};
const login = async (username, password) => (await j('/auth/login', { method: 'POST', body: { username, password } }));

before(async () => {
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '' },
  });
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  owner = (await j('/auth/register', { method: 'POST', body: { username: 'own', password: 'password123' } })).body.token;
  for (const username of ['ed', 'mo']) {
    await j('/users', { method: 'POST', token: owner, body: { username, password: 'password123', role: 'editor' } });
  }
});
after(() => {
  srv?.kill();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('only an administrator changes shared connections; everyone can test a saved one', async () => {
  const ed = (await login('ed', 'password123')).body.token;
  const made = await j('/connections', { method: 'POST', token: owner, body: { name: 'c', type: 'sqlite', filepath: ':memory:' } });
  assert.equal(made.status, 200);
  const id = made.body.id;
  const change = { name: 'x', type: 'sqlite', filepath: ':memory:' };
  assert.equal((await j('/connections', { method: 'POST', token: ed, body: change })).status, 403);
  assert.equal((await j(`/connections/${id}`, { method: 'PUT', token: ed, body: change })).status, 403);
  assert.equal((await j(`/connections/${id}`, { method: 'DELETE', token: ed })).status, 403);
  assert.equal((await j('/CONNECTIONS/test', { method: 'POST', token: ed, body: change })).status, 403, 'any letter case');
  assert.equal((await j('/audit', { token: ed })).status, 403);
  assert.equal((await j('/connections', { token: ed })).status, 200);
  assert.equal((await j(`/connections/test/${id}`, { method: 'POST', token: ed })).status, 200);
});

test('the admin table covers shared resources and leaves the harmless calls open', () => {
  for (const p of ['/api/drivers/h2/download', '/api/jobs', '/api/jobs/3/run', '/api/roles/drop', '/api/admin/kill', '/api/backup/restore']) {
    assert.equal(needsAdmin('POST', p), true, p);
  }
  for (const p of ['/api/query/', '/api/jobs/explain', '/api/roles/preview', '/api/connections/test/4', '/api/admin/metrics']) {
    assert.equal(needsAdmin('POST', p), false, p);
  }
  assert.equal(needsAdmin('GET', '/api/connections/'), false);
});

test('a password or role change signs the user out, but not the admin making it', async () => {
  const users = (await j('/users', { token: owner })).body.users;
  const id = users.find((u) => u.username === 'mo').id;
  const first = (await login('mo', 'password123')).body.token;
  await j(`/users/${id}/password`, { method: 'PUT', token: owner, body: { password: 'password456' } });
  assert.equal((await j('/connections', { token: first })).status, 401);
  const second = (await login('mo', 'password456')).body.token;
  await j(`/users/${id}/role`, { method: 'PUT', token: owner, body: { role: 'viewer' } });
  assert.equal((await j('/connections', { token: second })).status, 401);
  const own = users.find((u) => u.username === 'own').id;
  await j(`/users/${own}/password`, { method: 'PUT', token: owner, body: { password: 'password123' } });
  assert.equal((await j('/connections', { token: owner })).status, 200);
});

test('the store holds no usable session token', () => {
  const db = new Database(DB_PATH, { readonly: true });
  const tokens = db.prepare('SELECT token FROM sessions').all().map((r) => r.token);
  db.close();
  assert.ok(tokens.length);
  assert.ok(tokens.every((t) => t.startsWith('sha256:') && !t.includes(owner)));
});

test('repeated failed sign-ins are paused for that name, not for other people', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('ghost', 'wrong-password')).status, 401);
  assert.equal((await login('ghost', 'wrong-password')).status, 429);
  assert.equal((await login('ed', 'password123')).status, 200);
});

test('errors are JSON without a stack trace', async () => {
  const bad = await j('/auth/login', { method: 'POST', body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.success, false);
  const origin = await j('/auth/me', { headers: { Origin: 'http://elsewhere.example' } });
  assert.equal(origin.status, 403);
  assert.doesNotMatch(JSON.stringify([bad.body, origin.body]), /node_modules|\n\s*at /);
});

test('a runaway sandbox query is stopped and does not block the server', async () => {
  const endless = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n';
  const slow = runSandboxed({ kind: 'apply', sql: '', verifySql: endless }, { timeLimit: 1500 });
  assert.equal((await j('/health')).status, 200);
  assert.match((await slow).error, /took longer than 1\.5 seconds/);
  assert.ok(blockedStatement('select 1; vacuum'));
  assert.equal(blockedStatement('select vacuumed from t'), null);
  const ok = await runSandboxed({ kind: 'apply', sql: 'UPDATE products SET price = 1', verifySql: 'SELECT count(*) AS n FROM products WHERE price <> 1' });
  assert.deepEqual(ok.rows, [{ n: 0 }]);
});

test('exported diagrams escape names and colours', () => {
  const svg = exportSVGString([{ id: 'a', label: '<b>"x"</b>', color: '"><i>' }], []);
  assert.doesNotMatch(svg, /<b>|<i>/);
});

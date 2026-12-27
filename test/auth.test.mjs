import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3096;
const BASE = `http://127.0.0.1:${PORT}/api`;
const DB_PATH = join(tmpdir(), `plc-auth-${Date.now()}.db`);
let srv;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

before(async () => {
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH, REQUIRE_AUTH: '1' },
    stdio: 'ignore',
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

const j = (path, opts = {}) => fetch(`${BASE}${path}`, { headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers }, method: opts.method || 'GET', body: opts.body ? JSON.stringify(opts.body) : undefined })
  .then(async r => ({ status: r.status, body: await r.json() }));

test('protected route is blocked without a session when REQUIRE_AUTH=1', async () => {
  const r = await j('/connections');
  assert.equal(r.status, 401);
});

test('first registered user becomes owner; can then access protected routes', async () => {
  const reg = await j('/auth/register', { method: 'POST', body: { username: 'admin', password: 'password123' } });
  assert.equal(reg.body.success, true);
  assert.equal(reg.body.user.role, 'owner');
  const token = reg.body.token;
  const conns = await j('/connections', { token });
  assert.equal(conns.status, 200);
});

test('login with wrong password fails, correct password succeeds', async () => {
  const bad = await j('/auth/login', { method: 'POST', body: { username: 'admin', password: 'wrong' } });
  assert.equal(bad.status, 401);
  const good = await j('/auth/login', { method: 'POST', body: { username: 'admin', password: 'password123' } });
  assert.equal(good.body.success, true);
  assert.ok(good.body.token);
});

const ownerToken = async () => (await j('/auth/login', { method: 'POST', body: { username: 'admin', password: 'password123' } })).body.token;

test('sign-up closes once the owner exists: nobody else can self-register', async () => {
  const me = await j('/auth/me');
  assert.equal(me.body.signupOpen, false);
  const r = await j('/auth/register', { method: 'POST', body: { username: 'stranger', password: 'password123' } });
  assert.equal(r.status, 403);
  const login = await j('/auth/login', { method: 'POST', body: { username: 'stranger', password: 'password123' } });
  assert.equal(login.status, 401, 'the refused sign-up created no account');
});

test('duplicate username is rejected', async () => {
  const dup = await j('/users', { method: 'POST', token: await ownerToken(), body: { username: 'admin', password: 'password123' } });
  assert.equal(dup.status, 409);
});

test('short password is rejected', async () => {
  const r = await j('/users', { method: 'POST', token: await ownerToken(), body: { username: 'bob', password: 'short' } });
  assert.equal(r.status, 400);
});

test('viewer role is read-only (RBAC): GET allowed, POST forbidden', async () => {
  // The owner adds an editor and a viewer; the editor CAN write, the viewer cannot.
  const owner = await ownerToken();
  assert.equal((await j('/users', { method: 'POST', token: owner, body: { username: 'editor1', password: 'password123' } })).body.success, true);
  assert.equal((await j('/users', { method: 'POST', token: owner, body: { username: 'viewer1', password: 'password123', role: 'viewer' } })).body.success, true);
  const token = (await j('/auth/login', { method: 'POST', body: { username: 'editor1', password: 'password123' } })).body.token;
  const write = await j('/connections', { method: 'POST', token, body: { name: 'c', type: 'sqlite', filepath: '/tmp/x.db' } });
  assert.equal(write.body.success, true); // editor can write
  const vtok = (await j('/auth/login', { method: 'POST', body: { username: 'viewer1', password: 'password123' } })).body.token;
  assert.equal((await j('/connections', { token: vtok })).status, 200, 'viewer can read');
  assert.equal((await j('/connections', { method: 'POST', token: vtok, body: { name: 'v', type: 'sqlite', filepath: '/tmp/v.db' } })).status, 403, 'viewer cannot write');
});

test('logout invalidates the session token', async () => {
  const login = await j('/auth/login', { method: 'POST', body: { username: 'admin', password: 'password123' } });
  const token = login.body.token;
  assert.equal((await j('/connections', { token })).status, 200);
  await j('/auth/logout', { method: 'POST', token });
  assert.equal((await j('/connections', { token })).status, 401);
});

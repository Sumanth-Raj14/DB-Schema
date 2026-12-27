// Network mode (npm run lan): a browser on another PC sends this machine's LAN
// address as its Origin. The API accepts that Origin only while sign-in is
// required — with sign-in off it would be an open SQL API for the network.
// Two throwaway servers, one each way; never the user's store or ports.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { lanAddresses } from '../scripts/lan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = [];

async function start(port, env) {
  const db = join(tmpdir(), `plc-lan-${port}-${process.pid}.db`);
  const srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: db, REQUIRE_AUTH: '', ...env },
  });
  servers.push({ srv, db });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch { /* starting */ }
    await sleep(100);
  }
  throw new Error(`server on ${port} did not start`);
}

before(async () => {
  await start(3212, { REQUIRE_AUTH: '1' });
  await start(3213, {});
  // Network-facing, sign-in on, no accounts yet: the state `npm run lan` starts in.
  await start(3214, { REQUIRE_AUTH: '1', HOST: '0.0.0.0' });
});
after(() => {
  for (const { srv, db } of servers) {
    srv.kill();
    for (const f of [db, `${db}-wal`, `${db}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
  }
});

const me = (port, origin) => fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { Origin: origin } });
const ip = lanAddresses()[0];

test('lanAddresses lists external IPv4 only', () => {
  const got = lanAddresses({
    lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    eth: [{ family: 'IPv4', address: '192.168.1.5', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }],
    old: [{ family: 4, address: '10.0.0.7', internal: false }],
  });
  assert.deepEqual(got, ['192.168.1.5', '10.0.0.7']);
});

test('with sign-in required, this machine\'s LAN origin is accepted', { skip: !ip && 'no LAN address on this machine' }, async () => {
  const r = await me(3212, `http://${ip}:3212`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), `http://${ip}:3212`);
  const other = await me(3212, `http://${ip}:5175`);
  assert.equal(other.headers.get('access-control-allow-origin'), null, 'another port is another origin');
});

test('with sign-in off, the same LAN origin is refused', { skip: !ip && 'no LAN address on this machine' }, async () => {
  const r = await me(3213, `http://${ip}:3213`);
  assert.notEqual(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});

test('an address that is not this machine is refused even with sign-in on', async () => {
  for (const origin of ['http://203.0.113.9:5175', 'http://evil.example', 'http://192.168.0.202.evil.example:5175']) {
    const r = await me(3212, origin);
    assert.equal(r.headers.get('access-control-allow-origin'), null, origin);
  }
});

test('with sign-in on, the learning sandboxes refuse anonymous callers', async () => {
  for (const path of ['/learn/lessons', '/sandbox/grade', '/practice/import']) {
    const r = await fetch(`http://127.0.0.1:3212/api${path}`, { method: path === '/learn/lessons' ? 'GET' : 'POST' });
    assert.equal(r.status, 401, path);
  }
});

test('with sign-in on, only an administrator can export saved passwords', async () => {
  const j = async (path, { token, method = 'GET', body } = {}) => {
    const r = await fetch(`http://127.0.0.1:3212/api${path}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const owner = (await j('/auth/register', { method: 'POST', body: { username: 'own', password: 'password123' } })).body.token;
  assert.ok(owner, 'owner created from this PC');
  for (const role of ['viewer', 'editor']) {
    assert.equal((await j('/users', { method: 'POST', token: owner, body: { username: role, password: 'password123', role } })).body.success, true);
    const tok = (await j('/auth/login', { method: 'POST', body: { username: role, password: 'password123' } })).body.token;
    assert.equal((await j('/connections/export?secrets=1', { token: tok })).status, 403, role);
    assert.equal((await j('/connections/export', { token: tok })).status, 200, `${role} may export without passwords`);
    // Opening a shared project runs its scripts, so a read-only account cannot put any there.
    assert.equal((await j('/projects', { token: tok, method: 'POST', body: { name: `of ${role}` } })).status, role === 'viewer' ? 403 : 200, role);
    assert.equal((await j('/projects', { token: tok })).status, 200, role);
  }
  assert.equal((await j('/connections/export?secrets=1', { token: owner })).status, 200, 'the owner may');
});

test('localhost stays accepted either way', async () => {
  for (const port of [3212, 3213]) {
    const r = await me(port, 'http://localhost:5175');
    assert.equal(r.status, 200, String(port));
  }
});

test('the owner account cannot be claimed over the network, only from this PC', { skip: !ip && 'no LAN address on this machine' }, async () => {
  const reg = (host) => fetch(`http://${host}:3214/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: `u${host.length}`, password: 'password123' }),
  });
  const remoteMe = await (await fetch(`http://${ip}:3214/api/auth/me`)).json();
  assert.equal(remoteMe.signupOpen, false, 'another machine is not offered sign-up');
  assert.equal(remoteMe.needsOwner, true);
  const remote = await reg(ip);
  assert.equal(remote.status, 403, 'a sign-up arriving over the network is refused');
  assert.match((await remote.json()).error, /server PC itself/);

  const localMe = await (await fetch('http://127.0.0.1:3214/api/auth/me')).json();
  assert.equal(localMe.signupOpen, true, 'this PC is offered sign-up');
  const local = await reg('127.0.0.1');
  assert.equal((await local.json()).user.role, 'owner', 'the owner is created from this PC');

  const after = await reg(ip);
  assert.equal(after.status, 403, 'and then sign-up is closed for everyone');
});

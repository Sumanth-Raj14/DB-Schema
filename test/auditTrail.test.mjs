// The audit log says who took data out and who signed in, not only who changed something.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp, makeUserDb } from './helpers/gateServer.mjs';

const PORT = await freePort();
const stamp = `${process.pid}-${Date.now()}`;
const DB_PATH = join(tmpdir(), `plc-audit-${stamp}.db`);
const USER_DB = join(tmpdir(), `plc-audit-user-${stamp}.db`);
let srv; let owner; let id;

const call = async (token, path, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, body: json, text };
};
const trail = async () => {
  await new Promise((r) => setTimeout(r, 100));   // entries are written as each response closes
  return (await call(owner, '/audit')).body.entries.map((e) => `${e.actor} | ${e.action} | ${e.status}`);
};

before(async () => {
  makeUserDb(USER_DB);
  srv = await startApp({ PORT, DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '' });
  await call(null, '/auth/register', { username: 'own', password: 'password123' });
  owner = (await call(null, '/auth/login', { username: 'own', password: 'password123' })).body.token;
  id = (await call(owner, '/connections', { name: 'shop', type: 'sqlite', filepath: USER_DB })).body.id;
});
after(() => {
  srv?.kill();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`, USER_DB]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('a downloaded result is recorded with who, from where and how much, but not the query', async () => {
  const file = await call(owner, `/export/stream?connectionId=${id}&format=csv&table=t&sql=${encodeURIComponent("SELECT * FROM t WHERE 'x' = 'x'")}`);
  assert.equal(file.status, 200, file.text);
  const rows = file.text.trim().split('\n').length - 1;
  const line = (await trail()).find((e) => e.includes('EXPORT csv'));
  assert.equal(line, `own | EXPORT csv from "shop" t: ${rows} rows | 200`);
});

test('a refused download and the saved-connections file are recorded too', async () => {
  await call(owner, `/export/stream?connectionId=${id}&format=csv&sql=${encodeURIComponent('SELECT * FROM nothing')}`);
  await call(owner, '/connections/export');
  const lines = await trail();
  assert.ok(lines.includes('own | EXPORT csv from "shop": 0 rows, cut short | 400'), lines.join('\n'));
  assert.ok(lines.includes('own | EXPORT saved connections | 200'), lines.join('\n'));
});

test('a sign-in names the person', async () => {
  assert.ok((await trail()).includes('own | POST /api/auth/login | 200'));
});

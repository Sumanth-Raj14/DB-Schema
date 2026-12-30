// Directory sign-in and the accounts this app keeps: a directory user never takes over a
// local account, and the directory changes a role only where it has a group for it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { directoryRole } from '../server/auth.js';
import { freePort, startApp } from './helpers/gateServer.mjs';
import { startLdapServer } from './helpers/ldapServer.mjs';

const person = (uid, groups) => ({
  dn: `uid=${uid},dc=example,dc=com`, password: `${uid}-secret`,
  attributes: { uid, cn: uid, objectclass: 'inetOrgPerson', memberof: groups },
});
const ADMINS = 'CN=DB Admins,OU=Groups,DC=example,DC=com';
const PORT = await freePort();
const DB_PATH = join(tmpdir(), `plc-directory-${process.pid}-${Date.now()}.db`);
let ldap; let srv; let owner;

const call = async (path, { token, body, method = body ? 'POST' : 'GET' } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const signIn = (username) => call('/auth/login/ldap', { body: { username, password: `${username}-secret` } });

before(async () => {
  ldap = await startLdapServer([person('own', [ADMINS]), person('alice', [ADMINS]), person('bob', ['CN=Everyone,DC=example,DC=com'])]);
  srv = await startApp({
    PORT, DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '',
    LDAP_URL: ldap.url, LDAP_BASE_DN: ldap.baseDn, LDAP_BIND_DN: ldap.serviceDn, LDAP_BIND_PASSWORD: ldap.servicePassword,
    LDAP_ADMIN_GROUP: ADMINS, LDAP_WRITER_GROUP: '', LDAP_USER_FILTER: '(uid={username})',
  });
  const early = await signIn('bob');   // no administrator yet, and bob would not be one
  assert.equal(early.status, 409, JSON.stringify(early.body));
  owner = (await call('/auth/register', { body: { username: 'own', password: 'password123' } })).body.token;
  assert.ok(owner);
});
after(async () => {
  srv?.kill();
  await ldap?.stop();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('a directory user who shares the name of a local account is not signed in as it', async () => {
  const r = await signIn('own');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.token, undefined);
  const users = (await call('/users', { token: owner })).body.users;
  assert.equal(users.find((u) => u.username === 'own').role, 'owner');
});

test('the admin group decides who is an administrator, and other roles stay as set here', async () => {
  assert.equal((await signIn('alice')).body.user.role, 'admin');
  const bob = (await signIn('bob')).body.user;
  assert.equal(bob.role, 'viewer');
  await call(`/users/${bob.id}/role`, { token: owner, method: 'PUT', body: { role: 'editor' } });
  assert.equal((await signIn('bob')).body.user.role, 'editor');
  await call(`/users/${bob.id}/role`, { token: owner, method: 'PUT', body: { role: 'admin' } });
  assert.equal((await signIn('bob')).body.user.role, 'viewer', 'not in the admin group, so not an admin');
});

test('no password opens a directory account', async () => {
  await signIn('alice');
  for (const password of ['no such user', 'alice-secret']) {
    assert.equal((await call('/auth/login', { body: { username: 'alice', password } })).status, 401);
  }
});

test('which role a directory user ends up with', () => {
  const none = {}; const admins = { adminGroup: 'a' }; const writers = { writerGroup: 'w' }; const both = { adminGroup: 'a', writerGroup: 'w' };
  const rows = [
    // stored, what the groups say, which groups are configured, result
    ['viewer', 'viewer', none, 'viewer'], ['editor', 'viewer', none, 'editor'], ['admin', 'viewer', none, 'admin'],
    ['viewer', 'admin', admins, 'admin'], ['admin', 'viewer', admins, 'viewer'], ['dba', 'viewer', admins, 'dba'],
    ['viewer', 'editor', writers, 'editor'], ['editor', 'viewer', writers, 'viewer'], ['dba', 'editor', writers, 'dba'], ['admin', 'viewer', writers, 'admin'],
    ['admin', 'editor', both, 'editor'], ['admin', 'viewer', both, 'viewer'], ['developer', 'viewer', both, 'viewer'], ['developer', 'editor', both, 'developer'],
  ];
  for (const [stored, groups, cfg, want] of rows) {
    assert.equal(directoryRole(stored, groups, cfg), want, `${stored} + ${groups} with ${Object.keys(cfg)}`);
  }
});

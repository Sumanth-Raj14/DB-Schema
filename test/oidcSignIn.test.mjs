// Single sign-on from the button to a session, against a stand-in provider.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp } from './helpers/gateServer.mjs';
import { startOidcServer } from './helpers/oidcServer.mjs';

const PORT = await freePort();
const APP = `http://127.0.0.1:${PORT}`;
const DB_PATH = join(tmpdir(), `plc-oidc-${process.pid}-${Date.now()}.db`);
let idp; let srv; let owner;

const api = async (path, { token, body, method = body ? 'POST' : 'GET', cookie } = {}) => {
  const r = await fetch(`${APP}/api${path}`, {
    method, body: body && JSON.stringify(body), redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  });
  return { status: r.status, location: r.headers.get('location'), cookies: r.headers.getSetCookie().map((c) => c.split(';')[0]), raw: r.headers.getSetCookie(), body: await r.json().catch(() => null) };
};

/** What a browser does: our start page, the provider, our callback, then the app asks for its session. */
async function signIn(who) {
  idp.next = { org: 'acme', ...who };
  const start = await api('/auth/oidc/start');
  assert.equal(start.status, 302, JSON.stringify(start.body));
  const back = new URL((await fetch(start.location, { redirect: 'manual' })).headers.get('location'));
  const landed = await api(back.pathname.replace(/^\/api/, '') + back.search, { cookie: start.cookies.join('; ') });
  const ticket = landed.cookies.find((c) => c.startsWith('sso_ticket='));
  const done = ticket ? await api('/auth/oidc/finish', { method: 'POST', cookie: ticket }) : null;
  return { start, back, landed, ticket, done };
}

before(async () => {
  idp = await startOidcServer();
  srv = await startApp({
    PORT, DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '', LDAP_URL: '',
    OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId, OIDC_CLIENT_SECRET: idp.clientSecret,
    OIDC_REDIRECT_URI: `${APP}/api/auth/oidc/callback`, OIDC_ADMIN_VALUE: 'db-admins', OIDC_WRITER_VALUE: '',
    OIDC_ALLOW_CLAIM: 'org', OIDC_ALLOW_VALUE: 'acme',
  });
  // Before there is an administrator, someone who would not be one gets no account: the owner can still be made.
  assert.equal((await signIn({ sub: 'early', preferred_username: 'early' })).ticket, undefined);
  owner = (await api('/auth/register', { body: { username: 'own', password: 'password123' } })).body.token;
  assert.ok(owner);
});
after(async () => {
  srv?.kill();
  await idp?.stop();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('signing in through the provider gives a session with the role its groups say', async () => {
  const r = await signIn({ sub: 'a1', preferred_username: 'alice', groups: ['db-admins'] });
  assert.equal(r.landed.location, `${APP}/?sso=done`);
  assert.equal(r.done.status, 200, JSON.stringify(r.done.body));
  assert.equal(r.done.body.user.username, 'alice');
  assert.equal(r.done.body.user.role, 'admin');
  assert.equal((await api('/connections', { token: r.done.body.token })).status, 200);
  assert.match(r.start.raw.join(), /HttpOnly/);
  assert.match(r.start.raw.join(), /SameSite=Lax/);
  assert.ok(!r.landed.location.includes(r.done.body.token), 'the session is not passed in the address');
});

test('one account per person at the provider, never taken from a local account of the same name', async () => {
  const r = await signIn({ sub: 'x9', preferred_username: 'own' });
  assert.notEqual(r.done.body.user.username, 'own');
  assert.equal(r.done.body.user.role, 'viewer');
  const again = await signIn({ sub: 'x9', preferred_username: 'renamed-at-the-provider' });
  assert.equal(again.done.body.user.id, r.done.body.user.id);
  const users = (await api('/users', { token: owner })).body.users;
  assert.equal(users.find((u) => u.username === 'own').role, 'owner');
});

test('a ticket and a callback work once, and only in the browser that started', async () => {
  const r = await signIn({ sub: 'b1' });
  assert.equal((await api('/auth/oidc/finish', { method: 'POST', cookie: r.ticket })).status, 401);
  assert.equal((await api('/auth/oidc/finish', { method: 'POST' })).status, 401);
  const replay = await api(r.back.pathname.replace(/^\/api/, '') + r.back.search, { cookie: r.start.cookies.join('; ') });
  assert.equal(replay.location, `${APP}/?sso=failed`);

  idp.next = { sub: 'b2', org: 'acme' };
  const start = await api('/auth/oidc/start');
  const back = new URL((await fetch(start.location, { redirect: 'manual' })).headers.get('location'));
  const elsewhere = await api(back.pathname.replace(/^\/api/, '') + back.search);
  assert.equal(elsewhere.location, `${APP}/?sso=failed`);
  assert.equal(elsewhere.cookies.some((c) => c.startsWith('sso_ticket=')), false);
});

test('a token signed by someone else, for someone else, expired or for another request is refused', async () => {
  const spoiled = [
    { sub: 'c1', badKey: true }, { sub: 'c1', aud: 'another-app' }, { sub: 'c1', iss: 'http://127.0.0.1:1' },
    { sub: 'c1', exp: 1000 }, { sub: 'c1', nonce: 'not-the-one-sent' },
  ];
  for (const who of spoiled) {
    const r = await signIn(who);
    assert.equal(r.landed.location, `${APP}/?sso=failed`, JSON.stringify(who));
    assert.equal(r.ticket, undefined, JSON.stringify(who));
  }
});

test('only those the server is told to let in, and it is asked again at every sign-in', async () => {
  const names = async () => (await api('/users', { token: owner })).body.users.map((u) => u.username);
  const stranger = await signIn({ sub: 's1', preferred_username: 'stranger', org: 'elsewhere' });
  assert.equal(stranger.landed.location, `${APP}/?sso=failed`);
  assert.equal(stranger.ticket, undefined);
  assert.equal((await names()).includes('stranger'), false);
  const session = (await signIn({ sub: 'l1', preferred_username: 'leaver' })).done.body.token;
  assert.equal((await api('/connections', { token: session })).status, 200);
  assert.equal((await signIn({ sub: 'l1', org: 'elsewhere' })).ticket, undefined);
  assert.equal((await api('/connections', { token: session })).status, 401);
});

test('no password opens an account that has none', async () => {
  await signIn({ sub: 'p1', preferred_username: 'nopassword' });
  for (const password of ['no such user', 'password123', ' ']) {
    assert.equal((await api('/auth/login', { body: { username: 'nopassword', password } })).status, 401);
  }
});

test('the sign-in screen is told where single sign-on starts', async () => {
  const p = (await api('/auth/providers')).body.providers;
  assert.equal(p.oidc.ok, true, JSON.stringify(p));
  assert.equal(p.oidc.start, `${APP}/api/auth/oidc/start`);
});

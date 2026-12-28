// Web mode: one server, several users. The safety checks matter more than the
// static serving, because this is the mode where a careless env var exposes a
// tool that runs arbitrary SQL and stores database credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicHost, checkWebConfig, describeWebConfig, distDir, webModeEnabled } from '../server/webMode.js';

// Any folder that exists stands in for the built app: whether this copy has been
// built is not what these tests are about, and a fresh clone has no dist/.
process.env.WEB_DIST = import.meta.dirname;

const deps = { countUsers: () => 2, countAdmins: () => 1 };

const publicEnv = (over = {}) => ({
  HOST: '0.0.0.0',
  REQUIRE_AUTH: '1',
  ...over,
});

test('isPublicHost tells localhost from everything else', () => {
  for (const h of ['127.0.0.1', 'localhost', '::1']) {
    assert.equal(isPublicHost(h), false, `${h} is local`);
  }
  for (const h of ['0.0.0.0', '::', '192.168.1.10', 'db.internal']) {
    assert.equal(isPublicHost(h), true, `${h} is reachable`);
  }
  assert.equal(isPublicHost(''), false, 'an unset host is not treated as public');
});

test('a localhost bind is allowed with no auth', () => {
  // Single-user on one machine is the existing, supported mode.
  const c = checkWebConfig({ HOST: '127.0.0.1' }, deps);
  assert.equal(c.publicFacing, false);
  assert.ok(!c.problems.some((p) => /REQUIRE_AUTH/.test(p)), 'localhost should not require auth');
});

test('a public bind WITHOUT auth is refused', () => {
  // The important one. This is the misconfiguration that would expose
  // everything, and it must be a refusal rather than a warning.
  const c = checkWebConfig(publicEnv({ REQUIRE_AUTH: undefined }), deps);
  assert.equal(c.ok, false);
  const p = c.problems.join(' ');
  assert.match(p, /REQUIRE_AUTH/);
  assert.match(p, /credentials/, 'the message should say what is at stake');
});

test('a public bind WITH auth and users is accepted', (t) => {
  const c = checkWebConfig(publicEnv(), deps);
  // dist/ may legitimately not exist in a fresh checkout.
  const other = c.problems.filter((p) => !/no built app/.test(p));
  assert.deepEqual(other, [], `unexpected problems: ${other.join(' | ')}`);
  if (c.problems.length) t.diagnostic('dist/ absent, which is its own (correct) problem');
});

test('a public bind with NO accounts starts, and says the owner is created on this PC', () => {
  // Safe because the first sign-up is accepted over loopback only (auth route).
  const c = checkWebConfig(publicEnv(), { countUsers: () => 0, countAdmins: () => 0 });
  assert.ok(!c.problems.some((p) => /account/i.test(p)), c.problems.join(' | '));
  assert.match(c.warnings.join(' '), /owner account on THIS PC/);
});

test('no admin account is a warning, not a refusal', () => {
  // Annoying, not dangerous: user management is simply unreachable.
  const c = checkWebConfig(publicEnv(), { countUsers: () => 3, countAdmins: () => 0 });
  assert.ok(!c.problems.some((p) => /admin/i.test(p)));
  assert.match(c.warnings.join(' '), /admin/i);
});

test('no setting that nothing reads: sessions are random tokens kept in the app store', () => {
  // A SESSION_SECRET check used to warn that sessions would not survive a
  // restart and refuse a short one — for a variable no code reads. Sessions are
  // crypto-random tokens in the sessions table (auth.js createSession).
  const c = checkWebConfig(publicEnv({ SESSION_SECRET: 'x' }), deps);
  assert.ok(![...c.problems, ...c.warnings].some((m) => /SESSION_SECRET/.test(m)));
});

test('writes enabled on a public host is called out', () => {
  const c = checkWebConfig(publicEnv({ ALLOW_DB_WRITES: '1' }), deps);
  assert.match(c.warnings.join(' '), /ALLOW_DB_WRITES/);
});

test('a localhost bind says how to share it', () => {
  const c = checkWebConfig({ HOST: '127.0.0.1' }, deps);
  assert.match(c.warnings.join(' '), /HOST=0\.0\.0\.0/);
});

test('describeWebConfig marks refusals distinctly from notes', () => {
  const bad = describeWebConfig(checkWebConfig(publicEnv({ REQUIRE_AUTH: undefined }), deps));
  assert.match(bad, /REFUSING:/);
  const okish = describeWebConfig(checkWebConfig({ HOST: '127.0.0.1' }, deps));
  assert.match(okish, /localhost only/);
  assert.doesNotMatch(okish, /REFUSING:/);
});

test('web mode is off unless explicitly enabled', () => {
  const prev = process.env.WEB_MODE;
  try {
    delete process.env.WEB_MODE;
    assert.equal(webModeEnabled(), false);
    process.env.WEB_MODE = '0';
    assert.equal(webModeEnabled(), false, 'only "1" enables it');
    process.env.WEB_MODE = '1';
    assert.equal(webModeEnabled(), true);
  } finally {
    if (prev === undefined) delete process.env.WEB_MODE; else process.env.WEB_MODE = prev;
  }
});

test('distDir honours the override', () => {
  const prev = process.env.WEB_DIST;
  try {
    process.env.WEB_DIST = 'some/other/place';
    assert.match(distDir().replace(/\\/g, '/'), /some\/other\/place$/);
  } finally {
    if (prev === undefined) delete process.env.WEB_DIST; else process.env.WEB_DIST = prev;
  }
});

test('the SPA fallback never swallows /api', async () => {
  // If it did, an unknown API route would return HTML and every client error
  // handler would start reporting "Unexpected token <".
  const express = (await import('express')).default;
  const { mountWebMode } = await import('../server/webMode.js');

  const app = express();
  app.get('/api/known', (_q, r) => r.json({ ok: true }));
  mountWebMode(app, express);
  app.use('/api', (_q, r) => r.status(404).json({ success: false, error: 'no such route' }));

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = server.address().port;
  try {
    const known = await fetch(`http://127.0.0.1:${port}/api/known`);
    assert.equal((await known.json()).ok, true);

    const unknown = await fetch(`http://127.0.0.1:${port}/api/nope`, {
      headers: { accept: 'text/html' },   // the case that would break
    });
    assert.equal(unknown.status, 404);
    const body = await unknown.text();
    assert.doesNotMatch(body, /<!DOCTYPE|<html/i, 'an API 404 must stay JSON');
    assert.match(body, /no such route/);
  } finally {
    server.close();
  }
});

test('a non-HTML request for a missing file does not get the app shell', async () => {
  // A missing .js asset must 404, not silently return index.html — otherwise
  // the browser tries to execute HTML and the error is unrecognisable.
  const express = (await import('express')).default;
  const { mountWebMode } = await import('../server/webMode.js');
  const app = express();
  mountWebMode(app, express);

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/assets/missing-abc123.js`, {
      headers: { accept: 'application/javascript' },
    });
    const body = await res.text();
    assert.equal(res.status, 404, 'a missing asset must 404');
    // Express's own 404 page is HTML and that is fine. What must NOT happen is
    // serving the APP SHELL, because the browser would then try to execute the
    // whole application as a script and the error would be unrecognisable.
    assert.doesNotMatch(body, /<script[^>]+src=/i, 'the app shell was served in place of a script');
    assert.doesNotMatch(body, /Database Workbench/i);
    assert.match(body, /Cannot GET/, "it should be Express's plain 404");
  } finally {
    server.close();
  }
});

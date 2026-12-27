// TLS modes and client certificates.
//
// The security-relevant claim in this module is that `require` and `verify-ca`
// and `verify-full` are three DIFFERENT guarantees, and that the code produces
// the driver options matching each. Collapsing any two of them silently removes
// a protection the user believes they selected, so that is what is pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SSL_MODES, encrypts, requiresTls, authenticatesServer, describeMode,
  modeOf, checkSsl, sslOptions, allowsPlaintextFallback,
} from '../server/sslConfig.js';

const read = (p) => Buffer.from(`--contents of ${p}--`);

/* ── what each mode promises ───────────────────────────────────────────── */

test('the six libpq modes are all present', () => {
  assert.deepEqual(SSL_MODES, ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);
});

test('encryption and authentication are separate properties', () => {
  // The distinction the whole module exists for: `require` encrypts and does
  // NOT authenticate, so it gives no protection against an impostor server.
  assert.equal(encrypts('require'), true);
  assert.equal(authenticatesServer('require'), false);
  assert.equal(authenticatesServer('verify-ca'), true);
  assert.equal(authenticatesServer('verify-full'), true);
  assert.equal(encrypts('disable'), false);
});

test('only the verify modes and require refuse plaintext', () => {
  assert.equal(requiresTls('prefer'), false, 'prefer silently falls back');
  assert.equal(requiresTls('allow'), false);
  assert.equal(requiresTls('require'), true);
  assert.equal(requiresTls('verify-ca'), true);
  assert.equal(requiresTls('verify-full'), true);
});

test('the description says plainly that require does not authenticate', () => {
  // "require" reads like the safe option in a dropdown and is not.
  assert.match(describeMode('require'), /NOT checked|not protect/);
  assert.match(describeMode('verify-ca'), /hostname is not checked/i);
  assert.match(describeMode('verify-full'), /safe choice/i);
});

/* ── reading the mode off an existing connection ───────────────────────── */

test('an explicit mode wins', () => {
  assert.equal(modeOf({ ssl_mode: 'verify-ca' }), 'verify-ca');
  assert.equal(modeOf({ sslMode: 'REQUIRE' }), 'require', 'case-insensitive');
  assert.equal(modeOf({ ssl_mode: '  prefer ' }), 'prefer');
});

test('a connection saved before modes existed keeps its behaviour', () => {
  // Defaulting these to disable would silently turn encryption OFF on every
  // saved connection at upgrade time.
  assert.equal(modeOf({ ssl: 1, ssl_reject_unauthorized: 1 }), 'verify-full');
  assert.equal(modeOf({ ssl: 1, ssl_reject_unauthorized: 0 }), 'prefer');
  assert.equal(modeOf({ ssl: 0 }), 'disable');
  assert.equal(modeOf({}), 'disable');
  assert.equal(modeOf(null), 'disable');
});

test('the old "verify certificate" checkbox meant verify-full, not verify-ca', () => {
  // rejectUnauthorized in Node checks the hostname as well as the chain, so
  // that is what the old checkbox was actually doing.
  assert.equal(modeOf({ ssl: true, sslRejectUnauthorized: true }), 'verify-full');
});

test('an unrecognised mode string falls through to the boolean columns', () => {
  assert.equal(modeOf({ ssl_mode: 'super-secure', ssl: 1 }), 'prefer');
});

/* ── validation ────────────────────────────────────────────────────────── */

test('a verify mode without a CA is refused, and says what to do instead', () => {
  const r = checkSsl({ ssl_mode: 'verify-full' });
  assert.equal(r.ok, false);
  assert.match(r.error, /CA certificate file is required/);
  assert.match(r.error, /does not verify the server/);
  assert.equal(checkSsl({ ssl_mode: 'verify-ca', ssl_ca: '/ca.pem' }).ok, true);
});

test('half a client-certificate setup is refused', () => {
  // The driver's own error for this names neither file.
  assert.match(checkSsl({ ssl_mode: 'require', ssl_cert: '/c.pem' }).error, /needs its private key/);
  assert.match(checkSsl({ ssl_mode: 'require', ssl_key: '/k.pem' }).error, /needs its certificate/);
  assert.equal(checkSsl({ ssl_mode: 'require', ssl_cert: '/c.pem', ssl_key: '/k.pem' }).ok, true);
});

test('a missing file is reported by name rather than as ENOENT from the driver', () => {
  const exists = (p) => p === '/there.pem';
  const r = checkSsl({ ssl_mode: 'verify-ca', ssl_ca: '/gone.pem' }, { exists });
  assert.equal(r.ok, false);
  assert.match(r.error, /CA certificate file was not found: \/gone\.pem/);
  assert.equal(checkSsl({ ssl_mode: 'verify-ca', ssl_ca: '/there.pem' }, { exists }).ok, true);
});

test('the weak-but-valid modes come with a warning, not a refusal', () => {
  const req = checkSsl({ ssl_mode: 'require' });
  assert.equal(req.ok, true);
  assert.match(req.warning, /does not check who is on the other end/);
  assert.match(checkSsl({ ssl_mode: 'prefer' }).warning, /falls back to plaintext/);
  assert.equal(checkSsl({ ssl_mode: 'verify-full', ssl_ca: '/ca.pem' }).warning, '');
});

/* ── the driver options ────────────────────────────────────────────────── */

test('disable and allow produce no TLS at all', () => {
  assert.equal(sslOptions('postgres', { ssl_mode: 'disable' }, read), false);
  assert.equal(sslOptions('postgres', { ssl_mode: 'allow' }, read), false);
});

test('require encrypts without checking the certificate', () => {
  const o = sslOptions('postgres', { ssl_mode: 'require' }, read);
  assert.equal(o.rejectUnauthorized, false);
  assert.equal(o.checkServerIdentity, undefined);
});

test('verify-full checks the chain AND the hostname', () => {
  const o = sslOptions('postgres', { ssl_mode: 'verify-full', ssl_ca: '/ca.pem' }, read);
  assert.equal(o.rejectUnauthorized, true);
  // No override: Node's default identity check is the hostname check.
  assert.equal(o.checkServerIdentity, undefined);
  assert.equal(o.ca.toString(), '--contents of /ca.pem--');
});

test('verify-ca checks the chain but explicitly NOT the hostname', () => {
  // This is the case a naive implementation gets wrong: rejectUnauthorized in
  // Node performs the hostname check too, so verify-ca has to disable it while
  // keeping the chain check on.
  const o = sslOptions('postgres', { ssl_mode: 'verify-ca', ssl_ca: '/ca.pem' }, read);
  assert.equal(o.rejectUnauthorized, true, 'the chain is still verified');
  assert.equal(typeof o.checkServerIdentity, 'function', 'the hostname check is replaced');
  assert.equal(o.checkServerIdentity('wrong.host', {}), undefined, 'and it always passes');
});

test('a client certificate and key are loaded together', () => {
  const o = sslOptions('postgres', {
    ssl_mode: 'require', ssl_cert: '/c.pem', ssl_key: '/k.pem', ssl_key_password: 'pw',
  }, read);
  assert.equal(o.cert.toString(), '--contents of /c.pem--');
  assert.equal(o.key.toString(), '--contents of /k.pem--');
  assert.equal(o.passphrase, 'pw');
});

test('a passphrase without a key is not passed on its own', () => {
  const o = sslOptions('postgres', { ssl_mode: 'require', ssl_key_password: 'pw' }, read);
  assert.equal(o.passphrase, undefined);
});

test('servername overrides the name checked, for an IP or a tunnel', () => {
  // Through an SSH tunnel the host dialled is 127.0.0.1 but the certificate was
  // issued for the real name; without this, verify-full can never succeed.
  const o = sslOptions('postgres', {
    ssl_mode: 'verify-full', ssl_ca: '/ca.pem', ssl_server_name: 'db.internal',
  }, read);
  assert.equal(o.servername, 'db.internal');
  // It is meaningless for verify-ca, which does not check the name at all.
  assert.equal(sslOptions('postgres', { ssl_mode: 'verify-ca', ssl_ca: '/ca.pem', ssl_server_name: 'x' }, read).servername, undefined);
});

test('the override supplies its own identity check, because servername gets clobbered', () => {
  // node-postgres overwrites `servername` with the host it dialled whenever
  // that host is not an IP literal, so setting it alone silently does nothing.
  // Found by the live test failing with "Host: localhost" while servername
  // said "not-the-right-host.example".
  const o = sslOptions('postgres', {
    ssl_mode: 'verify-full', ssl_ca: '/ca.pem', ssl_server_name: 'db.internal',
  }, read);
  assert.equal(typeof o.checkServerIdentity, 'function');
  // It validates against the EXPECTED name, ignoring the host actually dialled.
  const cert = { subject: { CN: 'db.internal' }, subjectaltname: 'DNS:db.internal' };
  assert.equal(o.checkServerIdentity('127.0.0.1', cert), undefined, 'the right name passes');
  const wrong = { subject: { CN: 'other' }, subjectaltname: 'DNS:other' };
  assert.ok(o.checkServerIdentity('127.0.0.1', wrong) instanceof Error, 'a different name still fails');
});

test('without an override, verify-full uses the default hostname check', () => {
  const o = sslOptions('postgres', { ssl_mode: 'verify-full', ssl_ca: '/ca.pem' }, read);
  assert.equal(o.checkServerIdentity, undefined);
});

test('SQL Server gets tedious-shaped options with the trust flag inverted', () => {
  // tedious spells it trustServerCertificate, which is the OPPOSITE sense of
  // rejectUnauthorized — a straight copy would invert the security setting.
  const weak = sslOptions('mssql', { ssl_mode: 'require' }, read);
  assert.equal(weak.encrypt, true);
  assert.equal(weak.trustServerCertificate, true, 'require does not verify');

  const strong = sslOptions('mssql', { ssl_mode: 'verify-full', ssl_ca: '/ca.pem' }, read);
  assert.equal(strong.trustServerCertificate, false, 'verify-full does verify');
  assert.equal(strong.cryptoCredentialsDetails.ca.toString(), '--contents of /ca.pem--');
});

test('no file is read when none is configured', () => {
  // A read of undefined would throw inside the driver setup.
  let calls = 0;
  const counting = (p) => { calls++; return Buffer.from(p); };
  sslOptions('postgres', { ssl_mode: 'require' }, counting);
  assert.equal(calls, 0);
});

/* ── fallback ──────────────────────────────────────────────────────────── */

test('plaintext fallback is allowed only where the mode permits it', () => {
  // Getting this backwards turns a mandatory-TLS connection into an optional
  // one, which is exactly the failure the mode was chosen to prevent.
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'prefer' }), true);
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'allow' }), true);
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'disable' }), true);
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'require' }), false);
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'verify-ca' }), false);
  assert.equal(allowsPlaintextFallback({ ssl_mode: 'verify-full' }), false);
  // An old connection with the verify checkbox on must not fall back either.
  assert.equal(allowsPlaintextFallback({ ssl: 1, ssl_reject_unauthorized: 1 }), false);
});

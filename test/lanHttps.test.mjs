// npm run lan -- --https: the certificate the app makes for itself. A real TLS
// handshake with full verification is the judge of the bytes, not our own parser.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { ensureCert, selfSigned } from '../scripts/selfCert.mjs';
import { httpsEnv, lanAddresses, lastingAddresses } from '../scripts/lan.mjs';

const dir = mkdtempSync(join(tmpdir(), 'plc-tls-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const get = (options) => new Promise((resolve, reject) => {
  https.get({ agent: false, ...options }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; }).on('end', () => resolve(body));
  }).on('error', reject);
});

test('a client that trusts the certificate connects; one that does not is warned', async () => {
  const lan = lanAddresses()[0];
  const { cert, key } = selfSigned(lan ? [lan] : []);
  const server = https.createServer({ cert, key }, (req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  const { port } = server.address();
  try {
    assert.equal(await get({ host: '127.0.0.1', port, ca: cert }), 'ok');
    assert.equal(await get({ host: 'localhost', port, ca: cert, family: 4 }), 'ok');
    if (lan) assert.equal(await get({ host: lan, port, ca: cert }), 'ok');
    await assert.rejects(get({ host: '127.0.0.1', port }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  } finally { server.close(); }
  const x = new X509Certificate(cert);
  assert.equal(x.ca, false, 'trusting it must not let it vouch for other sites');
  assert.ok((Date.parse(x.validTo) - Date.parse(x.validFrom)) / 86_400_000 <= 825, 'Apple refuses longer ones');
});

test('it is kept, and made again only when it no longer serves', () => {
  const first = ensureCert(join(dir, 'a'), ['192.0.2.5']);
  assert.equal(first.made, true);
  assert.equal(ensureCert(join(dir, 'a'), ['192.0.2.5']).fingerprint, first.fingerprint);
  const moved = ensureCert(join(dir, 'a'), ['192.0.2.9']);
  assert.equal(moved.made, true, 'an address it does not name');
  const later = Date.parse(new X509Certificate(readFileSync(moved.certPath)).validTo) - 86_400_000;
  assert.equal(ensureCert(join(dir, 'a'), ['192.0.2.9'], ['192.0.2.9'], later).made, true, 'about to run out');
  writeFileSync(moved.keyPath, selfSigned([]).key);
  assert.equal(ensureCert(join(dir, 'a'), ['192.0.2.9']).made, true, 'a key that is not its own');
});

test('a restarted virtual adapter does not replace it; a named certificate wins', () => {
  const nic = (address) => [{ family: 'IPv4', address, internal: false }];
  const ifaces = (wsl) => ({ Ethernet: nic('192.0.2.5'), 'vEthernet (WSL (Hyper-V firewall))': nic(wsl) });
  assert.deepEqual(lastingAddresses(ifaces('198.51.100.1')), ['192.0.2.5']);
  const one = httpsEnv({}, join(dir, 'b'), ifaces('198.51.100.1'));
  const two = httpsEnv({}, join(dir, 'b'), ifaces('198.51.100.77'));
  assert.ok(one.notes.some((n) => /made just now/.test(n)));
  assert.ok(!two.notes.some((n) => /made just now/.test(n)));
  assert.ok(one.notes.some((n) => /warning/.test(n)));
  assert.deepEqual(readFileSync(one.env.TLS_CERT), readFileSync(two.env.TLS_CERT));
  assert.deepEqual(httpsEnv({ TLS_CERT: 'c.pem', TLS_KEY: 'k.pem' }, join(dir, 'c'), ifaces('198.51.100.1')).env, {});
});

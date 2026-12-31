// The certificate network mode makes for itself (npm run lan -- --https). Node can
// make a key and sign with it but has no call that writes a certificate, so the few
// DER pieces of one are written here (RFC 5280). No key work is done by hand.
import { createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const size = [];
  for (let n = body.length; n; n >>= 8) size.unshift(n & 0xff);
  const head = body.length < 128 ? [tag, body.length] : [tag, 0x80 | size.length, ...size];
  return Buffer.concat([Buffer.from(head), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const hex = (s) => Buffer.from(s, 'hex');
const oid = (s) => tlv(0x06, hex(s));
const utc = (ms) => tlv(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const extension = (id, value, critical) => seq(oid(id), ...(critical ? [hex('0101ff')] : []), tlv(0x04, value));
const ecdsaSha256 = seq(oid('2a8648ce3d040302'));

export function selfSigned(ips, now = Date.now()) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40; // positive and never a padding zero
  const name = seq(tlv(0x31, seq(oid('550403'), tlv(0x0c, Buffer.from('Database Workbench')))));
  const altNames = seq(
    tlv(0x82, Buffer.from('localhost')),
    ...[...new Set(['127.0.0.1', ...ips])].map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
  );
  // Apple's browsers refuse a server certificate that lasts longer than 825 days.
  const tbs = seq(
    tlv(0xa0, hex('020102')), tlv(0x02, serial), ecdsaSha256, name,
    seq(utc(now - DAY), utc(now + 820 * DAY)), name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(
      extension('551d13', seq(), true), // not an authority
      extension('551d0f', hex('03020780'), true), // digital signature
      extension('551d25', seq(oid('2b06010505070301'))), // server authentication
      extension('551d11', altNames),
    )),
  );
  const der = seq(tbs, ecdsaSha256, tlv(0x03, hex('00'), sign('sha256', tbs, privateKey)));
  return { cert: new X509Certificate(der).toString(), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

/**
 * The certificate and key kept in `dir`, made when there is none that will do: missing,
 * unreadable, not a pair, within 30 days of its end, or without one of `needed`.
 * `ips` is every address a new one should name.
 */
export function ensureCert(dir, ips, needed = ips, now = Date.now()) {
  const certPath = join(dir, 'cert.pem');
  const keyPath = join(dir, 'key.pem');
  const result = (cert, made) => ({ certPath, keyPath, made, fingerprint: cert.fingerprint256 });
  try {
    const cert = new X509Certificate(readFileSync(certPath));
    if (cert.checkPrivateKey(createPrivateKey(readFileSync(keyPath)))
      && Date.parse(cert.validTo) > now + 30 * DAY && needed.every((ip) => cert.checkIP(ip))) return result(cert, false);
  } catch { /* none yet, or a damaged one: make another */ }
  const pair = selfSigned(ips, now);
  mkdirSync(dir, { recursive: true });
  writeFileSync(keyPath, pair.key, { mode: 0o600 });
  writeFileSync(certPath, pair.cert);
  return result(new X509Certificate(pair.cert), true);
}

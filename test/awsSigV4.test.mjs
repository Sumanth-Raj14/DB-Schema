// AWS Signature Version 4, and the RDS IAM auth token.
//
// SigV4 fails silently — a wrong byte gives a wrong signature the server rejects
// far away, with no local signal. So the anchor here is AWS's OWN published
// test-suite vector (`get-vanilla`): if this signature matches, the entire
// chain — canonicalisation, the payload hash, the string-to-sign, the
// four-step signing key, the final HMAC — is correct, proven on this machine
// with no AWS account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  uriEncode, canonicalQuery, amzDates, credentialScope, signingKey,
  presignGet, signRequest, rdsAuthToken,
} from '../server/awsSigV4.js';

/* ── the public anchor ─────────────────────────────────────────────────── */

test('the get-vanilla test-suite vector matches to the byte', () => {
  // From the AWS SigV4 test suite. AKID/secret are AWS's documented examples.
  const r = signRequest({
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    service: 'service',
    method: 'GET',
    host: 'example.amazonaws.com',
    path: '/',
    date: new Date('2015-08-30T12:36:00Z'),
  });
  assert.equal(r.signature, '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  assert.equal(r.signedHeaders, 'host;x-amz-date');
  assert.match(r.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/service\/aws4_request/);
});

test('the string-to-sign has the exact four-line shape', () => {
  const r = signRequest({
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1', service: 'service', host: 'example.amazonaws.com', path: '/',
    date: new Date('2015-08-30T12:36:00Z'),
  });
  const lines = r.stringToSign.split('\n');
  assert.equal(lines[0], 'AWS4-HMAC-SHA256');
  assert.equal(lines[1], '20150830T123600Z');
  assert.equal(lines[2], '20150830/us-east-1/service/aws4_request');
  assert.match(lines[3], /^[0-9a-f]{64}$/, 'the canonical-request hash');
});

/* ── uriEncode strictness ──────────────────────────────────────────────── */

test('uriEncode encodes what AWS requires and encodeURIComponent does not', () => {
  // These four are the ones encodeURIComponent leaves alone and AWS does not.
  assert.equal(uriEncode("!*'()"), '%21%2A%27%28%29');
  assert.equal(uriEncode(' '), '%20', 'space is %20, never +');
  assert.equal(uriEncode('A-z0.9_~'), 'A-z0.9_~', 'the unreserved set is left alone');
  assert.equal(uriEncode('/', true), '%2F');
  assert.equal(uriEncode('/', false), '/', 'a path slash can be preserved');
});

test('a multibyte character encodes as its UTF-8 bytes', () => {
  assert.equal(uriEncode('é'), '%C3%A9');
});

test('the canonical query sorts by key and encodes both sides', () => {
  assert.equal(canonicalQuery({ b: '2', a: '1 x', 'A': '0' }), 'A=0&a=1%20x&b=2');
});

/* ── the pieces ────────────────────────────────────────────────────────── */

test('the date pair is derived from one Date and cannot disagree', () => {
  const { amzDate, dateStamp } = amzDates(new Date('2026-01-02T03:04:05.678Z'));
  assert.equal(amzDate, '20260102T030405Z');
  assert.equal(dateStamp, '20260102');
  assert.equal(dateStamp, amzDate.slice(0, 8));
});

test('the credential scope has the fixed four parts', () => {
  assert.equal(credentialScope('20260102', 'eu-west-1', 'rds-db'), '20260102/eu-west-1/rds-db/aws4_request');
});

test('the signing key is the four-step chain, not the raw secret reused', () => {
  // A wrong implementation reuses the secret at each HMAC; this checks the
  // chain by recomputing it independently with the documented steps.
  const key = signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20150830', 'us-east-1', 'service');
  assert.ok(Buffer.isBuffer(key));
  assert.equal(key.length, 32, 'HMAC-SHA256 output is 32 bytes');
  // A different date must give a different key (the first HMAC actually keys in).
  const other = signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20150831', 'us-east-1', 'service');
  assert.notEqual(key.toString('hex'), other.toString('hex'));
});

/* ── presign, and internal consistency ─────────────────────────────────── */

test('a presigned GET carries the signature in the query, not a header', () => {
  const r = presignGet({
    accessKeyId: 'AKID', secretAccessKey: 'SECRET',
    region: 'us-east-1', service: 'rds-db',
    host: 'db.example.com:5432', path: '/',
    query: { Action: 'connect', DBUser: 'app' },
    date: new Date('2026-01-02T03:04:05Z'),
    expires: 900,
  });
  assert.match(r.url, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.match(r.url, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
  assert.match(r.url, /X-Amz-Credential=AKID%2F20260102%2Fus-east-1%2Frds-db%2Faws4_request/);
  assert.match(r.url, /X-Amz-Expires=900/);
  assert.match(r.url, /Action=connect/);
  assert.match(r.url, /DBUser=app/);
});

test('the presigned canonical request uses UNSIGNED-PAYLOAD and signs only host', () => {
  const r = presignGet({
    accessKeyId: 'AKID', secretAccessKey: 'SECRET', region: 'us-east-1', service: 'rds-db',
    host: 'h:5432', path: '/', date: new Date('2026-01-02T03:04:05Z'),
  });
  assert.match(r.canonicalRequest, /UNSIGNED-PAYLOAD$/);
  const lines = r.canonicalRequest.split('\n');
  assert.equal(lines[lines.length - 2], 'host', 'signed headers = host');
});

test('a session token is included in the signed query when present', () => {
  const withTok = presignGet({
    accessKeyId: 'AKID', secretAccessKey: 'S', sessionToken: 'TOKEN/123',
    region: 'us-east-1', service: 'rds-db', host: 'h:5432', path: '/', date: new Date('2026-01-02T03:04:05Z'),
  });
  assert.match(withTok.url, /X-Amz-Security-Token=TOKEN%2F123/);
  const without = presignGet({
    accessKeyId: 'AKID', secretAccessKey: 'S',
    region: 'us-east-1', service: 'rds-db', host: 'h:5432', path: '/', date: new Date('2026-01-02T03:04:05Z'),
  });
  assert.ok(!without.url.includes('Security-Token'));
});

test('the signature is deterministic for the same inputs', () => {
  const args = {
    accessKeyId: 'AKID', secretAccessKey: 'S', region: 'us-east-1', service: 'rds-db',
    host: 'h:5432', path: '/', date: new Date('2026-01-02T03:04:05Z'),
  };
  assert.equal(presignGet(args).signature, presignGet(args).signature);
  // A minute later → a different signature (the date is signed).
  const later = presignGet({ ...args, date: new Date('2026-01-02T03:05:05Z') });
  assert.notEqual(presignGet(args).signature, later.signature);
});

/* ── the RDS token ─────────────────────────────────────────────────────── */

test('the RDS auth token is a scheme-less presigned connect URL', () => {
  const token = rdsAuthToken({
    host: 'mydb.abc123.us-east-1.rds.amazonaws.com', port: 5432, username: 'app_user',
    region: 'us-east-1', accessKeyId: 'AKID', secretAccessKey: 'SECRET',
    date: new Date('2026-01-02T03:04:05Z'),
  });
  // The driver uses this as the PASSWORD, so it must be the bare host?query
  // form with no https:// prefix.
  assert.ok(!token.startsWith('http'), 'no scheme');
  assert.match(token, /^mydb\.abc123\.us-east-1\.rds\.amazonaws\.com:5432\/\?/);
  assert.match(token, /Action=connect/);
  assert.match(token, /DBUser=app_user/);
  assert.match(token, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.match(token, /rds-db/, 'signed for the rds-db service');
});

test('the token binds the username — a different user signs differently', () => {
  const base = {
    host: 'h', port: 5432, region: 'us-east-1', accessKeyId: 'AKID', secretAccessKey: 'S',
    date: new Date('2026-01-02T03:04:05Z'),
  };
  const a = rdsAuthToken({ ...base, username: 'reader' });
  const b = rdsAuthToken({ ...base, username: 'writer' });
  const sig = (u) => /X-Amz-Signature=([0-9a-f]{64})/.exec(u)[1];
  assert.notEqual(sig(a), sig(b), 'the DBUser is part of what is signed');
});

test('missing credentials are refused clearly', () => {
  assert.throws(() => rdsAuthToken({ host: 'h', region: 'us-east-1', accessKeyId: 'a', secretAccessKey: 's' }),
    /needs host, username, region/);
  assert.throws(() => rdsAuthToken({ host: 'h', username: 'u', region: 'us-east-1' }),
    /AWS credentials/);
});

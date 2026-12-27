/**
 * awsSigV4.js — AWS Signature Version 4, and the RDS IAM auth token built on it.
 *
 * Connecting to RDS/Aurora with IAM instead of a password means presenting a
 * token that is a SigV4-presigned request for `rds-db:connect`. Password and
 * SSH were the only auth this had; every shop that has turned off database
 * passwords in favour of IAM was locked out.
 *
 * SigV4 is exact and unforgiving — one wrong byte in the canonical request and
 * the signature is silently wrong, rejected only at connect time by a server
 * far away. That is exactly why it belongs in a tested module rather than
 * inline: the algorithm has PUBLISHED test vectors (the AWS SigV4 test suite),
 * so the signing can be proven correct here, on this machine, with no AWS
 * account — which is more than can be said for Kerberos or Entra.
 *
 * Pure: credentials + request in, signature out. `sha256`/`hmac` are Node's
 * crypto, injected at the top so the algorithm reads as the spec does.
 */
import { createHash, createHmac } from 'node:crypto';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data, 'utf8').digest();
const hmacHex = (key, data) => createHmac('sha256', key).update(data, 'utf8').digest('hex');

/**
 * Percent-encode for a URI path or query, per RFC 3986 / the SigV4 rules.
 *
 * The unreserved set is A-Z a-z 0-9 - _ . ~ and NOTHING else — AWS is stricter
 * than encodeURIComponent, which leaves ! * ' ( ) alone. Getting this wrong is
 * the single most common SigV4 bug.
 */
export function uriEncode(str, encodeSlash = true) {
  let out = '';
  for (const ch of String(str)) {
    if (/[A-Za-z0-9\-_.~]/.test(ch)) { out += ch; continue; }
    if (ch === '/' && !encodeSlash) { out += ch; continue; }
    const bytes = Buffer.from(ch, 'utf8');
    for (const b of bytes) out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/** The canonical query string: params sorted by key, each key and value encoded. */
export function canonicalQuery(params) {
  return Object.keys(params)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(String(params[k]))}`)
    .join('&');
}

/**
 * The AWS date pair. `date` is a Date; both are derived from it so they cannot
 * disagree — a mismatched amzDate and dateStamp is another silent-failure trap.
 */
export function amzDates(date) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');   // 20260102T030405Z
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/** The scope a signature is valid within: date/region/service/aws4_request. */
export function credentialScope(dateStamp, region, service) {
  return `${dateStamp}/${region}/${service}/aws4_request`;
}

/**
 * Derive the signing key: HMAC chained through date, region, service, then the
 * literal "aws4_request". Each step keys the next — this is the part people
 * reimplement wrong by re-using the secret at every step.
 */
export function signingKey(secretKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/**
 * Sign a presigned GET request and return the query string with the signature.
 *
 * @param {object} p
 *   accessKeyId, secretAccessKey, sessionToken?  the credentials
 *   region, service                              e.g. 'us-east-1', 'rds-db'
 *   method                                       'GET'
 *   host, path                                   the endpoint
 *   query                                        extra query params (object)
 *   date                                         a Date (injected for tests)
 *   expires                                      seconds the token is valid
 * @returns {{ url, signature, canonicalRequest, stringToSign }}  the extra
 *   fields are returned so a test can check each stage against a vector.
 */
export function presignGet(p) {
  const { amzDate, dateStamp } = amzDates(p.date);
  const scope = credentialScope(dateStamp, p.region, p.service);
  const algorithm = 'AWS4-HMAC-SHA256';

  const query = {
    'X-Amz-Algorithm': algorithm,
    'X-Amz-Credential': `${p.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(p.expires ?? 900),
    'X-Amz-SignedHeaders': 'host',
    ...(p.query || {}),
  };
  // A temporary (STS) credential carries a session token, which is part of the
  // signed query, not a header.
  if (p.sessionToken) query['X-Amz-Security-Token'] = p.sessionToken;

  const canonicalRequest = [
    p.method || 'GET',
    uriEncode(p.path || '/', false),
    canonicalQuery(query),
    `host:${p.host}\n`,          // canonical headers, trailing newline
    'host',                       // signed headers
    'UNSIGNED-PAYLOAD',           // a presigned GET has no body to hash
  ].join('\n');

  const stringToSign = [
    algorithm,
    amzDate,
    scope,
    sha256(canonicalRequest),
  ].join('\n');

  const signature = hmacHex(signingKey(p.secretAccessKey, dateStamp, p.region, p.service), stringToSign);
  const signed = `${canonicalQuery(query)}&X-Amz-Signature=${signature}`;

  return {
    url: `${p.host}${p.path || '/'}?${signed}`,
    signature,
    canonicalRequest,
    stringToSign,
    amzDate,
  };
}

/**
 * Sign a request with the HEADER form of SigV4 (the Authorization header),
 * as opposed to the presigned-query form above.
 *
 * This exists so the core can be checked against AWS's published SigV4 test
 * suite, whose vectors are all header-signed. The presign path reuses the same
 * primitives (canonicalisation, the string-to-sign shape, the signing-key
 * chain), so a vector match here is a proof of the shared core.
 *
 * @returns {{ authorization, signature, canonicalRequest, stringToSign, signedHeaders }}
 */
export function signRequest(p) {
  const { amzDate, dateStamp } = amzDates(p.date);
  const scope = credentialScope(dateStamp, p.region, p.service);
  const algorithm = 'AWS4-HMAC-SHA256';

  // Headers lower-cased, sorted, trimmed; x-amz-date always included.
  const headers = { host: p.host, 'x-amz-date': amzDate, ...(p.headers || {}) };
  // Values keyed by the original (possibly mixed-case) header name.
  const valueOf = (lower) => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
    return String(headers[key]).trim();
  };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = names.map((n) => `${n}:${valueOf(n)}\n`).join('');
  const signedHeaders = names.join(';');
  const payloadHash = p.payloadHash || sha256(p.body || '');

  const canonicalRequest = [
    p.method || 'GET',
    uriEncode(p.path || '/', false),
    canonicalQuery(p.query || {}),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [algorithm, amzDate, scope, sha256(canonicalRequest)].join('\n');
  const signature = hmacHex(signingKey(p.secretAccessKey, dateStamp, p.region, p.service), stringToSign);
  const authorization = `${algorithm} Credential=${p.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { authorization, signature, canonicalRequest, stringToSign, signedHeaders };
}

/**
 * The RDS IAM auth token: a presigned `rds-db:connect` request, used as the
 * password. The username and the DB port are part of what gets signed.
 *
 * The returned token is the URL WITHOUT its scheme — that is the exact form the
 * Postgres/MySQL driver expects as the password.
 */
export function rdsAuthToken({
  host, port = 5432, username, region,
  accessKeyId, secretAccessKey, sessionToken, date = new Date(),
}) {
  if (!host || !username || !region || !accessKeyId || !secretAccessKey) {
    throw new Error('An RDS IAM token needs host, username, region and AWS credentials.');
  }
  const { url } = presignGet({
    accessKeyId,
    secretAccessKey,
    sessionToken,
    region,
    service: 'rds-db',
    method: 'GET',
    host: `${host}:${port}`,
    path: '/',
    query: { Action: 'connect', DBUser: username },
    date,
    expires: 900,
  });
  return url;
}

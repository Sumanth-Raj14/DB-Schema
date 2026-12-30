// A stand-in sign-on provider: discovery, authorize, token (with PKCE) and signing keys.
// `provider.next` sets who signs in next, and can spoil the token on purpose.
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export async function startOidcServer({ clientId = 'workbench', clientSecret = 'stand-in-secret' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const codes = new Map();
  const provider = { clientId, clientSecret, next: { sub: 'u1' } };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, provider.issuer);
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: provider.issuer, authorization_endpoint: `${provider.issuer}/authorize`, token_endpoint: `${provider.issuer}/token`,
        jwks_uri: `${provider.issuer}/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
      });
    }
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
    if (url.pathname === '/authorize') {
      const q = Object.fromEntries(url.searchParams);
      const code = randomBytes(16).toString('base64url');
      codes.set(code, { ...q, who: provider.next });
      const back = new URL(q.redirect_uri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.state);
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const form = new URLSearchParams(text);
      const asked = codes.get(form.get('code'));
      codes.delete(form.get('code'));
      const challenge = createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
      if (!asked || form.get('client_secret') !== clientSecret || challenge !== asked.code_challenge) return json(400, { error: 'invalid_grant' });
      const { badKey, ...who } = asked.who;
      const now = Math.floor(Date.now() / 1000);
      const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: provider.issuer, aud: clientId, iat: now, exp: now + 300, nonce: asked.nonce, ...who })}`;
      const signature = sign('RSA-SHA256', Buffer.from(body), badKey ? other : privateKey).toString('base64url');
      return json(200, { access_token: 'a', token_type: 'Bearer', expires_in: 300, id_token: `${body}.${signature}` });
    }
    json(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  provider.issuer = `http://127.0.0.1:${server.address().port}`;
  provider.stop = () => new Promise((r) => server.close(r));
  return provider;
}

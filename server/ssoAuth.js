/**
 * ssoAuth.js — LDAP / Active Directory and OIDC sign-in.
 *
 * Local accounts already exist. What was missing is the thing every company
 * over about twenty people needs: don't make me create another password, and
 * let the directory decide who is an admin.
 *
 * Two providers, both optional and both lazily loaded so an install without
 * their packages still starts:
 *
 *   LDAP / AD   bind as the user to check the password, then read their groups
 *   OIDC        authorization-code flow against any compliant provider
 *
 * The security-critical part here is not the protocol plumbing — it is
 * `escapeDn` and `escapeFilter`. A username goes straight into an LDAP search
 * filter, and LDAP filter injection is as real as SQL injection and far less
 * widely understood. Those two functions are the reason this file has tests.
 */

const OPTIONAL = { ldap: 'ldapjs', oidc: 'openid-client' };

async function load(kind) {
  const pkg = OPTIONAL[kind];
  try {
    return await import(pkg);
  } catch {
    const err = new Error(`${kind.toUpperCase()} sign-in needs the "${pkg}" package. Run: npm install ${pkg}`);
    err.code = 'PROVIDER_MISSING';
    throw err;
  }
}

/* ── escaping ──────────────────────────────────────────────────────────────
   RFC 4514 for distinguished names, RFC 4515 for search filters. These are
   different rules and using the wrong one is the classic mistake. */

/** Escape a value for use inside an LDAP SEARCH FILTER (RFC 4515). */
export function escapeFilter(value) {
  const s = String(value ?? '');
  let out = '';
  for (const ch of s) {
    switch (ch) {
      case '\\': out += '\\5c'; break;
      case '*': out += '\\2a'; break;
      case '(': out += '\\28'; break;
      case ')': out += '\\29'; break;
      case '\0': out += '\\00'; break;
      case '/': out += '\\2f'; break;
      default:
        // Anything non-printable is hex-escaped rather than passed through.
        out += ch.charCodeAt(0) < 32 ? `\\${ch.charCodeAt(0).toString(16).padStart(2, '0')}` : ch;
    }
  }
  return out;
}

/** Escape a value for use inside a DISTINGUISHED NAME (RFC 4514). */
export function escapeDn(value) {
  const s = String(value ?? '');
  let out = s
    .replace(/\\/g, '\\\\')
    .replace(/,/g, '\\,')
    .replace(/\+/g, '\\+')
    .replace(/"/g, '\\"')
    .replace(/</g, '\\<')
    .replace(/>/g, '\\>')
    .replace(/;/g, '\\;')
    .replace(/=/g, '\\=');
  // A leading or trailing space, and a leading #, must be escaped in a DN.
  if (out.startsWith(' ')) out = `\\${out}`;
  if (out.startsWith('#')) out = `\\${out}`;
  if (out.endsWith(' ') && !out.endsWith('\\ ')) out = `${out.slice(0, -1)}\\ `;
  return out;
}

/**
 * Build the search filter for a username.
 * The template uses `{username}`, which is substituted with the ESCAPED value —
 * a caller cannot opt out of escaping by writing their own filter, because the
 * substitution happens here.
 */
export function buildUserFilter(template, username) {
  const t = String(template || '(uid={username})');
  if (!t.includes('{username}')) {
    throw new Error('The LDAP user filter must contain {username}.');
  }
  return t.replace(/\{username\}/g, escapeFilter(username));
}

/* ── configuration ─────────────────────────────────────────────────────── */

export function ldapConfig(env = process.env) {
  return {
    enabled: env.LDAP_URL ? true : false,
    url: env.LDAP_URL || '',
    baseDn: env.LDAP_BASE_DN || '',
    bindDn: env.LDAP_BIND_DN || '',
    bindPassword: env.LDAP_BIND_PASSWORD || '',
    userFilter: env.LDAP_USER_FILTER || '(uid={username})',
    groupAttribute: env.LDAP_GROUP_ATTR || 'memberOf',
    adminGroup: env.LDAP_ADMIN_GROUP || '',
    writerGroup: env.LDAP_WRITER_GROUP || '',
    tlsRejectUnauthorized: env.LDAP_TLS_INSECURE !== '1',
  };
}

// An address on this machine, by its host name: "localhost.example.com" is somewhere else.
const onThisMachine = (url) => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname); } catch { return false; } };

export function validateLdapConfig(cfg) {
  const problems = [];
  if (!cfg.url) problems.push('LDAP_URL is required.');
  else if (!/^ldaps?:\/\//i.test(cfg.url)) problems.push(`LDAP_URL must start with ldap:// or ldaps:// — got "${cfg.url}".`);
  else if (/^ldap:\/\//i.test(cfg.url) && !onThisMachine(cfg.url)) {
    // Plain ldap:// sends the password in clear text over the network.
    problems.push('LDAP_URL uses ldap:// to a remote host, which sends passwords in clear text. Use ldaps://.');
  }
  if (!cfg.baseDn) problems.push('LDAP_BASE_DN is required.');
  try { buildUserFilter(cfg.userFilter, 'probe'); } catch (e) { problems.push(e.message); }
  if (cfg.tlsRejectUnauthorized === false) {
    problems.push('LDAP_TLS_INSECURE=1 disables certificate checking, which defeats ldaps://.');
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Map directory groups to an application role.
 *
 * Least privilege: an unmatched user gets `viewer`, never `admin`. Group DNs
 * are compared case-insensitively because directories are inconsistent about
 * case and a case mismatch silently downgrading an admin is a bad afternoon.
 */
export function roleFromGroups(groups, cfg) {
  const list = (Array.isArray(groups) ? groups : [groups])
    .filter(Boolean)
    .map((g) => String(g).toLowerCase());

  const has = (dn) => !!dn && list.some((g) => g === String(dn).toLowerCase()
    // Also match a bare CN against a full DN, since admins configure both ways.
    || g.startsWith(`cn=${String(dn).toLowerCase()},`));

  if (has(cfg.adminGroup)) return 'admin';
  if (has(cfg.writerGroup)) return 'editor';
  return 'viewer';
}

/**
 * Authenticate against LDAP.
 *
 * Two binds: one as the service account to FIND the user, one as the user to
 * CHECK the password. Doing it in one step would mean constructing the user's
 * DN by string template, which breaks for any directory whose DN layout is not
 * what you guessed.
 */
export async function ldapAuthenticate(username, password, cfg = ldapConfig()) {
  if (!password) {
    // An empty password makes many LDAP servers perform an ANONYMOUS bind,
    // which SUCCEEDS — and would authenticate anybody who leaves the field
    // blank. This check is the whole reason to read this function twice.
    const err = new Error('A password is required.');
    err.code = 'EMPTY_PASSWORD';
    throw err;
  }
  const check = validateLdapConfig(cfg);
  if (!check.ok) {
    const err = new Error(`LDAP is not configured correctly: ${check.problems.join(' ')}`);
    err.code = 'BAD_CONFIG';
    throw err;
  }

  const ldap = await load('ldap');
  const createClient = ldap.createClient || ldap.default?.createClient;

  const connect = () => createClient({
    url: cfg.url,
    tlsOptions: { rejectUnauthorized: cfg.tlsRejectUnauthorized },
    reconnect: false,
  });

  const bind = (client, dn, pw) => new Promise((res, rej) => {
    client.bind(dn, pw, (e) => (e ? rej(e) : res()));
  });

  const search = (client, base, options) => new Promise((res, rej) => {
    client.search(base, options, (e, r) => {
      if (e) return rej(e);
      const entries = [];
      r.on('searchEntry', (entry) => entries.push(entry.pojo || entry.object || entry));
      r.on('error', rej);
      r.on('end', () => res(entries));
    });
  });

  const finder = connect();
  let entry;
  try {
    if (cfg.bindDn) await bind(finder, cfg.bindDn, cfg.bindPassword);
    // Ask for the group attribute in BOTH the configured case and lower case.
    // Some servers match requested attribute names case-sensitively, and when
    // the group attribute comes back empty every user silently becomes a
    // viewer — an admin who cannot get admin, with nothing in any log to say
    // why. Asking twice costs nothing and removes the whole failure mode.
    const groupAttrs = [...new Set([cfg.groupAttribute, cfg.groupAttribute.toLowerCase()])];
    const entries = await search(finder, cfg.baseDn, {
      scope: 'sub',
      filter: buildUserFilter(cfg.userFilter, username),
      attributes: ['dn', 'cn', 'mail', 'displayName', 'displayname', ...groupAttrs],
    });
    if (!entries.length) {
      const err = new Error('No such user in the directory.');
      err.code = 'NO_SUCH_USER';
      throw err;
    }
    entry = entries[0];
  } finally {
    try { finder.unbind(() => {}); } catch { /* already closed */ }
  }

  const dn = entry.objectName || entry.dn;
  const verifier = connect();
  try {
    await bind(verifier, dn, password);
  } catch {
    const err = new Error('That password was not accepted by the directory.');
    err.code = 'BAD_PASSWORD';
    throw err;
  } finally {
    try { verifier.unbind(() => {}); } catch { /* already closed */ }
  }

  const groups = attrValues(entry, cfg.groupAttribute);
  return {
    username,
    dn,
    displayName: attrValues(entry, 'displayName')[0] || attrValues(entry, 'cn')[0] || username,
    email: attrValues(entry, 'mail')[0] || '',
    groups,
    role: roleFromGroups(groups, cfg),
  };
}

/** ldapjs reports attributes in several shapes across versions. */
export function attrValues(entry, name) {
  if (!entry) return [];
  const lower = String(name).toLowerCase();
  if (Array.isArray(entry.attributes)) {
    const found = entry.attributes.find((a) => String(a.type || a.name).toLowerCase() === lower);
    if (found) return [].concat(found.values ?? found.vals ?? []);
  }
  const direct = entry[name] ?? entry[lower];
  if (direct === undefined || direct === null) return [];
  return [].concat(direct);
}

/* ── OIDC ──────────────────────────────────────────────────────────────── */

export function oidcConfig(env = process.env) {
  return {
    enabled: !!(env.OIDC_ISSUER && env.OIDC_CLIENT_ID),
    issuer: env.OIDC_ISSUER || '',
    clientId: env.OIDC_CLIENT_ID || '',
    clientSecret: env.OIDC_CLIENT_SECRET || '',
    redirectUri: env.OIDC_REDIRECT_URI || '',
    scope: env.OIDC_SCOPE || 'openid profile email',
    adminClaim: env.OIDC_ADMIN_CLAIM || 'groups',
    adminValue: env.OIDC_ADMIN_VALUE || '',
    writerValue: env.OIDC_WRITER_VALUE || '',
    // Who may sign in at all: a claim and the values it must have (comma separated).
    allowClaim: env.OIDC_ALLOW_CLAIM || '',
    allowValue: env.OIDC_ALLOW_VALUE || '',
  };
}

// Providers where anyone with an account can reach a sign-in, not only your own people.
const OPEN_TO_ALL = /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com\/(common|organizations|consumers))(\/|$)/i;

/** May this person sign in here at all? */
export function allowedByClaims(claims, cfg) {
  if (!cfg.allowClaim) return true;
  const wanted = String(cfg.allowValue).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
  return [claims?.[cfg.allowClaim]].flat().some((v) => wanted.includes(String(v).toLowerCase()));
}

export function validateOidcConfig(cfg) {
  const problems = [];
  if (!cfg.issuer) problems.push('OIDC_ISSUER is required.');
  else if (!/^https:\/\//i.test(cfg.issuer) && !(/^http:/i.test(cfg.issuer) && onThisMachine(cfg.issuer))) {
    problems.push('OIDC_ISSUER must be https:// — the token exchange carries credentials.');
  }
  if (!cfg.clientId) problems.push('OIDC_CLIENT_ID is required.');
  if (!cfg.redirectUri) problems.push('OIDC_REDIRECT_URI is required.');
  else if (!/^https?:\/\//i.test(cfg.redirectUri)) problems.push('OIDC_REDIRECT_URI must be an absolute URL.');
  if (!String(cfg.scope).split(/\s+/).includes('openid')) {
    problems.push('OIDC_SCOPE must include "openid".');
  }
  if (!cfg.allowClaim !== !cfg.allowValue) problems.push('OIDC_ALLOW_CLAIM and OIDC_ALLOW_VALUE are set together.');
  else if (OPEN_TO_ALL.test(cfg.issuer) && !cfg.allowClaim) {
    problems.push('This provider signs in anyone who has an account with it. Set OIDC_ALLOW_CLAIM and OIDC_ALLOW_VALUE to say who may come in.');
  }
  return { ok: problems.length === 0, problems };
}

/** Role from ID-token claims, same least-privilege rule as LDAP. */
export function roleFromClaims(claims, cfg) {
  const raw = claims?.[cfg.adminClaim];
  const values = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map((v) => String(v).toLowerCase());
  if (cfg.adminValue && values.includes(String(cfg.adminValue).toLowerCase())) return 'admin';
  if (cfg.writerValue && values.includes(String(cfg.writerValue).toLowerCase())) return 'editor';
  return 'viewer';
}

// The provider's own description of itself is read once per configuration, not at every sign-in.
let known = null;
async function oidcProvider(cfg) {
  const check = validateOidcConfig(cfg);
  if (!check.ok) {
    const err = new Error(`OIDC is not configured correctly: ${check.problems.join(' ')}`);
    err.code = 'BAD_CONFIG';
    throw err;
  }
  const client = await load('oidc');
  const key = [cfg.issuer, cfg.clientId, cfg.clientSecret].join(' ');
  if (known?.key !== key) {
    const config = client.discovery(new URL(cfg.issuer), cfg.clientId, undefined,
      cfg.clientSecret ? client.ClientSecretPost(cfg.clientSecret) : client.None(),
      // Plain http passes validation only for a provider on this machine.
      /^http:/i.test(cfg.issuer) ? { execute: [client.allowInsecureRequests] } : undefined,
    ).then((found) => { client.enableNonRepudiationChecks(found); return found; });   // the ID token's signature too
    config.catch(() => { known = null; });
    known = { key, config };
  }
  return { client, config: await known.config };
}

/**
 * Begin the authorization-code flow: the address to send the browser to, and what
 * the caller keeps to check the answer (state, nonce and the PKCE verifier).
 */
export async function oidcStart(cfg = oidcConfig()) {
  const { client, config } = await oidcProvider(cfg);
  const verifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: cfg.redirectUri, scope: cfg.scope, state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  });
  return { url: url.href, state, nonce, verifier };
}

/** Trade the code the provider sent back for an ID token, check all of it, and return its claims. */
export async function oidcFinish(query, pending, cfg = oidcConfig()) {
  const { client, config } = await oidcProvider(cfg);
  const returned = new URL(cfg.redirectUri);
  returned.search = query;
  const tokens = await client.authorizationCodeGrant(config, returned, {
    pkceCodeVerifier: pending.verifier, expectedState: pending.state, expectedNonce: pending.nonce, idTokenExpected: true,
  });
  return tokens.claims();
}

/** Which providers are available, for the login screen. */
export function availableProviders(env = process.env) {
  const ldap = ldapConfig(env);
  const oidc = oidcConfig(env);
  const sso = oidc.enabled ? validateOidcConfig(oidc) : null;
  return {
    local: true,
    ldap: ldap.enabled ? { ok: validateLdapConfig(ldap).ok, problems: validateLdapConfig(ldap).problems } : false,
    // `start` is on the address the provider returns to, so the browser that leaves is the one that comes back.
    oidc: sso ? { ...sso, ...(sso.ok ? { start: new URL('start', oidc.redirectUri).href } : {}) } : false,
  };
}

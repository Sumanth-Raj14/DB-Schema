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

export function validateLdapConfig(cfg) {
  const problems = [];
  if (!cfg.url) problems.push('LDAP_URL is required.');
  else if (!/^ldaps?:\/\//i.test(cfg.url)) problems.push(`LDAP_URL must start with ldap:// or ldaps:// — got "${cfg.url}".`);
  else if (/^ldap:\/\//i.test(cfg.url) && !/localhost|127\.0\.0\.1/.test(cfg.url)) {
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
  };
}

export function validateOidcConfig(cfg) {
  const problems = [];
  if (!cfg.issuer) problems.push('OIDC_ISSUER is required.');
  else if (!/^https:\/\//i.test(cfg.issuer) && !/localhost|127\.0\.0\.1/.test(cfg.issuer)) {
    problems.push('OIDC_ISSUER must be https:// — the token exchange carries credentials.');
  }
  if (!cfg.clientId) problems.push('OIDC_CLIENT_ID is required.');
  if (!cfg.redirectUri) problems.push('OIDC_REDIRECT_URI is required.');
  else if (!/^https?:\/\//i.test(cfg.redirectUri)) problems.push('OIDC_REDIRECT_URI must be an absolute URL.');
  if (!String(cfg.scope).split(/\s+/).includes('openid')) {
    problems.push('OIDC_SCOPE must include "openid".');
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

/**
 * Begin the authorization-code flow.
 * Returns the URL to send the browser to, plus the state and PKCE verifier the
 * caller must keep to complete it.
 */
export async function oidcAuthorizationUrl(cfg = oidcConfig(), deps = {}) {
  const check = validateOidcConfig(cfg);
  if (!check.ok) {
    const err = new Error(`OIDC is not configured correctly: ${check.problems.join(' ')}`);
    err.code = 'BAD_CONFIG';
    throw err;
  }
  const client = await load('oidc');
  const random = deps.random || ((n) => import('node:crypto').then((c) => c.randomBytes(n).toString('base64url')));

  const state = await random(24);
  const verifier = await random(32);
  const challenge = (client.calculatePKCECodeChallenge || client.default?.calculatePKCECodeChallenge)
    ? await (client.calculatePKCECodeChallenge || client.default.calculatePKCECodeChallenge)(verifier)
    : verifier;

  const url = new URL('/authorize', cfg.issuer.replace(/\/$/, '') + '/');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', cfg.scope);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return { url: url.toString(), state, verifier };
}

/** Which providers are available, for the login screen. */
export function availableProviders(env = process.env) {
  const ldap = ldapConfig(env);
  const oidc = oidcConfig(env);
  return {
    local: true,
    ldap: ldap.enabled ? { ok: validateLdapConfig(ldap).ok, problems: validateLdapConfig(ldap).problems } : false,
    oidc: oidc.enabled ? { ok: validateOidcConfig(oidc).ok, problems: validateOidcConfig(oidc).problems } : false,
  };
}

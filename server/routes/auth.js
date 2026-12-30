import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { getDb } from '../db.js';
import { hashPassword, verifyPassword, createSession, destroySession, destroyUserSessions, getSessionUser, authEnabled, bearer, directoryRole, canAdmin } from '../auth.js';
import { loginLimit } from '../loginLimit.js';
import { recordAudit } from '../audit.js';
import { availableProviders, ldapAuthenticate, ldapConfig, oidcConfig, validateOidcConfig, oidcStart, oidcFinish, roleFromClaims, allowedByClaims } from '../ssoAuth.js';

const router = Router();

// Register a user. The first user becomes 'owner'. On a server that requires
// sign-in that is also the LAST self sign-up: after it an administrator adds
// people (POST /api/users, the Users panel). Open sign-up there would hand
// anyone who can reach the page every saved connection.
//
// The owner account itself may only be claimed from the server PC (a loopback
// connection): on a network-facing server, whoever registered first from any
// machine would otherwise own it. The socket address, not a header — no proxy
// sits in front of this server, so nothing can forward a forged one.
// ponytail: behind a reverse proxy on the same host every request looks local;
// trust that proxy's X-Forwarded-For if one is ever added.
const isLoopback = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket?.remoteAddress || '');
const userCount = (db) => db.prepare('SELECT COUNT(*) c FROM users').get().c;
// The owner can be made only while there are no accounts. So until there is an administrator,
// an account from elsewhere that would not be one is not created.
const wouldLeaveNoAdmin = (db, role) => !canAdmin(role) && !db.prepare("SELECT 1 FROM users WHERE role IN ('owner', 'admin') LIMIT 1").get();
const OWNER_FIRST = 'This server has no administrator yet. Create the owner account on the server PC first.';
const signupOpen = (db, req) => isLoopback(req) && (!authEnabled() || userCount(db) === 0);

router.post('/register', (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, error: 'username and password are required' });
    if (String(password).length < 8) return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
    const db = getDb();
    if (!signupOpen(db, req)) {
      return res.status(403).json({ success: false, error: userCount(db) === 0
        ? 'The owner account has to be created on the server PC itself: open the workbench there at http://localhost.'
        : 'Sign-up is closed on this server. Ask an administrator to add your account.' });
    }
    const count = userCount(db);
    const role = count === 0 ? 'owner' : 'editor';
    try {
      const r = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)')
        .run(String(username), hashPassword(password), role);
      const token = createSession(r.lastInsertRowid);
      req.user = { username };   // so the audit log says who
      res.json({ success: true, token, user: { id: r.lastInsertRowid, username, role } });
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) return res.status(409).json({ success: false, error: 'Username already taken' });
      throw e;
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Compared against when the user does not exist, so both answers take as long.
const NO_USER_HASH = hashPassword(randomBytes(32).toString('hex'));

router.post('/login', loginLimit, (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, error: 'username and password are required' });
    const db = getDb();
    const u = db.prepare('SELECT id, username, password_hash, role FROM users WHERE username=?').get(String(username));
    const ok = verifyPassword(password, u?.password_hash || NO_USER_HASH);
    // A directory or single sign-on account has no password here, so no password opens it.
    if (!u?.password_hash || !ok) {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }
    const token = createSession(u.id);
    req.user = u;   // so the audit log says who
    res.json({ success: true, token, user: { id: u.id, username: u.username, role: u.role } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Which sign-in methods are available, so the login screen can offer them.
 * A misconfigured provider is reported as broken rather than hidden — a button
 * that silently vanishes leaves an admin with nothing to debug.
 */
router.get('/providers', (_req, res) => {
  res.json({ success: true, providers: availableProviders() });
});

/**
 * Directory sign-in. The directory decides the password AND the role; a local
 * row is created on first login so sessions, audit and ownership work the same
 * as for a local account.
 */
router.post('/login/ldap', loginLimit, async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, error: 'username and password are required' });
  }
  const cfg = ldapConfig();
  if (!cfg.enabled) {
    return res.status(400).json({ success: false, error: 'Directory sign-in is not configured on this server.' });
  }
  try {
    const profile = await ldapAuthenticate(String(username), String(password), cfg);
    const db = getDb();

    let u = db.prepare('SELECT id, username, role, password_hash, external_id FROM users WHERE username=?').get(profile.username);
    // Names are all the kinds of account share, so one must not stand in for another.
    if (u?.password_hash || u?.external_id) {
      return res.status(409).json({ success: false, error: 'This app already has an account with that name which is not a directory account. Sign in the way it was made, or ask an administrator to remove it.' });
    }
    if (!u && wouldLeaveNoAdmin(db, profile.role)) return res.status(409).json({ success: false, error: OWNER_FIRST });
    if (!u) {
      // No local password: this account can only ever be authenticated by the
      // directory. An empty hash cannot verify, so /login will always reject it.
      const r = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)')
        .run(profile.username, '', profile.role);
      u = { id: Number(r.lastInsertRowid), username: profile.username, role: profile.role };
    } else {
      // A group change takes effect at the next sign-in, without a local edit.
      const role = directoryRole(u.role, profile.role, cfg);
      if (role !== u.role) {
        db.prepare('UPDATE users SET role=? WHERE id=?').run(role, u.id);
        destroyUserSessions(u.id);
        u.role = role;
      }
    }

    const token = createSession(u.id);
    req.user = u;
    res.json({
      success: true,
      token,
      user: { id: u.id, username: u.username, role: u.role },
      via: 'ldap',
      displayName: profile.displayName,
    });
  } catch (err) {
    const status = ['BAD_CONFIG', 'PROVIDER_MISSING'].includes(err.code) ? 500 : 401;
    // Do not distinguish "no such user" from "wrong password" to the client:
    // that difference tells an attacker which usernames exist.
    const message = ['NO_SUCH_USER', 'BAD_PASSWORD', 'EMPTY_PASSWORD'].includes(err.code)
      ? 'Invalid credentials'
      : err.message;
    res.status(status).json({ success: false, error: message, code: err.code });
  }
});

router.post('/logout', (req, res) => {
  destroySession(bearer(req));
  res.json({ success: true });
});

// Current session info + whether auth is enforced (so the client can decide to show login).
router.get('/me', (req, res) => {
  const user = getSessionUser(bearer(req));
  const db = getDb();
  res.json({ success: true, authRequired: authEnabled(), signupOpen: signupOpen(db, req), needsOwner: authEnabled() && userCount(db) === 0, user: user || null });
});

/* ── single sign-on (OpenID Connect) ──────────────────────────────────────
   /oidc/start sends the browser to the provider, /oidc/callback checks what
   comes back, and the app then collects its session with /oidc/finish. Both
   steps are tied to the browser that started by a cookie only the server reads,
   and no session ever travels in an address. */
// ponytail: in memory, so a restart drops sign-ins that are on their way; one server process is all there is.
const started = new Map();   // state -> what the answer is checked against
const tickets = new Map();   // ticket -> a session waiting to be collected
const FLOW_MS = 10 * 60 * 1000;

function keep(map, key, value) {
  const now = Date.now();
  for (const [k, v] of map) if (v.until <= now) map.delete(k);
  if (map.size >= 1000) map.delete(map.keys().next().value);
  map.set(key, value);
}
const take = (map, key) => { const v = map.get(key); map.delete(key); return v && v.until > Date.now() ? v : null; };
const cookie = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1] || '';
const cookieOptions = (cfg, maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: /^https:/i.test(cfg.redirectUri), path: new URL('.', cfg.redirectUri).pathname, ...(maxAge ? { maxAge } : {}) });
// The app is three levels above .../api/auth/oidc/callback, wherever that is mounted.
const appPage = (cfg, outcome) => new URL(`../../../?sso=${outcome}`, cfg.redirectUri).href;

// One account per person at a provider, found by who the provider says they are and never by name.
function singleSignOnUser(db, cfg, claims) {
  const id = `${cfg.issuer} ${claims.sub}`;
  const fromGroups = roleFromClaims(claims, cfg);
  const u = db.prepare('SELECT id, role FROM users WHERE external_id=?').get(id);
  if (!allowedByClaims(claims, cfg)) {   // asked at every sign-in, and it ends the sessions of one who no longer may
    if (u) destroyUserSessions(u.id);
    throw new Error(`this person is not one who may sign in (OIDC_ALLOW_CLAIM "${cfg.allowClaim}")`);
  }
  if (u) {
    const role = directoryRole(u.role, fromGroups, { adminGroup: cfg.adminValue, writerGroup: cfg.writerValue });
    if (role !== u.role) {
      db.prepare('UPDATE users SET role=? WHERE id=?').run(role, u.id);
      destroyUserSessions(u.id);
    }
    return u.id;
  }
  if (wouldLeaveNoAdmin(db, fromGroups)) throw new Error(OWNER_FIRST);
  const wanted = String(claims.preferred_username || claims.email || claims.sub).slice(0, 80);
  let name = wanted;
  for (let n = 2; db.prepare('SELECT 1 FROM users WHERE username=?').get(name); n++) name = `${wanted} (${n})`;
  const made = db.prepare('INSERT INTO users (username, password_hash, role, external_id) VALUES (?,?,?,?)').run(name, '', fromGroups, id);
  return Number(made.lastInsertRowid);
}

function usableOidc(res) {
  const cfg = oidcConfig();
  if (cfg.enabled && validateOidcConfig(cfg).ok) return cfg;
  res.status(400).json({ success: false, error: 'Single sign-on is not configured on this server.' });
  return null;
}

router.get('/oidc/start', async (req, res) => {
  const cfg = usableOidc(res);
  if (!cfg) return;
  try {
    const { url, state, nonce, verifier } = await oidcStart(cfg);
    const browser = randomBytes(24).toString('base64url');
    keep(started, state, { state, nonce, verifier, browser, until: Date.now() + FLOW_MS });
    res.cookie('sso_flow', browser, cookieOptions(cfg, FLOW_MS));
    res.redirect(url);
  } catch (err) {
    console.error(`Single sign-on could not start: ${err.message}`);
    res.redirect(appPage(cfg, 'failed'));
  }
});

router.get('/oidc/callback', async (req, res) => {
  const cfg = usableOidc(res);
  if (!cfg) return;
  let ours = false;
  try {
    const flow = take(started, String(req.query.state || ''));
    if (!flow || flow.browser !== cookie(req, 'sso_flow')) throw new Error('this sign-in was not started by this browser, or took too long');
    ours = true;
    const claims = await oidcFinish(req.originalUrl.slice(req.originalUrl.indexOf('?')), flow, cfg);
    const ticket = randomBytes(24).toString('base64url');
    keep(tickets, ticket, { userId: singleSignOnUser(getDb(), cfg, claims), until: Date.now() + 60_000 });
    res.clearCookie('sso_flow', cookieOptions(cfg));
    res.cookie('sso_ticket', ticket, cookieOptions(cfg, 60_000));
    res.redirect(appPage(cfg, 'done'));
  } catch (err) {
    console.error(`Single sign-on failed: ${err.message}${err.cause?.message ? ` (${err.cause.message})` : ''}`);
    // A refusal arrives by GET, which the middleware skips. Only sign-ins started here are
    // recorded, so a stranger cannot fill the log.
    if (ours) recordAudit({ action: 'GET /api/auth/oidc/callback refused', status: 403, reason: err.message });
    res.redirect(appPage(cfg, 'failed'));
  }
});

router.post('/oidc/finish', (req, res) => {
  const waiting = take(tickets, cookie(req, 'sso_ticket'));
  const user = waiting && getDb().prepare('SELECT id, username, role FROM users WHERE id=?').get(waiting.userId);
  if (!user) return res.status(401).json({ success: false, error: 'No single sign-on is waiting for this browser.' });
  res.clearCookie('sso_ticket', cookieOptions(oidcConfig()));
  req.user = user;
  res.json({ success: true, token: createSession(user.id), user, via: 'oidc' });
});

export default router;

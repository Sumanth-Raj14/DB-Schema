import { Router } from 'express';
import { getDb } from '../db.js';
import { hashPassword, verifyPassword, createSession, destroySession, destroyUserSessions, getSessionUser, authEnabled, bearer, directoryRole } from '../auth.js';
import { loginLimit } from '../loginLimit.js';
import { availableProviders, ldapAuthenticate, ldapConfig } from '../ssoAuth.js';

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
const NO_USER_HASH = hashPassword('no such user');

router.post('/login', loginLimit, (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, error: 'username and password are required' });
    const db = getDb();
    const u = db.prepare('SELECT id, username, password_hash, role FROM users WHERE username=?').get(String(username));
    const ok = verifyPassword(password, u?.password_hash || NO_USER_HASH);
    if (!u || !ok) {
      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }
    const token = createSession(u.id);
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

    let u = db.prepare('SELECT id, username, role, password_hash FROM users WHERE username=?').get(profile.username);
    // Names are all the two kinds of account share, so one must not stand in for the other.
    if (u?.password_hash) {
      return res.status(409).json({ success: false, error: 'This app already has a local account with that name. Sign in with its password, or ask an administrator to remove it.' });
    }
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

export default router;

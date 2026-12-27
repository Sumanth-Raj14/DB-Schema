import crypto from 'crypto';
import { getDb } from './db.js';

// Password hashing with scrypt (built-in; no external deps). Stored as salt:hash hex.
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [saltHex, keyHex] = String(stored).split(':');
    const salt = Buffer.from(saltHex, 'hex');
    const key = Buffer.from(keyHex, 'hex');
    const test = crypto.scryptSync(String(password), salt, 64);
    return key.length === test.length && crypto.timingSafeEqual(key, test);
  } catch {
    return false;
  }
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function createSession(userId) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, expires);
  return token;
}

export function getSessionUser(token) {
  if (!token) return null;
  const db = getDb();
  const row = db.prepare(`
    SELECT s.token, s.expires_at, u.id, u.username, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?
  `).get(token);
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { id: row.id, username: row.username, role: row.role };
}

export function destroySession(token) {
  if (!token) return;
  getDb().prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function bearer(req) {
  const h = req.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

// Auth is enforced only when REQUIRE_AUTH=1, so the single-user desktop/dev flow is
// unaffected by default. When enabled, every protected route needs a valid session;
// non-GET requests additionally require a non-viewer role (basic RBAC).
export function authEnabled() {
  return process.env.REQUIRE_AUTH === '1';
}

// Role model. Everyone except viewer may write; admin/owner may administer.
export const ROLES = ['owner', 'admin', 'architect', 'dba', 'developer', 'editor', 'viewer'];
const WRITER_ROLES = new Set(['owner', 'admin', 'architect', 'dba', 'developer', 'editor']);
const ADMIN_ROLES = new Set(['owner', 'admin']);
export const canWrite = (role) => WRITER_ROLES.has(role);
export const canAdmin = (role) => ADMIN_ROLES.has(role);
export const isValidRole = (role) => ROLES.includes(role);

export function requireAuth(req, res, next) {
  if (!authEnabled()) return next();
  const user = getSessionUser(bearer(req));
  if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
  req.user = user;
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (mutating && !canWrite(user.role)) {
    return res.status(403).json({ success: false, error: 'Read-only role: write not permitted' });
  }
  next();
}

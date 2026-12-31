import crypto from 'crypto';
import { getDb } from './db.js';
import { asReadOnly } from './writeGate.js';
import { asCaller } from './sessionOwner.js';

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

// Only a digest of the token is stored, so reading the app store does not hand
// over live sessions. The prefix tells it apart from tokens stored before this.
const tokenDigest = (token) => `sha256:${crypto.createHash('sha256').update(String(token)).digest('hex')}`;

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function createSession(userId) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(tokenDigest(token), userId, expires);
  return token;
}

export function getSessionUser(token) {
  if (!token) return null;
  const db = getDb();
  const digest = tokenDigest(token);
  const row = db.prepare(`
    SELECT s.token, s.expires_at, u.id, u.username, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?
  `).get(digest);
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(digest);
    return null;
  }
  return { id: row.id, username: row.username, role: row.role };
}

export function destroySession(token) {
  if (!token) return;
  getDb().prepare('DELETE FROM sessions WHERE token = ?').run(tokenDigest(token));
}

/** Sign a user out everywhere, after a password or role change. `exceptToken` keeps the caller's own session. */
export function destroyUserSessions(userId, exceptToken = null) {
  getDb().prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?')
    .run(userId, exceptToken ? tokenDigest(exceptToken) : '');
}

export function bearer(req) {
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

// The directory decides a level only where it has a group for it; the rest stays as an
// administrator set it here. `fromGroups` is what roleFromGroups() made of the groups.
export function directoryRole(stored, fromGroups, cfg) {
  if (fromGroups === 'admin') return 'admin';
  const role = cfg.adminGroup && canAdmin(stored) ? 'viewer' : stored;
  if (!cfg.writerGroup || canAdmin(role)) return role;
  if (fromGroups !== 'editor') return 'viewer';
  return canWrite(role) ? role : 'editor';
}

/**
 * What only an administrator may do once sign-in is on. Connections, drivers and
 * jobs are shared by everyone on the server, so changing one changes what every
 * other user's work runs against. Kept in one table, checked by the one
 * middleware every route passes through, so a new route cannot forget it.
 */
const ADMIN_ROUTES = [
  { methods: 'write', path: /^\/api\/connections(?!\/test\/[^/]+\/?$)(\/|$)/i }, // testing a SAVED one stays open
  { methods: 'write', path: /^\/api\/drivers(\/|$)/i },
  { methods: 'write', path: /^\/api\/jobs(?!\/explain\/?$)(\/|$)/i },
  { methods: 'write', path: /^\/api\/roles(?!\/preview\/?$)(\/|$)/i },
  { methods: 'write', path: /^\/api\/admin\/(kill|maintenance)\/?$/i },
  { methods: 'write', path: /^\/api\/backup\/restore\/?$/i },
  { methods: 'delete', path: /^\/api\/backup\/dumps(\/|$)/i },
  { methods: 'any', path: /^\/api\/audit(\/|$)/i },
  { methods: 'any', path: /^\/api\/discover(\/|$)/i },   // looks around the server's own network
];
// The reads the app sends as POST. Everything else a viewer sends is refused. A new
// route belongs here only if it takes its right to write from writesAllowed().
const VIEWER_POSTS = new RegExp('^/api/(' + [
  'query(/(cancel|translate|explain))?', 'data/(rows|mongo|redis|snapshot(-end)?)', 'schema/(introspect|databases)', 'search',
  'export/estimate', 'history', 'admin/(catalog|dependencies|pg-objects|metrics)', 'connections/test/[^/]+', 'vcs/diff',
  'learn/query', 'sandbox/grade',
].join('|') + ')/?$', 'i');

export const needsAdmin = (method, path) => ADMIN_ROUTES.some((r) =>
  (r.methods === 'any' || (r.methods === 'delete' ? method === 'DELETE' : !['GET', 'HEAD', 'OPTIONS'].includes(method))) && r.path.test(path));

export function requireAuth(req, res, next) {
  if (!authEnabled()) return next();
  const user = getSessionUser(bearer(req));
  if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
  req.user = user;
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const path = `${req.baseUrl}${req.path}`;
  const viewer = !canWrite(user.role);
  if (viewer && mutating && !(req.method === 'POST' && VIEWER_POSTS.test(path))) {
    return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'Your account can only read. Ask an administrator for a role that can change things.' });
  }
  if (!canAdmin(user.role) && needsAdmin(req.method, path)) {
    return res.status(403).json({ success: false, error: 'Only an administrator can do this on a shared server.' });
  }
  // Who is asking goes with the request, for the sessions it opens or names (sessionOwner.js).
  asCaller(user.id, viewer ? () => asReadOnly(next) : next);
}

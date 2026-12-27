import { Router } from 'express';
import { getDb } from '../db.js';
import { hashPassword, destroyUserSessions, bearer, authEnabled, canAdmin, isValidRole, ROLES } from '../auth.js';

// User & role administration (DBeaver/DataGrip-class admin surface). The full role
// model already lives in auth.js; this exposes CRUD over it.
//
// Gating: when REQUIRE_AUTH=1, every action here requires an admin/owner session
// (requireAuth has already populated req.user). When auth is disabled (default
// single-user desktop mode) there is no session, so these routes are open — the
// same trust model as the rest of the API in that mode.
const router = Router();

function requireAdmin(req, res, next) {
  if (!authEnabled()) return next();
  if (!req.user || !canAdmin(req.user.role)) {
    return res.status(403).json({ success: false, error: 'Administrator role required' });
  }
  next();
}

// GET /users → list (no password hashes). Also returns the valid role set so the
// UI's role picker stays in sync with the backend.
router.get('/', requireAdmin, (req, res) => {
  try {
    const users = getDb().prepare('SELECT id, username, role, created_at FROM users ORDER BY id ASC').all();
    res.json({ success: true, users, roles: ROLES });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /users { username, password, role } → { success, id }
router.post('/', requireAdmin, (req, res) => {
  try {
    const { username, password, role } = req.body || {};
    if (!username || !password) return res.status(400).json({ success: false, error: 'username and password are required' });
    if (String(password).length < 8) return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
    const r = role || 'editor';
    if (!isValidRole(r)) return res.status(400).json({ success: false, error: `Invalid role: ${role}` });
    const db = getDb();
    try {
      const result = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)')
        .run(String(username), hashPassword(password), r);
      res.json({ success: true, id: result.lastInsertRowid });
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) return res.status(409).json({ success: false, error: 'Username already taken' });
      throw e;
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /users/:id/role { role } → { success }. Guards against demoting the last
// owner/admin, which would lock everyone out of administration.
router.put('/:id/role', requireAdmin, (req, res) => {
  try {
    const { role } = req.body || {};
    if (!isValidRole(role)) return res.status(400).json({ success: false, error: `Invalid role: ${role}` });
    const db = getDb();
    const target = db.prepare('SELECT id, role FROM users WHERE id=?').get(req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'User not found' });
    if (canAdmin(target.role) && !canAdmin(role)) {
      const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role IN ('owner','admin')").get().c;
      if (admins <= 1) return res.status(409).json({ success: false, error: 'Cannot demote the last administrator' });
    }
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role, req.params.id);
    if (target.role !== role) destroyUserSessions(target.id, bearer(req));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /users/:id/password { password } → { success }
router.put('/:id/password', requireAdmin, (req, res) => {
  try {
    const { password } = req.body || {};
    if (!password || String(password).length < 8) return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
    const db = getDb();
    const target = db.prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'User not found' });
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), req.params.id);
    destroyUserSessions(target.id, bearer(req));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /users/:id → { success }. Blocks deleting the last administrator.
router.delete('/:id', requireAdmin, (req, res) => {
  try {
    const db = getDb();
    const target = db.prepare('SELECT id, role FROM users WHERE id=?').get(req.params.id);
    if (!target) return res.status(404).json({ success: false, error: 'User not found' });
    if (canAdmin(target.role)) {
      const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role IN ('owner','admin')").get().c;
      if (admins <= 1) return res.status(409).json({ success: false, error: 'Cannot delete the last administrator' });
    }
    db.prepare('DELETE FROM users WHERE id=?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

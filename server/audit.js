import { getDb } from './db.js';

// Record one audit entry. Best-effort: auditing must never break a request.
export function recordAudit({ actor = 'anonymous', action, status = null, reason = '' }) {
  try {
    getDb().prepare('INSERT INTO audit_log (actor, action, status, reason) VALUES (?,?,?,?)')
      .run(String(actor), String(action), status, String(reason || ''));
  } catch { /* never throw from auditing */ }
}

// Express middleware: log every mutating request (POST/PUT/PATCH/DELETE) after it
// completes, capturing actor (from the session, if any) and the response status.
// Read requests are not logged to keep the trail focused on changes.
export function auditMutations(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  res.on('finish', () => {
    recordAudit({
      actor: req.user?.username || 'anonymous',
      action: `${req.method} ${req.baseUrl || ''}${req.path}`,
      status: res.statusCode,
      reason: req.get('x-audit-reason') || (req.body && req.body.reason) || '',
    });
  });
  next();
}

export function listAudit(limit = 200) {
  return getDb().prepare('SELECT id, actor, action, status, reason, created_at FROM audit_log ORDER BY id DESC LIMIT ?')
    .all(Math.min(Number(limit) || 200, 1000));
}

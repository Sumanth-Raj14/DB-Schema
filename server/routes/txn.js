import { Router } from 'express';
import { getDb } from '../db.js';
import { openTxnSession, txnExec, txnEnd } from '../drivers.js';
import { decryptConnSecrets } from '../crypto.js';

/**
 * Manual-commit transaction sessions (DataGrip's transaction mode), mounted at
 * /api/txn. The dedicated connection stays open and IN TRANSACTION between
 * requests: /begin → N × /exec → /end. Abandoned sessions are rolled back by the
 * driver-side idle timer, so a client that vanishes can't hold locks forever.
 */
const router = Router();

// Resolve a saved connection (secrets decrypted) — mirrors admin.js/query.js.
function loadConnection(connectionId) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

// Write-mode gate for the WHOLE router: an open transaction exists only to
// commit DML, so it is refused before anything is acquired — same gate and
// shape as /api/admin/maintenance. Read at request time, not module load.
router.use((req, res, next) => {
  if (process.env.ALLOW_DB_WRITES === '1') return next();
  res.status(403).json({
    success: false,
    code: 'READ_ONLY',
    error: 'Transaction editing requires the server in write mode — restart with ALLOW_DB_WRITES=1.',
  });
});

// POST /begin — acquire a dedicated connection and BEGIN.
router.post('/begin', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    // `database` optionally retargets to a sibling database on the same server.
    res.json(await openTxnSession(database ? { ...conn, database } : conn));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /exec — run one statement inside the open session. A statement error is
// a normal envelope ({success:false, error}); the session stays open so the
// client can still roll back.
router.post('/exec', async (req, res) => {
  try {
    const { sessionId, sql, params } = req.body || {};
    if (!sessionId || typeof sessionId !== 'string') return res.status(400).json({ success: false, error: 'sessionId is required' });
    if (!sql || typeof sql !== 'string') return res.status(400).json({ success: false, error: 'sql is required' });
    if (params != null && !Array.isArray(params)) return res.status(400).json({ success: false, error: 'params must be an array' });

    res.json(await txnExec(sessionId, sql, params || []));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /end — COMMIT or ROLLBACK, then release the connection either way.
router.post('/end', async (req, res) => {
  try {
    const { sessionId, action } = req.body || {};
    if (!sessionId || typeof sessionId !== 'string') return res.status(400).json({ success: false, error: 'sessionId is required' });
    if (action !== 'commit' && action !== 'rollback') return res.status(400).json({ success: false, error: "action must be 'commit' or 'rollback'" });

    res.json(await txnEnd(sessionId, action));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

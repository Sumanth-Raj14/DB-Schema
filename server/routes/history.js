import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

const HISTORY_CAP = 200;

// ── POST / — record one executed query ──────────────────────────────────────
router.post('/', (req, res) => {
  try {
    const { connectionId, sql, database, ms, rowCount, success } = req.body;
    if (!connectionId || !sql) return res.status(400).json({ success: false, error: 'connectionId and sql are required' });

    const info = getDb().prepare(
      `INSERT INTO query_history (connection_id, sql, database, ms, row_count, success)
       VALUES (?,?,?,?,?,?)`
    ).run(
      Number(connectionId),
      String(sql),
      database != null ? String(database) : '',
      ms != null ? Math.round(Number(ms)) : null,
      rowCount != null ? Math.round(Number(rowCount)) : null,
      success ? 1 : 0,
    );
    res.json({ success: true, id: info.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /search — history across EVERY connection, filtered and paged.
 *
 * The existing list is per-connection and capped at 200, which answers "what
 * did I just run here". The question people actually have is "where was that
 * query I wrote last week" — and they rarely remember which connection it was
 * on. So the connection is a filter here, not a requirement.
 *
 * Every filter is a bound parameter. `q` is used with LIKE, so its wildcards
 * are escaped: searching for a literal `%` should not match everything.
 */
router.get('/search', (req, res) => {
  try {
    const {
      q, connectionId, success, since, until,
    } = req.query;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const where = [];
    const params = [];

    if (q && String(q).trim()) {
      // ESCAPE is required: a search for "100%" would otherwise match every
      // row, because % is the LIKE wildcard.
      const needle = String(q).trim().replace(/[\\%_]/g, (m) => `\\${m}`);
      where.push("h.sql LIKE ? ESCAPE '\\'");
      params.push(`%${needle}%`);
    }
    if (connectionId) { where.push('h.connection_id = ?'); params.push(Number(connectionId)); }
    if (success === '1' || success === '0') { where.push('h.success = ?'); params.push(Number(success)); }
    if (since) { where.push('h.ran_at >= ?'); params.push(String(since)); }
    if (until) { where.push('h.ran_at <= ?'); params.push(String(until)); }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const db = getDb();

    // The connection name is joined in because a cross-connection result list
    // is unreadable without it — every row would say only "connection 7".
    const rows = db.prepare(
      `SELECT h.id, h.connection_id, c.name AS connection_name, c.type AS connection_type,
              h.sql, h.database, h.ms, h.row_count, h.success, h.ran_at
         FROM query_history h
         LEFT JOIN connections c ON c.id = h.connection_id
         ${clause}
        ORDER BY h.id DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);

    const total = db.prepare(`SELECT count(*) AS n FROM query_history h ${clause}`).get(...params).n;

    res.json({ success: true, history: rows, total, limit, offset });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /?connectionId= — newest-first list (capped) ────────────────────────
router.get('/', (req, res) => {
  try {
    const { connectionId } = req.query;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const history = getDb().prepare(
      `SELECT id, connection_id, sql, database, ms, row_count, success, ran_at
       FROM query_history WHERE connection_id = ? ORDER BY id DESC LIMIT ?`
    ).all(Number(connectionId), HISTORY_CAP);
    res.json({ success: true, history });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── DELETE /?connectionId= — clear a connection's history ───────────────────
router.delete('/', (req, res) => {
  try {
    const { connectionId } = req.query;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const info = getDb().prepare('DELETE FROM query_history WHERE connection_id = ?').run(Number(connectionId));
    res.json({ success: true, cleared: info.changes });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

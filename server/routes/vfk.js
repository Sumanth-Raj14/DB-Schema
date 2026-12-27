import { Router } from 'express';
import { getDb } from '../db.js';

// Virtual / logical foreign keys. User-declared relationships the live database
// doesn't enforce, stored in the app DB and merged into the ERD + FK navigation.
// Scoped to (connection_id, database) so the same physical server can carry
// different logical models per database.
const router = Router();

const s = (v) => String(v || '').trim();

// GET /vfk?connectionId=&database= → { success, vfks:[...] }
router.get('/', (req, res) => {
  try {
    const cid = Number(req.query.connectionId);
    if (!Number.isFinite(cid)) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const database = s(req.query.database);
    const vfks = getDb().prepare(
      'SELECT id, connection_id, database, from_table, from_column, to_table, to_column, created_at FROM virtual_fks WHERE connection_id=? AND database=? ORDER BY id ASC'
    ).all(cid, database);
    res.json({ success: true, vfks });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /vfk { connectionId, database?, fromTable, fromColumn, toTable, toColumn } → { success, id }
router.post('/', (req, res) => {
  try {
    const { connectionId, database, fromTable, fromColumn, toTable, toColumn } = req.body || {};
    const cid = Number(connectionId);
    if (!Number.isFinite(cid)) return res.status(400).json({ success: false, error: 'connectionId is required' });
    if (!s(fromTable) || !s(fromColumn) || !s(toTable) || !s(toColumn)) {
      return res.status(400).json({ success: false, error: 'fromTable, fromColumn, toTable and toColumn are all required' });
    }
    const db = getDb();
    // Idempotent: don't create duplicate identical relationships.
    const dup = db.prepare(
      'SELECT id FROM virtual_fks WHERE connection_id=? AND database=? AND from_table=? AND from_column=? AND to_table=? AND to_column=?'
    ).get(cid, s(database), s(fromTable), s(fromColumn), s(toTable), s(toColumn));
    if (dup) return res.json({ success: true, id: dup.id, duplicate: true });
    const r = db.prepare(
      'INSERT INTO virtual_fks (connection_id, database, from_table, from_column, to_table, to_column) VALUES (?,?,?,?,?,?)'
    ).run(cid, s(database), s(fromTable), s(fromColumn), s(toTable), s(toColumn));
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /vfk/:id → { success }
router.delete('/:id', (req, res) => {
  try {
    getDb().prepare('DELETE FROM virtual_fks WHERE id=?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

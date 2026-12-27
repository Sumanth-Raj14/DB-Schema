import { Router } from 'express';
import { getDb } from '../db.js';
import { recordVersion } from '../vcs.js';

// Saved SQL scripts — named, reusable queries for the SQL editor. Stored in the
// app DB (not the target database), so they persist across sessions and survive
// switching connections. No secrets involved; plain CRUD.
const router = Router();

const clampName = (n) => String(n || '').trim().slice(0, 200);

// GET /scripts → all saved scripts (newest first). Optional ?connectionId filters
// to scripts authored against that connection plus connection-agnostic ones.
router.get('/', (req, res) => {
  try {
    const db = getDb();
    const cid = req.query.connectionId ? Number(req.query.connectionId) : null;
    const scripts = cid
      ? db.prepare('SELECT id, name, sql, connection_id, created_at, updated_at FROM saved_scripts WHERE connection_id IS NULL OR connection_id=? ORDER BY updated_at DESC').all(cid)
      : db.prepare('SELECT id, name, sql, connection_id, created_at, updated_at FROM saved_scripts ORDER BY updated_at DESC').all();
    res.json({ success: true, scripts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /scripts { name, sql, connectionId? } → { success, id }
router.post('/', (req, res) => {
  try {
    const name = clampName(req.body?.name);
    if (!name) return res.status(400).json({ success: false, error: 'name is required' });
    const sql = String(req.body?.sql || '');
    const cid = req.body?.connectionId != null ? Number(req.body.connectionId) : null;
    const db = getDb();
    const r = db.prepare('INSERT INTO saved_scripts (name, sql, connection_id) VALUES (?,?,?)')
      .run(name, sql, Number.isFinite(cid) ? cid : null);
    // Local history starts at the first save, so there is always something to
    // go back to — not only from the second edit onward.
    recordVersion(db, { scriptId: Number(r.lastInsertRowid), name, sql });
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /scripts/:id { name?, sql? } → { success }. Only provided fields change.
router.put('/:id', (req, res) => {
  try {
    const db = getDb();
    const existing = db.prepare('SELECT id, name, sql FROM saved_scripts WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Script not found' });
    // Snapshot what is about to be overwritten. recordVersion is a no-op when
    // the text has not changed, so a reflexive Ctrl+S adds nothing.
    recordVersion(db, { scriptId: existing.id, name: existing.name, sql: existing.sql });
    const name = req.body?.name !== undefined ? clampName(req.body.name) : undefined;
    if (name === '') return res.status(400).json({ success: false, error: 'name cannot be empty' });
    const sql = req.body?.sql !== undefined ? String(req.body.sql) : undefined;
    db.prepare(`UPDATE saved_scripts SET name=COALESCE(?, name), sql=COALESCE(?, sql), updated_at=datetime('now') WHERE id=?`)
      .run(name ?? null, sql ?? null, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /scripts/:id → { success }
router.delete('/:id', (req, res) => {
  try {
    getDb().prepare('DELETE FROM saved_scripts WHERE id=?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

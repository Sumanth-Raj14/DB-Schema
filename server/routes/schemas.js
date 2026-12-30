import { Router } from 'express';
import { getDb } from '../db.js';

const router = Router();

// Resolve (or create) a schema row by name, returning its id.
function schemaId(db, name) {
  const existing = db.prepare('SELECT id FROM schemas WHERE name=?').get(name);
  if (existing) return existing.id;
  return db.prepare('INSERT INTO schemas (name) VALUES (?)').run(name).lastInsertRowid;
}

// List all schemas with their version counts.
router.get('/', (req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare(`
      SELECT s.id, s.name, s.created_at, s.updated_at,
             (SELECT COUNT(*) FROM schema_versions v WHERE v.schema_id = s.id) AS versionCount
      FROM schemas s ORDER BY s.updated_at DESC
    `).all();
    res.json({ success: true, schemas: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Save a new immutable version. Body: { doc, message?, author? }.
router.post('/:name/versions', (req, res) => {
  try {
    const { doc, message = '', author = '' } = req.body;
    if (doc == null) return res.status(400).json({ success: false, error: 'doc is required' });
    const docStr = typeof doc === 'string' ? doc : JSON.stringify(doc);
    const db = getDb();
    const sid = schemaId(db, req.params.name);
    const r = db.prepare('INSERT INTO schema_versions (schema_id, message, author, doc) VALUES (?,?,?,?)')
      .run(sid, String(message), String(author), docStr);
    db.prepare(`UPDATE schemas SET updated_at=datetime('now') WHERE id=?`).run(sid);
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Upsert the mutable working document (continuous sync, not a version). `base` is the
// revision the sender's copy came from: a copy that someone else (another `writer`) has
// saved since then is not written over. The sender's own save, its reply lost, is.
router.put('/:name/working', (req, res) => {
  try {
    const { doc, base = null, writer = null } = req.body;
    if (doc == null) return res.status(400).json({ success: false, error: 'doc is required' });
    const docStr = typeof doc === 'string' ? doc : JSON.stringify(doc);
    const db = getDb();
    const sid = schemaId(db, req.params.name);
    const { changes } = db.prepare(`UPDATE schemas SET working_doc=?, working_rev=working_rev+1, working_writer=?, updated_at=datetime('now')
      WHERE id=? AND (working_doc IS NULL OR ? IS NULL OR working_rev=? OR working_writer=?)`).run(docStr, writer, sid, base, base, writer);
    const row = db.prepare('SELECT working_doc, working_rev FROM schemas WHERE id=?').get(sid);
    if (!changes) {
      return res.status(409).json({ success: false, code: 'CONFLICT', error: 'The model has been saved since your copy was loaded', rev: row.working_rev, doc: JSON.parse(row.working_doc) });
    }
    res.json({ success: true, rev: row.working_rev });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Fetch the working document.
router.get('/:name/working', (req, res) => {
  try {
    const db = getDb();
    const s = db.prepare('SELECT working_doc, working_rev, working_writer, updated_at FROM schemas WHERE name=?').get(req.params.name);
    if (!s || !s.working_doc) return res.status(404).json({ success: false, error: 'No working document', rev: 0 });
    res.json({ success: true, doc: JSON.parse(s.working_doc), rev: s.working_rev, writer: s.working_writer, updated_at: s.updated_at });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// List versions (metadata only) for a schema, newest first.
router.get('/:name/versions', (req, res) => {
  try {
    const db = getDb();
    const s = db.prepare('SELECT id FROM schemas WHERE name=?').get(req.params.name);
    if (!s) return res.json({ success: true, versions: [] });
    const versions = db.prepare(
      'SELECT id, message, author, created_at FROM schema_versions WHERE schema_id=? ORDER BY id DESC'
    ).all(s.id);
    res.json({ success: true, versions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Fetch a single version's full document.
router.get('/:name/versions/:id', (req, res) => {
  try {
    const db = getDb();
    const s = db.prepare('SELECT id FROM schemas WHERE name=?').get(req.params.name);
    if (!s) return res.status(404).json({ success: false, error: 'Schema not found' });
    const v = db.prepare('SELECT id, message, author, doc, created_at FROM schema_versions WHERE schema_id=? AND id=?')
      .get(s.id, req.params.id);
    if (!v) return res.status(404).json({ success: false, error: 'Version not found' });
    res.json({ success: true, version: { ...v, doc: JSON.parse(v.doc) } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Latest version document for a schema.
router.get('/:name/latest', (req, res) => {
  try {
    const db = getDb();
    const s = db.prepare('SELECT id FROM schemas WHERE name=?').get(req.params.name);
    if (!s) return res.status(404).json({ success: false, error: 'Schema not found' });
    const v = db.prepare('SELECT id, doc, created_at FROM schema_versions WHERE schema_id=? ORDER BY id DESC LIMIT 1').get(s.id);
    if (!v) return res.status(404).json({ success: false, error: 'No versions yet' });
    res.json({ success: true, version: { ...v, doc: JSON.parse(v.doc) } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/:name/versions/:id', (req, res) => {
  try {
    const db = getDb();
    const s = db.prepare('SELECT id FROM schemas WHERE name=?').get(req.params.name);
    if (!s) return res.status(404).json({ success: false, error: 'Schema not found' });
    db.prepare('DELETE FROM schema_versions WHERE schema_id=? AND id=?').run(s.id, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

import { Router } from 'express';
import { getDb } from '../db.js';
import { sanitizeItem } from '../../src/utils/projects.js';

// Projects kept on the server, so everyone who uses it shares the same forms,
// reports, scripts and queries. Items pass through the same sanitiser as local
// ones: a project says which connection it uses, never how to sign in to it.
const router = Router();
const MAX_ITEM = 5e6;

const wrap = (work) => (req, res) => {
  try { work(req, res); } catch (err) {
    const taken = /UNIQUE/.test(err.message);
    res.status(taken ? 409 : 500).json({ success: false, error: taken ? 'That name is already in use.' : err.message });
  }
};
const nameOf = (v) => String(typeof v === 'string' ? v : '').trim().slice(0, 200);
const itemOf = (r) => ({ id: String(r.id), kind: r.kind, name: r.name, payload: JSON.parse(r.payload), version: r.version });
const missing = (res, what) => res.status(404).json({ success: false, error: `${what} not found` });
const project = (id) => getDb().prepare('SELECT id, name FROM projects WHERE id=?').get(id);

router.get('/', wrap((_req, res) => {
  const db = getDb();
  const items = db.prepare('SELECT * FROM project_items ORDER BY kind, name').all();
  res.json({ success: true, projects: db.prepare('SELECT id, name FROM projects ORDER BY name').all().map((p) => ({ id: String(p.id), name: p.name, items: items.filter((i) => i.project_id === p.id).map(itemOf) })) });
}));

router.post('/', wrap((req, res) => {
  const name = nameOf(req.body?.name);
  if (!name) return res.status(400).json({ success: false, error: 'name is required' });
  const r = getDb().prepare('INSERT INTO projects (name) VALUES (?)').run(name);
  res.json({ success: true, project: { id: String(r.lastInsertRowid), name, items: [] } });
}));

router.put('/:id', wrap((req, res) => {
  const name = nameOf(req.body?.name);
  if (!name) return res.status(400).json({ success: false, error: 'name is required' });
  if (!project(req.params.id)) return missing(res, 'Project');
  getDb().prepare('UPDATE projects SET name=? WHERE id=?').run(name, req.params.id);
  res.json({ success: true });
}));

router.delete('/:id', wrap((req, res) => {
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM project_items WHERE project_id=?').run(req.params.id);
    db.prepare('DELETE FROM projects WHERE id=?').run(req.params.id);
  })();
  res.json({ success: true });
}));

/** The item in the request, ready to store, or null once the reply says why not. */
function readItem(req, res) {
  const item = sanitizeItem({ ...req.body, id: undefined });
  if (!item) { res.status(400).json({ success: false, error: 'An item needs a name and a known kind.' }); return null; }
  const payload = JSON.stringify(item.payload);
  if (payload.length > MAX_ITEM) { res.status(413).json({ success: false, error: 'That item is too large to store.' }); return null; }
  return { ...item, name: item.name.slice(0, 200), payload };
}

router.post('/:id/items', wrap((req, res) => {
  if (!project(req.params.id)) return missing(res, 'Project');
  const item = readItem(req, res);
  if (!item) return;
  const db = getDb();
  const r = db.prepare('INSERT INTO project_items (project_id, kind, name, payload) VALUES (?,?,?,?)').run(req.params.id, item.kind, item.name, item.payload);
  res.json({ success: true, item: itemOf(db.prepare('SELECT * FROM project_items WHERE id=?').get(r.lastInsertRowid)) });
}));

router.put('/:id/items/:item', wrap((req, res) => {
  const db = getDb();
  const find = () => db.prepare('SELECT * FROM project_items WHERE id=? AND project_id=?').get(req.params.item, req.params.id);
  const now = find();
  if (!now) return missing(res, 'Item');
  // Two people can have the same form open; the second save must not undo the first unseen.
  if (req.body?.version !== undefined && Number(req.body.version) !== now.version) return res.status(409).json({ success: false, code: 'CHANGED', error: 'Someone else has saved this since you opened it.' });
  const item = readItem({ body: { ...req.body, kind: now.kind } }, res);
  if (!item) return;
  db.prepare("UPDATE project_items SET name=?, payload=?, version=version+1, updated_at=datetime('now') WHERE id=?").run(item.name, item.payload, now.id);
  res.json({ success: true, item: itemOf(find()) });
}));

router.delete('/:id/items/:item', wrap((req, res) => {
  getDb().prepare('DELETE FROM project_items WHERE id=? AND project_id=?').run(req.params.item, req.params.id);
  res.json({ success: true });
}));

export default router;

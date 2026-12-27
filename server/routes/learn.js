import { Router } from 'express';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Read-only SQL sandbox for the in-app Learn tutorials. Runs learner SQL against
// the seeded teaching DB (data/learn.db) — opened readonly so writes are
// impossible — and only SELECT/WITH statements are accepted (defense in depth).
const router = Router();
const __dirname = dirname(fileURLToPath(import.meta.url));
// __dirname is server/routes → up two levels to the project, then data/learn.db.
const LEARN_DB = join(__dirname, '..', '..', 'data', 'learn.db');

let db;
function getLearnDb() {
  if (!db) db = new Database(LEARN_DB, { readonly: true, fileMustExist: true });
  return db;
}

// POST /query { sql } → { success, rows, fields } | { success:false, error }
router.post('/query', (req, res) => {
  const sql = String(req.body?.sql || '').trim();
  if (!sql) return res.status(400).json({ success: false, error: 'SQL is required' });
  // Only read statements — the tutorials never mutate. readonly DB already blocks
  // writes; this gives a clearer message than a driver error.
  if (!/^\(*\s*(select|with)\b/i.test(sql)) {
    return res.json({ success: false, error: 'Only SELECT / WITH queries are allowed in the tutorial sandbox.' });
  }
  try {
    const rows = getLearnDb().prepare(sql).all();
    const fields = rows.length ? Object.keys(rows[0]) : [];
    res.json({ success: true, rows, fields, rowCount: rows.length });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

export default router;

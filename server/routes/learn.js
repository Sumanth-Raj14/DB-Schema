import { Router } from 'express';
import { runSandboxed } from '../sandboxRunner.js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Read-only SQL sandbox for the in-app Learn tutorials. Runs learner SQL against
// the seeded teaching DB (data/learn.db) — opened readonly so writes are
// impossible — and only SELECT/WITH statements are accepted (defense in depth).
const router = Router();
const __dirname = dirname(fileURLToPath(import.meta.url));
// __dirname is server/routes → up two levels to the project, then data/learn.db.
const LEARN_DB = join(__dirname, '..', '..', 'data', 'learn.db');

// POST /query { sql } → { success, rows, fields } | { success:false, error }
router.post('/query', async (req, res) => {
  const sql = String(req.body?.sql || '').trim();
  if (!sql) return res.status(400).json({ success: false, error: 'SQL is required' });
  // Only read statements — the tutorials never mutate. readonly DB already blocks
  // writes; this gives a clearer message than a driver error.
  if (!/^\(*\s*(select|with)\b/i.test(sql)) {
    return res.json({ success: false, error: 'Only SELECT / WITH queries are allowed in the tutorial sandbox.' });
  }
  const { rows, fields, error } = await runSandboxed({ kind: 'query', path: LEARN_DB, sql });
  if (error) return res.json({ success: false, error });
  res.json({ success: true, rows, fields, rowCount: rows.length });
});

export default router;

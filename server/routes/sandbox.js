import { Router } from 'express';
import Database from 'better-sqlite3';
import { seedDatabase } from '../../scripts/seed-learn-db.mjs';
import { compareResults } from '../../src/learn/checkResult.js';

// Writable, disposable SQL sandbox for the hands-on lessons (INSERT/UPDATE/DELETE/
// CREATE/ALTER/transactions). STATELESS + isolated: every request spins fresh
// in-memory DBs seeded with identical data, applies the SQL, then discards them —
// so writes never touch real data and no state leaks between users/requests.
// Grading is by EFFECT: run the learner's SQL and the solution against separate
// fresh DBs, then compare what a verify query sees afterwards.
const router = Router();

// ATTACH is the only way :memory: SQL could reach the filesystem — block it.
const blockedStatement = (sql) => (/\bATTACH\b/i.test(sql) ? 'ATTACH is not allowed in the sandbox.' : null);

function freshDb() {
  const db = new Database(':memory:');
  seedDatabase(db);
  return db;
}

// Apply arbitrary (multi-statement) SQL to a fresh DB, then run verifySql.
// Returns { rows, fields } or { error }.
function applyAndVerify(sql, verifySql) {
  const db = freshDb();
  try {
    db.exec(String(sql || ''));
    const rows = verifySql ? db.prepare(verifySql).all() : [];
    return { rows, fields: rows.length ? Object.keys(rows[0]) : [] };
  } catch (e) {
    return { error: e.message };
  } finally {
    db.close();
  }
}

// POST /grade { userSql, solutionSql, verifySql, orderMatters? }
// → { success, correct, reason, userRows, userFields, expectedRows, expectedFields, error? }
router.post('/grade', (req, res) => {
  try {
    const { userSql, solutionSql, verifySql, orderMatters } = req.body || {};
    if (!String(userSql || '').trim()) return res.json({ success: false, error: 'Write some SQL first.' });
    if (!String(verifySql || '').trim()) return res.status(400).json({ success: false, error: 'verifySql is required' });
    const blocked = blockedStatement(String(userSql)) || blockedStatement(String(verifySql));
    if (blocked) return res.json({ success: true, correct: false, error: blocked, userRows: [], userFields: [], expectedRows: [], expectedFields: [] });

    const user = applyAndVerify(userSql, verifySql);
    if (user.error) {
      return res.json({ success: true, correct: false, error: user.error, userRows: [], userFields: [], expectedRows: [], expectedFields: [] });
    }
    const expected = applyAndVerify(solutionSql, verifySql);
    if (expected.error) {
      return res.status(500).json({ success: false, error: `Lesson solution failed: ${expected.error}` });
    }
    const cmp = compareResults(user.rows, expected.rows, { orderMatters: !!orderMatters });
    res.json({
      success: true,
      correct: cmp.correct,
      reason: cmp.reason,
      userRows: user.rows, userFields: user.fields,
      expectedRows: expected.rows, expectedFields: expected.fields,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;

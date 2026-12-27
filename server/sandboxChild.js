// The process sandboxRunner.js starts: does one job, answers, and is killed.
import Database from 'better-sqlite3';
import { seedDatabase } from '../scripts/seed-learn-db.mjs';

const ROW_LIMIT = 2000;

// Read-only query against a file. Stops at the cap instead of building the
// whole result first.
function query({ path, sql }) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  const rows = [];
  let truncated = false;
  for (const row of db.prepare(sql).iterate()) {
    if (rows.length >= ROW_LIMIT) { truncated = true; break; }
    rows.push(row);
  }
  return { rows, fields: Object.keys(rows[0] || {}), truncated };
}

// Run SQL against a fresh seeded copy, then read back what it left behind.
function applyAndVerify({ sql, verifySql }) {
  const db = new Database(':memory:');
  seedDatabase(db);
  db.exec(String(sql || ''));
  const rows = [];
  for (const row of db.prepare(verifySql).iterate()) {
    if (rows.length >= ROW_LIMIT) break;
    rows.push(row);
  }
  return { rows, fields: Object.keys(rows[0] || {}) };
}

process.once('message', (job) => {
  let result;
  try { result = job.kind === 'apply' ? applyAndVerify(job) : query(job); }
  catch (e) { result = { error: e.message }; }
  process.send(result);
});
process.send({ ready: true });

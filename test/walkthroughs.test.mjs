import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { walkthroughs } from '../src/learn/walkthroughs.js';
import { seedDatabase } from '../scripts/seed-learn-db.mjs';

// Private in-memory copy per process (byte-identical to data/learn.db) so parallel
// test files never contend on the shared file. See scripts/seed-learn-db.mjs.
const db = new Database(':memory:');
seedDatabase(db);

// Steps must be read-only: SELECT only, no write statements.
const WRITE_KEYWORD = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|TRUNCATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX)\b/i;

// SQL clauses, in the order a query grows. A walkthrough must build the goal
// query up one idea at a time, so the set of clauses a step uses may never
// shrink from one step to the next, and the final step must use strictly more
// clauses than the first (real progression, not the same query reworded).
const CLAUSES = { FROM: /\bFROM\b/i, JOIN: /\bJOIN\b/i, WHERE: /\bWHERE\b/i, 'GROUP BY': /\bGROUP\s+BY\b/i, HAVING: /\bHAVING\b/i, 'ORDER BY': /\bORDER\s+BY\b/i, LIMIT: /\bLIMIT\b/i };
const clauseSet = (sql) => new Set(Object.keys(CLAUSES).filter((c) => CLAUSES[c].test(sql)));

test('walkthrough ids are unique and each has the required shape', () => {
  const ids = new Set();
  for (const w of walkthroughs) {
    for (const field of ['id', 'title', 'goal']) {
      assert.ok(typeof w[field] === 'string' && w[field].length > 0, `${w.id}: missing ${field}`);
    }
    assert.match(w.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${w.id}: id must be kebab-case`);
    assert.ok(!ids.has(w.id), `duplicate walkthrough id: ${w.id}`);
    ids.add(w.id);
    assert.ok(Array.isArray(w.steps) && w.steps.length >= 4, `${w.id}: needs >=4 steps`);
    for (const s of w.steps) {
      for (const field of ['title', 'explain', 'sql']) {
        assert.ok(typeof s[field] === 'string' && s[field].length > 0, `${w.id}: step missing ${field}`);
      }
    }
  }
});

// Every step of every walkthrough must be a runnable read-only SELECT that
// returns at least one row against the seeded learn.db.
for (const w of walkthroughs) {
  w.steps.forEach((s, i) => {
    test(`step runs and returns rows: ${w.id} #${i + 1}`, () => {
      const sql = s.sql.trim();
      assert.match(sql, /^SELECT\b/i, `${w.id} #${i + 1}: must start with SELECT`);
      assert.doesNotMatch(sql, WRITE_KEYWORD, `${w.id} #${i + 1}: contains a write keyword`);
      let rows;
      assert.doesNotThrow(() => {
        rows = db.prepare(sql).all();
      }, `${w.id} #${i + 1} threw on execution`);
      assert.ok(Array.isArray(rows), `${w.id} #${i + 1} did not return an array`);
      assert.ok(rows.length >= 1, `${w.id} #${i + 1} returned no rows`);
    });
  });

  // Each step must genuinely build on the previous one: the SQL must change,
  // and no clause already introduced may disappear in a later step.
  test(`each step builds on the prior: ${w.id}`, () => {
    for (let i = 1; i < w.steps.length; i++) {
      const prevSql = w.steps[i - 1].sql.trim();
      const curSql = w.steps[i].sql.trim();
      assert.notEqual(curSql, prevSql, `${w.id} #${i + 1}: identical to previous step`);
      const prev = clauseSet(prevSql);
      const cur = clauseSet(curSql);
      for (const c of prev) {
        assert.ok(cur.has(c), `${w.id} #${i + 1}: dropped clause "${c}" from previous step`);
      }
    }
  });

  // The final step is the fully assembled goal query: it runs, returns rows,
  // and uses strictly more clauses than the first step (proving the walkthrough
  // built up to it rather than restating step one).
  test(`final assembled query runs: ${w.id}`, () => {
    const last = w.steps[w.steps.length - 1].sql;
    assert.doesNotThrow(() => {
      const rows = db.prepare(last).all();
      assert.ok(Array.isArray(rows) && rows.length >= 1, `${w.id}: final query returned no rows`);
    });
    const first = clauseSet(w.steps[0].sql);
    const final = clauseSet(last);
    for (const c of first) assert.ok(final.has(c), `${w.id}: final query lost first-step clause "${c}"`);
    assert.ok(final.size > first.size, `${w.id}: final query is no richer than the first step`);
  });
}

test.after(() => db.close());

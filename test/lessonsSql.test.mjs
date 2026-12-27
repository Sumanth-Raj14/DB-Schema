// Every lesson's SQL, executed the way the app executes it.
//
// A course whose answers do not run is worse than no course: the student assumes
// they are wrong. So read lessons go against data/learn.db exactly as
// /api/learn/query does, and write lessons go through a fresh seeded in-memory
// database exactly as /api/sandbox/grade does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lessons } from '../src/learn/lessons.js';
import { foundationLessons } from '../src/learn/lessonsFoundations.js';
import { advancedLessons } from '../src/learn/lessonsAdvanced.js';
import { seedDatabase } from '../scripts/seed-learn-db.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEARN_DB = join(ROOT, 'data', 'learn.db');
const ALL = [...lessons, ...foundationLessons, ...advancedLessons];

const readOnly = ALL.filter((l) => !l.sandbox);
const writeLessons = ALL.filter((l) => l.sandbox);

test('the curriculum is substantial and covers every track', () => {
  assert.ok(ALL.length >= 75, `expected a full course, found ${ALL.length} lessons`);
  const tracks = [...new Set(ALL.map((l) => l.track))];
  for (const t of ['Beginner', 'Foundations', 'Querying', 'Aggregation', 'Relationships', 'Design', 'Operations']) {
    assert.ok(tracks.includes(t), `no lessons in the ${t} track`);
  }
});

test('every lesson id is unique', () => {
  const seen = new Set();
  for (const l of ALL) {
    assert.equal(seen.has(l.id), false, `duplicate lesson id "${l.id}"`);
    seen.add(l.id);
  }
});

test('every lesson teaches, asks and can be hinted', () => {
  for (const l of ALL) {
    assert.ok(l.title?.trim(), `${l.id} has no title`);
    // The concept IS the teaching — a one-liner is not a lesson.
    assert.ok(l.concept && l.concept.length >= 120, `${l.id}: concept is too short to teach anything`);
    assert.ok(l.task?.trim(), `${l.id} has no task`);
    assert.ok(Array.isArray(l.hints) && l.hints.length >= 2, `${l.id} needs at least two hints`);
    assert.ok(l.solutionSql?.trim(), `${l.id} has no solution`);
  }
});

test('every read lesson runs against learn.db and returns rows', () => {
  const db = new Database(LEARN_DB, { readonly: true, fileMustExist: true });
  const broken = [];
  for (const l of readOnly) {
    try {
      const rows = db.prepare(l.solutionSql).all();
      // A lesson whose answer returns nothing cannot be graded by comparison.
      if (!rows.length) broken.push(`${l.id}: returns zero rows`);
    } catch (err) {
      broken.push(`${l.id}: ${err.message}`);
    }
  }
  db.close();
  assert.deepEqual(broken, [], `broken lessons:\n${broken.join('\n')}`);
});

test('every write lesson applies cleanly and its verify query sees the effect', () => {
  const broken = [];
  for (const l of writeLessons) {
    const db = new Database(':memory:');
    try {
      seedDatabase(db);
      db.exec(l.solutionSql);
      assert.ok(l.verifySql?.trim(), `${l.id} is a write lesson with no verifySql`);
      const rows = db.prepare(l.verifySql).all();
      if (!rows.length) broken.push(`${l.id}: verify query returns nothing after the write`);
    } catch (err) {
      broken.push(`${l.id}: ${err.message}`);
    } finally {
      db.close();
    }
  }
  assert.deepEqual(broken, [], `broken write lessons:\n${broken.join('\n')}`);
});

test('a write lesson actually changes something the verify query can see', () => {
  // Guards against a "write" lesson that quietly writes nothing: the verify
  // result must differ between an untouched database and one the solution ran on.
  const same = [];
  for (const l of writeLessons) {
    const before = new Database(':memory:');
    const after = new Database(':memory:');
    try {
      seedDatabase(before);
      seedDatabase(after);
      after.exec(l.solutionSql);
      let baseline;
      try {
        baseline = JSON.stringify(before.prepare(l.verifySql).all());
      } catch {
        // The verify query names something the lesson creates — that IS a change.
        continue;
      }
      const changed = JSON.stringify(after.prepare(l.verifySql).all());
      // A ROLLBACK lesson deliberately leaves the data identical; it says so.
      if (baseline === changed && !/rollback/i.test(l.solutionSql)) same.push(l.id);
    } finally {
      before.close();
      after.close();
    }
  }
  assert.deepEqual(same, [], `write lessons with no visible effect: ${same.join(', ')}`);
});

test('read lessons never contain a write statement', () => {
  const writes = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE)\b/i;
  for (const l of readOnly) {
    assert.equal(writes.test(l.solutionSql), false,
      `${l.id} writes but is not marked sandbox: true — the read-only sandbox will refuse it`);
  }
});

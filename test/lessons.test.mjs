import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { lessons } from '../src/learn/lessons.js';
import { seedDatabase } from '../scripts/seed-learn-db.mjs';

// Seed a private in-memory copy per test process (byte-identical to data/learn.db
// via the deterministic LCG seed) so parallel test files never contend on the
// shared file — a readonly open of a file another process is touching can throw
// SQLITE_CANTOPEN. See scripts/seed-learn-db.mjs.
const db = new Database(':memory:');
seedDatabase(db);

// Aggregate-only lessons legitimately return a single summary row (>=1), so the
// >=1 check covers them too. Nothing here should return zero rows.

const TRACKS = ['Beginner', 'Intermediate', 'Advanced'];
const ALL_TRACKS = [...TRACKS, 'Hands-on'];

// Read-only lessons (everything except the writable Hands-on sandbox lessons).
const readLessons = lessons.filter((l) => !l.sandbox);
const handsOn = lessons.filter((l) => l.sandbox);

// Reject anything that could write to the DB. Solutions must be SELECT/WITH only.
const WRITE_KEYWORD = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|TRUNCATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX)\b/i;

test('every lesson has the required fields and unique ids', () => {
  const ids = new Set();
  for (const l of lessons) {
    for (const field of ['id', 'title', 'concept', 'task', 'solutionSql']) {
      assert.ok(typeof l[field] === 'string' && l[field].length > 0, `${l.id}: missing ${field}`);
    }
    assert.ok(Array.isArray(l.hints) && l.hints.length >= 1, `${l.id}: hints must be a non-empty array`);
    assert.ok(ALL_TRACKS.includes(l.track), `${l.id}: track must be one of ${ALL_TRACKS.join(', ')}`);
    assert.equal(typeof l.orderMatters, 'boolean', `${l.id}: orderMatters must be a boolean`);
    assert.ok(!ids.has(l.id), `duplicate id: ${l.id}`);
    ids.add(l.id);
  }
});

test('every read-lesson solutionSql is read-only (SELECT/WITH, no write statements)', () => {
  for (const l of readLessons) {
    const sql = l.solutionSql.trim();
    assert.match(sql, /^(SELECT|WITH)\b/i, `${l.id}: must start with SELECT or WITH`);
    assert.doesNotMatch(sql, WRITE_KEYWORD, `${l.id}: contains a write keyword`);
  }
});

test('orderMatters=true lessons actually order their output', () => {
  for (const l of lessons) {
    if (l.orderMatters) {
      assert.match(l.solutionSql, /ORDER BY/i, `${l.id}: orderMatters=true but no ORDER BY`);
    }
  }
});

test('all three difficulty tracks are present', () => {
  const present = new Set(lessons.map((l) => l.track));
  for (const track of TRACKS) {
    assert.ok(present.has(track), `no lessons in track: ${track}`);
  }
});

for (const l of readLessons) {
  test(`solutionSql runs and returns rows: ${l.id}`, () => {
    let rows;
    assert.doesNotThrow(() => {
      rows = db.prepare(l.solutionSql).all();
    }, `${l.id} threw on execution`);
    assert.ok(Array.isArray(rows), `${l.id} did not return an array`);
    assert.ok(rows.length >= 1, `${l.id} returned no rows`);
  });
}

// Task-specific solve checks: prove each concept lesson actually uses (and
// produces) what its task requires, not just that it runs.
const byId = Object.fromEntries(lessons.map((l) => [l.id, l]));

test('CTE lessons use a WITH clause', () => {
  for (const id of ['cte-basic', 'multi-cte']) {
    assert.match(byId[id].solutionSql.trim(), /^WITH\b/i, `${id}: must use WITH`);
  }
});

test('window-function lessons use OVER()', () => {
  for (const id of ['row-number-top-per-group', 'rank-customers', 'running-total', 'avg-partition']) {
    assert.match(byId[id].solutionSql, /OVER\s*\(/i, `${id}: must use a window OVER() clause`);
  }
});

test('left-join lesson actually produces NULL right-side rows', () => {
  const rows = db.prepare(byId['left-join'].solutionSql).all();
  const nullRows = rows.filter((r) => r.total === null && r.status === null);
  assert.ok(nullRows.length >= 1, 'left-join produced no NULL rows (customers with no cancelled order)');
});

test('coalesce lesson replaces NULL totals with 0', () => {
  const rows = db.prepare(byId['coalesce-nulls'].solutionSql).all();
  assert.ok(rows.some((r) => r.cancelled_total === 0), 'coalesce produced no 0 (all NULLs?)');
  assert.ok(!rows.some((r) => r.cancelled_total === null), 'coalesce left a NULL total');
});

// ---------------------------------------------------------------------------
// Hands-on track: writable, effect-graded lessons.
// ---------------------------------------------------------------------------

test("the 'Hands-on' track exists alongside the three difficulty tracks", () => {
  const present = new Set(lessons.map((l) => l.track));
  for (const track of ALL_TRACKS) {
    assert.ok(present.has(track), `no lessons in track: ${track}`);
  }
});

test('there is at least one hands-on lesson', () => {
  assert.ok(handsOn.length >= 1, 'expected hands-on (sandbox) lessons');
});

test('every hands-on lesson has track:Hands-on, sandbox:true, and a verifySql', () => {
  const ids = new Set();
  for (const l of handsOn) {
    assert.equal(l.track, 'Hands-on', `${l.id}: track must be 'Hands-on'`);
    assert.equal(l.sandbox, true, `${l.id}: sandbox must be true`);
    assert.ok(typeof l.verifySql === 'string' && l.verifySql.length > 0, `${l.id}: missing verifySql`);
    assert.ok(!ids.has(l.id), `duplicate hands-on id: ${l.id}`);
    ids.add(l.id);
  }
});

for (const l of handsOn) {
  test(`hands-on solutionSql applies and verifySql runs on a fresh seeded DB: ${l.id}`, () => {
    const mem = new Database(':memory:');
    try {
      seedDatabase(mem);
      // Capture the pre-write verifySql result so we can prove the solution's
      // write actually changed something a no-op/wrong answer would not.
      const before = JSON.stringify(mem.prepare(l.verifySql).all());
      assert.doesNotThrow(() => mem.exec(l.solutionSql), `${l.id}: solutionSql threw`);
      let rows;
      assert.doesNotThrow(() => {
        rows = mem.prepare(l.verifySql).all();
      }, `${l.id}: verifySql threw`);
      assert.ok(Array.isArray(rows), `${l.id}: verifySql did not return an array`);
      // The write must be observable through verifySql: a correct answer is
      // distinguishable from a no-op (the DELETE lesson's group counts change,
      // the DDL lessons' object appears, the UPDATE lesson's count changes...).
      assert.notEqual(JSON.stringify(rows), before, `${l.id}: verifySql result is identical before and after solutionSql (write is a no-op or unobserved)`);
    } finally {
      mem.close();
    }
  });
}

test('every lesson track has a quiz, and every question can be answered', async () => {
  const { quizzes } = await import('../src/learn/quizzes.js');
  const { TRACK_ORDER } = await import('../src/learn/tracks.js');
  const { foundationLessons } = await import('../src/learn/lessonsFoundations.js');
  const { advancedLessons } = await import('../src/learn/lessonsAdvanced.js');
  const { lessons: core } = await import('../src/learn/lessons.js');

  const used = new Set([...core, ...foundationLessons, ...advancedLessons].map((l) => l.track));
  assert.deepEqual([...used].sort(), [...TRACK_ORDER].sort(), 'lesson tracks and TRACK_ORDER must match');
  assert.deepEqual(quizzes.map((q) => q.track).sort(), [...TRACK_ORDER].sort(), 'one quiz per track');

  const questions = quizzes.flatMap((q) => q.questions);
  assert.equal(new Set(questions.map((x) => x.id)).size, questions.length, 'question ids must be unique');
  for (const x of questions) {
    assert.ok(Number.isInteger(x.answer) && x.answer >= 0 && x.answer < x.options.length, x.id);
    assert.equal(new Set(x.options).size, x.options.length, `${x.id}: options must differ`);
  }
});

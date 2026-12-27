import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExport, parseImport, mergeProgress } from '../src/learn/progressIO.js';

test('buildExport tags the file and serializes Sets to arrays', () => {
  const out = buildExport({ progress: new Set(['a', 'b']), quizResults: { Beginner: { percent: 80 } }, review: new Set(['c']) }, '2026-01-01');
  assert.equal(out.app, 'plc-schema-learn');
  assert.equal(out.version, 1);
  assert.equal(out.exportedAt, '2026-01-01');
  assert.deepEqual(out.progress, ['a', 'b']);
  assert.deepEqual(out.review, ['c']);
  assert.deepEqual(out.quizResults, { Beginner: { percent: 80 } });
});

test('buildExport round-trips through parseImport', () => {
  const out = buildExport({ progress: ['x'], quizResults: {}, review: [] });
  const back = parseImport(JSON.parse(JSON.stringify(out)));
  assert.deepEqual(back.progress, ['x']);
  assert.deepEqual(back.review, []);
});

test('parseImport rejects foreign or malformed files', () => {
  assert.throws(() => parseImport(null), /valid progress file/);
  assert.throws(() => parseImport({ app: 'something-else' }), /valid progress file/);
  assert.throws(() => parseImport('a string'), /valid progress file/);
});

test('parseImport tolerates missing / wrong-typed fields', () => {
  const r = parseImport({ app: 'plc-schema-learn' });
  assert.deepEqual(r.progress, []);
  assert.deepEqual(r.review, []);
  assert.deepEqual(r.quizResults, {});
  const r2 = parseImport({ app: 'plc-schema-learn', quizResults: ['nope'], progress: 'nope' });
  assert.deepEqual(r2.quizResults, {}); // array is not a results object
  assert.deepEqual(r2.progress, []);
});

test('mergeProgress unions lessons and review, never losing ground', () => {
  const m = mergeProgress(
    { progress: new Set(['a']), quizResults: {}, review: new Set(['r1']) },
    { progress: ['a', 'b'], quizResults: {}, review: ['r2'] },
  );
  assert.deepEqual([...m.progress].sort(), ['a', 'b']);
  assert.deepEqual([...m.review].sort(), ['r1', 'r2']);
});

test('mergeProgress keeps the higher quiz score per track', () => {
  const m = mergeProgress(
    { progress: [], quizResults: { Beginner: { percent: 60, passed: false }, Advanced: { percent: 90 } }, review: [] },
    { progress: [], quizResults: { Beginner: { percent: 80, passed: true }, Intermediate: { percent: 50 } }, review: [] },
  );
  assert.equal(m.quizResults.Beginner.percent, 80); // incoming higher wins
  assert.equal(m.quizResults.Advanced.percent, 90); // current-only kept
  assert.equal(m.quizResults.Intermediate.percent, 50); // incoming-only added
});

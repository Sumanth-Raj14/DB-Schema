import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareResults } from '../src/learn/checkResult.js';

test('equal sets in different order -> correct (orderMatters false)', () => {
  const a = [{ id: 1, name: 'x' }, { id: 2, name: 'y' }];
  const b = [{ id: 2, name: 'y' }, { id: 1, name: 'x' }];
  const r = compareResults(a, b);
  assert.equal(r.correct, true);
  assert.equal(r.reason, 'Correct!');
});

test('different order -> incorrect when orderMatters true', () => {
  const a = [{ id: 1 }, { id: 2 }];
  const b = [{ id: 2 }, { id: 1 }];
  const r = compareResults(a, b, { orderMatters: true });
  assert.equal(r.correct, false);
  assert.equal(r.reason, 'Row values differ');
});

test('wrong row count -> incorrect', () => {
  const a = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const b = [{ id: 1 }, { id: 2 }];
  const r = compareResults(a, b);
  assert.equal(r.correct, false);
  assert.equal(r.reason, 'Expected 2 rows but got 3');
});

test('missing column -> incorrect + reason', () => {
  const a = [{ id: 1 }];
  const b = [{ id: 1, price: 9.99 }];
  const r = compareResults(a, b);
  assert.equal(r.correct, false);
  assert.equal(r.reason, 'Missing column: price');
});

test('10 vs 10.0 numeric equal -> correct', () => {
  assert.equal(compareResults([{ n: 10 }], [{ n: 10.0 }]).correct, true);
  // string form exercises the normalizer, not JS literal collapsing
  assert.equal(compareResults([{ n: '10.0' }], [{ n: 10 }]).correct, true);
});

test('empty vs empty -> correct', () => {
  assert.equal(compareResults([], []).correct, true);
  assert.equal(compareResults(null, null).correct, true);
});

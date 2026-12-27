// Mapping a schema diff onto diagram tints. The list view already told you
// WHAT differs; these make the diagram show WHERE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareTints, compareSummary, unchangedTables, COMPARE_COLORS, COMPARE_LEGEND,
} from '../src/utils/erdCompare.js';
import { compareSchemas } from '../src/utils/schemaCompare.js';

const table = (name, cols) => ({
  name, schema: 'main', kind: 'table',
  columns: cols.map((c, i) => ({ name: c, type: 'text', ordinal: i, nullable: true })),
  primaryKey: [], foreignKeys: [], indices: [], uniques: [], checks: [],
});

test('tints come out of a real compareSchemas result, not a hand-built shape', () => {
  const source = [table('customers', ['id', 'email']), table('orders', ['id']), table('carts', ['id'])];
  const target = [table('customers', ['id', 'email']), table('orders', ['id', 'total']), table('legacy', ['id'])];

  const diff = compareSchemas(source, target);
  const tints = compareTints(diff);

  assert.equal(tints.carts, COMPARE_COLORS.added, 'carts exists only in source');
  assert.equal(tints.legacy, COMPARE_COLORS.removed, 'legacy exists only in target');
  assert.equal(tints.orders, COMPARE_COLORS.changed, 'orders gained a column');
  assert.equal(tints.customers, undefined, 'an identical table must stay untinted');
});

test('identical tables are never tinted — the unchanged majority stays quiet', () => {
  const same = [table('a', ['id']), table('b', ['id'])];
  const tints = compareTints(compareSchemas(same, same));
  assert.deepEqual(tints, {});
});

test('compareTints handles both string and object entries', () => {
  const tints = compareTints({ added: ['byName'], removed: [{ name: 'byObject' }], changed: [] });
  assert.equal(tints.byName, COMPARE_COLORS.added);
  assert.equal(tints.byObject, COMPARE_COLORS.removed);
});

test('compareTints survives a null or empty diff', () => {
  assert.deepEqual(compareTints(null), {});
  assert.deepEqual(compareTints({}), {});
  assert.deepEqual(compareTints({ added: [null, { }], removed: null }), {});
});

test('compareSummary says "identical" rather than printing three zeroes', () => {
  assert.equal(compareSummary({ added: [], removed: [], changed: [] }), 'Schemas are identical');
  assert.equal(compareSummary(null), '');
});

test('compareSummary counts only the non-zero categories', () => {
  const s = compareSummary({ added: [1, 2], removed: [], changed: [3] });
  assert.match(s, /2 only here/);
  assert.match(s, /1 changed/);
  assert.doesNotMatch(s, /only there/, 'a zero category must not be listed');
});

test('unchangedTables returns what the diff did not touch', () => {
  const diff = { added: [{ name: 'x' }], removed: [], changed: [{ name: 'y' }] };
  const un = unchangedTables(diff, ['x', 'y', 'z', 'w']);
  assert.deepEqual([...un].sort(), ['w', 'z']);
});

test('every legend entry has a colour that some status actually uses', () => {
  assert.ok(COMPARE_LEGEND.length >= 3);
  for (const row of COMPARE_LEGEND) {
    assert.ok(row.label?.trim(), `${row.status} has no label`);
    assert.equal(row.color, COMPARE_COLORS[row.status], `${row.status} legend colour drifted from the tint`);
  }
  assert.equal(COMPARE_COLORS.identical, null, 'identical must have no colour');
});

test('the three status colours are distinguishable from each other', () => {
  const used = COMPARE_LEGEND.map((r) => r.color);
  assert.equal(new Set(used).size, used.length, 'two statuses share a colour');
});

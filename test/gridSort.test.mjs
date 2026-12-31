// Multi-column sort and frozen columns. The grid could only sort by one
// column, so "country, then name within it" was not expressible at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nextSort, sortPosition, sortDirection, describeSort,
  frozenOffsets, frozenWidth, MAX_SORT_COLUMNS,
} from '../src/utils/gridSort.js';

/* ── click behaviour ───────────────────────────────────────────────────── */

test('a plain click sorts by that column alone', () => {
  assert.deepEqual(nextSort([], 'name'), [{ col: 'name', dir: 'ASC' }]);
});

test('a plain click on a different column REPLACES the sort', () => {
  // This is what a single-sort grid always did, and it must stay the default —
  // otherwise every stray click silently deepens the sort.
  const after = nextSort([{ col: 'name', dir: 'ASC' }], 'city');
  assert.deepEqual(after, [{ col: 'city', dir: 'ASC' }]);
});

test('a plain click cycles ASC then DESC then off', () => {
  let s = nextSort([], 'name');
  assert.equal(s[0].dir, 'ASC');
  s = nextSort(s, 'name');
  assert.equal(s[0].dir, 'DESC');
  s = nextSort(s, 'name');
  assert.deepEqual(s, [], 'a third click clears the sort');
});

test('shift-click ADDS a column after the existing ones', () => {
  const s = nextSort(nextSort([], 'country'), 'name', { additive: true });
  assert.deepEqual(s, [{ col: 'country', dir: 'ASC' }, { col: 'name', dir: 'ASC' }]);
});

test('shift-click on an already-sorted column cycles it in place', () => {
  let s = [{ col: 'country', dir: 'ASC' }, { col: 'name', dir: 'ASC' }];
  s = nextSort(s, 'country', { additive: true });
  assert.deepEqual(s, [{ col: 'country', dir: 'DESC' }, { col: 'name', dir: 'ASC' }],
    'it must keep its position, not jump to the end');
  s = nextSort(s, 'country', { additive: true });
  assert.deepEqual(s, [{ col: 'name', dir: 'ASC' }], 'cycling past DESC removes it');
});

test('the sort depth is capped', () => {
  let s = [];
  for (let i = 0; i < MAX_SORT_COLUMNS + 4; i++) s = nextSort(s, `c${i}`, { additive: true });
  assert.equal(s.length, MAX_SORT_COLUMNS);
});

test('position and direction are reported for the header badge', () => {
  const s = [{ col: 'a', dir: 'ASC' }, { col: 'b', dir: 'DESC' }];
  assert.equal(sortPosition(s, 'a'), 1);
  assert.equal(sortPosition(s, 'b'), 2);
  assert.equal(sortPosition(s, 'zzz'), 0, 'an unsorted column has no number');
  assert.equal(sortDirection(s, 'b'), 'DESC');
  assert.equal(sortDirection(s, 'zzz'), null);
});

test('describeSort reads as English', () => {
  assert.equal(describeSort([]), 'unsorted');
  assert.equal(
    describeSort([{ col: 'country', dir: 'ASC' }, { col: 'name', dir: 'DESC' }]),
    'country asc, then name desc',
  );
});

/* ── frozen columns ────────────────────────────────────────────────────── */

const COLS = ['id', 'name', 'city', 'note'];

test('frozen columns get cumulative left offsets', () => {
  const o = frozenOffsets(COLS, 2, { id: 60, name: 140 });
  assert.equal(o.id.left, 0);
  assert.equal(o.name.left, 60, 'the second pinned column sits after the first');
  assert.equal(o.city, undefined, 'unpinned columns get no offset');
});

test('the last frozen column is flagged so the edge can be drawn', () => {
  const o = frozenOffsets(COLS, 2, { id: 60, name: 140 });
  assert.equal(o.id.last, false);
  assert.equal(o.name.last, true);
});

test('a default width is used for columns with none', () => {
  const o = frozenOffsets(COLS, 2, {}, 100);
  assert.equal(o.name.left, 100);
});

test('frozenWidth is the total of the pinned block', () => {
  assert.equal(frozenWidth(COLS, 2, { id: 60, name: 140 }), 200);
  assert.equal(frozenWidth(COLS, 0), 0, 'nothing pinned means no offset');
});

test('a frozen count beyond the column list is clamped', () => {
  // Pinning every column would leave nothing to scroll.
  const o = frozenOffsets(COLS, 99, {}, 50);
  assert.equal(Object.keys(o).length, COLS.length);
  assert.equal(frozenWidth(COLS, 99, {}, 50), 200);
});

test('column objects are accepted as well as plain names', () => {
  const o = frozenOffsets([{ name: 'id' }, { name: 'x' }], 1, { id: 40 });
  assert.equal(o.id.left, 0);
});

test('a negative or absent frozen count is treated as none', () => {
  assert.deepEqual(frozenOffsets(COLS, -3), {});
  assert.deepEqual(frozenOffsets(COLS, undefined), {});
});

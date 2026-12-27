// Fixed-width import.
//
// The interesting behaviour is boundary detection: a person sees the columns
// instantly, and the rule that reproduces that has to survive short values,
// empty cells and a ragged last column.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sliceLine, detectSpans, fixedWidthToRows, formatSpans, parseSpans,
} from '../src/utils/fixedWidth.js';

const SAMPLE = [
  'ID    NAME          DEPT',
  '1     Ada           eng',
  '22    Grace Hopper  eng',
  '333   Alan          ops',
].join('\n');

/* ── slicing ───────────────────────────────────────────────────────────── */

test('a line is cut at the given positions', () => {
  assert.deepEqual(sliceLine('abcdef', [[0, 2], [2, 4], [4, null]]), ['ab', 'cd', 'ef']);
});

test('a null end means "to the end of the line"', () => {
  assert.deepEqual(sliceLine('ab   trailing text', [[0, 2], [5, null]]), ['ab', 'trailing text']);
});

test('a line shorter than the spans yields empty fields, not undefined', () => {
  // Ragged short lines are normal in these files; undefined would reach the
  // insert as the string "undefined".
  assert.deepEqual(sliceLine('ab', [[0, 2], [2, 6], [6, null]]), ['ab', '', '']);
});

test('trim can be turned off when the padding is significant', () => {
  assert.deepEqual(sliceLine('a   b', [[0, 4], [4, null]], { trim: false }), ['a   ', 'b']);
});

/* ── detection ─────────────────────────────────────────────────────────── */

test('boundaries are found where every line is blank', () => {
  const spans = detectSpans(SAMPLE.split('\n'));
  assert.equal(spans.length, 3);
  assert.deepEqual(spans[0], [0, 3], 'ID is three characters wide in the widest row (333)');
  assert.equal(spans[2][1], null, 'the last column runs to the end of the line');
});

test('a column is not split where only SOME lines are blank', () => {
  // "Grace Hopper" has a space in the middle. Splitting on "blank in most rows"
  // would cut the name column in two and shift every later column.
  const spans = detectSpans(SAMPLE.split('\n'));
  const [name] = fixedWidthToRows(SAMPLE).rows.map((r) => r.NAME);
  assert.equal(spans.length, 3);
  assert.equal(name, 'Ada');
  assert.equal(fixedWidthToRows(SAMPLE).rows[1].NAME, 'Grace Hopper');
});

test('a single blank column is padding, not a separator', () => {
  // minGap defaults to 2: one space occurs constantly inside text.
  const text = 'A B\n1 2';
  assert.equal(detectSpans(text.split('\n')).length, 1);
  assert.equal(detectSpans(text.split('\n'), { minGap: 1 }).length, 2);
});

test('an empty document detects nothing rather than throwing', () => {
  assert.deepEqual(detectSpans([]), []);
  assert.deepEqual(detectSpans(['', '   ']), []);
  assert.deepEqual(detectSpans(null), []);
});

test('a column that is empty on every data row still becomes a column', () => {
  // The header proves it exists even when no row in the sample fills it.
  const text = [
    'ID  MIDDLE  LAST',
    '1           Lovelace',
    '2           Hopper',
  ].join('\n');
  const { columns } = fixedWidthToRows(text);
  assert.deepEqual(columns, ['ID', 'MIDDLE', 'LAST']);
});

/* ── rows ──────────────────────────────────────────────────────────────── */

test('the sample parses into rows', () => {
  const { columns, rows } = fixedWidthToRows(SAMPLE);
  assert.deepEqual(columns, ['ID', 'NAME', 'DEPT']);
  assert.deepEqual(rows, [
    { ID: '1', NAME: 'Ada', DEPT: 'eng' },
    { ID: '22', NAME: 'Grace Hopper', DEPT: 'eng' },
    { ID: '333', NAME: 'Alan', DEPT: 'ops' },
  ]);
});

test('explicit spans override detection', () => {
  const { columns, rows } = fixedWidthToRows('abcdef\n123456', {
    spans: [[0, 3], [3, null]], headerRow: false,
  });
  assert.deepEqual(columns, ['column_1', 'column_2']);
  assert.deepEqual(rows[0], { column_1: 'abc', column_2: 'def' });
});

test('leading junk lines can be skipped', () => {
  // Report headers and rulers above the data are the norm in these files.
  const text = ['ACME LTD  PAGE 1', '', 'ID  NAME', '1   Ada'].join('\n');
  const { columns, rows } = fixedWidthToRows(text, { skipLines: 2 });
  assert.deepEqual(columns, ['ID', 'NAME']);
  assert.deepEqual(rows, [{ ID: '1', NAME: 'Ada' }]);
});

test('headerRow:false keeps the first line as data', () => {
  const { rows } = fixedWidthToRows('1   Ada\n2   Bob', { headerRow: false });
  assert.equal(rows.length, 2);
});

test('a duplicate header is suffixed rather than overwriting', () => {
  const { columns } = fixedWidthToRows('X   X\n1   2');
  assert.deepEqual(columns, ['X', 'X_2']);
});

test('CRLF line endings work', () => {
  const { rows } = fixedWidthToRows('ID  N\r\n1   a\r\n');
  assert.deepEqual(rows, [{ ID: '1', N: 'a' }]);
});

test('an empty document yields nothing', () => {
  assert.deepEqual(fixedWidthToRows(''), { columns: [], rows: [], spans: [] });
  assert.deepEqual(fixedWidthToRows('   \n\n'), { columns: [], rows: [], spans: [] });
});

/* ── the span notation people type ─────────────────────────────────────── */

test('spans round-trip through the 1-based text form', () => {
  // The user thinks in 1-based character positions; the code is 0-based.
  const spans = [[0, 6], [6, 20], [20, null]];
  assert.equal(formatSpans(spans), '1-6,7-20,21-');
  assert.deepEqual(parseSpans('1-6,7-20,21-'), spans);
});

test('whitespace and empty parts in the notation are tolerated', () => {
  assert.deepEqual(parseSpans(' 1-3 , 4-6 ,'), [[0, 3], [3, 6]]);
  assert.deepEqual(parseSpans(''), []);
});

test('a nonsensical range is refused with a readable message', () => {
  assert.throws(() => parseSpans('abc'), /not a column range/);
  assert.throws(() => parseSpans('10-4'), /ends before it starts/);
  assert.throws(() => parseSpans('0-4'), /start at 1/);
});

test('a file far longer than the engine call-stack limit still gets its spans', () => {
  // Math.max(...lengths) throws RangeError somewhere past ~120k lines.
  const lines = Array.from({ length: 200000 }, () => 'abc   def');
  assert.deepEqual(detectSpans(lines), [[0, 3], [6, null]]);
});

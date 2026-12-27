import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClipboardTable, looksLikeTable, planPaste, describePaste } from '../src/utils/clipboardTable.js';

// Excel puts tab-separated text on the clipboard, and quotes any cell holding a
// tab, newline or quote. Splitting on \t and \n works until someone copies an
// address with a comma and a line break in it, and then it shears the row
// silently — which is the failure worth testing for.

test('a plain block parses into rows and columns', () => {
  assert.deepEqual(parseClipboardTable('a\tb\nc\td'), [['a', 'b'], ['c', 'd']]);
});

test('Excel’s trailing newline is not an extra blank row', () => {
  assert.deepEqual(parseClipboardTable('a\tb\n'), [['a', 'b']]);
  assert.deepEqual(parseClipboardTable('a\tb\r\n'), [['a', 'b']]);
});

test('CRLF line endings are handled', () => {
  assert.deepEqual(parseClipboardTable('a\tb\r\nc\td\r\n'), [['a', 'b'], ['c', 'd']]);
});

test('a quoted cell may contain the delimiter', () => {
  assert.deepEqual(parseClipboardTable('"a\tb"\tc'), [['a\tb', 'c']]);
});

test('a quoted cell may contain a newline — the row does not break', () => {
  // The bug a naive split has: this is ONE row of two cells, not two rows.
  assert.deepEqual(parseClipboardTable('"12 High St\nLondon"\tUK'), [['12 High St\nLondon', 'UK']]);
});

test('a doubled quote inside a quoted cell is one literal quote', () => {
  assert.deepEqual(parseClipboardTable('"say ""hi"""\tx'), [['say "hi"', 'x']]);
});

test('a quote that is not at the start of a cell is literal', () => {
  assert.deepEqual(parseClipboardTable('5" pipe\tx'), [['5" pipe', 'x']]);
});

test('empty cells survive, including leading and trailing ones', () => {
  assert.deepEqual(parseClipboardTable('\ta\t'), [['', 'a', '']]);
  assert.deepEqual(parseClipboardTable('a\t\tb'), [['a', '', 'b']]);
});

test('a single cell is still a 1x1 grid', () => {
  assert.deepEqual(parseClipboardTable('hello'), [['hello']]);
});

test('empty input is an empty grid, never a row of nothing', () => {
  for (const v of ['', null, undefined, '\n', '\r\n']) {
    assert.deepEqual(parseClipboardTable(v), [], JSON.stringify(v));
  }
});

test('CSV is the same parser with a comma', () => {
  assert.deepEqual(parseClipboardTable('a,b\n"x,y",z', ','), [['a', 'b'], ['x,y', 'z']]);
});

test('looksLikeTable only fires for more than one cell', () => {
  assert.equal(looksLikeTable('a\tb'), true);
  assert.equal(looksLikeTable('a\nb'), true);
  assert.equal(looksLikeTable('hello'), false, 'a single value is an ordinary paste');
  assert.equal(looksLikeTable(''), false);
});

/* ── planPaste ─────────────────────────────────────────────────────────────── */

const COLS = [
  { name: 'id', nullable: false },
  { name: 'name', nullable: true },
  { name: 'note', nullable: true },
];

test('a block maps onto the grid from the anchor cell', () => {
  const plan = planPaste([['x', 'y'], ['p', 'q']], { startRow: 0, startCol: 1, columns: COLS, rowCount: 5 });
  assert.deepEqual(plan.updates, [
    { rowIndex: 0, changes: { name: 'x', note: 'y' } },
    { rowIndex: 1, changes: { name: 'p', note: 'q' } },
  ]);
  assert.equal(plan.cells, 4);
});

test('a paste never creates rows — the overflow is reported, not written', () => {
  const plan = planPaste([['a'], ['b'], ['c']], { startRow: 1, startCol: 0, columns: COLS, rowCount: 2 });
  assert.equal(plan.updates.length, 1, 'only row 1 exists');
  assert.equal(plan.skippedRows, 2);
  assert.match(describePaste(plan), /2 rows past the end were ignored/);
});

test('a paste never creates columns', () => {
  const plan = planPaste([['a', 'b', 'c', 'd']], { startRow: 0, startCol: 2, columns: COLS, rowCount: 1 });
  assert.deepEqual(plan.updates, [{ rowIndex: 0, changes: { note: 'a' } }]);
});

test('read-only columns are skipped, not attempted', () => {
  // A failed UPDATE halfway through leaves the grid half-pasted, so the plan
  // excludes them up front and says which.
  const plan = planPaste([['1', 'Ann']], {
    startRow: 0, startCol: 0, columns: COLS, rowCount: 1,
    isEditable: (c) => c.name !== 'id',
  });
  assert.deepEqual(plan.updates, [{ rowIndex: 0, changes: { name: 'Ann' } }]);
  assert.deepEqual(plan.skippedCols, ['id']);
  assert.match(describePaste(plan), /skipped read-only id/);
});

test('an empty cell is NULL where the column allows it, and "" where it does not', () => {
  const plan = planPaste([['', '']], { startRow: 0, startCol: 0, columns: COLS, rowCount: 1 });
  assert.deepEqual(plan.updates, [{ rowIndex: 0, changes: { id: '', name: null } }]);
});

test('a plan that changes nothing says so rather than reporting success', () => {
  const plan = planPaste([], { startRow: 0, startCol: 0, columns: COLS, rowCount: 3 });
  assert.deepEqual(plan.updates, []);
  assert.equal(plan.cells, 0);
  assert.equal(describePaste(plan), 'Nothing to paste here.');
});

test('pasting below the last row writes nothing at all', () => {
  const plan = planPaste([['a']], { startRow: 9, startCol: 0, columns: COLS, rowCount: 3 });
  assert.deepEqual(plan.updates, []);
  assert.equal(describePaste(plan), 'Nothing to paste here.');
});

test('the round trip survives a cell with every awkward character at once', () => {
  const nasty = 'line1\nline2\tTAB "quoted" , end';
  const encoded = `"${nasty.replace(/"/g, '""')}"\tnext`;
  assert.deepEqual(parseClipboardTable(encoded), [[nasty, 'next']]);
});

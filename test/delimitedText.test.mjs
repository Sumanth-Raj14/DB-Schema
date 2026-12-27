// Delimited text. The old parser hardcoded a comma and a double quote, so the
// tests that matter are the ones with a different delimiter, a delimiter inside
// a quoted field, and a round trip — those are where a naive split fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDelimited, formatDelimited, sniffDelimiter, toClipboardTsv, selectionToRows,
  describeOptions, DELIMITERS, DELIMITER_BY_ID,
} from '../src/utils/delimitedText.js';

test('a plain comma file parses', () => {
  assert.deepEqual(parseDelimited('a,b,c\n1,2,3'), [['a', 'b', 'c'], ['1', '2', '3']]);
});

test('a semicolon file parses when told to', () => {
  // The European export that the hardcoded comma could not read at all.
  assert.deepEqual(
    parseDelimited('a;b;c\n1;2;3', { delimiter: ';' }),
    [['a', 'b', 'c'], ['1', '2', '3']],
  );
});

test('tab and pipe work', () => {
  assert.deepEqual(parseDelimited('a\tb\n1\t2', { delimiter: '\t' }), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseDelimited('a|b\n1|2', { delimiter: '|' }), [['a', 'b'], ['1', '2']]);
});

test('a delimiter inside a quoted field is data', () => {
  assert.deepEqual(parseDelimited('"a,b",c'), [['a,b', 'c']]);
  assert.deepEqual(parseDelimited('"a;b";c', { delimiter: ';' }), [['a;b', 'c']]);
});

test('a newline inside a quoted field does not end the row', () => {
  assert.deepEqual(parseDelimited('"line1\nline2",x'), [['line1\nline2', 'x']]);
});

test('a doubled quote is one literal quote', () => {
  assert.deepEqual(parseDelimited('"say ""hi""",x'), [['say "hi"', 'x']]);
});

test('backslash escaping is supported for MySQL-style files', () => {
  assert.deepEqual(
    parseDelimited('"say \\"hi\\"",x', { escape: 'backslash' }),
    [['say "hi"', 'x']],
  );
});

test('CRLF and LF parse identically', () => {
  assert.deepEqual(parseDelimited('a,b\r\n1,2'), parseDelimited('a,b\n1,2'));
});

test('a custom quote character works', () => {
  assert.deepEqual(parseDelimited("'a,b',c", { quote: "'" }), [['a,b', 'c']]);
});

test('quoting can be turned off entirely', () => {
  // Some fixed exports have no quoting and literal quote characters in the data.
  assert.deepEqual(parseDelimited('a"b,c', { quote: '' }), [['a"b', 'c']]);
});

test('comment lines are skipped', () => {
  const text = '# a note\na,b\n# another\n1,2';
  assert.deepEqual(parseDelimited(text, { comment: '#' }), [['a', 'b'], ['1', '2']]);
});

test('a # inside a field is NOT a comment', () => {
  // Only a line-leading marker counts, or "colour,#ff0000" would vanish.
  assert.deepEqual(parseDelimited('colour,#ff0000', { comment: '#' }), [['colour', '#ff0000']]);
});

test('field trimming is optional and never touches quoted values', () => {
  assert.deepEqual(parseDelimited(' a , b ', { trimFields: true }), [['a', 'b']]);
  assert.deepEqual(parseDelimited(' a , b '), [[' a ', ' b ']]);
  assert.deepEqual(parseDelimited('" a ",b', { trimFields: true }), [[' a ', 'b']],
    'a quoted value means the spaces were intended');
});

test('a null literal becomes null, but only unquoted', () => {
  // This distinction is the whole point: \N means NULL, "\N" means the text.
  const rows = parseDelimited('a,\\N,"\\N"', { nullLiteral: '\\N' });
  assert.deepEqual(rows, [['a', null, '\\N']]);
});

test('blank lines are dropped by default and keepable on request', () => {
  assert.deepEqual(parseDelimited('a,b\n\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.equal(parseDelimited('a,b\n\n1,2', { skipBlankLines: false }).length, 3);
});

test('a trailing newline does not create a phantom row', () => {
  assert.equal(parseDelimited('a,b\n1,2\n').length, 2);
});

test('empty input yields no rows', () => {
  assert.deepEqual(parseDelimited(''), []);
  assert.deepEqual(parseDelimited(null), []);
});

test('an unterminated quote does not hang or lose the field', () => {
  const rows = parseDelimited('"unclosed,x');
  assert.equal(rows.length, 1);
  assert.ok(rows[0][0].includes('unclosed'));
});

/* ── writing ───────────────────────────────────────────────────────────── */

test('formatDelimited quotes only what needs it', () => {
  // Quoting everything is valid but makes a diff of two exports unreadable.
  assert.equal(formatDelimited([['a', 'b']]), 'a,b');
  assert.equal(formatDelimited([['a,b', 'c']]), '"a,b",c');
  assert.equal(formatDelimited([['say "hi"']]), '"say ""hi"""');
  assert.equal(formatDelimited([['line1\nline2']]), '"line1\nline2"');
});

test('formatDelimited quotes values with edge whitespace', () => {
  // A leading space survives only inside quotes in most readers.
  assert.equal(formatDelimited([[' pad ']]), '" pad "');
});

test('alwaysQuote is available for strict consumers', () => {
  assert.equal(formatDelimited([['a', 'b']], { alwaysQuote: true }), '"a","b"');
});

test('null is written as the configured literal', () => {
  assert.equal(formatDelimited([['a', null]]), 'a,');
  assert.equal(formatDelimited([['a', null]], { nullLiteral: '\\N' }), 'a,\\N');
});

test('an object value is JSON, not [object Object]', () => {
  assert.match(formatDelimited([[{ a: 1 }]]), /\{""a"":1\}/);
});

test('a round trip preserves awkward values', () => {
  const rows = [['plain', 'has,comma', 'has"quote', 'has\nnewline', ' padded ']];
  const back = parseDelimited(formatDelimited(rows));
  assert.deepEqual(back, rows);
});

test('a round trip works with a non-comma delimiter', () => {
  const rows = [['a;b', 'c'], ['d', 'e']];
  const back = parseDelimited(formatDelimited(rows, { delimiter: ';' }), { delimiter: ';' });
  assert.deepEqual(back, rows);
});

/* ── sniffing ──────────────────────────────────────────────────────────── */

test('sniffDelimiter finds the real delimiter', () => {
  assert.equal(sniffDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(sniffDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(sniffDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(sniffDelimiter('a|b|c\n1|2|3'), '|');
});

test('sniffDelimiter prefers the CONSISTENT candidate over the frequent one', () => {
  // Commas appear more often, but only inside prose on one line; the semicolon
  // is the one that appears the same number of times on every line.
  const text = 'name;note\nAda;one, two, three, four\nBob;five, six, seven, eight';
  assert.equal(sniffDelimiter(text), ';');
});

test('sniffDelimiter ignores candidates inside quotes', () => {
  const text = '"a,b,c,d";x\n"e,f,g,h";y';
  assert.equal(sniffDelimiter(text), ';');
});

test('sniffDelimiter falls back rather than throwing', () => {
  assert.equal(sniffDelimiter(''), ',');
  assert.equal(sniffDelimiter('singlecolumn\nvalue'), ',');
});

/* ── clipboard ─────────────────────────────────────────────────────────── */

test('toClipboardTsv joins with tabs and newlines', () => {
  assert.equal(toClipboardTsv([['a', 'b'], ['1', '2']]), 'a\tb\n1\t2');
});

test('toClipboardTsv includes headers when given', () => {
  assert.equal(toClipboardTsv([['1']], ['id']), 'id\n1');
});

test('toClipboardTsv neutralises tabs and newlines inside values', () => {
  // A spreadsheet paste has no quoting, so an embedded tab would shift every
  // following column into the wrong cell.
  const out = toClipboardTsv([['has\ttab', 'has\nnewline']]);
  assert.equal(out.split('\n').length, 1, 'the row must stay one line');
  assert.equal(out.split('\t').length, 2, 'there must be exactly one column break');
});

test('toClipboardTsv writes null as empty', () => {
  assert.equal(toClipboardTsv([[null, 'x']]), '\tx');
});

/* ── selection ─────────────────────────────────────────────────────────── */

const GRID = [
  { id: 1, name: 'Ada', city: 'London' },
  { id: 2, name: 'Bob', city: 'Paris' },
  { id: 3, name: 'Cy', city: 'Rome' },
];
const COLS = ['id', 'name', 'city'];

test('selectionToRows extracts the chosen rectangle', () => {
  const sel = selectionToRows(GRID, COLS, { top: 1, left: 1, bottom: 2, right: 2 });
  assert.deepEqual(sel.headers, ['name', 'city']);
  assert.deepEqual(sel.rows, [['Bob', 'Paris'], ['Cy', 'Rome']]);
});

test('selectionToRows normalises a backwards drag', () => {
  // Dragging up-left gives bottom < top; the user still means that rectangle.
  const a = selectionToRows(GRID, COLS, { top: 2, left: 2, bottom: 1, right: 1 });
  const b = selectionToRows(GRID, COLS, { top: 1, left: 1, bottom: 2, right: 2 });
  assert.deepEqual(a, b);
});

test('selectionToRows clamps out-of-range bounds', () => {
  const sel = selectionToRows(GRID, COLS, { top: -5, left: -2, bottom: 99, right: 99 });
  assert.equal(sel.rows.length, 3);
  assert.deepEqual(sel.headers, COLS);
});

test('selectionToRows with no selection is empty, not a crash', () => {
  assert.deepEqual(selectionToRows(GRID, COLS, null), { headers: [], rows: [] });
});

/* ── presets & description ─────────────────────────────────────────────── */

test('every named delimiter has a distinct character', () => {
  const chars = DELIMITERS.map((d) => d.char);
  assert.equal(new Set(chars).size, chars.length);
  assert.equal(DELIMITER_BY_ID.tab, '\t');
  assert.equal(DELIMITER_BY_ID.semicolon, ';');
});

test('describeOptions reads as a summary line', () => {
  const d = describeOptions({ delimiter: ';', comment: '#', trimFields: true, nullLiteral: '\\N' });
  assert.match(d, /Semicolon/);
  assert.match(d, /#/);
  assert.match(d, /trim/);
  assert.match(d, /NULL/);
});

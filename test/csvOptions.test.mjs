import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvOptionsError, rowsToCsv } from '../src/utils/delimitedText.js';
import { makeWriter } from '../server/exportStream.js';

const rows = [{ a: 'x;y', b: null }, { a: 'NULL', b: 2 }];
const options = { delimiter: ';', quote: "'", nullLiteral: 'NULL' };

test('CSV takes the chosen separator, quote and empty-value text', () => {
  // A real value that spells the empty-value text is quoted, so it does not read back as empty.
  assert.equal(rowsToCsv(['a', 'b'], rows, options), "a;b\n'x;y';NULL\n'NULL';2");
  assert.equal(rowsToCsv(['a'], [{ a: 1 }], { alwaysQuote: true }), '"a"\n"1"');
});

test('a whole-result export writes CSV the same way, and TSV stays tab separated', () => {
  const written = (format) => makeWriter(format, { fields: ['a', 'b'], csv: options }).chunk(rows);
  assert.equal(written('csv'), "a;b\n'x;y';NULL\n'NULL';2\n");
  assert.equal(written('tsv'), 'a\tb\nx;y\t\nNULL\t2\n');
});

test('choices that would not read back are refused', () => {
  assert.equal(csvOptionsError(options), null);
  for (const bad of [{ delimiter: '' }, { delimiter: ';;' }, { delimiter: '"' }, { quote: 'x' }, { nullLiteral: 'a,b' }]) {
    assert.ok(csvOptionsError(bad), JSON.stringify(bad));
  }
});

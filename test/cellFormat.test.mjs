import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMATS, isNumeric, formatCell, alignsRight, loadFormats, saveFormat,
} from '../src/utils/cellFormat.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _dump: () => Object.fromEntries(map),
  };
}

// Formatting is display-only. The failure that matters is a format chosen for a
// column blanking the rows that hold something else — which reads as data loss.

const L = 'en-US';

test('null renders as empty, never as "null" or 0', () => {
  assert.equal(formatCell(null, 'thousands'), '');
  assert.equal(formatCell(undefined, 'currency'), '');
});

test('a non-numeric value is never swallowed by a numeric format', () => {
  // null here means "no opinion" — the grid falls back to its usual rendering.
  for (const v of ['hello', '', {}, [], true, 'N/A']) {
    assert.equal(formatCell(v, 'thousands'), null, JSON.stringify(v));
  }
});

test('no format means no opinion', () => {
  assert.equal(formatCell(1234, 'auto'), null);
  assert.equal(formatCell(1234, null), null);
  assert.equal(formatCell(1234, 'not-a-format'), null);
});

test('thousands separator', () => {
  assert.equal(formatCell(1234567.5, 'thousands', { locale: L }), '1,234,567.5');
  assert.equal(formatCell('1234567', 'thousands', { locale: L }), '1,234,567', 'numeric strings count');
});

test('plain strips grouping', () => {
  assert.equal(formatCell(1234567, 'plain', { locale: L }), '1234567');
});

test('fixed decimals pad as well as truncate', () => {
  assert.equal(formatCell(5, 'decimal2', { locale: L }), '5.00');
  assert.equal(formatCell(5.126, 'decimal2', { locale: L }), '5.13');
});

test('currency uses the chosen code', () => {
  assert.match(formatCell(1234.5, { id: 'currency', currency: 'USD' }, { locale: L }), /\$1,234\.50/);
  assert.match(formatCell(1234.5, { id: 'currency', currency: 'EUR' }, { locale: L }), /€/);
});

test('an unknown currency code falls back instead of throwing', () => {
  // Intl throws on a bad code, and an exception here blanks the whole grid.
  const out = formatCell(1234.5, { id: 'currency', currency: 'NOTACODE' }, { locale: L });
  assert.equal(out, '1,234.50');
});

test('percent treats the stored value as a fraction', () => {
  assert.equal(formatCell(0.075, 'percent', { locale: L }), '7.5%');
});

test('file size steps through the units', () => {
  assert.equal(formatCell(900, 'bytes', { locale: L }), '900 B');
  assert.equal(formatCell(1024, 'bytes', { locale: L }), '1 KB');
  assert.equal(formatCell(1536, 'bytes', { locale: L }), '1.5 KB');
  assert.equal(formatCell(1024 ** 3, 'bytes', { locale: L }), '1 GB');
  assert.equal(formatCell(-2048, 'bytes', { locale: L }), '-2 KB', 'negatives keep their sign');
});

test('bigint is a number here', () => {
  assert.equal(isNumeric(10n), true);
  assert.equal(formatCell(1234567n, 'thousands', { locale: L }), '1,234,567');
});

test('a formatted column is right-aligned, an unformatted one is not', () => {
  assert.equal(alignsRight('thousands'), true);
  assert.equal(alignsRight('auto'), false);
  assert.equal(alignsRight(null), false);
});

test('every listed format actually formats', () => {
  for (const f of FORMATS) {
    const out = formatCell(1234.5, f.id, { locale: L });
    if (f.id === 'auto') assert.equal(out, null);
    else assert.ok(typeof out === 'string' && out.length, `${f.id} produced nothing`);
  }
});

/* ── storage ───────────────────────────────────────────────────────────────── */

test('a format is remembered per table and column', () => {
  const s = fakeStorage();
  saveFormat(s, 'conn1|public|orders', 'total', { id: 'currency', currency: 'GBP' });
  assert.deepEqual(loadFormats(s, 'conn1|public|orders'), { total: { id: 'currency', currency: 'GBP' } });
  assert.deepEqual(loadFormats(s, 'conn1|public|customers'), {}, 'another table is unaffected');
});

test('a bare string spec is stored as a spec object', () => {
  const s = fakeStorage();
  saveFormat(s, 't', 'n', 'thousands');
  assert.deepEqual(loadFormats(s, 't'), { n: { id: 'thousands' } });
});

test('setting a column back to automatic clears it', () => {
  const s = fakeStorage();
  saveFormat(s, 't', 'a', 'thousands');
  saveFormat(s, 't', 'b', 'percent');
  saveFormat(s, 't', 'a', 'auto');
  assert.deepEqual(loadFormats(s, 't'), { b: { id: 'percent' } });
  saveFormat(s, 't', 'b', 'auto');
  assert.deepEqual(loadFormats(s, 't'), {}, 'the table entry goes when the last format does');
});

test('corrupt storage reads as no formats rather than crashing', () => {
  assert.deepEqual(loadFormats(fakeStorage({ bbf_cell_formats: 'nonsense' }), 't'), {});
  assert.deepEqual(loadFormats(fakeStorage({ bbf_cell_formats: '[1,2]' }), 't'), {});
});

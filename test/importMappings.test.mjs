import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mappingScope, toNamedMapping, fromNamedMapping,
  saveMapping, loadMappings, deleteMapping, describeMapping,
} from '../src/utils/importMappings.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
  };
}

const TARGETS = [{ name: 'id' }, { name: 'customer' }, { name: 'total' }];

// The failure this design exists to prevent: a supplier adds a column at the
// front of next month's file, every saved position shifts by one, and the
// import lands in the wrong columns while looking like it worked.

test('a mapping is stored by source column NAME, not position', () => {
  const named = toNamedMapping({ id: '0', customer: '2', total: '1' }, ['ref', 'amount', 'buyer']);
  assert.deepEqual(named, { id: 'ref', customer: 'buyer', total: 'amount' });
});

test('an unmapped target survives the round trip as unmapped', () => {
  // Storing it as absent would let auto-matching quietly re-map it next time.
  const named = toNamedMapping({ id: '0', customer: '', total: null }, ['ref']);
  assert.deepEqual(named, { id: 'ref', customer: null, total: null });
  const { mapping } = fromNamedMapping(named, ['ref'], TARGETS);
  assert.equal(mapping.customer, '');
  assert.equal(mapping.total, '');
});

test('a column added at the front does not shift the mapping', () => {
  const named = toNamedMapping({ id: '0', customer: '2', total: '1' }, ['ref', 'amount', 'buyer']);
  // Next month: a new first column.
  const { mapping, missing } = fromNamedMapping(named, ['region', 'ref', 'amount', 'buyer'], TARGETS);
  assert.deepEqual(mapping, { id: '1', customer: '3', total: '2' });
  assert.deepEqual(missing, []);
});

test('reordered columns still land correctly', () => {
  const named = { id: 'ref', customer: 'buyer', total: 'amount' };
  const { mapping } = fromNamedMapping(named, ['buyer', 'amount', 'ref'], TARGETS);
  assert.deepEqual(mapping, { id: '2', customer: '0', total: '1' });
});

test('a source column that is gone is reported, not silently dropped', () => {
  const named = { id: 'ref', customer: 'buyer', total: 'amount' };
  const { mapping, missing } = fromNamedMapping(named, ['ref', 'amount'], TARGETS);
  assert.equal(mapping.customer, '');
  assert.deepEqual(missing, ['buyer']);
});

test('matching ignores case and surrounding spaces', () => {
  const { mapping } = fromNamedMapping({ id: 'Ref' }, ['  REF  '], [{ name: 'id' }]);
  assert.equal(mapping.id, '0');
});

test('a duplicate source column name resolves to the first, as the importer does', () => {
  const { mapping } = fromNamedMapping({ id: 'ref' }, ['ref', 'ref'], [{ name: 'id' }]);
  assert.equal(mapping.id, '0');
});

test('a target absent from the saved mapping comes back unmapped', () => {
  const { mapping } = fromNamedMapping({ id: 'ref' }, ['ref', 'buyer'], TARGETS);
  assert.deepEqual(mapping, { id: '0', customer: '', total: '' });
});

/* ── storage ───────────────────────────────────────────────────────────────── */

const SCOPE = mappingScope(1, 'public', 'orders');

test('a mapping is saved and read back whole', () => {
  const s = fakeStorage();
  saveMapping(s, SCOPE, 'Monthly supplier file', {
    mapping: { id: '0', customer: '1', total: '2' },
    fileColumns: ['ref', 'buyer', 'amount'],
    mode: 'upsert',
    keyCols: ['id'],
  });
  const [m] = loadMappings(s, SCOPE);
  assert.equal(m.name, 'Monthly supplier file');
  assert.deepEqual(m.columns, { id: 'ref', customer: 'buyer', total: 'amount' });
  assert.equal(m.mode, 'upsert', 'the write mode is part of the mapping');
  assert.deepEqual(m.keyCols, ['id']);
});

test('mappings are scoped to the table', () => {
  const s = fakeStorage();
  saveMapping(s, SCOPE, 'a', { mapping: {}, fileColumns: [] });
  assert.equal(loadMappings(s, mappingScope(1, 'public', 'customers')).length, 0);
});

test('saving the same name replaces rather than duplicating', () => {
  const s = fakeStorage();
  saveMapping(s, SCOPE, 'monthly', { mapping: { id: '0' }, fileColumns: ['a'] });
  const list = saveMapping(s, SCOPE, 'MONTHLY', { mapping: { id: '0' }, fileColumns: ['b'] });
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].columns, { id: 'b' });
});

test('a blank name is not a save', () => {
  const s = fakeStorage();
  assert.deepEqual(saveMapping(s, SCOPE, '  ', { mapping: {}, fileColumns: [] }), []);
});

test('deleting removes one and keeps the rest', () => {
  const s = fakeStorage();
  saveMapping(s, SCOPE, 'a', { mapping: {}, fileColumns: [] });
  saveMapping(s, SCOPE, 'b', { mapping: {}, fileColumns: [] });
  assert.deepEqual(deleteMapping(s, SCOPE, 'a').map((m) => m.name), ['b']);
});

test('corrupt storage reads as no mappings', () => {
  assert.deepEqual(loadMappings(fakeStorage({ bbf_import_mappings: 'nope' }), SCOPE), []);
  assert.deepEqual(loadMappings(fakeStorage({ bbf_import_mappings: '{"s":[null,1]}' }), 's'), []);
});

test('the description says what it will do', () => {
  const m = { name: 'x', columns: { a: 'p', b: null, c: 'q' }, mode: 'upsert', keyCols: ['a'] };
  assert.match(describeMapping(m), /2 columns/);
  assert.match(describeMapping(m), /upsert/);
  assert.match(describeMapping(m), /key: a/);
});

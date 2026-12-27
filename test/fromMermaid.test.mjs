import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMermaid } from '../src/utils/formats/fromMermaid.js';
import { toMermaidERD } from '../src/utils/formats/erdText.js';

const model = {
  measurements: [{ id: 'customer', objType: 'table' }, { id: 'order', objType: 'table' }],
  rows: [
    { sub: 'customer', key: 'id', dtype: 'i32', itype: 'integer', pk: true },
    { sub: 'customer', key: 'name', dtype: 'i32', itype: 'integer' },
    { sub: 'order', key: 'id', dtype: 'u32', itype: 'integer', pk: true },
    { sub: 'order', key: 'customer_id', dtype: 'i32', itype: 'integer', fk: 'customer(id)' },
  ],
};

test('parses entities, columns, PKs and FK relationships', () => {
  const mermaid = toMermaidERD(model.measurements, model.rows);
  const back = fromMermaid(mermaid);
  assert.equal(back.measurements.length, 2);
  assert.deepEqual(back.measurements.map((m) => m.id).sort(), ['customer', 'order']);
  const custId = back.rows.find((r) => r.sub === 'customer' && r.key === 'id');
  assert.equal(custId.pk, true);
  const fk = back.rows.find((r) => r.sub === 'order' && r.key === 'customer_id');
  assert.equal(fk.fk, 'customer(id)'); // relationship recovered onto the FK column
});

test('round-trips: fromMermaid(toMermaidERD(x)) preserves tables/columns/PK/FK', () => {
  const back = fromMermaid(toMermaidERD(model.measurements, model.rows));
  // every source column reappears under its (lowercased) table
  for (const r of model.rows) {
    const got = back.rows.find((x) => x.sub === r.sub && x.key === r.key);
    assert.ok(got, `missing ${r.sub}.${r.key}`);
    assert.equal(!!got.pk, !!r.pk);
    if (r.fk) assert.equal(got.fk, r.fk);
  }
  assert.equal(back.measurements.every((m) => m.objType === 'table'), true);
});

test('reverse type mapping matches the base labels', () => {
  const back = fromMermaid('erDiagram\n  t {\n    float amount\n    boolean active\n    bigint big\n    int n\n  }\n');
  const by = (k) => back.rows.find((r) => r.key === k);
  assert.deepEqual({ d: by('amount').dtype, i: by('amount').itype }, { d: 'i32', i: 'float' });
  assert.equal(by('active').dtype, 'bit');
  assert.equal(by('big').dtype, 'u32');
  assert.equal(by('n').dtype, 'i32');
});

test('invariant: every row.sub matches a measurement id, both lowercased (mixed case)', () => {
  const back = fromMermaid('erDiagram\n  UserAccount {\n    int id PK\n  }\n');
  assert.equal(back.measurements[0].id, 'useraccount');
  assert.equal(back.rows[0].sub, 'useraccount');
});

test('does not crash on empty / junk input', () => {
  for (const bad of ['', null, undefined, 'not mermaid at all', 'erDiagram\n']) {
    const back = fromMermaid(bad);
    assert.ok(Array.isArray(back.measurements) && Array.isArray(back.rows));
  }
});

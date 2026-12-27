// Populating a whole schema with valid data.
//
// The property that matters: every foreign-key value a child row gets is one a
// parent row actually has. A per-table generator cannot guarantee that; these
// tests check it holds across the awkward cases — self-references, nullable
// FKs, composite keys, and a cycle that cannot be satisfied in one pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSeed, defaultCell, totalRows } from '../src/utils/seedPlan.js';

function seeded(seed) {
  let s = seed >>> 0;
  return () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const col = (name, type, extra = {}) => ({ name, type, nullable: false, ...extra });
const tbl = (name, columns, primaryKey, foreignKeys = []) => ({ name, schema: 'public', columns, primaryKey, foreignKeys });

// customers ← orders ← items
const SCHEMA = [
  tbl('customers', [col('id', 'int'), col('name', 'text')], ['id']),
  tbl('orders', [col('id', 'int'), col('customer_id', 'int')], ['id'],
    [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }]),
  tbl('items', [col('id', 'int'), col('order_id', 'int'), col('qty', 'int')], ['id'],
    [{ columns: ['order_id'], refTable: 'orders', refColumns: ['id'] }]),
];

/** Assert every FK value in a plan points at a real parent key. */
function assertReferentialIntegrity(plan, schema) {
  const pkValues = new Map();
  for (const t of schema) {
    const rows = plan.tables[t.name]?.rows || [];
    const pk = t.primaryKey[0];
    pkValues.set(t.name, new Set(rows.map((r) => r[pk])));
  }
  for (const t of schema) {
    for (const fk of t.foreignKeys || []) {
      const parent = pkValues.get(fk.refTable);
      const c = fk.columns[0];
      for (const row of plan.tables[t.name].rows) {
        if (row[c] === null) continue;         // a null FK is allowed
        assert.ok(parent.has(row[c]), `${t.name}.${c}=${row[c]} has no matching ${fk.refTable} row`);
      }
    }
  }
}

/* ── the core property ─────────────────────────────────────────────────── */

test('every foreign-key value points at a parent that exists', () => {
  // Across many seeds, because the value is drawn randomly from the pool.
  for (let seed = 1; seed <= 30; seed += 1) {
    const plan = planSeed(SCHEMA, { counts: 8, rng: seeded(seed), nullFkPct: 0 });
    assertReferentialIntegrity(plan, SCHEMA);
  }
});

test('tables are filled parents-first', () => {
  const plan = planSeed(SCHEMA, { counts: 3 });
  assert.deepEqual(plan.order, ['customers', 'orders', 'items']);
});

test('the counts are honoured per table', () => {
  const plan = planSeed(SCHEMA, { counts: { customers: 5, orders: 12, items: 30 } });
  assert.equal(plan.tables.customers.rows.length, 5);
  assert.equal(plan.tables.orders.rows.length, 12);
  assert.equal(plan.tables.items.rows.length, 30);
  assert.equal(totalRows(plan), 47);
});

test('a foreign-key column is DRAWN, never generated', () => {
  // If it were generated like any int, the value would almost never match a
  // parent key and the whole point would be lost.
  const plan = planSeed(SCHEMA, { counts: 20, rng: seeded(1), nullFkPct: 0 });
  const customerIds = new Set(plan.tables.customers.rows.map((r) => r.id));
  assert.ok(plan.tables.orders.rows.every((r) => customerIds.has(r.customer_id)));
});

/* ── nullable foreign keys ─────────────────────────────────────────────── */

test('a nullable FK is null a fraction of the time, and valid otherwise', () => {
  const schema = [
    tbl('customers', [col('id', 'int')], ['id']),
    tbl('orders', [col('id', 'int'), col('customer_id', 'int', { nullable: true })], ['id'],
      [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }]),
  ];
  const plan = planSeed(schema, { counts: { customers: 5, orders: 200 }, rng: seeded(3), nullFkPct: 0.3 });
  const vals = plan.tables.orders.rows.map((r) => r.customer_id);
  const nulls = vals.filter((v) => v === null).length;
  assert.ok(nulls > 20 && nulls < 120, `expected roughly 30% nulls, got ${nulls}/200`);
  const ids = new Set(plan.tables.customers.rows.map((r) => r.id));
  assert.ok(vals.filter((v) => v !== null).every((v) => ids.has(v)), 'the non-null ones are all valid');
});

test('a required FK is never null when a parent exists', () => {
  const plan = planSeed(SCHEMA, { counts: 10, rng: seeded(5), nullFkPct: 0.5 });
  // customer_id is NOT nullable, so nullFkPct must not touch it.
  assert.ok(plan.tables.orders.rows.every((r) => r.customer_id !== null));
});

/* ── self-reference ────────────────────────────────────────────────────── */

test('a self-reference draws only from EARLIER rows', () => {
  // An employee's manager must be an employee that already exists — never a
  // forward reference to a row generated later.
  const schema = [tbl('employee',
    [col('id', 'int'), col('manager_id', 'int', { nullable: true })], ['id'],
    [{ columns: ['manager_id'], refTable: 'employee', refColumns: ['id'] }])];
  const plan = planSeed(schema, { counts: 50, rng: seeded(7), nullFkPct: 0.2 });
  const rows = plan.tables.employee.rows;
  const idAt = rows.map((r) => r.id);
  rows.forEach((r, i) => {
    if (r.manager_id === null) return;
    const managerIndex = idAt.indexOf(r.manager_id);
    assert.ok(managerIndex !== -1 && managerIndex < i,
      `row ${i} (id ${r.id}) has manager ${r.manager_id}, which is not an earlier row`);
  });
});

/* ── a cycle cannot be satisfied in one pass ───────────────────────────── */

test('a two-table cycle is reported and its cross-references nulled', () => {
  // a.b_id → b and b.a_id → a. There is no insert order where both are
  // satisfiable in a single pass, so the nullable ones are nulled and the user
  // is told a second UPDATE pass is needed.
  const schema = [
    tbl('a', [col('id', 'int'), col('b_id', 'int', { nullable: true })], ['id'],
      [{ columns: ['b_id'], refTable: 'b', refColumns: ['id'] }]),
    tbl('b', [col('id', 'int'), col('a_id', 'int', { nullable: true })], ['id'],
      [{ columns: ['a_id'], refTable: 'a', refColumns: ['id'] }]),
  ];
  const plan = planSeed(schema, { counts: 5, rng: seeded(1) });
  assert.equal(plan.cyclic.length, 2);
  assert.ok(plan.warnings.some((w) => /cycle/.test(w) && /second UPDATE pass/.test(w)));
  // Whatever the first table in the cycle is, its reference to the not-yet-
  // filled second table is null.
  const first = plan.cyclic[0];
  const fkCol = first === 'a' ? 'b_id' : 'a_id';
  assert.ok(plan.tables[first].rows.every((r) => r[fkCol] === null));
});

/* ── composite keys ────────────────────────────────────────────────────── */

test('a composite parent key is recorded and drawn as a set', () => {
  const schema = [
    tbl('parent', [col('a', 'int'), col('b', 'int')], ['a', 'b']),
    tbl('child',
      [col('id', 'int'), col('pa', 'int'), col('pb', 'int')], ['id'],
      [{ columns: ['pa', 'pb'], refTable: 'parent', refColumns: ['a', 'b'] }]),
  ];
  const plan = planSeed(schema, { counts: { parent: 4, child: 20 }, rng: seeded(2), nullFkPct: 0 });
  const pairs = new Set(plan.tables.parent.rows.map((r) => `${r.a}:${r.b}`));
  // Both halves of the composite key must come from the SAME parent row, or
  // the pair points at no real parent even though each half exists somewhere.
  for (const r of plan.tables.child.rows) {
    assert.ok(pairs.has(`${r.pa}:${r.pb}`), `(${r.pa},${r.pb}) is not a real parent pair`);
  }
});

/* ── a parent with no rows ─────────────────────────────────────────────── */

test('a child of an empty parent gets null rather than a dangling key', () => {
  const plan = planSeed(SCHEMA, { counts: { customers: 0, orders: 5, items: 0 } });
  assert.ok(plan.tables.orders.rows.every((r) => r.customer_id === null));
});

/* ── the fallback cell generator ───────────────────────────────────────── */

test('the default generator makes an id sequential and unique', () => {
  const ids = Array.from({ length: 5 }, (_, i) => defaultCell({ name: 'id', type: 'int' }, { index: i }));
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
});

test('the default generator respects broad type families', () => {
  assert.equal(typeof defaultCell({ name: 'active', type: 'boolean' }, { rng: seeded(1) }), 'boolean');
  assert.match(String(defaultCell({ name: 'created', type: 'timestamp' }, { rng: seeded(1) })), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(typeof defaultCell({ name: 'note', type: 'text' }, { index: 0 }), 'string');
});

test('a custom cell generator is used for non-FK columns', () => {
  const plan = planSeed(SCHEMA, { counts: 2, cellFor: (c) => `X-${c.name}` });
  assert.equal(plan.tables.customers.rows[0].name, 'X-name');
  // But the FK column is still drawn, not passed to the custom generator.
  assert.notEqual(plan.tables.orders.rows[0].customer_id, 'X-customer_id');
});

test('an empty schema plans nothing', () => {
  const plan = planSeed([], { counts: 5 });
  assert.deepEqual(plan.order, []);
  assert.equal(totalRows(plan), 0);
});

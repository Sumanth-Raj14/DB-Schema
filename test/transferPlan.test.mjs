// Copying many tables to another database, creating them on the way.
//
// A loop over single-table transfers gets the order wrong, and a child inserted
// before its parent violates the foreign key. Most of these tests are about the
// ordering, the cycle that has no order, and never dropping anything by default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tableKey, dependencyOrder, externalReferences, planTransfer,
  describePlan, stepStatements, ON_EXISTING,
} from '../src/utils/transferPlan.js';

const t = (name, fks = [], columns = [{ name: 'id', type: 'integer' }]) => ({
  name, schema: 'public', columns,
  foreignKeys: fks.map((r) => (typeof r === 'string' ? { columns: ['x'], refTable: r } : r)),
});

// customers ← orders ← items
const CHAIN = [t('items', ['orders']), t('orders', ['customers']), t('customers')];

/* ── ordering ──────────────────────────────────────────────────────────── */

test('parents come before the tables that reference them', () => {
  const { order, complete } = dependencyOrder(CHAIN);
  assert.equal(complete, true);
  const at = (n) => order.findIndex((x) => x.name === n);
  assert.ok(at('customers') < at('orders'), 'customers before orders');
  assert.ok(at('orders') < at('items'), 'orders before items');
});

test('a self-reference does not block the table', () => {
  // An employee.manager_id → employee is fine: the rows go into one table.
  const { order, complete } = dependencyOrder([t('employee', ['employee'])]);
  assert.equal(complete, true);
  assert.equal(order.length, 1);
});

test('a cycle is reported rather than mis-ordered', () => {
  // Two tables referencing each other have NO valid order. Emitting one anyway
  // produces a transfer that fails half way through.
  const { order, cyclic, complete } = dependencyOrder([t('a', ['b']), t('b', ['a'])]);
  assert.equal(complete, false);
  assert.equal(order.length, 0);
  assert.deepEqual(cyclic.map((x) => x.name).sort(), ['a', 'b']);
});

test('the orderable tables are still ordered when only part is cyclic', () => {
  const { order, cyclic } = dependencyOrder([...CHAIN, t('x', ['y']), t('y', ['x'])]);
  assert.equal(order.length, 3);
  assert.equal(cyclic.length, 2);
});

test('a reference to a table outside the transfer does not affect the order', () => {
  // It cannot be satisfied by ordering, so it must not stall the sort.
  const { order, complete } = dependencyOrder([t('orders', ['not_included'])]);
  assert.equal(complete, true);
  assert.equal(order.length, 1);
});

test('tables with no relationships at all order fine', () => {
  assert.equal(dependencyOrder([t('a'), t('b')]).complete, true);
  assert.deepEqual(dependencyOrder([]).order, []);
  assert.deepEqual(dependencyOrder(null).order, []);
});

test('the key is case-insensitive and schema-aware', () => {
  assert.equal(tableKey('Public', 'Orders'), tableKey('public', 'orders'));
  assert.notEqual(tableKey('a', 't'), tableKey('b', 't'));
});

/* ── references that leave the set ─────────────────────────────────────── */

test('a foreign key to a table not being copied is reported', () => {
  // The constraint will fail at the target unless that table already exists —
  // which is worth saying before the transfer, not during it.
  const out = externalReferences([t('orders', ['customers'])]);
  assert.equal(out.length, 1);
  assert.equal(out[0].references, 'customers');
});

test('references inside the set are not reported', () => {
  assert.deepEqual(externalReferences(CHAIN), []);
});

/* ── the plan ──────────────────────────────────────────────────────────── */

test('a plan creates every table, in dependency order', () => {
  const plan = planTransfer(CHAIN, { targetEngine: 'mysql' });
  assert.deepEqual(plan.steps.map((s) => s.table), ['customers', 'orders', 'items']);
  assert.ok(plan.steps.every((s) => s.action === 'create' && s.createTable));
  assert.equal(plan.warnings.length, 0);
});

test('types are converted for the target engine', () => {
  const plan = planTransfer([t('e', [], [{ name: 'at', type: 'timestamptz' }])], { targetEngine: 'mysql' });
  assert.equal(plan.steps[0].definition.columns[0].type, 'DATETIME(6)');
  assert.equal(plan.steps[0].definition.columns[0].sourceType, 'timestamptz');
});

test('a type that loses meaning is collected and warned about', () => {
  // The whole reason cross-engine transfer needs care: a timestamptz landing
  // in MySQL loses its zone, and the data looks fine afterwards.
  const plan = planTransfer([t('e', [], [{ name: 'at', type: 'timestamptz' }])], { targetEngine: 'mysql' });
  assert.equal(plan.losses.length, 1);
  assert.equal(plan.losses[0].table, 'e');
  assert.match(plan.losses[0].columns[0].note, /time zone/i);
  assert.match(plan.summary, /1 table with a type that changes meaning/);
});

test('an unrecognised type raises its own warning', () => {
  const plan = planTransfer([t('e', [], [{ name: 'g', type: 'geometry(Point,4326)' }])], { targetEngine: 'mysql' });
  assert.ok(plan.warnings.some((w) => /does not recognise/.test(w)));
});

/* ── what happens to a table that is already there ─────────────────────── */

test('by default an existing target is SKIPPED, never overwritten', () => {
  // Dropping someone's table because the name matched is not a default.
  const plan = planTransfer(CHAIN, { existing: ['orders'] });
  const orders = plan.steps.find((s) => s.table === 'orders');
  assert.equal(orders.action, 'skip');
  assert.match(orders.reason, /already exists/);
  assert.ok(!plan.steps.some((s) => s.dropFirst), 'nothing is dropped');
});

test('append adds rows without touching the structure', () => {
  const s = planTransfer(CHAIN, { existing: ['orders'], onExisting: 'append' }).steps.find((x) => x.table === 'orders');
  assert.equal(s.action, 'append');
  assert.equal(s.createTable, false);
  assert.equal(s.dropFirst, false);
  assert.equal(s.truncateFirst, false);
});

test('replace empties the table but keeps it', () => {
  const s = planTransfer(CHAIN, { existing: ['orders'], onExisting: 'replace' }).steps.find((x) => x.table === 'orders');
  assert.equal(s.truncateFirst, true);
  assert.equal(s.dropFirst, false, 'replace does NOT drop — that is a different choice');
  assert.equal(s.createTable, false);
});

test('recreate drops and rebuilds, and says so as a separate flag', () => {
  // The DROP is its own flag rather than being folded into "create", so the UI
  // can show it rather than hiding it inside a friendly word.
  const s = planTransfer(CHAIN, { existing: ['orders'], onExisting: 'recreate' }).steps.find((x) => x.table === 'orders');
  assert.equal(s.dropFirst, true);
  assert.equal(s.createTable, true);
});

test('a table that does not exist is created whatever the conflict setting', () => {
  for (const onExisting of ON_EXISTING) {
    const s = planTransfer([t('fresh')], { onExisting }).steps[0];
    assert.equal(s.action, 'create', onExisting);
    assert.equal(s.createTable, true, onExisting);
  }
});

test('an unknown conflict setting is refused', () => {
  assert.throws(() => planTransfer(CHAIN, { onExisting: 'obliterate' }), /Unknown conflict handling/);
});

test('existing tables can be given with their schema', () => {
  const plan = planTransfer(CHAIN, { targetSchema: 'dest', existing: [{ schema: 'dest', name: 'orders' }] });
  assert.equal(plan.steps.find((s) => s.table === 'orders').action, 'skip');
  assert.equal(plan.steps.find((s) => s.table === 'items').action, 'create');
});

/* ── the awkward schema ────────────────────────────────────────────────── */

test('cyclic tables are copied LAST, with the problem stated', () => {
  // Refusing outright would make the feature useless on any schema with a
  // mutual reference, which is common.
  const plan = planTransfer([...CHAIN, t('x', ['y']), t('y', ['x'])]);
  const names = plan.steps.map((s) => s.table);
  assert.ok(names.indexOf('x') > names.indexOf('items'), 'the cycle goes after the ordered tables');
  assert.ok(plan.steps.find((s) => s.table === 'x').inCycle);
  assert.ok(plan.warnings.some((w) => /cycle/.test(w) && /copied last/.test(w)));
});

test('a reference leaving the transfer is warned about, naming the tables', () => {
  const plan = planTransfer([t('orders', ['customers'])]);
  assert.ok(plan.warnings.some((w) => /point at tables not included/.test(w) && /customers/.test(w)));
});

test('structure-only transfers skip the data', () => {
  const plan = planTransfer(CHAIN, { includeData: false });
  assert.ok(plan.steps.every((s) => s.copyData === false));
});

/* ── statements ────────────────────────────────────────────────────────── */

test('a step emits drop, truncate and create in the right order', () => {
  const step = { dropFirst: true, truncateFirst: false, createTable: true, definition: { name: 'x' } };
  const out = stepStatements(step, {
    dropSql: () => 'DROP', truncateSql: () => 'TRUNC', createTableDDL: (d) => `CREATE ${d.name}`,
  });
  assert.deepEqual(out, ['DROP', 'CREATE x']);
});

test('a truncate-only step does not recreate the table', () => {
  const step = { truncateFirst: true, createTable: false };
  const out = stepStatements(step, { truncateSql: () => 'TRUNC', createTableDDL: () => 'CREATE' });
  assert.deepEqual(out, ['TRUNC']);
});

test('the summary describes the plan without needing the steps read', () => {
  const plan = planTransfer(CHAIN, { existing: ['orders'], onExisting: 'recreate' });
  assert.match(plan.summary, /2 to create/);
  assert.match(plan.summary, /1 to drop and recreate/);
  assert.equal(describePlan([]), 'nothing to transfer');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePracticeTasks, quoteId } from '../src/learn/practiceTasks.js';

test('empty schema -> []', () => {
  assert.deepEqual(generatePracticeTasks([]), []);
  assert.deepEqual(generatePracticeTasks(null), []);
});

test('every solutionSql starts with SELECT', () => {
  const tasks = generatePracticeTasks([
    { name: 'orders', columns: [{ name: 'note', type: 'TEXT' }, { name: 'amount', type: 'REAL' }], rowCount: 5 },
  ]);
  assert.ok(tasks.length > 0);
  for (const t of tasks) assert.match(t.solutionSql, /^SELECT\b/i);
});

test('identifier quoting/escaping for weird names, no unescaped injection', () => {
  assert.equal(quoteId('weird"col'), '"weird""col"');
  const tasks = generatePracticeTasks([
    { name: 'my table', columns: [{ name: 'weird"col', type: 'TEXT' }], rowCount: 3 },
  ]);
  const all = tasks.find((t) => t.id === 'my table:all');
  assert.equal(all.solutionSql, 'SELECT * FROM "my table"');
  const distinct = tasks.find((t) => t.id === 'my table:distinct');
  assert.equal(distinct.solutionSql, 'SELECT DISTINCT "weird""col" FROM "my table"');
  // Every " in the SQL is part of a balanced pair (no odd count that would
  // break out of an identifier).
  assert.equal((distinct.solutionSql.match(/"/g) || []).length % 2, 0);
});

test('numeric vs text classification', () => {
  // Text column -> distinct task; VARCHAR classifies as text, not numeric.
  const textOnly = generatePracticeTasks([
    { name: 't', columns: [{ name: 'label', type: 'VARCHAR(20)' }], rowCount: 10 },
  ]);
  assert.ok(textOnly.some((t) => t.id === 't:distinct'), 'text col -> distinct task');
  assert.ok(!textOnly.some((t) => t.id === 't:sum'), 'text col -> no sum task');

  // Numeric column with rows -> highest task; no distinct.
  const numOnly = generatePracticeTasks([
    { name: 'n', columns: [{ name: 'qty', type: 'INTEGER' }], rowCount: 10 },
  ]);
  assert.ok(numOnly.some((t) => t.id === 'n:highest'), 'numeric col -> highest task');
  assert.ok(!numOnly.some((t) => t.id === 'n:distinct'), 'numeric col -> no distinct task');

  // 0 rows drops highest, so sum survives the per-table cap -> check its SQL.
  const numEmpty = generatePracticeTasks([
    { name: 'n', columns: [{ name: 'qty', type: 'INTEGER' }], rowCount: 0 },
  ]);
  const sum = numEmpty.find((t) => t.id === 'n:sum');
  assert.equal(sum.solutionSql, 'SELECT SUM("qty") AS total FROM "n"');
});

test('undeclared type is text-usable; blob is skipped', () => {
  const tasks = generatePracticeTasks([
    { name: 'a', columns: [{ name: 'c', type: '' }], rowCount: 1 },
    { name: 'b', columns: [{ name: 'data', type: 'BLOB' }], rowCount: 1 },
  ]);
  assert.ok(tasks.some((t) => t.id === 'a:distinct'), 'empty type -> distinct');
  assert.ok(!tasks.some((t) => t.id === 'b:distinct'), 'blob -> no distinct');
});

test('0-row table: highest task skipped, count kept, SELECT * kept', () => {
  const tasks = generatePracticeTasks([
    { name: 't', columns: [{ name: 'amount', type: 'REAL' }], rowCount: 0 },
  ]);
  const ids = tasks.map((t) => t.id);
  assert.ok(ids.includes('t:count'), 'count present on 0-row table');
  assert.ok(ids.includes('t:all'), 'SELECT * present on 0-row table');
  assert.ok(!ids.includes('t:highest'), 'highest skipped on 0-row table');
});

test('0-row BLOB-only table -> only the COUNT task', () => {
  const tasks = generatePracticeTasks([
    { name: 'b', columns: [{ name: 'data', type: 'BLOB' }], rowCount: 0 },
  ]);
  assert.deepEqual(tasks.map((t) => t.id), ['b:all', 'b:count']);
});

test('per-table cap of 3', () => {
  // text + numeric + rows would yield 5 candidate tasks; capped to 3.
  const tasks = generatePracticeTasks([
    { name: 't', columns: [{ name: 'label', type: 'TEXT' }, { name: 'qty', type: 'INTEGER' }], rowCount: 9 },
  ]);
  assert.equal(tasks.length, 3);
  assert.deepEqual(tasks.map((t) => t.id), ['t:all', 't:count', 't:distinct']);
});

test('global cap of 12, tables in input order', () => {
  const tables = [];
  for (let i = 0; i < 10; i++) {
    tables.push({ name: `tbl${i}`, columns: [{ name: 'x', type: 'INTEGER' }], rowCount: 1 });
  }
  const tasks = generatePracticeTasks(tables);
  assert.equal(tasks.length, 12);
  // First table contributes all, count, (numeric) highest -> 3; deterministic order.
  assert.equal(tasks[0].id, 'tbl0:all');
  assert.equal(tasks[0].table, 'tbl0');
});

test('unique ids', () => {
  const tasks = generatePracticeTasks([
    { name: 'a', columns: [{ name: 'n', type: 'INT' }], rowCount: 2 },
    { name: 'b', columns: [{ name: 's', type: 'TEXT' }], rowCount: 2 },
  ]);
  const ids = tasks.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every task has exactly the contract keys', () => {
  const tasks = generatePracticeTasks([
    { name: 'orders', columns: [{ name: 'note', type: 'TEXT' }, { name: 'amount', type: 'REAL' }], rowCount: 5 },
  ]);
  assert.ok(tasks.length > 0);
  for (const t of tasks) {
    assert.deepEqual(Object.keys(t).sort(), ['id', 'orderMatters', 'prompt', 'solutionSql', 'table']);
  }
});

test('orderMatters is true only for the highest task', () => {
  const tasks = generatePracticeTasks([
    { name: 't', columns: [{ name: 'qty', type: 'INTEGER' }], rowCount: 5 },
  ]);
  for (const t of tasks) assert.equal(t.orderMatters, t.id.endsWith(':highest'));
  const highest = tasks.find((t) => t.id === 't:highest');
  assert.equal(highest.solutionSql, 'SELECT * FROM "t" ORDER BY "qty" DESC LIMIT 5');
});

test('malformed input does not throw', () => {
  assert.doesNotThrow(() => generatePracticeTasks(undefined));
  assert.doesNotThrow(() => generatePracticeTasks('nope'));
  assert.doesNotThrow(() => generatePracticeTasks([null, {}, { name: 'x' }]));
  assert.doesNotThrow(() => generatePracticeTasks([{ name: 'x', columns: undefined, rowCount: undefined }]));
  assert.doesNotThrow(() => generatePracticeTasks([{ name: 'x', columns: [null, 'str', {}], rowCount: 3 }]));
  assert.deepEqual(generatePracticeTasks([{ name: 'x' }]).map((t) => t.id), ['x:all', 'x:count']);
});

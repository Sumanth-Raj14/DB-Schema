import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuerySQL, suggestJoins } from '../src/utils/queryBuild.js';

const T = (name, alias) => ({ name, alias });

// ── buildQuerySQL: basics ────────────────────────────────────────────────────

test('simple select-all', () => {
  const sql = buildQuerySQL({ tables: [T('users', 't1')] }, 'postgresql');
  assert.equal(sql, 'SELECT\n  *\nFROM "users" "t1"');
});

test('column list with AS aliases', () => {
  const sql = buildQuerySQL({
    tables: [T('customers', 't1')],
    columns: [
      { alias: 't1', column: 'id' },
      { alias: 't1', column: 'name', as: 'customer_name' },
    ],
  }, 'postgres');
  assert.equal(sql, [
    'SELECT',
    '  "t1"."id",',
    '  "t1"."name" AS "customer_name"',
    'FROM "customers" "t1"',
  ].join('\n'));
});

test('DISTINCT', () => {
  const sql = buildQuerySQL({
    tables: [T('customers', 't1')],
    columns: [{ alias: 't1', column: 'city' }],
    distinct: true,
  }, 'postgresql');
  assert.equal(sql, 'SELECT DISTINCT\n  "t1"."city"\nFROM "customers" "t1"');
});

test('ORDER BY + LIMIT (pg/mysql/sqlite style)', () => {
  const spec = {
    tables: [T('orders', 't1')],
    orderBy: [
      { alias: 't1', column: 'created_at', dir: 'DESC' },
      { alias: 't1', column: 'id', dir: 'ASC' },
    ],
    limit: 50,
  };
  const tail = 'ORDER BY "t1"."created_at" DESC, "t1"."id" ASC\nLIMIT 50';
  assert.equal(buildQuerySQL(spec, 'postgresql'), `SELECT\n  *\nFROM "orders" "t1"\n${tail}`);
  assert.ok(buildQuerySQL(spec, 'sqlite').endsWith(tail));
});

// ── Joins ────────────────────────────────────────────────────────────────────

test('chained 3-table INNER + LEFT join', () => {
  const sql = buildQuerySQL({
    tables: [T('customers', 't1'), T('orders', 't2'), T('order_items', 't3')],
    joins: [
      { type: 'INNER', leftAlias: 't2', leftColumn: 'customer_id', rightAlias: 't1', rightColumn: 'id' },
      { type: 'LEFT', leftAlias: 't3', leftColumn: 'order_id', rightAlias: 't2', rightColumn: 'id' },
    ],
  }, 'postgresql');
  assert.equal(sql, [
    'SELECT',
    '  *',
    'FROM "customers" "t1"',
    'INNER JOIN "orders" "t2" ON "t2"."customer_id" = "t1"."id"',
    'LEFT JOIN "order_items" "t3" ON "t3"."order_id" = "t2"."id"',
  ].join('\n'));
});

test('RIGHT and FULL join types', () => {
  const mk = (type) => buildQuerySQL({
    tables: [T('a', 't1'), T('b', 't2')],
    joins: [{ type, leftAlias: 't1', leftColumn: 'x', rightAlias: 't2', rightColumn: 'y' }],
  }, 'postgresql');
  assert.ok(mk('RIGHT').includes('RIGHT JOIN "b" "t2" ON "t1"."x" = "t2"."y"'));
  assert.ok(mk('FULL').includes('FULL JOIN "b" "t2" ON "t1"."x" = "t2"."y"'));
});

test('composite join conditions on the same pair merge into one ON ... AND ...', () => {
  const sql = buildQuerySQL({
    tables: [T('a', 't1'), T('b', 't2')],
    joins: [
      { type: 'INNER', leftAlias: 't2', leftColumn: 'k1', rightAlias: 't1', rightColumn: 'p1' },
      { type: 'INNER', leftAlias: 't2', leftColumn: 'k2', rightAlias: 't1', rightColumn: 'p2' },
    ],
  }, 'postgresql');
  assert.ok(sql.includes('INNER JOIN "b" "t2" ON "t2"."k1" = "t1"."p1" AND "t2"."k2" = "t1"."p2"'), sql);
});

test('sqlite RIGHT/FULL join throws with the exact message', () => {
  const spec = {
    tables: [T('a', 't1'), T('b', 't2')],
    joins: [{ type: 'RIGHT', leftAlias: 't1', leftColumn: 'x', rightAlias: 't2', rightColumn: 'y' }],
  };
  assert.throws(() => buildQuerySQL(spec, 'sqlite'),
    { message: 'SQLite does not support RIGHT/FULL JOIN — flip the join direction instead.' });
  // Same spec is fine on postgres.
  assert.ok(buildQuerySQL(spec, 'postgresql').includes('RIGHT JOIN'));
});

test('unreachable join throws (neither side attached yet)', () => {
  assert.throws(() => buildQuerySQL({
    tables: [T('a', 't1'), T('b', 't2'), T('c', 't3')],
    joins: [
      { type: 'INNER', leftAlias: 't2', leftColumn: 'x', rightAlias: 't3', rightColumn: 'y' },
    ],
  }, 'postgresql'), /does not connect/);
});

test('table added but never joined throws; empty tables throws', () => {
  assert.throws(() => buildQuerySQL({ tables: [T('a', 't1'), T('b', 't2')], joins: [] }, 'postgresql'),
    /not joined/);
  assert.throws(() => buildQuerySQL({ tables: [] }, 'postgresql'), /at least one table/);
});

// ── Aggregates + auto GROUP BY ───────────────────────────────────────────────

test('aggregate auto-groups by every non-aggregated column', () => {
  const sql = buildQuerySQL({
    tables: [T('customers', 't1')],
    columns: [
      { alias: 't1', column: 'country' },
      { alias: 't1', column: 'id', agg: 'COUNT', as: 'n' },
      { alias: 't1', column: 'city', agg: 'COUNT DISTINCT', as: 'cities' },
    ],
  }, 'postgresql');
  assert.equal(sql, [
    'SELECT',
    '  "t1"."country",',
    '  COUNT("t1"."id") AS "n",',
    '  COUNT(DISTINCT "t1"."city") AS "cities"',
    'FROM "customers" "t1"',
    'GROUP BY "t1"."country"',
  ].join('\n'));
});

test('all-aggregate select emits no GROUP BY', () => {
  const sql = buildQuerySQL({
    tables: [T('orders', 't1')],
    columns: [{ alias: 't1', column: 'total', agg: 'SUM' }],
  }, 'postgresql');
  assert.equal(sql, 'SELECT\n  SUM("t1"."total")\nFROM "orders" "t1"');
});

// ── WHERE ────────────────────────────────────────────────────────────────────

test('every WHERE operator, IN parsing, IS NULL, AND/OR conjunctions', () => {
  const w = (conj, column, op, value) => ({ conj, alias: 't1', column, op, value });
  const sql = buildQuerySQL({
    tables: [T('t', 't1')],
    where: [
      w('AND', 'a', '=', 'x'),
      w('AND', 'b', '!=', 5),
      w('OR', 'c', '>', '10'),
      w('AND', 'd', '>=', 1.5),
      w('AND', 'e', '<', -3),
      w('AND', 'f', '<=', 0),
      w('AND', 'g', 'LIKE', 'a%'),
      w('AND', 'h', 'NOT LIKE', '42'),
      w('AND', 'i', 'IN', ' 1, 2, abc '),
      w('AND', 'j', 'NOT IN', "x,O'Brien"),
      w('AND', 'k', 'IS NULL', 'ignored'),
      w('OR', 'l', 'IS NOT NULL', undefined),
    ],
  }, 'postgresql');
  assert.equal(sql, [
    'SELECT',
    '  *',
    'FROM "t" "t1"',
    'WHERE "t1"."a" = \'x\'',
    '  AND "t1"."b" != 5',
    '  OR "t1"."c" > 10',
    '  AND "t1"."d" >= 1.5',
    '  AND "t1"."e" < -3',
    '  AND "t1"."f" <= 0',
    '  AND "t1"."g" LIKE \'a%\'',
    '  AND "t1"."h" NOT LIKE \'42\'',  // LIKE values always quoted, even numeric
    '  AND "t1"."i" IN (1, 2, \'abc\')',
    '  AND "t1"."j" NOT IN (\'x\', \'O\'\'Brien\')',
    '  AND "t1"."k" IS NULL',
    '  OR "t1"."l" IS NOT NULL',
  ].join('\n'));
});

test('empty IN list throws; unknown operator throws; unknown alias throws', () => {
  const base = { tables: [T('t', 't1')] };
  assert.throws(() => buildQuerySQL({ ...base, where: [{ conj: 'AND', alias: 't1', column: 'a', op: 'IN', value: ' , ' }] }, 'postgresql'), /at least one/);
  assert.throws(() => buildQuerySQL({ ...base, where: [{ conj: 'AND', alias: 't1', column: 'a', op: 'BETWEEN', value: 1 }] }, 'postgresql'), /Unsupported operator/);
  assert.throws(() => buildQuerySQL({ ...base, where: [{ conj: 'AND', alias: 'zz', column: 'a', op: '=', value: 1 }] }, 'postgresql'), /Unknown table alias/);
});

// ── Dialect specifics ────────────────────────────────────────────────────────

test('mysql doubles backslashes AND single quotes in string values; pg does not touch backslashes', () => {
  const spec = {
    tables: [T('t', 't1')],
    where: [{ conj: 'AND', alias: 't1', column: 'path', op: '=', value: "a\\b'c" }],
  };
  assert.equal(buildQuerySQL(spec, 'mysql'), [
    'SELECT',
    '  *',
    'FROM `t` `t1`',
    "WHERE `t1`.`path` = 'a\\\\b''c'",
  ].join('\n'));
  assert.ok(buildQuerySQL(spec, 'postgresql').endsWith("\"t1\".\"path\" = 'a\\b''c'"));
});

test('mariadb routes through the mysql dialect (backticks + backslash doubling)', () => {
  const sql = buildQuerySQL({
    tables: [T('t', 't1')],
    where: [{ conj: 'AND', alias: 't1', column: 'p', op: 'IN', value: 'a\\,b' }],
  }, 'mariadb');
  assert.ok(sql.includes("`t1`.`p` IN ('a\\\\', 'b')"), sql);
});

test('mssql: TOP after SELECT DISTINCT, bracket quoting, no LIMIT line', () => {
  const sql = buildQuerySQL({
    tables: [T('users', 't1')],
    columns: [{ alias: 't1', column: 'id' }],
    distinct: true,
    limit: 10,
  }, 'mssql');
  assert.equal(sql, 'SELECT DISTINCT TOP 10\n  [t1].[id]\nFROM [users] [t1]');
});

test('oracle: FETCH FIRST n ROWS ONLY', () => {
  const sql = buildQuerySQL({ tables: [T('logs', 't1')], limit: 5 }, 'oracle');
  assert.equal(sql, 'SELECT\n  *\nFROM "logs" "t1"\nFETCH FIRST 5 ROWS ONLY');
});

// ── Hostile identifiers ──────────────────────────────────────────────────────

test('hostile identifiers: embedded double quote + space (pg family)', () => {
  const sql = buildQuerySQL({
    tables: [{ name: 'weird"name', alias: 't1' }],
    columns: [{ alias: 't1', column: 'space col' }],
  }, 'postgresql');
  assert.equal(sql, 'SELECT\n  "t1"."space col"\nFROM "weird""name" "t1"');
});

test('hostile identifiers: embedded backtick (mysql)', () => {
  const sql = buildQuerySQL({
    tables: [{ name: 'tick`col', alias: 't1' }],
    columns: [{ alias: 't1', column: 'space col' }],
  }, 'mysql');
  assert.equal(sql, 'SELECT\n  `t1`.`space col`\nFROM `tick``col` `t1`');
});

test('hostile identifiers: embedded closing bracket (mssql)', () => {
  const sql = buildQuerySQL({
    tables: [{ name: 'a]b', alias: 't1' }],
    columns: [{ alias: 't1', column: 'weird"name' }],
  }, 'mssql');
  assert.equal(sql, 'SELECT\n  [t1].[weird"name]\nFROM [a]]b] [t1]');
});

// ── suggestJoins ─────────────────────────────────────────────────────────────

const MODEL = [
  { name: 'customers', columns: [], foreignKeys: [] },
  {
    name: 'orders',
    columns: [],
    foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
  },
  {
    name: 'shipments',
    columns: [],
    foreignKeys: [{
      columns: ['order_id', 'warehouse_id'],
      refTable: 'orders',
      refColumns: ['id', 'warehouse_id'],
    }],
  },
  {
    name: 'employees',
    columns: [],
    foreignKeys: [{ columns: ['manager_id'], refTable: 'employees', refColumns: ['id'] }],
  },
];

test('suggestJoins finds the FK regardless of which side was added first', () => {
  const expect = (tables, leftAlias, rightAlias) => {
    assert.deepEqual(suggestJoins(tables, MODEL), [{
      type: 'INNER',
      leftAlias,
      leftColumn: 'customer_id',
      rightAlias,
      rightColumn: 'id',
      label: 'orders.customer_id → customers.id',
    }]);
  };
  expect([T('orders', 't1'), T('customers', 't2')], 't1', 't2');
  expect([T('customers', 't1'), T('orders', 't2')], 't2', 't1'); // FK owner added second
});

test('suggestJoins: composite FK yields one suggestion per column pair', () => {
  const out = suggestJoins([T('orders', 't1'), T('shipments', 't2')], MODEL);
  assert.deepEqual(out, [
    { type: 'INNER', leftAlias: 't2', leftColumn: 'order_id', rightAlias: 't1', rightColumn: 'id', label: 'shipments.order_id → orders.id' },
    { type: 'INNER', leftAlias: 't2', leftColumn: 'warehouse_id', rightAlias: 't1', rightColumn: 'warehouse_id', label: 'shipments.warehouse_id → orders.warehouse_id' },
  ]);
});

test('suggestJoins: table added twice gets a suggestion per alias', () => {
  const out = suggestJoins([T('orders', 't1'), T('customers', 't2'), T('customers', 't3')], MODEL);
  assert.deepEqual(out.map((s) => `${s.leftAlias}.${s.leftColumn}->${s.rightAlias}.${s.rightColumn}`),
    ['t1.customer_id->t2.id', 't1.customer_id->t3.id']);
});

test('suggestJoins: self-referencing FK on a twice-added table suggests both directions', () => {
  const out = suggestJoins([T('employees', 'e1'), T('employees', 'e2')], MODEL);
  assert.deepEqual(out, [
    { type: 'INNER', leftAlias: 'e1', leftColumn: 'manager_id', rightAlias: 'e2', rightColumn: 'id', label: 'employees.manager_id → employees.id' },
    { type: 'INNER', leftAlias: 'e2', leftColumn: 'manager_id', rightAlias: 'e1', rightColumn: 'id', label: 'employees.manager_id → employees.id' },
  ]);
});

test('suggestJoins: no FK between the pair → no suggestions', () => {
  assert.deepEqual(suggestJoins([T('customers', 't1'), T('employees', 't2')], MODEL), []);
});

// ── Write statements (INSERT / UPDATE / DELETE) ──────────────────────────────

test('INSERT: columns and escaped values, dialect-quoted', () => {
  const spec = {
    mode: 'insert',
    tables: [T('users', 't1')],
    values: [
      { column: 'name', value: "O'Brien" },
      { column: 'age', value: 42 },
      { column: 'created', value: 'CURRENT_TIMESTAMP', raw: true },
    ],
  };
  assert.equal(buildQuerySQL(spec, 'postgresql'),
    'INSERT INTO "users" ("name", "age", "created")\nVALUES (\'O\'\'Brien\', 42, CURRENT_TIMESTAMP)');
  assert.match(buildQuerySQL(spec, 'mysql'), /INSERT INTO `users` \(`name`, `age`, `created`\)/);
  assert.match(buildQuerySQL(spec, 'mssql'), /INSERT INTO \[users\] \(\[name\]/);
});

test('UPDATE: SET lines plus the WHERE clause, columns unaliased', () => {
  const sql = buildQuerySQL({
    mode: 'update',
    tables: [T('users', 't1')],
    set: [{ column: 'name', value: 'Ada' }, { column: 'age', value: 36 }],
    where: [{ column: 'id', op: '=', value: 7 }],
  }, 'postgresql');
  assert.equal(sql, 'UPDATE "users"\nSET\n  "name" = \'Ada\',\n  "age" = 36\nWHERE "id" = 7');
});

test('DELETE: WHERE clause with IN and a second condition', () => {
  const sql = buildQuerySQL({
    mode: 'delete',
    tables: [T('users', 't1')],
    where: [
      { column: 'status', op: 'IN', value: "banned, spam" },
      { column: 'seen', op: 'IS NULL', conj: 'AND' },
    ],
  }, 'postgresql');
  assert.equal(sql, 'DELETE FROM "users"\nWHERE "status" IN (\'banned\', \'spam\')\n  AND "seen" IS NULL');
});

test('a WHERE-less UPDATE or DELETE is refused unless explicitly allowed', () => {
  const del = { mode: 'delete', tables: [T('users', 't1')] };
  assert.throws(() => buildQuerySQL(del, 'postgresql'), /every row/);
  assert.equal(buildQuerySQL({ ...del, allowNoWhere: true }, 'postgresql'), 'DELETE FROM "users"');

  const upd = { mode: 'update', tables: [T('users', 't1')], set: [{ column: 'a', value: 1 }] };
  assert.throws(() => buildQuerySQL(upd, 'postgresql'), /every row/);
  assert.match(buildQuerySQL({ ...upd, allowNoWhere: true }, 'postgresql'), /^UPDATE "users"\nSET\n {2}"a" = 1$/);
});

test('writes target exactly one table and need at least one column', () => {
  assert.throws(() => buildQuerySQL({ mode: 'insert', tables: [] }, 'postgresql'), /Pick a table/);
  assert.throws(() => buildQuerySQL({ mode: 'insert', tables: [T('a', 't1')] }, 'postgresql'), /at least one column/);
  assert.throws(() => buildQuerySQL({
    mode: 'update', tables: [T('a', 't1'), T('b', 't2')],
    set: [{ column: 'x', value: 1 }], where: [{ column: 'id', op: '=', value: 1 }],
  }, 'postgresql'), /one table/);
  assert.throws(() => buildQuerySQL({
    mode: 'insert', tables: [T('a', 't1')],
    values: [{ column: 'x', value: 1 }, { column: 'x', value: 2 }],
  }, 'postgresql'), /set twice/);
  assert.throws(() => buildQuerySQL({ mode: 'upsert', tables: [T('a', 't1')] }, 'postgresql'), /Unsupported statement/);
});

test('a spec with no mode is still a SELECT — existing callers are unaffected', () => {
  assert.match(buildQuerySQL({ tables: [T('users', 't1')] }, 'postgresql'), /^SELECT/);
});

test('mysql backslash escaping applies to written values too', () => {
  const sql = buildQuerySQL({
    mode: 'insert', tables: [T('t', 't1')], values: [{ column: 'p', value: 'a\\B' }],
  }, 'mysql');
  // MySQL treats a backslash as an escape character, so it must be doubled.
  assert.equal(sql, "INSERT INTO `t` (`p`)\nVALUES ('a\\\\B')");
});

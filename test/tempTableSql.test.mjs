import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTempTableSql, duplicateQuery, tempTableKind } from '../src/utils/tempTableSql.js';

/* A saved query as the builder stores it — deliberately nested, because the
   nesting is the whole point of the duplicate test below. */
const savedQuery = () => ({
  id: 'q1',
  name: 'Orders by customer',
  spec: {
    mode: 'select',
    tables: [{ name: 'orders', alias: 't1' }, { name: 'customers', alias: 't2' }],
    joins: [{ type: 'INNER', leftAlias: 't1', leftColumn: 'customer_id', rightAlias: 't2', rightColumn: 'id' }],
    cols: [{ alias: 't1', column: 'total', agg: 'SUM', as: 'revenue' }],
    filters: [{ conj: 'AND', alias: 't1', column: 'status', op: '=', value: 'paid' }],
    orderBy: [{ alias: 't1', column: 'total', dir: 'DESC' }],
    limit: '50',
    distinct: false,
  },
});

/* ── duplicate ───────────────────────────────────────────────────────────── */

test('a duplicate gets a new id and a "(copy)" name', () => {
  const copy = duplicateQuery(savedQuery(), 'q2');
  assert.equal(copy.id, 'q2');
  assert.equal(copy.name, 'Orders by customer (copy)');
});

// THE bug this exists to prevent: a shallow copy shares the nested arrays, so
// editing the duplicate edits the original and the user loses a saved query
// without ever being told.
test('editing a duplicate leaves the original untouched, all the way down', () => {
  const original = savedQuery();
  const copy = duplicateQuery(original, 'q2');

  copy.spec.tables.push({ name: 'items', alias: 't3' });
  copy.spec.tables[0].alias = 'x1';
  copy.spec.filters[0].value = 'refunded';
  copy.spec.joins[0].leftColumn = 'wrong';
  copy.spec.cols[0].agg = 'MIN';
  copy.spec.limit = '1';

  assert.equal(original.spec.tables.length, 2, 'the original kept its table count');
  assert.equal(original.spec.tables[0].alias, 't1');
  assert.equal(original.spec.filters[0].value, 'paid');
  assert.equal(original.spec.joins[0].leftColumn, 'customer_id');
  assert.equal(original.spec.cols[0].agg, 'SUM');
  assert.equal(original.spec.limit, '50');
});

test('no object is shared between the original and the duplicate', () => {
  const original = savedQuery();
  const copy = duplicateQuery(original, 'q2');
  assert.notEqual(copy.spec, original.spec);
  assert.notEqual(copy.spec.tables, original.spec.tables);
  assert.notEqual(copy.spec.tables[0], original.spec.tables[0]);
  assert.notEqual(copy.spec.filters[0], original.spec.filters[0]);
});

test('a nameless query still gets a usable name, and a non-object is refused', () => {
  assert.equal(duplicateQuery({ id: 'a' }, 'b').name, 'Query (copy)');
  assert.throws(() => duplicateQuery(null, 'b'), /no query to duplicate/);
});

/* ── dialect selection ───────────────────────────────────────────────────── */

// Matching engine NAMES has already caused a real bug in this repo. These are
// the rows that punish it: Supabase is not called "postgres", and Babelfish is
// a PostgreSQL product that must take the T-SQL branch.
test('the dialect comes from the wire protocol, not the engine name', () => {
  assert.equal(tempTableKind('supabase'), 'postgres');
  assert.equal(tempTableKind('cockroachdb'), 'postgres');
  assert.equal(tempTableKind('babelfish'), 'mssql');
  assert.equal(tempTableKind('tidb'), 'mysql');
  assert.equal(tempTableKind('libsql'), 'sqlite');
  assert.equal(tempTableKind('duckdb'), 'postgres', 'DuckDB answers Postgres SQL');
  assert.equal(tempTableKind('oracle-atp'), 'oracle');
});

test('engines with no temporary-table syntax report null instead of bad SQL', () => {
  assert.equal(tempTableKind('mongodb'), null);
  assert.equal(tempTableKind('redis'), null);
  assert.equal(tempTableKind('not-a-real-engine'), null);
  assert.throws(() => createTempTableSql({ name: 't', columns: [{ name: 'a', type: 'INT' }] }, 'mongodb'), /no temporary table syntax/);
});

/* ── generated SQL, per dialect ──────────────────────────────────────────── */

test('PostgreSQL: both forms', () => {
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: [{ name: 'id', type: 'INT' }, { name: 'label', type: 'VARCHAR(50)' }] }, 'postgres'),
    'CREATE TEMP TABLE "scratch" (\n  "id" INT,\n  "label" VARCHAR(50)\n)',
  );
  assert.equal(
    createTempTableSql({ name: 'scratch', fromSelect: 'SELECT *\nFROM "orders"' }, 'postgres'),
    'CREATE TEMP TABLE "scratch" AS\nSELECT *\nFROM "orders"',
  );
});

test('MySQL: TEMPORARY, and ENGINE=MEMORY only for the RAM variant', () => {
  const cols = [{ name: 'id', type: 'INT' }];
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: cols }, 'mysql'),
    'CREATE TEMPORARY TABLE `scratch` (\n  `id` INT\n)',
  );
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: cols, ram: true }, 'mysql'),
    'CREATE TEMPORARY TABLE `scratch` (\n  `id` INT\n) ENGINE=MEMORY',
  );
  // ENGINE must come before AS, or MySQL rejects the statement.
  assert.equal(
    createTempTableSql({ name: 'scratch', fromSelect: 'SELECT 1', ram: true }, 'mysql'),
    'CREATE TEMPORARY TABLE `scratch` ENGINE=MEMORY AS\nSELECT 1',
  );
});

test('SQL Server: a #local temporary table, and SELECT … INTO for the query form', () => {
  const sql = createTempTableSql({ name: 'scratch', columns: [{ name: 'id', type: 'INT' }] }, 'mssql');
  assert.equal(sql, 'CREATE TABLE [#scratch] (\n  [id] INT\n)');
  // T-SQL has no CREATE TABLE AS SELECT — generating one would never run.
  const asSelect = createTempTableSql({ name: 'scratch', fromSelect: 'SELECT 1 AS n' }, 'mssql');
  assert.match(asSelect, /^SELECT \*\nINTO \[#scratch\]\nFROM \(\nSELECT 1 AS n\n\) AS src$/);
  assert.doesNotMatch(asSelect, /CREATE TABLE/);
  // An author who already typed the # must not end up with ##, which is a
  // GLOBAL temporary table — visible to every other session on the server.
  assert.match(createTempTableSql({ name: '#scratch', columns: [{ name: 'id', type: 'INT' }] }, 'mssql'), /\[#scratch\]/);
});

test('SQLite: TEMP, and RAM asks for nothing extra in the statement', () => {
  const cols = [{ name: 'id', type: 'INTEGER' }];
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: cols }, 'sqlite'),
    'CREATE TEMP TABLE "scratch" (\n  "id" INTEGER\n)',
  );
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: cols, ram: true }, 'sqlite'),
    createTempTableSql({ name: 'scratch', columns: cols }, 'sqlite'),
  );
});

test('Oracle: the ORA$PTT_ prefix is added, and never doubled', () => {
  assert.equal(
    createTempTableSql({ name: 'scratch', columns: [{ name: 'id', type: 'NUMBER' }] }, 'oracle'),
    'CREATE PRIVATE TEMPORARY TABLE "ORA$PTT_scratch" (\n  "id" NUMBER\n) ON COMMIT PRESERVE DEFINITION',
  );
  assert.equal(
    createTempTableSql({ name: 'ORA$PTT_scratch', fromSelect: 'SELECT 1 FROM dual' }, 'oracle'),
    'CREATE PRIVATE TEMPORARY TABLE "ORA$PTT_scratch" ON COMMIT PRESERVE DEFINITION AS\nSELECT 1 FROM dual',
  );
});

/* ── injection ───────────────────────────────────────────────────────────── */

/* Strip the escaped (doubled) delimiters, then count what is left. A payload
   that escaped the identifier would leave an odd number behind. */
const bare = (sql, ch) => sql.split(ch + ch).join('').split(ch).length - 1;

test('a delimiter inside a table name cannot break out of the identifier', () => {
  const name = 'x"; DROP TABLE users; --';
  const pg = createTempTableSql({ name, columns: [{ name: 'id', type: 'INT' }] }, 'postgres');
  assert.equal(bare(pg, '"'), 4, 'two quotes around the name, two around the column — none from the payload');
  assert.match(pg, /"x""; DROP TABLE users; --"/);

  const my = createTempTableSql({ name: 'x`; DROP TABLE users; --', columns: [{ name: 'id', type: 'INT' }] }, 'mysql');
  assert.equal(bare(my, '`'), 4);

  const ms = createTempTableSql({ name: 'x]; DROP TABLE users; --', columns: [{ name: 'id', type: 'INT' }] }, 'mssql');
  assert.equal(bare(ms, ']'), 2, 'one closing bracket for the name, one for the column');

  // Oracle: the prefix must survive the escaping, or the statement is rejected.
  const ora = createTempTableSql({ name: 'x"; DROP TABLE users; --', columns: [{ name: 'id', type: 'INT' }] }, 'oracle');
  assert.match(ora, /"ORA\$PTT_x""; DROP TABLE users; --"/);
  assert.equal(bare(ora, '"'), 4);
});

test('a column name with a delimiter is escaped too', () => {
  const sql = createTempTableSql({ name: 't', columns: [{ name: 'a") --', type: 'INT' }] }, 'postgres');
  assert.equal(bare(sql, '"'), 4);
  assert.match(sql, /"a""\) --" INT/);
});

// A type cannot be quoted — it is syntax — so the only safe answer is refusal.
test('a column type that is not a type is refused, not escaped', () => {
  assert.throws(
    () => createTempTableSql({ name: 't', columns: [{ name: 'a', type: 'INT); DROP TABLE users; --' }] }, 'postgres'),
    /is not a column type/,
  );
  assert.throws(
    () => createTempTableSql({ name: 't', columns: [{ name: 'a', type: "VARCHAR(5) DEFAULT 'x'" }] }, 'postgres'),
    /is not a column type/,
  );
  // …while the shapes a real type takes still pass.
  for (const type of ['INT', 'VARCHAR(50)', 'NUMERIC(10,2)', 'TIMESTAMP WITH TIME ZONE', 'TEXT[]']) {
    assert.doesNotThrow(() => createTempTableSql({ name: 't', columns: [{ name: 'a', type }] }, 'postgres'), type);
  }
});

/* ── spec validation ─────────────────────────────────────────────────────── */

test('an unusable spec throws instead of generating broken SQL', () => {
  assert.throws(() => createTempTableSql({ name: '  ', columns: [{ name: 'a', type: 'INT' }] }, 'postgres'), /name/);
  assert.throws(() => createTempTableSql({ name: 't' }, 'postgres'), /columns, or a SELECT/);
  assert.throws(() => createTempTableSql({ name: 't', columns: [] }, 'postgres'), /columns, or a SELECT/);
  assert.throws(() => createTempTableSql({ name: 'a\nb', columns: [{ name: 'a', type: 'INT' }] }, 'postgres'), /control characters/);
});

test('a SELECT wins over a stale column list, and its trailing semicolon is dropped', () => {
  // The builder hands over whatever buildQuerySQL produced; a second semicolon
  // on the end would make this two statements on drivers that split on them.
  const sql = createTempTableSql(
    { name: 't', columns: [{ name: 'gone', type: 'NOPE()' }], fromSelect: 'SELECT 1;  ' },
    'postgres',
  );
  assert.equal(sql, 'CREATE TEMP TABLE "t" AS\nSELECT 1');
});

test('nothing is generated with a trailing semicolon', () => {
  for (const kind of ['postgres', 'mysql', 'mssql', 'sqlite', 'oracle']) {
    const sql = createTempTableSql({ name: 't', columns: [{ name: 'a', type: 'INT' }] }, kind);
    assert.ok(!sql.trimEnd().endsWith(';'), `${kind} must not end with ";" — node-oracledb rejects it`);
  }
});

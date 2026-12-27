import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUpdatable } from '../src/utils/updatableView.js';

// The failure this module prevents is not "the engine refuses the UPDATE" — it
// is an UPDATE whose WHERE matches more than one row, which edits the WRONG
// ROW and reports success. So every case below that says "not updatable" is a
// row that would otherwise have been silently overwritten, or an edit the user
// would have made blind.

const customers = {
  name: 'customers',
  schema: 'public',
  kind: 'table',
  primaryKey: ['id'],
  columns: [
    { name: 'id', isPk: true },
    { name: 'name' },
    { name: 'region' },
    { name: 'active' },
  ],
};

const orders = {
  name: 'orders', schema: 'public', kind: 'table', primaryKey: ['id'],
  columns: [{ name: 'id', isPk: true }, { name: 'customer_id' }, { name: 'total' }],
};

const MODEL = [customers, orders];

/** A view over `customers`, with whatever SELECT the case needs. */
const view = (definition, columns = ['id', 'name', 'region'], extra = {}) => ({
  name: 'v', schema: 'public', kind: 'view', definition,
  columns: columns.map((name) => ({ name })), ...extra,
});

test('a plain single-table view that carries the primary key is updatable', () => {
  const r = isUpdatable(view('SELECT id, name, region FROM customers WHERE active'), 'postgres', MODEL);
  assert.equal(r.updatable, true);
  assert.deepEqual(r.keyColumns, ['id']);
  assert.match(r.reason, /customers/);
});

test('a CREATE VIEW … AS wrapper is stripped before the SELECT is read', () => {
  const r = isUpdatable(view('CREATE VIEW public.v AS SELECT id, name, region FROM customers'), 'postgres', MODEL);
  assert.equal(r.updatable, true, r.reason);
});

test('quoted, mixed-case identifiers still resolve to the base table', () => {
  // maskLiterals blanks double-quoted text, so the base table has to be read
  // from the RAW definition at the masked offset — this is that regression.
  const r = isUpdatable(
    { ...view('SELECT "id", "name" FROM "public"."Customers"', ['id', 'name']) },
    'postgres',
    [{ ...customers, name: 'Customers' }]
  );
  assert.equal(r.updatable, true, r.reason);
  assert.deepEqual(r.keyColumns, ['id']);
});

// ── the clause rules, each naming the clause that blocks it ─────────────────

const blocked = [
  ['GROUP BY', 'SELECT region, min(id) AS id FROM customers GROUP BY region', /GROUP BY|aggregate/],
  ['DISTINCT', 'SELECT DISTINCT region, id FROM customers', /DISTINCT/],
  ['HAVING', 'SELECT id FROM customers HAVING id > 1', /HAVING|aggregate/],
  ['a set operation', 'SELECT id, name FROM customers UNION SELECT id, name FROM orders', /set operation/],
  ['a window function', 'SELECT id, row_number() OVER (ORDER BY name) AS n FROM customers', /window function/],
  ['an aggregate', 'SELECT count(id) AS id FROM customers', /aggregate/],
  ['LIMIT', 'SELECT id, name FROM customers LIMIT 10', /LIMIT/],
  ['OFFSET', 'SELECT id, name FROM customers OFFSET 5', /LIMIT \/ OFFSET/],
  ['a join', 'SELECT c.id, o.total FROM customers c JOIN orders o ON o.customer_id = c.id', /ONE table/],
  ['a comma join', 'SELECT c.id FROM customers c, orders o', /ONE table/],
  ['a derived table', 'SELECT id, name FROM (SELECT * FROM customers) s', /derived table/],
  ['a CTE', 'WITH c AS (SELECT * FROM customers) SELECT id FROM c', /WITH \(CTE\)/],
];

for (const [label, sql, expect] of blocked) {
  test(`${label} blocks the edit, and the reason says so`, () => {
    const r = isUpdatable(view(sql), 'postgres', MODEL);
    assert.equal(r.updatable, false, `expected ${label} to block`);
    assert.match(r.reason, expect);
    assert.deepEqual(r.keyColumns, []);
  });
}

test('a keyword inside a string literal does not change the verdict', () => {
  // The whole reason for masking: 'group by' is DATA here, not a clause. Before
  // masking this read as a GROUP BY and a perfectly editable view went
  // read-only with a reason naming a clause that is not in it.
  const r = isUpdatable(
    view("SELECT id, name, 'group by' AS note FROM customers WHERE region <> 'union all'", ['id', 'name', 'note']),
    'postgres',
    MODEL
  );
  assert.equal(r.updatable, true, r.reason);
});

test('a comment containing a blocking clause does not change the verdict', () => {
  const r = isUpdatable(view('SELECT id, name, region FROM customers -- no DISTINCT here\n'), 'postgres', MODEL);
  assert.equal(r.updatable, true, r.reason);
});

// ── the key-preserved rules: the wrong-row failures ────────────────────────

test('a view that drops the base primary key is not updatable', () => {
  // This is the dangerous one. `UPDATE v SET name=… WHERE name=…` would match
  // every customer with that name, so the grid must never offer the edit.
  const r = isUpdatable(view('SELECT name, region FROM customers', ['name', 'region']), 'postgres', MODEL);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /primary key \(id\)/);
});

test('a view over a table with no primary key is not updatable', () => {
  const log = { name: 'log', schema: 'public', kind: 'table', primaryKey: [], columns: [{ name: 'msg' }] };
  const r = isUpdatable(view('SELECT msg FROM log', ['msg']), 'postgres', [log]);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /no primary key/);
});

test('a base table missing from the model is not updatable', () => {
  const r = isUpdatable(view('SELECT id, name FROM elsewhere', ['id', 'name']), 'postgres', MODEL);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /elsewhere/);
});

test('without the model there is no key to confirm, so the answer is no', () => {
  const r = isUpdatable(view('SELECT id, name FROM customers'), 'postgres');
  assert.equal(r.updatable, false);
});

test('a composite primary key must be carried through in full', () => {
  const pair = {
    name: 'pair', schema: 'public', kind: 'table', primaryKey: ['a', 'b'],
    columns: [{ name: 'a', isPk: true }, { name: 'b', isPk: true }, { name: 'v' }],
  };
  assert.equal(isUpdatable(view('SELECT a, v FROM pair', ['a', 'v']), 'postgres', [pair]).updatable, false);
  const ok = isUpdatable(view('SELECT a, b, v FROM pair', ['a', 'b', 'v']), 'postgres', [pair]);
  assert.equal(ok.updatable, true, ok.reason);
  assert.deepEqual(ok.keyColumns, ['a', 'b']);
});

// ── per-engine ─────────────────────────────────────────────────────────────

test('SQLite is never updatable, and says why', () => {
  const r = isUpdatable(view('SELECT id, name FROM customers'), 'sqlite', MODEL);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /INSTEAD OF trigger/);
});

test('an engine whose rules we have not implemented is not updatable', () => {
  for (const kind of ['jdbc', 'mongodb', 'duckdb', 'cassandra', undefined]) {
    assert.equal(isUpdatable(view('SELECT id, name FROM customers'), kind, MODEL).updatable, false, String(kind));
  }
});

test('the verdict is decided by wire kind, not by engine name', () => {
  // CockroachDB, Supabase, Neon and the rest are all kind 'postgres'. Matching
  // engine NAMES here has already caused a real bug in this codebase.
  const sql = 'SELECT id, name, region FROM customers';
  for (const kind of ['postgres', 'mysql', 'mssql', 'oracle']) {
    assert.equal(isUpdatable(view(sql), kind, MODEL).updatable, true, kind);
  }
});

test('SQL Server blocks TOP with ORDER BY, but not TOP alone', () => {
  const top = 'SELECT TOP 10 id, name, region FROM customers';
  assert.equal(isUpdatable(view(top), 'mssql', MODEL).updatable, true);
  const r = isUpdatable(view(`${top} ORDER BY name`), 'mssql', MODEL);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /TOP together with ORDER BY/);
  // Other engines have no TOP, so the rule must not leak into them.
  assert.equal(isUpdatable(view('SELECT id, name, region FROM customers ORDER BY name'), 'postgres', MODEL).updatable, true);
});

test('a materialized view is never updatable', () => {
  const r = isUpdatable(view('SELECT id, name FROM customers', ['id', 'name'], { kind: 'materialized_view' }), 'postgres', MODEL);
  assert.equal(r.updatable, false);
  assert.match(r.reason, /stored copy/);
});

test('a view with no definition text is not updatable', () => {
  assert.equal(isUpdatable(view(''), 'postgres', MODEL).updatable, false);
  assert.equal(isUpdatable(view(null), 'postgres', MODEL).updatable, false);
  assert.equal(isUpdatable(null, 'postgres', MODEL).updatable, false);
});

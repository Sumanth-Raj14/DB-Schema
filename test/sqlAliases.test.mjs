import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAliases, tableForAlias, aliasContext } from '../src/utils/sqlAliases.js';

// The feature this backs: "SELECT o." offers the columns of ORDERS, not of
// every table in the database. Every test below is a way that can go wrong.

const pairs = (sql) => parseAliases(sql).map((a) => `${a.alias}=${a.schema ? `${a.schema}.` : ''}${a.table}`);

test('an alias is read with or without AS, and with or without a schema', () => {
  assert.deepEqual(pairs('SELECT * FROM orders o'), ['o=orders']);
  assert.deepEqual(pairs('SELECT * FROM orders AS o'), ['o=orders']);
  assert.deepEqual(pairs('SELECT * FROM public.orders o'), ['o=public.orders']);
  assert.deepEqual(pairs('select * from PUBLIC . orders as O'), ['O=PUBLIC.orders']);
});

test('a table with no alias answers to its own name', () => {
  // Otherwise "SELECT orders.|" — the way most people write it — completes nothing.
  assert.deepEqual(parseAliases('SELECT * FROM orders'), [{ alias: 'orders', table: 'orders', schema: null }]);
  assert.deepEqual(pairs('SELECT * FROM public.orders'), ['orders=public.orders']);
});

test('a keyword after the table is not an alias', () => {
  // "FROM orders WHERE" used to name an alias called "where", and then
  // "orders." resolved to nothing.
  assert.deepEqual(pairs('SELECT * FROM orders WHERE id = 1'), ['orders=orders']);
  assert.deepEqual(pairs('SELECT * FROM orders ORDER BY id'), ['orders=orders']);
  assert.deepEqual(pairs('SELECT * FROM a JOIN b ON a.id = b.a_id'), ['a=a', 'b=b']);
});

test('every kind of join contributes its alias', () => {
  for (const kind of ['JOIN', 'INNER JOIN', 'LEFT JOIN', 'LEFT OUTER JOIN', 'RIGHT JOIN',
    'RIGHT OUTER JOIN', 'FULL OUTER JOIN', 'CROSS JOIN', 'NATURAL JOIN']) {
    assert.deepEqual(
      pairs(`SELECT * FROM orders o ${kind} customers c ON o.cid = c.id`),
      ['o=orders', 'c=customers'],
      kind,
    );
  }
});

test('several joins and a comma list are all collected', () => {
  assert.deepEqual(
    pairs('SELECT * FROM orders o JOIN customers c ON o.cid = c.id LEFT JOIN items AS i ON i.oid = o.id'),
    ['o=orders', 'c=customers', 'i=items'],
  );
  assert.deepEqual(pairs('SELECT * FROM orders o, customers c, items'), ['o=orders', 'c=customers', 'items=items']);
});

test('a subquery contributes its inner aliases but not an invented outer one', () => {
  // "(SELECT …) recent" has no table behind it, so offering columns for
  // "recent." would mean guessing. The inner "orders o" is real and stays.
  assert.deepEqual(pairs('SELECT * FROM (SELECT id FROM orders o) recent'), ['o=orders']);
  assert.deepEqual(
    pairs('SELECT * FROM (SELECT id FROM orders) AS recent JOIN customers c ON c.id = recent.id'),
    ['orders=orders', 'c=customers'],
  );
  assert.equal(tableForAlias('SELECT * FROM (SELECT id FROM orders) recent', 'recent'), null);
});

test('a comment or a string containing "FROM x y" creates no alias', () => {
  // The whole reason this masks literals first: a note in a script must not
  // start resolving aliases that do not exist.
  assert.deepEqual(pairs('-- FROM secrets s\nSELECT * FROM orders o'), ['o=orders']);
  assert.deepEqual(pairs('/* FROM secrets s */ SELECT * FROM orders o'), ['o=orders']);
  assert.deepEqual(pairs("SELECT 'FROM secrets s' AS note FROM orders o"), ['o=orders']);
  assert.equal(tableForAlias('-- FROM secrets s\nSELECT 1', 's'), null);
});

test('tableForAlias matches the alias case-insensitively', () => {
  const sql = 'SELECT * FROM public.Orders O JOIN customers c ON O.cid = c.id';
  assert.deepEqual(tableForAlias(sql, 'o'), { table: 'Orders', schema: 'public' });
  assert.deepEqual(tableForAlias(sql, 'C'), { table: 'customers', schema: null });
  assert.equal(tableForAlias(sql, 'zz'), null);
  assert.equal(tableForAlias(sql, ''), null);
  assert.equal(tableForAlias(sql, null), null);
});

test('the caret right after "o." resolves while the statement is still invalid', () => {
  // The exact moment completion runs: the dot has been typed, the column has
  // not, and no parser would accept this text.
  const sql = 'SELECT o. FROM orders o';
  const at = sql.indexOf('.') + 1;
  assert.deepEqual(aliasContext(sql, at), { alias: 'o', table: 'orders', schema: null });

  const multi = 'SELECT o. FROM orders o JOIN customers c ON o.cid = c.id';
  assert.deepEqual(
    aliasContext(multi, multi.indexOf('.') + 1),
    { alias: 'o', table: 'orders', schema: null },
    'the join must not win over the aliased FROM table',
  );
});

test('a column prefix already typed still resolves', () => {
  const sql = 'SELECT c.na FROM orders o JOIN customers c ON o.cid = c.id';
  assert.deepEqual(aliasContext(sql, sql.indexOf('.na') + 3), { alias: 'c', table: 'customers', schema: null });
});

test('the caret anywhere else returns null', () => {
  const sql = 'SELECT o.id FROM orders o';
  assert.equal(aliasContext(sql, 0), null);
  assert.equal(aliasContext(sql, 7), null, 'before the alias');
  assert.equal(aliasContext(sql, sql.length), null, 'after the alias declaration');
  assert.equal(aliasContext(sql, sql.indexOf('o.') + 1), null, 'on the alias, before the dot');
  assert.equal(aliasContext('SELECT x. FROM orders o', 9), null, 'unknown alias');
  assert.equal(aliasContext('', 0), null);
  assert.equal(aliasContext(null, 3), null);
});

test('a dot inside a string or comment never opens completion', () => {
  const inString = "SELECT 'o. ' FROM orders o";
  assert.equal(aliasContext(inString, inString.indexOf('.') + 1), null);
  const inComment = '-- o. \nSELECT * FROM orders o';
  assert.equal(aliasContext(inComment, inComment.indexOf('.') + 1), null);
});

test('an out-of-range caret is clamped rather than throwing', () => {
  const sql = 'SELECT o. FROM orders o';
  assert.equal(aliasContext(sql, -5), null);
  assert.equal(aliasContext(sql, 9999), null);
});

// SQL refactoring. The entire value over find-and-replace is that it does NOT
// touch identifiers inside comments and string literals, and does not corrupt
// quoting — so those are the tests that matter most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findUsages, renameIdentifier, usageLines, extractCte, findAliases, needsQuoting,
} from '../src/utils/sqlRefactor.js';

test('findUsages finds bare and quoted occurrences', () => {
  const sql = 'SELECT * FROM orders JOIN "orders" o ON 1=1';
  const hits = findUsages(sql, 'orders');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].quoted, false);
  assert.equal(hits[1].quoted, true);
});

test('findUsages ignores the name inside a string literal', () => {
  const sql = "SELECT 'orders' AS label FROM customers";
  assert.deepEqual(findUsages(sql, 'orders'), []);
});

test('findUsages ignores the name inside a comment', () => {
  const sql = 'SELECT 1 -- orders is mentioned here\nFROM customers';
  assert.deepEqual(findUsages(sql, 'orders'), []);
});

test('findUsages does not match a word that merely contains the name', () => {
  const sql = 'SELECT * FROM order_items, reorders';
  assert.deepEqual(findUsages(sql, 'orders'), []);
});

test('findUsages marks a schema-qualified occurrence', () => {
  const hits = findUsages('SELECT * FROM shop.orders', 'orders');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].qualified, true);
});

test('rename replaces every real usage and leaves literals alone', () => {
  const sql = "SELECT * FROM orders WHERE note = 'orders' -- orders\n";
  const r = renameIdentifier(sql, 'orders', 'sales_orders');
  assert.equal(r.count, 1);
  assert.match(r.sql, /FROM sales_orders/);
  assert.match(r.sql, /'orders'/, 'the literal must be untouched');
  assert.match(r.sql, /-- orders/, 'the comment must be untouched');
});

test('rename keeps whichever quoting style each occurrence had', () => {
  const sql = 'SELECT * FROM "orders" JOIN [orders] ON 1=1';
  const r = renameIdentifier(sql, 'orders', 'sales');
  assert.match(r.sql, /"sales"/);
  assert.match(r.sql, /\[sales\]/, 'a T-SQL bracket must not become a double quote');
});

test('rename quotes the new name when it needs it', () => {
  const r = renameIdentifier('SELECT * FROM orders', 'orders', 'sales orders');
  assert.match(r.sql, /"sales orders"/, 'a name with a space must come out quoted');
});

test('rename is a no-op when the name does not appear', () => {
  const sql = 'SELECT * FROM customers';
  const r = renameIdentifier(sql, 'orders', 'sales');
  assert.equal(r.count, 0);
  assert.equal(r.sql, sql);
});

test('rename handles several occurrences without corrupting offsets', () => {
  const sql = 'SELECT o.id FROM orders o JOIN orders p ON o.id = p.id WHERE orders.x = 1';
  const r = renameIdentifier(sql, 'orders', 'ord');
  assert.equal(r.count, 3);
  assert.equal((r.sql.match(/\bord\b/g) || []).length, 3);
  assert.ok(!r.sql.includes('orders'));
});

test('rename to a longer name still replaces every occurrence', () => {
  // Replacing left-to-right would shift later offsets and corrupt the text.
  const sql = 'FROM a JOIN a ON a.x = a.y';
  const r = renameIdentifier(sql, 'a', 'much_longer_name');
  assert.equal(r.count, 4);
  assert.ok(!/\ba\b/.test(r.sql), r.sql);
});

test('usageLines reports 1-based line and column with the source line', () => {
  const sql = 'SELECT 1\nFROM orders\nWHERE 1=1';
  const [u] = usageLines(sql, 'orders');
  assert.equal(u.line, 2);
  assert.equal(u.column, 6);
  assert.equal(u.text, 'FROM orders');
});

test('extractCte lifts a subquery into a WITH clause', () => {
  const sql = 'SELECT * FROM (SELECT id FROM orders) t';
  const start = sql.indexOf('(');
  const end = sql.indexOf(') t') + 1;
  const r = extractCte(sql, start, end, 'recent');
  assert.equal(r.ok, true);
  assert.match(r.sql, /^WITH recent AS \(/);
  assert.match(r.sql, /SELECT id FROM orders/);
  assert.match(r.sql, /FROM recent t/);
});

test('extractCte adds to an existing WITH instead of nesting a second one', () => {
  const sql = 'WITH a AS (SELECT 1) SELECT * FROM (SELECT id FROM orders) t';
  const start = sql.lastIndexOf('(SELECT id');
  const end = sql.indexOf(') t') + 1;
  const r = extractCte(sql, start, end, 'b');
  assert.equal(r.ok, true);
  assert.equal((r.sql.match(/\bWITH\b/gi) || []).length, 1, 'a second WITH would be invalid SQL');
  assert.match(r.sql, /b AS \(/);
});

test('extractCte refuses rather than guessing', () => {
  const sql = 'SELECT id, name FROM orders';
  assert.equal(extractCte(sql, 7, 9).ok, false, 'a column list is not a SELECT');
  assert.equal(extractCte(sql, 0, 0).ok, false, 'an empty selection');
  const unbalanced = extractCte('X (SELECT 1', 2, 11);
  assert.equal(unbalanced.ok, false);
  assert.match(unbalanced.reason, /unbalanced|complete/i);
});

test('findAliases reports table aliases', () => {
  const a = findAliases('SELECT * FROM orders o JOIN customers AS c ON o.customer_id = c.id');
  assert.deepEqual(a.map((x) => [x.table, x.alias]), [['orders', 'o'], ['customers', 'c']]);
});

test('findAliases does not read a keyword as an alias', () => {
  // "FROM orders WHERE" must not yield alias "WHERE".
  const a = findAliases('SELECT * FROM orders WHERE id = 1');
  assert.deepEqual(a, []);
});

test('findAliases handles a schema-qualified table', () => {
  const a = findAliases('SELECT * FROM shop.orders o');
  assert.equal(a[0].table, 'shop.orders');
  assert.equal(a[0].alias, 'o');
});

test('extractCte refuses a CTE name that is not a valid identifier', () => {
  const sql = 'SELECT * FROM (SELECT 1) t';
  const r = extractCte(sql, sql.indexOf('('), sql.indexOf(') t') + 1, 'my cte');
  assert.equal(r.ok, false);
  assert.match(r.reason, /not a usable name/);
});

test('needsQuoting is true only for names that really need it', () => {
  assert.equal(needsQuoting('orders'), false);
  assert.equal(needsQuoting('_x9$'), false);
  assert.equal(needsQuoting('sales orders'), true);
  assert.equal(needsQuoting('2fast'), true);
  assert.equal(needsQuoting('a-b'), true);
});

test('empty inputs are handled without throwing', () => {
  assert.deepEqual(findUsages('', 'x'), []);
  assert.deepEqual(findUsages('SELECT 1', ''), []);
  assert.equal(renameIdentifier('SELECT 1', 'x', '').count, 0);
  assert.deepEqual(findAliases(''), []);
});

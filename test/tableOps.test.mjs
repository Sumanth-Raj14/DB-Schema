// Truncate / duplicate / rename / drop from the object tree.
//
// Each of these has an engine difference that changes what the button actually
// does, and the tests exist so those differences are declared rather than
// discovered: SQLite has no TRUNCATE, most engines cannot copy a table's
// indexes, and Oracle spells half of it differently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  truncateOps, duplicateOps, dropTableOps, renameTableOps, availableOps, isDestructive,
} from '../server/tableOps.js';

const T = { schema: 'public', table: 'orders' };

/* ── truncate ──────────────────────────────────────────────────────────── */

test('TRUNCATE is used where it exists', () => {
  assert.deepEqual(truncateOps('postgres', T).statements, ['TRUNCATE TABLE "public"."orders"']);
  assert.deepEqual(truncateOps('mysql', T).statements, ['TRUNCATE TABLE `public`.`orders`']);
  assert.equal(truncateOps('postgres', T).exact, true);
});

test('SQLite gets a DELETE, and is honest that it is not the same operation', () => {
  // DELETE fires triggers and rolls back; TRUNCATE does neither. Presenting one
  // as the other is the kind of thing that surprises someone at the worst time.
  const r = truncateOps('sqlite', T);
  assert.deepEqual(r.statements, ['DELETE FROM "public"."orders"']);
  assert.equal(r.exact, false);
  assert.match(r.note, /fires triggers/);
});

test('resetting the identity is spelled per engine, or not at all', () => {
  assert.match(truncateOps('postgres', { ...T, restartIdentity: true }).statements[0], /RESTART IDENTITY/);
  // MySQL and SQL Server reset it as part of TRUNCATE; the clause is not valid
  // there, so emitting it would be a syntax error.
  assert.ok(!truncateOps('mysql', { ...T, restartIdentity: true }).statements[0].includes('RESTART'));
  assert.match(truncateOps('mysql', { ...T, restartIdentity: true }).note, /always resets/);
  // SQLite keeps its counter in a table of its own.
  const lite = truncateOps('sqlite', { ...T, restartIdentity: true });
  assert.equal(lite.statements.length, 2);
  assert.match(lite.statements[1], /sqlite_sequence WHERE name = 'orders'/);
});

test('CASCADE says how much bigger the action becomes', () => {
  // TRUNCATE ... CASCADE also empties every referencing table, which is very
  // much larger than what the button says.
  const r = truncateOps('postgres', { ...T, cascade: true });
  assert.match(r.statements[0], /CASCADE$/);
  assert.match(r.note, /every table that references this one/);
  assert.equal(truncateOps('postgres', T).note, '', 'and nothing is said when it does not apply');
});

/* ── duplicate ─────────────────────────────────────────────────────────── */

test('MySQL copies the real structure, because it is the one engine that can', () => {
  // CREATE TABLE ... LIKE carries indexes and keys. Using CTAS here would throw
  // that away for no reason.
  const r = duplicateOps('mysql', { ...T, newName: 'orders_copy' });
  assert.deepEqual(r.statements, [
    'CREATE TABLE `public`.`orders_copy` LIKE `public`.`orders`',
    'INSERT INTO `public`.`orders_copy` SELECT * FROM `public`.`orders`',
  ]);
  assert.equal(r.structureComplete, true);
});

test('everywhere else the copy is columns only, and says so', () => {
  // "Duplicate table" that silently loses the primary key and every index is
  // the trap this note exists to prevent.
  for (const kind of ['postgres', 'mssql', 'oracle', 'sqlite']) {
    const r = duplicateOps(kind, { ...T, newName: 'copy' });
    assert.equal(r.structureComplete, false, kind);
    assert.match(r.note, /no primary key, indexes or constraints/, kind);
  }
});

test('structure-only copies use each engine\'s own idiom', () => {
  assert.match(duplicateOps('postgres', { ...T, newName: 'c', withData: false }).statements[0], /WITH NO DATA$/);
  // Oracle has no WITH NO DATA.
  assert.match(duplicateOps('oracle', { ...T, newName: 'c', withData: false }).statements[0], /WHERE 1 = 0$/);
  // SQL Server has no CTAS at all.
  assert.match(duplicateOps('mssql', { ...T, newName: 'c' }).statements[0], /^SELECT \* INTO/);
  assert.match(duplicateOps('mssql', { ...T, newName: 'c', withData: false }).statements[0], /WHERE 1 = 0$/);
});

test('a copy with no name, or the same name, is refused', () => {
  assert.throws(() => duplicateOps('postgres', { ...T, newName: '' }), /needs a name/);
  assert.throws(() => duplicateOps('postgres', { ...T, newName: 'ORDERS' }), /different name/);
});

/* ── drop and rename ───────────────────────────────────────────────────── */

test('DROP uses IF EXISTS where the engine has it', () => {
  assert.deepEqual(dropTableOps('postgres', T).statements, ['DROP TABLE IF EXISTS "public"."orders"']);
  // Oracle has no IF EXISTS and spells cascade differently.
  assert.deepEqual(dropTableOps('oracle', { ...T, cascade: true }).statements,
    ['DROP TABLE "public"."orders" CASCADE CONSTRAINTS']);
  assert.ok(!dropTableOps('oracle', T).statements[0].includes('IF EXISTS'));
});

test('DROP CASCADE explains what else goes with it', () => {
  assert.match(dropTableOps('postgres', { ...T, cascade: true }).note, /every view and constraint/);
});

test('rename uses ALTER TABLE, except on the two engines that do not', () => {
  assert.deepEqual(renameTableOps('postgres', { ...T, newName: 'sales' }).statements,
    ['ALTER TABLE "public"."orders" RENAME TO "sales"']);
  assert.deepEqual(renameTableOps('mysql', { ...T, newName: 'sales' }).statements,
    ['RENAME TABLE `public`.`orders` TO `public`.`sales`']);
});

test('SQL Server rename passes the new name UNQUALIFIED', () => {
  // sp_rename with 'schema.name' as the target renames the table to something
  // literally called "schema.name" — a classic and very confusing mistake.
  const sql = renameTableOps('mssql', { ...T, newName: 'sales' }).statements[0];
  assert.equal(sql, "EXEC sp_rename '[public].[orders]', 'sales'");
  assert.ok(!sql.includes('public.sales'));
});

test('the new name in a rename is required', () => {
  assert.throws(() => renameTableOps('postgres', { ...T, newName: '  ' }), /new name is required/);
});

/* ── identifiers and the menu ──────────────────────────────────────────── */

test('identifiers are quoted per engine and cannot escape', () => {
  assert.match(dropTableOps('postgres', { schema: 'a"b', table: 'c"d' }).statements[0], /"a""b"\."c""d"/);
  assert.match(dropTableOps('mysql', { table: 'a`b' }).statements[0], /`a``b`/);
  assert.match(dropTableOps('mssql', { table: 'a]b' }).statements[0], /\[a\]\]b\]/);
  assert.throws(() => dropTableOps('postgres', { table: '' }), /empty name/);
  assert.throws(() => dropTableOps('postgres', { table: 'a\0b' }), /null byte/);
});

test('an unqualified table works when the engine has no schemas', () => {
  assert.deepEqual(dropTableOps('sqlite', { table: 'orders' }).statements, ['DROP TABLE IF EXISTS "orders"']);
});

test('the menu is empty for engines with no tables to operate on', () => {
  assert.deepEqual(availableOps('postgres'), ['truncate', 'duplicate', 'rename', 'drop']);
  assert.deepEqual(availableOps('mongodb'), []);
  assert.deepEqual(availableOps('redis'), []);
});

test('the destructive operations are flagged, so the UI can confirm them', () => {
  assert.equal(isDestructive('truncate'), true);
  assert.equal(isDestructive('drop'), true);
  assert.equal(isDestructive('duplicate'), false);
  assert.equal(isDestructive('rename'), false);
});

test('a structure-only copy in SQLite is a query with no rows', () => {
  assert.match(duplicateOps('sqlite', { table: 'orders', newName: 'c', withData: false }).statements[0], /WHERE 1 = 0$/);
});

test('QuestDB is never given a schema, and is renamed its own way', () => {
  assert.deepEqual(renameTableOps('questdb', { ...T, newName: 'sales' }).statements, ['RENAME TABLE "orders" TO "sales"']);
  assert.deepEqual(truncateOps('questdb', T).statements, ['TRUNCATE TABLE "orders"']);
  assert.match(duplicateOps('questdb', { ...T, newName: 'c', withData: true }).statements[0], /^CREATE TABLE "c" \(LIKE "orders"\)$/);
});

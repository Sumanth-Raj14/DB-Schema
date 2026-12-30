/** Schema sync must write to the compared schema only, and drop tables in an order that works. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSchemas, syncDDL } from '../src/utils/schemaCompare.js';

const col = (name, type = 'integer') => ({ name, type, nullable: true, default: null });
const table = (schema, name, columns, extra = {}) =>
  ({ name, schema, kind: 'table', columns, primaryKey: [], foreignKeys: [], indexes: [], ...extra });
const fk = (name, column, refSchema, refTable, refColumn = 'id') =>
  ({ name, columns: [column], refSchema, refTable, refColumns: [refColumn], onDelete: null, onUpdate: null });
const ix = (name, column, unique = false) => ({ name, columns: [column], unique, primary: false });

const script = (diff, dialect, targetSchema = 'app') =>
  syncDDL(diff, dialect, { includeDestructive: true, targetSchema }).statements.map((s) => s.sql);

/** Source schema `src`, target schema `app`: one of every statement that names a table. */
const everything = () => compareSchemas(
  [
    table('src', 't', [col('id', 'bigint'), col('added')], { indexes: [ix('ix_new', 'added')], foreignKeys: [fk('fk_new', 'added', 'src', 'fresh')] }),
    table('src', 'fresh', [col('id')], { indexes: [ix('ix_fresh', 'id')] }),
  ],
  [
    table('app', 't', [col('id'), col('gone')], { indexes: [ix('ix_old', 'gone')], foreignKeys: [fk('fk_old', 'id', 'app', 'old')] }),
    table('app', 'old', [col('id')]),
  ],
);

test('postgres: every table name carries the target schema', () => {
  assert.deepEqual(script(everything(), 'postgres'), [
    'CREATE TABLE "app"."fresh" (\n  "id" integer\n);',
    'ALTER TABLE "app"."t" ADD COLUMN "added" integer;',
    'ALTER TABLE "app"."t" ALTER COLUMN "id" TYPE bigint;',
    'CREATE INDEX "ix_fresh" ON "app"."fresh" ("id");',
    'CREATE INDEX "ix_new" ON "app"."t" ("added");',
    'ALTER TABLE "app"."t" ADD CONSTRAINT "fk_new" FOREIGN KEY ("added") REFERENCES "app"."fresh" ("id");',
    'ALTER TABLE "app"."t" DROP CONSTRAINT "fk_old";',
    'DROP INDEX "app"."ix_old";',
    'ALTER TABLE "app"."t" DROP COLUMN "gone";',
    'DROP TABLE "app"."old";',
  ]);
});

test('mysql and mssql quote the schema and the table their own way', () => {
  const my = script(everything(), 'mysql');
  assert.ok(my.includes('ALTER TABLE `app`.`t` DROP INDEX `ix_old`;'));
  assert.ok(my.includes('ALTER TABLE `app`.`t` DROP FOREIGN KEY `fk_old`;'));
  assert.ok(my.includes('CREATE INDEX `ix_new` ON `app`.`t` (`added`);'));
  assert.ok(my.includes('DROP TABLE `app`.`old`;'));
  const ms = script(everything(), 'mssql');
  assert.ok(ms.includes('DROP INDEX [ix_old] ON [app].[t];'));
  assert.ok(ms.includes('ALTER TABLE [app].[t] ADD [added] integer;'));
  assert.ok(ms.includes('ALTER TABLE [app].[t] ADD CONSTRAINT [fk_new] FOREIGN KEY ([added]) REFERENCES [app].[fresh] ([id]);'));
  assert.ok(ms.includes('DROP TABLE [app].[old];'));
});

test('a quote inside a name cannot end the identifier', () => {
  const d = compareSchemas([], [table('a"b', 'c"d', [col('id')])]);
  assert.deepEqual(script(d, 'postgres', 'a"b'), ['DROP TABLE "a""b"."c""d";']);
});

test('engines without a usable schema name keep bare names', () => {
  const drop = (dialect, schema) => script(compareSchemas([], [table(schema, 'x', [col('id')])]), dialect, schema)[0];
  assert.equal(drop('sqlite', 'main'), 'DROP TABLE "x";');   // no schema allowed in ON / REFERENCES
  assert.equal(drop('questdb', 'public'), 'DROP TABLE "x";');
  assert.equal(drop('jdbc', 'default'), 'DROP TABLE "x";');  // the driver's placeholder, not a schema
  assert.equal(drop('h2', 'default'), 'DROP TABLE "x";');    // a catalogue engine that runs on JDBC
  assert.equal(drop('odbc', 'default'), 'DROP TABLE "x";');
  assert.equal(drop('h2', 'APP'), 'DROP TABLE "APP"."x";');
  assert.equal(drop('databricks', 'default'), 'DROP TABLE "default"."x";'); // a real schema there
});

test('without targetSchema the script is as before', () => {
  const out = syncDDL(everything(), 'postgres', { includeDestructive: true }).sql;
  assert.ok(!out.includes('"app".'), out);
  assert.match(out, /DROP TABLE "old";/);
});

test('foreign keys: "this schema" matches across sides, another schema does not', () => {
  const side = (schema, refSchema) => [table(schema, 't', [col('r')], { foreignKeys: [fk('f', 'r', refSchema, 'u')] })];
  assert.deepEqual(compareSchemas(side('src', 'src'), side('app', 'app')).identical, ['t']);
  const d = compareSchemas(side('src', 'shared'), side('app', 'app'));
  assert.equal(d.changed.length, 1, 'shared.u and app.u are different tables');
  assert.ok(script(d, 'postgres').includes('ALTER TABLE "app"."t" ADD CONSTRAINT "f" FOREIGN KEY ("r") REFERENCES "shared"."u" ("id");'));
});

// Introspected tables come sorted by name, so the referenced table comes first here.
test('a referencing table is dropped before the one it references', () => {
  const d = compareSchemas([], [
    table('app', 'a_parent', [col('id')]),
    table('app', 'b_child', [col('p')], { foreignKeys: [fk('f1', 'p', 'app', 'a_parent')] }),
    table('app', 'c_grandchild', [col('c')], { foreignKeys: [fk('f2', 'c', 'app', 'b_child')] }),
  ]);
  assert.deepEqual(script(d, 'postgres'), [
    'DROP TABLE "app"."c_grandchild";',
    'DROP TABLE "app"."b_child";',
    'DROP TABLE "app"."a_parent";',
  ]);
});

test('tables that reference each other lose a foreign key first; a self-reference needs nothing', () => {
  const d = compareSchemas([], [
    table('app', 'one', [col('id'), col('two_id')], { foreignKeys: [fk('f_one', 'two_id', 'app', 'two')] }),
    table('app', 'two', [col('id'), col('one_id')], { foreignKeys: [fk('f_two', 'one_id', 'app', 'one')] }),
    table('app', 'tree', [col('id'), col('up')], { foreignKeys: [fk('f_up', 'up', 'app', 'tree')] }),
  ]);
  const out = syncDDL(d, 'postgres', { includeDestructive: true, targetSchema: 'app' });
  assert.deepEqual(out.statements.map((s) => s.sql), [
    'ALTER TABLE "app"."two" DROP CONSTRAINT "f_two";',
    'DROP TABLE "app"."tree";',
    'DROP TABLE "app"."one";',
    'DROP TABLE "app"."two";',
  ]);
  assert.ok(out.statements.every((s) => s.destructive));
  // SQLite cannot drop a key, and a note to "recreate" a table that is going away helps nobody.
  assert.ok(script(d, 'sqlite').every((s) => s.startsWith('DROP TABLE ')));
});

test('a removed table lets go of a surviving table before that loses a column or index', () => {
  const d = compareSchemas(
    [table('src', 'keep', [col('id')])],
    [
      table('app', 'keep', [col('id'), col('code')], { indexes: [ix('ux_code', 'code', true)] }),
      table('app', 'gone', [col('c')], { foreignKeys: [fk('f_code', 'c', 'app', 'keep', 'code')] }),
    ],
  );
  assert.deepEqual(script(d, 'postgres'), [
    'ALTER TABLE "app"."gone" DROP CONSTRAINT "f_code";',
    'DROP INDEX "app"."ux_code";',
    'ALTER TABLE "app"."keep" DROP COLUMN "code";',
    'DROP TABLE "app"."gone";',
  ]);
});

test('two schemas numbering from their own sequences is not a change to sync', () => {
  const side = (schema, sequence) => [table(schema, 't', [{ ...col('id'), default: `nextval('${sequence}'::regclass)` }])];
  assert.deepEqual(compareSchemas(side('src', 'src.t_id_seq'), side('app', 'app.t_id_seq')).identical, ['t']);
  // The same schema name on both sides: a different sequence is a real difference.
  assert.equal(compareSchemas(side('app', 'app.other_seq'), side('app', 'app.t_id_seq')).changed.length, 1);
});

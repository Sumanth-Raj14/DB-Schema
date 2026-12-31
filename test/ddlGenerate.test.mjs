import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffTableToDDL, foreignKeyDDL, splitStatements, createIndexDDL } from '../src/utils/ddlGenerate.js';

test('createIndexDDL: composite + unique + dialect quoting + auto-name', () => {
  assert.equal(
    createIndexDDL('orders', { name: 'idx_orders_cust', columns: ['customer_id', 'status'] }, 'postgresql'),
    'CREATE INDEX "idx_orders_cust" ON "orders" ("customer_id", "status");',
  );
  assert.equal(
    createIndexDDL('users', { columns: ['email'], unique: true }, 'mysql'),
    'CREATE UNIQUE INDEX `idx_users_email` ON `users` (`email`);', // auto-named, mysql backticks
  );
  assert.equal(createIndexDDL('t', { columns: [] }), ''); // no columns → skipped
});

const before = {
  name: 'customers',
  columns: [
    { name: 'id', type: 'integer', nullable: false },
    { name: 'email', type: 'varchar(255)', nullable: true },
    { name: 'temp', type: 'text', nullable: true },
  ],
};

test('no edits → no statements', () => {
  const edited = { name: 'customers', columns: before.columns.map((c) => ({ ...c, originalName: c.name })) };
  assert.deepEqual(diffTableToDDL(before, edited, 'postgresql'), []);
});

test('postgres: rename table, rename+retype column, set not null, add, drop', () => {
  const edited = {
    name: 'clients', // table rename
    columns: [
      { name: 'id', type: 'bigint', nullable: false, originalName: 'id' },             // retype
      { name: 'email_address', type: 'varchar(255)', nullable: false, originalName: 'email' }, // rename + not null
      { name: 'created_at', type: 'timestamp', nullable: false },                       // add
      // 'temp' dropped
    ],
  };
  const ddl = diffTableToDDL(before, edited, 'postgresql');
  const joined = ddl.join('\n');
  assert.match(joined, /ALTER TABLE "customers" RENAME TO "clients";/);
  assert.match(joined, /ALTER TABLE "clients" ALTER COLUMN "id" TYPE bigint;/);
  assert.match(joined, /RENAME COLUMN "email" TO "email_address";/);
  assert.match(joined, /ALTER COLUMN "email_address" SET NOT NULL;/);
  assert.match(joined, /ADD COLUMN "created_at" timestamp NOT NULL;/);
  assert.match(joined, /DROP COLUMN "temp";/);
});

test('mysql: folds rename+type into a single CHANGE', () => {
  const edited = { name: 'customers', columns: [
    { name: 'email_address', type: 'varchar(320)', nullable: false, originalName: 'email' },
    { name: 'id', type: 'integer', nullable: false, originalName: 'id' },
    { name: 'temp', type: 'text', nullable: true, originalName: 'temp' },
  ] };
  const ddl = diffTableToDDL(before, edited, 'mysql').join('\n');
  assert.match(ddl, /ALTER TABLE `customers` CHANGE `email` `email_address` varchar\(320\) NOT NULL;/);
});

test('sqlite: notes unsupported type change, still renames + adds', () => {
  const edited = { name: 'customers', columns: [
    { name: 'id', type: 'integer', nullable: false, originalName: 'id' },
    { name: 'email', type: 'text', nullable: true, originalName: 'email' }, // type change → comment
    { name: 'temp', type: 'text', nullable: true, originalName: 'temp' },
    { name: 'note', type: 'text', nullable: true }, // add
  ] };
  const ddl = diffTableToDDL(before, edited, 'sqlite').join('\n');
  assert.match(ddl, /-- SQLite cannot ALTER column type for email/);
  assert.match(ddl, /ADD COLUMN "note" text;/);
});

test('splitStatements: separates statements, drops comments/blanks', () => {
  const sql = `-- a comment\nALTER TABLE "t" RENAME TO "u";\n\n-- SQLite note\nCREATE INDEX idx ON u(x);`;
  assert.deepEqual(splitStatements(sql), ['ALTER TABLE "t" RENAME TO "u"', 'CREATE INDEX idx ON u(x)']);
  assert.deepEqual(splitStatements('-- only a comment'), []);
});

test('foreignKeyDDL: postgres ADD CONSTRAINT with cascade rules', () => {
  const sql = foreignKeyDDL({ fromTable: 'orders', fromColumns: ['customer_id'], toTable: 'customers', toColumns: ['id'], onDelete: 'CASCADE' }, 'postgresql');
  assert.match(sql, /ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_customer_id" FOREIGN KEY \("customer_id"\) REFERENCES "customers" \("id"\) ON DELETE CASCADE;/);
});

test('foreignKeyDDL: mysql backtick identifiers', () => {
  const sql = foreignKeyDDL({ fromTable: 'orders', fromColumns: ['customer_id'], toTable: 'customers', toColumns: ['id'] }, 'mysql');
  assert.match(sql, /ALTER TABLE `orders` ADD CONSTRAINT `fk_orders_customer_id` FOREIGN KEY \(`customer_id`\) REFERENCES `customers` \(`id`\);/);
});

test('foreignKeyDDL: sqlite explains the ALTER limitation', () => {
  const sql = foreignKeyDDL({ fromTable: 'orders', fromColumns: ['customer_id'], toTable: 'customers', toColumns: ['id'] }, 'sqlite');
  assert.match(sql, /SQLite cannot add a foreign key/);
});

test('mssql: sp_rename for table and column, ALTER COLUMN for type', () => {
  const edited = { name: 'clients', columns: [
    { name: 'id', type: 'bigint', nullable: false, originalName: 'id' },
    { name: 'email', type: 'varchar(255)', nullable: true, originalName: 'email' },
    { name: 'temp', type: 'text', nullable: true, originalName: 'temp' },
  ] };
  const ddl = diffTableToDDL(before, edited, 'mssql').join('\n');
  assert.match(ddl, /EXEC sp_rename 'customers', 'clients';/);
  assert.match(ddl, /ALTER COLUMN \[id\] bigint NOT NULL;/);
});

import Database from 'better-sqlite3';
import { createTableDDL, schemaToSQL } from '../src/utils/ddlGenerate.js';

const relModel = {
  engine: 'postgresql', database: 'shop', extensions: [],
  schemas: [{ name: 'public', enums: [], routines: [], sequences: [], views: [],
    tables: [
      { schema: 'public', name: 'customers', kind: 'table',
        columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'email', type: 'varchar(255)', nullable: false }],
        primaryKey: ['id'], foreignKeys: [] },
      { schema: 'public', name: 'orders', kind: 'table',
        columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'customer_id', type: 'integer', nullable: false }],
        primaryKey: ['id'], foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: 'CASCADE' }] },
    ] }],
};

test('createTableDDL emits columns + primary key', () => {
  const t = relModel.schemas[0].tables[0];
  const sql = createTableDDL(t, 'postgresql');
  assert.match(sql, /CREATE TABLE "customers" \(/);
  assert.match(sql, /"id" integer NOT NULL/);
  assert.match(sql, /PRIMARY KEY \("id"\)/);
});

test('schemaToSQL emits all tables then FK ALTERs', () => {
  const sql = schemaToSQL(relModel, 'postgresql');
  assert.match(sql, /CREATE TABLE "customers"/);
  assert.match(sql, /CREATE TABLE "orders"/);
  assert.match(sql, /-- Foreign keys/);
  assert.match(sql, /ALTER TABLE "orders" ADD CONSTRAINT .* FOREIGN KEY \("customer_id"\) REFERENCES "customers" \("id"\) ON DELETE CASCADE;/);
});

test('schemaToSQL keeps the foreign keys on SQLite, which has no ALTER for them', () => {
  // orders before customers: SQLite takes a reference to a table that comes later.
  const model = { ...relModel, schemas: [{ ...relModel.schemas[0], tables: [...relModel.schemas[0].tables].reverse() }] };
  const db = new Database(':memory:');
  db.exec(schemaToSQL(model, 'sqlite'));
  const [fk] = db.pragma('foreign_key_list(orders)');
  assert.deepEqual([fk.table, fk.from, fk.to, fk.on_delete], ['customers', 'customer_id', 'id', 'CASCADE']);
  db.close();
});

import { dropForeignKeyDDL, foreignKeyDDL as fkDDL2 } from '../src/utils/ddlGenerate.js';

test('dropForeignKeyDDL per dialect', () => {
  assert.equal(dropForeignKeyDDL({ fromTable: 'orders', name: 'fk_x' }, 'postgresql'), 'ALTER TABLE "orders" DROP CONSTRAINT "fk_x";');
  assert.equal(dropForeignKeyDDL({ fromTable: 'orders', name: 'fk_x' }, 'mysql'), 'ALTER TABLE `orders` DROP FOREIGN KEY `fk_x`;');
  assert.match(dropForeignKeyDDL({ fromTable: 'orders', name: 'fk_x' }, 'sqlite'), /SQLite cannot drop a foreign key/);
});

test('before.schema qualifies every statement (search_path cannot pick a sibling table)', () => {
  const b = { schema: 'sales', name: 'orders', columns: [{ name: 'note', type: 'varchar(20)', nullable: true }] };
  const ddl = diffTableToDDL(b, { name: 'orders', columns: [
    { name: 'note', type: 'text', nullable: true, originalName: 'note' },
    { name: 'x', type: 'int', nullable: true },
  ] }, 'postgresql');
  assert.deepEqual(ddl, [
    'ALTER TABLE "sales"."orders" ALTER COLUMN "note" TYPE text;',
    'ALTER TABLE "sales"."orders" ADD COLUMN "x" int;',
  ]);
  // Dropping a column is qualified too, and a rename carries the schema over.
  const renamed = diffTableToDDL(b, { name: 'invoices', columns: [] }, 'postgresql');
  assert.deepEqual(renamed, [
    'ALTER TABLE "sales"."orders" RENAME TO "invoices";',
    'ALTER TABLE "sales"."invoices" DROP COLUMN "note";',
  ]);
  // No schema → unchanged, unqualified behaviour (EditTableModal's shape).
  assert.match(diffTableToDDL({ name: 'orders', columns: [] }, { name: 'orders', columns: [{ name: 'x', type: 'int' }] }, 'postgresql')[0],
    /^ALTER TABLE "orders" ADD COLUMN/);
});

test('identifiers are escaped, not just quoted — a crafted name cannot stack a statement', () => {
  const evil = 'x"; DROP TABLE audit_log; --';
  const [sql] = diffTableToDDL({ name: 'users', columns: [] }, { name: 'users', columns: [{ name: evil, type: 'text' }] }, 'postgresql');
  assert.equal(sql, 'ALTER TABLE "users" ADD COLUMN "x""; DROP TABLE audit_log; --" text;');
  assert.equal(splitStatements(sql).length, 1); // one statement, not two
  assert.equal(createIndexDDL('t', { columns: ['a`b'] }, 'mysql'), 'CREATE INDEX `idx_t_a``b` ON `t` (`a``b`);');
  assert.match(diffTableToDDL({ name: 't', columns: [] }, { name: 't', columns: [{ name: 'a]b', type: 'int' }] }, 'mssql')[0], /\[a\]\]b\]/);
});

test('mssql/oracle use their own ADD and MODIFY syntax (ADD COLUMN is a syntax error there)', () => {
  const b = { name: 'orders', columns: [{ name: 'qty', type: 'int', nullable: true }] };
  const edited = { name: 'orders', columns: [
    { name: 'qty', type: 'bigint', nullable: false, originalName: 'qty' },
    { name: 'x', type: 'int', nullable: true },
  ] };
  assert.deepEqual(diffTableToDDL(b, edited, 'mssql'), [
    'ALTER TABLE [orders] ALTER COLUMN [qty] bigint NOT NULL;',
    'ALTER TABLE [orders] ADD [x] int;',
  ]);
  assert.deepEqual(diffTableToDDL(b, edited, 'oracle'), [
    'ALTER TABLE "orders" MODIFY ("qty" bigint);',
    'ALTER TABLE "orders" MODIFY ("qty" NOT NULL);',
    'ALTER TABLE "orders" ADD ("x" int);',
  ]);
});

test('mssql sp_rename escapes its string literals and includes the schema', () => {
  const b = { schema: 'dbo', name: 'users', columns: [{ name: 'a', type: 'int', nullable: true }] };
  const ddl = diffTableToDDL(b, { name: "us'ers", columns: [{ name: "b'x", type: 'int', nullable: true, originalName: 'a' }] }, 'mssql');
  assert.deepEqual(ddl, [
    "EXEC sp_rename 'dbo.users', 'us''ers';",
    "EXEC sp_rename 'dbo.us''ers.a', 'b''x', 'COLUMN';",
  ]);
});

test('foreignKeyDDL supports composite (multi-column) keys', () => {
  const sql = fkDDL2({ fromTable: 'order_items', fromColumns: ['order_id', 'product_id'], toTable: 'line', toColumns: ['oid', 'pid'] }, 'postgresql');
  assert.match(sql, /FOREIGN KEY \("order_id", "product_id"\) REFERENCES "line" \("oid", "pid"\)/);
});

test('a QuestDB table is ordered by its time, and a key with the time in it replaces duplicates', () => {
  const sql = createTableDDL({ schema: 'public', name: 't', columns: [{ name: 'site', type: 'SYMBOL' }, { name: 'at', type: 'TIMESTAMP', nullable: false }, { name: 'v', type: 'INT', default: '1' }], primaryKey: ['at', 'site'] }, 'questdb', { multi: true });
  assert.equal(sql.replace(/\s+/g, ' '), 'CREATE TABLE "t" ( "site" SYMBOL, "at" TIMESTAMP NOT NULL, "v" INT ) TIMESTAMP("at") PARTITION BY DAY DEDUP UPSERT KEYS("at", "site");');
  // A time that may be empty cannot order the table: a row without it would be refused.
  assert.doesNotMatch(createTableDDL({ name: 't', columns: [{ name: 'at', type: 'TIMESTAMP', nullable: true }] }, 'questdb'), /PARTITION/);
});

test('a new default and primary key on existing columns, per engine', () => {
  const before = {
    schema: 's', name: 't', primaryKey: ['id'], indexes: [{ name: 't_pkey', primary: true }],
    columns: [{ name: 'id', type: 'int', nullable: false, default: null }, { name: 'at', type: 'datetime', nullable: false, default: "'a'" }],
  };
  const edited = (id, at) => ({ name: 't', columns: [
    { ...before.columns[0], originalName: 'id', default: '', isPk: true, ...id },
    { ...before.columns[1], originalName: 'at', isPk: false, ...at },
  ] });
  const ddl = (dialect, id, at) => diffTableToDDL(before, edited(id, at), dialect);
  // Unchanged: nothing, on any engine.
  for (const d of ['postgresql', 'mysql', 'mssql', 'oracle']) assert.deepEqual(ddl(d), []);
  // A wider key is dropped and added in one statement, the old column first.
  assert.deepEqual(ddl('mysql', {}, { isPk: true }), ['ALTER TABLE `s`.`t` DROP PRIMARY KEY, ADD PRIMARY KEY (`id`, `at`);']);
  assert.deepEqual(ddl('postgresql', {}, { isPk: true }), ['ALTER TABLE "s"."t" DROP CONSTRAINT "t_pkey", ADD PRIMARY KEY ("id", "at");']);
  assert.deepEqual(ddl('oracle', { isPk: false }), ['ALTER TABLE "s"."t" DROP PRIMARY KEY;']);
  assert.match(ddl('oracle', {}, { isPk: true }).join(), /^-- /);
  assert.match(ddl('mssql', {}, { isPk: true })[0], /^SET XACT_ABORT ON\nBEGIN TRANSACTION\n[\s\S]*ADD PRIMARY KEY \(\[id\], \[at\]\)\nCOMMIT;$/);
  assert.deepEqual(ddl('mysql', {}, { default: "'b'" }), ["ALTER TABLE `s`.`t` ALTER COLUMN `at` SET DEFAULT 'b';"]);
  // MySQL's ALTER COLUMN cannot write CURRENT_TIMESTAMP, so the column is stated whole.
  assert.deepEqual(ddl('mysql', {}, { default: 'CURRENT_TIMESTAMP' }), ['ALTER TABLE `s`.`t` CHANGE `at` `at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP;']);
  assert.match(ddl('mssql', {}, { default: '' })[0], /DROP CONSTRAINT[\s\S]*COMMIT;$/);
  assert.doesNotMatch(ddl('mssql', {}, { default: '' })[0], /ADD DEFAULT/);
  // A caller that does not say what the key was (the diagram's editor) gets neither.
  assert.deepEqual(diffTableToDDL({ ...before, primaryKey: undefined }, edited({}, { isPk: true, default: 'x' }), 'postgresql'), []);
});

test('mssql: a change to NULL / NOT NULL alone writes ALTER COLUMN with the whole type', () => {
  const run = (orig, edited, key = []) => diffTableToDDL(
    { schema: 'dbo', name: 'orders', primaryKey: key, columns: [{ name: 'note', type: 'nvarchar(50)', ...orig }] },
    { name: 'orders', columns: [{ name: 'note', originalName: 'note', type: 'nvarchar(50)', isPk: !!key.length, ...edited }] },
    'mssql',
  );
  assert.deepEqual(run({ nullable: true }, { nullable: false }), ['ALTER TABLE [dbo].[orders] ALTER COLUMN [note] nvarchar(50) NOT NULL;']);
  assert.deepEqual(run({ nullable: false }, { nullable: true }), ['ALTER TABLE [dbo].[orders] ALTER COLUMN [note] nvarchar(50) NULL;']);
  // Leaving the key and becoming nullable: the key is dropped first, or the server refuses.
  const out = run({ nullable: false }, { nullable: true, isPk: false }, ['note']);
  assert.equal(out.length, 2);
  assert.match(out[0], /DROP CONSTRAINT/);
  assert.equal(out[1], 'ALTER TABLE [dbo].[orders] ALTER COLUMN [note] nvarchar(50) NULL;');
});

test('postgresql: the key is dropped before a column that was in it may take NULL', () => {
  const out = diffTableToDDL(
    { schema: 's', name: 't', primaryKey: ['note'], indexes: [{ name: 't_pkey', primary: true }], columns: [{ name: 'note', type: 'text', nullable: false }] },
    { name: 't', columns: [{ name: 'note', originalName: 'note', type: 'text', nullable: true, isPk: false }] },
    'postgresql',
  );
  const at = (re) => out.findIndex((s) => re.test(s));
  assert.ok(at(/DROP CONSTRAINT|DROP PRIMARY KEY/i) >= 0, out.join('\n'));
  assert.ok(at(/DROP CONSTRAINT|DROP PRIMARY KEY/i) < at(/DROP NOT NULL/), out.join('\n'));
});

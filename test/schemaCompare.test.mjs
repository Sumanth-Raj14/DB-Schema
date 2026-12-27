import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSchemas, syncDDL } from '../src/utils/schemaCompare.js';

// --- fixtures: normalized-model shapes (relationalModel normalizeTable) -----

const col = (name, type, extra = {}) => ({
  name, rawType: type, type,
  nullable: true, default: null,
  isPk: false, isFk: false, isUnique: false, isAutoIncrement: false,
  maxLength: null, precision: null, scale: null,
  ...extra,
});

const table = (name, columns, extra = {}) => ({
  name, schema: 'public', kind: 'table',
  columns, primaryKey: [], foreignKeys: [], indexes: [], uniques: [], checks: [],
  ...extra,
});

// --- compareSchemas ----------------------------------------------------------

test('engine-generated indexes (sqlite_autoindex_*, *_pkey) are excluded from the diff', () => {
  const src = [table('customers', [col('id', 'integer', { isPk: true }), col('email', 'text', { isUnique: true })], {
    indexes: [
      { name: 'sqlite_autoindex_customers_1', columns: ['email'], unique: true, primary: false },
      { name: 'customers_pkey', columns: ['id'], unique: true, primary: false },
      { name: 'idx_customers_email', columns: ['email'], unique: false, primary: false },
    ],
  })];
  const tgt = [table('customers', [col('id', 'integer', { isPk: true }), col('email', 'text', { isUnique: true })])];
  const d = compareSchemas(src, tgt);
  assert.equal(d.changed.length, 1);
  // Only the real user index survives; reserved-name auto-indexes would fail CREATE INDEX mid-apply.
  assert.deepEqual(d.changed[0].addedIndexes.map((ix) => ix.name), ['idx_customers_email']);
});

test('both empty → empty diff; syncDDL is a no-op', () => {
  const d = compareSchemas([], []);
  assert.deepEqual(d, { added: [], removed: [], changed: [], identical: [] });
  const out = syncDDL(d, 'postgresql');
  assert.deepEqual(out.statements, []);
  assert.equal(out.sql, '');
});

test('one side empty → all added / all removed', () => {
  const t = table('users', [col('id', 'integer')]);
  assert.deepEqual(compareSchemas([t], []).added.map((x) => x.name), ['users']);
  assert.deepEqual(compareSchemas([], [t]).removed.map((x) => x.name), ['users']);
});

test('added/removed/identical tables, deterministic order', () => {
  const src = [table('a', [col('id', 'int')]), table('b', [col('id', 'int')]), table('z', [col('id', 'int')])];
  const tgt = [table('b', [col('id', 'int')]), table('y', [col('id', 'int')]), table('x', [col('id', 'int')])];
  const d = compareSchemas(src, tgt);
  assert.deepEqual(d.added.map((t) => t.name), ['a', 'z']);       // source order
  assert.deepEqual(d.removed.map((t) => t.name), ['y', 'x']);     // target order
  assert.deepEqual(d.identical, ['b']);
  assert.deepEqual(d.changed, []);
});

test('views are ignored', () => {
  const d = compareSchemas(
    [table('v1', [col('id', 'int')], { kind: 'view' }), table('t', [col('id', 'int')])],
    [table('t', [col('id', 'int')]), table('v2', [col('id', 'int')], { kind: 'view' })],
  );
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.removed, []);
  assert.deepEqual(d.identical, ['t']);
});

test('table and column names match case-insensitively', () => {
  const d = compareSchemas(
    [table('Users', [col('ID', 'integer'), col('Email', 'text')])],
    [table('users', [col('id', 'integer'), col('email', 'text')])],
  );
  assert.deepEqual(d.identical, ['Users']);
  assert.deepEqual(d.changed, []);
});

test('type aliases compare equal', () => {
  const d = compareSchemas(
    [table('t', [
      col('a', 'integer'),
      col('b', 'varchar(50)'),
      col('c', 'bool'),
      col('d', 'float8'),
      col('e', 'serial'),
      col('f', 'VARCHAR(50)'),
    ])],
    [table('t', [
      col('a', 'int4'),
      col('b', 'character varying(50)'),
      col('c', 'boolean'),
      col('d', 'double precision'),
      col('e', 'integer'),
      col('f', 'varchar(50)'),
    ])],
  );
  assert.deepEqual(d.identical, ['t']);
});

test('different type args are NOT equal', () => {
  const d = compareSchemas(
    [table('t', [col('b', 'varchar(100)')])],
    [table('t', [col('b', 'character varying(50)')])],
  );
  assert.deepEqual(d.changed[0].changedColumns.map((c) => c.changes), [['type']]);
});

test('column add/remove/type/nullable/default changes', () => {
  const d = compareSchemas(
    [table('t', [
      col('id', 'integer'),
      col('kept', 'text'),
      col('retyped', 'bigint'),
      col('nn', 'text', { nullable: false }),
      col('def', 'integer', { default: '1' }),
      col('brand_new', 'text'),
    ])],
    [table('t', [
      col('id', 'integer'),
      col('kept', 'text'),
      col('retyped', 'integer'),
      col('nn', 'text', { nullable: true }),
      col('def', 'integer', { default: '0' }),
      col('goner', 'text'),
    ])],
  );
  assert.equal(d.changed.length, 1);
  const c = d.changed[0];
  assert.deepEqual(c.addedColumns.map((x) => x.name), ['brand_new']);
  assert.deepEqual(c.removedColumns.map((x) => x.name), ['goner']);
  assert.deepEqual(
    c.changedColumns.map((x) => [x.name, x.changes]),
    [['retyped', ['type']], ['nn', ['nullable']], ['def', ['default']]],
  );
  assert.deepEqual(d.identical, []);
});

test('default normalization: null/undefined/empty and quotes/parens', () => {
  const d = compareSchemas(
    [table('t', [
      col('a', 'text', { default: "'active'" }),
      col('b', 'int', { default: '(0)' }),
      col('c', 'int', { default: '' }),
      col('d', 'int', { default: "((1))" }),
    ])],
    [table('t', [
      col('a', 'text', { default: 'active' }),
      col('b', 'int', { default: '0' }),
      col('c', 'int', { default: null }),
      col('d', 'int', { default: '1' }),
    ])],
  );
  assert.deepEqual(d.identical, ['t']);
});

test('index diff keys on (columns + unique), not name', () => {
  const d = compareSchemas(
    [table('t', [col('a', 'int'), col('b', 'int')], {
      indexes: [
        { name: 'src_name', columns: ['a'], unique: false, primary: false },   // same as tgt despite name
        { name: 'ix_ab', columns: ['a', 'b'], unique: true, primary: false },  // unique flag differs → added
      ],
    })],
    [table('t', [col('a', 'int'), col('b', 'int')], {
      indexes: [
        { name: 'tgt_name', columns: ['a'], unique: false, primary: false },
        { name: 'ix_ab', columns: ['a', 'b'], unique: false, primary: false }, // → removed
        { name: 'pk', columns: ['a'], unique: true, primary: true },           // primary → ignored
      ],
    })],
  );
  const c = d.changed[0];
  assert.deepEqual(c.addedIndexes.map((ix) => ix.name), ['ix_ab']);
  assert.deepEqual(c.removedIndexes.map((ix) => ix.name), ['ix_ab']);
  assert.deepEqual(c.changedColumns, []);
});

test('composite FKs match by columns/refTable/refColumns, not name', () => {
  const fk = (name) => ({ name, columns: ['order_id', 'line_no'], refTable: 'order_lines', refColumns: ['order_id', 'line_no'], onDelete: 'CASCADE', onUpdate: null });
  const same = compareSchemas(
    [table('t', [col('order_id', 'int'), col('line_no', 'int')], { foreignKeys: [fk('fk_src')] })],
    [table('t', [col('order_id', 'int'), col('line_no', 'int')], { foreignKeys: [fk('fk_tgt')] })],
  );
  assert.deepEqual(same.identical, ['t']);

  const diff = compareSchemas(
    [table('t', [col('order_id', 'int'), col('line_no', 'int')], { foreignKeys: [fk('fk')] })],
    [table('t', [col('order_id', 'int'), col('line_no', 'int')])],
  );
  assert.deepEqual(diff.changed[0].addedFks.map((f) => f.name), ['fk']);
});

// --- syncDDL -----------------------------------------------------------------

const bigDiff = () => compareSchemas(
  [
    table('new_tab', [col('id', 'integer', { nullable: false }), col('ref', 'integer')], {
      primaryKey: ['id'],
      indexes: [{ name: 'ix_new_ref', columns: ['ref'], unique: false, primary: false }],
      foreignKeys: [{ name: 'fk_new_ref', columns: ['ref'], refTable: 'users', refColumns: ['id'], onDelete: 'CASCADE', onUpdate: null }],
    }),
    table('users', [
      col('id', 'integer', { nullable: false }),
      col('name', 'varchar(100)'),
      col('age', 'bigint', { nullable: false, default: '0' }),
      col('added_col', 'text', { nullable: false, default: "'x'" }),
    ], {
      indexes: [{ name: 'ix_users_name', columns: ['name'], unique: true, primary: false }],
    }),
  ],
  [
    table('users', [
      col('id', 'integer', { nullable: false }),
      col('name', 'varchar(50)'),
      col('age', 'integer', { nullable: true, default: null }),
      col('dropped_col', 'text'),
    ], {
      indexes: [{ name: 'ix_users_old', columns: ['id', 'name'], unique: false, primary: false }],
      foreignKeys: [{ name: 'fk_users_old', columns: ['id'], refTable: 'legacy', refColumns: ['id'], onDelete: null, onUpdate: null }],
    }),
    table('legacy', [col('id', 'integer')]),
  ],
);

test('syncDDL postgres: full ordering and destructive flags', () => {
  const out = syncDDL(bigDiff(), 'postgresql');
  assert.deepEqual(out.statements.map((s) => s.sql), [
    'CREATE TABLE "new_tab" (\n  "id" integer NOT NULL,\n  "ref" integer,\n  PRIMARY KEY ("id")\n);',
    'ALTER TABLE "users" ADD COLUMN "added_col" text NOT NULL DEFAULT \'x\';',
    'ALTER TABLE "users" ALTER COLUMN "name" TYPE varchar(100);',
    'ALTER TABLE "users" ALTER COLUMN "age" TYPE bigint;',
    'ALTER TABLE "users" ALTER COLUMN "age" SET NOT NULL;',
    'ALTER TABLE "users" ALTER COLUMN "age" SET DEFAULT 0;',
    'CREATE INDEX "ix_new_ref" ON "new_tab" ("ref");',
    'ALTER TABLE "new_tab" ADD CONSTRAINT "fk_new_ref" FOREIGN KEY ("ref") REFERENCES "users" ("id") ON DELETE CASCADE;',
    'CREATE UNIQUE INDEX "ix_users_name" ON "users" ("name");',
    // destructive: FKs first (fk_users_old references legacy), then indexes,
    // then columns, then tables
    'ALTER TABLE "users" DROP CONSTRAINT "fk_users_old";',
    'DROP INDEX "ix_users_old";',
    'ALTER TABLE "users" DROP COLUMN "dropped_col";',
    'DROP TABLE "legacy";',
  ]);
  assert.deepEqual(
    out.statements.map((s) => s.destructive),
    [false, false, false, false, false, false, false, false, false, true, true, true, true],
  );
  // every statement is a single executable statement (or a -- NOTE comment)
  for (const s of out.statements) {
    assert.ok(s.sql.startsWith('-- NOTE:') || s.sql.trim().endsWith(';'), s.sql);
  }
});

test('syncDDL: includeDestructive controls the joined sql, not statements', () => {
  const d = bigDiff();
  const off = syncDDL(d, 'postgresql');
  assert.ok(!off.sql.includes('DROP TABLE'));
  assert.ok(!off.sql.includes('DROP COLUMN'));
  assert.ok(off.statements.some((s) => s.destructive)); // still present, flagged

  const on = syncDDL(d, 'postgresql', { includeDestructive: true });
  assert.ok(on.sql.includes('DROP TABLE "legacy";'));
  assert.ok(on.sql.includes('ALTER TABLE "users" DROP COLUMN "dropped_col";'));
  assert.equal(on.sql, on.statements.map((s) => s.sql).join('\n'));
});

test('syncDDL sqlite: limitations surface as -- NOTE statements', () => {
  const d = compareSchemas(
    [table('t', [
      col('a', 'bigint'),                 // type change
      col('b', 'text', { nullable: false }), // nullable change
      col('c', 'int', { default: '5' }),  // default change
    ], {
      foreignKeys: [{ name: 'fk_t_a', columns: ['a'], refTable: 'other', refColumns: ['id'], onDelete: null, onUpdate: null }],
    })],
    [table('t', [
      col('a', 'integer'),
      col('b', 'text', { nullable: true }),
      col('c', 'int', { default: null }),
    ], {
      foreignKeys: [{ name: 'fk_old', columns: ['b'], refTable: 'gone', refColumns: ['id'], onDelete: null, onUpdate: null }],
    })],
  );
  const out = syncDDL(d, 'sqlite', { includeDestructive: true });
  const notes = out.statements.filter((s) => s.sql.startsWith('-- NOTE:'));
  assert.equal(notes.length, 5); // type, nullable, default, add FK, drop FK
  for (const n of notes) {
    assert.equal(typeof n.note, 'string');
    assert.ok(!n.sql.includes('\n')); // single comment statement
  }
  assert.ok(notes.some((n) => /cannot ALTER column type for a/.test(n.sql)));
  assert.ok(notes.some((n) => /NULL\/NOT NULL for b/.test(n.sql)));
  assert.ok(notes.some((n) => /DEFAULT for c/.test(n.sql)));
  assert.ok(notes.some((n) => /cannot add a foreign key/.test(n.sql)));
  assert.ok(notes.some((n) => /cannot drop a foreign key/.test(n.sql) && n.destructive));
});

test('syncDDL mysql: CHANGE folds type+null; DROP INDEX via ALTER TABLE', () => {
  const d = compareSchemas(
    [table('t', [col('a', 'bigint', { nullable: false })])],
    [table('t', [col('a', 'int', { nullable: true })], {
      indexes: [{ name: 'ix_a', columns: ['a'], unique: false, primary: false }],
    })],
  );
  const out = syncDDL(d, 'mysql', { includeDestructive: true });
  assert.deepEqual(out.statements.map((s) => s.sql), [
    'ALTER TABLE `t` CHANGE `a` `a` bigint NOT NULL;',
    'ALTER TABLE `t` DROP INDEX `ix_a`;',
  ]);
});

test('syncDDL mssql: ALTER COLUMN carries type + nullability', () => {
  const d = compareSchemas(
    [table('t', [col('a', 'bigint', { nullable: false })])],
    [table('t', [col('a', 'int', { nullable: true })])],
  );
  const out = syncDDL(d, 'mssql');
  assert.deepEqual(out.statements.map((s) => s.sql), ['ALTER TABLE [t] ALTER COLUMN [a] bigint NOT NULL;']);
});

test('syncDDL mssql: ADD has no COLUMN keyword (T-SQL syntax)', () => {
  const d = compareSchemas(
    [table('t', [col('a', 'int'), col('b', 'varchar(10)', { nullable: false })])],
    [table('t', [col('a', 'int')])],
  );
  const out = syncDDL(d, 'mssql');
  assert.deepEqual(out.statements.map((s) => s.sql), ['ALTER TABLE [t] ADD [b] varchar(10) NOT NULL;']);
  // other dialects keep the COLUMN keyword
  const pg = syncDDL(d, 'postgresql');
  assert.deepEqual(pg.statements.map((s) => s.sql), ['ALTER TABLE "t" ADD COLUMN "b" varchar(10) NOT NULL;']);
});

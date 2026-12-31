import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapCatalog } from '../server/introspectPg.js';
import { buildRelationalSchema, computeRelationships } from '../src/utils/relationalModel.js';
import { diffTableToDDL } from '../src/utils/ddlGenerate.js';
import { compareSchemas, syncDDL } from '../src/utils/schemaCompare.js';

// Row shapes as produced by the SQL Server sys.* queries in drivers.js
// (bracket aliases come back as schema/table/column; bit columns as 0/1).
const sets = {
  tables: [
    { schema: 'dbo', name: 'Users', kind: 'table', rowcount: 42 },
    { schema: 'dbo', name: 'vActive', kind: 'view', rowcount: null },
    { schema: 'sales', name: 'Orders', kind: 'table', rowcount: 1000 },
  ],
  columns: [
    { schema: 'dbo', table: 'Users', name: 'Id', data_type: 'int', udt_name: 'int', is_nullable: 'NO', column_default: ' IDENTITY nextval', ordinal: 1 },
    { schema: 'dbo', table: 'Users', name: 'Email', data_type: 'nvarchar', udt_name: 'nvarchar', is_nullable: 'NO', char_max_length: 510, ordinal: 2 },
    { schema: 'sales', table: 'Orders', name: 'Id', data_type: 'int', udt_name: 'int', is_nullable: 'NO', ordinal: 1 },
    { schema: 'sales', table: 'Orders', name: 'UserId', data_type: 'int', udt_name: 'int', is_nullable: 'NO', ordinal: 2 },
  ],
  pks: [
    { schema: 'dbo', table: 'Users', column: 'Id' },
    { schema: 'sales', table: 'Orders', column: 'Id' },
  ],
  fks: [
    { constraint: 'FK_Orders_Users', schema: 'sales', table: 'Orders', column: 'UserId', ordinal: 1, ref_schema: 'dbo', ref_table: 'Users', ref_column: 'Id', on_delete: 'CASCADE', on_update: 'NO ACTION' },
  ],
  uniques: [
    { constraint: 'UQ_Users_Email', schema: 'dbo', table: 'Users', column: 'Email' },
  ],
  indexes: [
    { schema: 'sales', table: 'Orders', name: 'IX_Orders_UserId', column: 'UserId', is_unique: 0, is_primary: 0, ordinal: 1 },
  ],
};

test('mssql shapes feed the catalog mapper across schemas', () => {
  const out = mapCatalog(sets);
  assert.deepEqual(out.schemas, ['dbo', 'sales']);
  const users = out.tables.find((t) => t.name === 'Users');
  assert.equal(users.type, 'BASE TABLE');
  assert.equal(users.rowCount, 42);
  assert.equal(users.columns.find((c) => c.name === 'Id').isAutoIncrement, true); // IDENTITY
  assert.ok(users.uniques.some((u) => u.columns.includes('Email')));
  const orders = out.tables.find((t) => t.name === 'Orders');
  assert.equal(orders.foreignKeys[0].onDelete, 'CASCADE');
  assert.equal(orders.foreignKeys[0].refSchema, 'dbo');
});

const tableOf = (columns) => buildRelationalSchema({
  ...mapCatalog({ tables: [sets.tables[0]], columns: columns.map((c, i) => ({ schema: 'dbo', table: 'Users', ordinal: i + 1, is_nullable: 'NO', ...c })) }),
  engine: 'mssql', database: 'app', routines: [],
}).schemas[0].tables[0];

const code = { name: 'Code', data_type: 'nvarchar(20)', own_collation: 'Latin1_General_CS_AS' };
const phone = { name: 'Phone', data_type: 'nvarchar(40)', alias_type: '[dbo].[PhoneNumber]', own_collation: 'Latin1_General_CS_AS' };

test('changing whether an mssql column allows empty values keeps its collation and alias type', () => {
  const before = tableOf([code, phone, { name: 'Age', data_type: 'int' }]);
  const edit = (change) => diffTableToDDL(before, {
    name: before.name,
    columns: before.columns.map((c) => ({ name: c.name, type: c.type, originalName: c.name, nullable: true, ...change[c.name] })),
  }, 'mssql');
  assert.deepEqual(edit({}), [
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Code] nvarchar(20) COLLATE Latin1_General_CS_AS NULL;',
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Phone] [dbo].[PhoneNumber] NULL;',
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Age] int NULL;',
  ]);
  // A new type keeps the collation while it still holds text; it is no longer the alias.
  assert.deepEqual(edit({ Code: { type: 'nvarchar(50)' }, Phone: { type: 'int' } }).slice(0, 2), [
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Code] nvarchar(50) COLLATE Latin1_General_CS_AS NULL;',
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Phone] int NULL;',
  ]);
});

test('an mssql schema sync keeps the target column’s collation and alias type', () => {
  const target = tableOf([code, phone]);
  const source = tableOf([{ ...code, own_collation: null, is_nullable: 'YES' }, { name: 'Phone', data_type: 'nvarchar(40)', is_nullable: 'YES' }]);
  const sql = syncDDL(compareSchemas([source], [target]), 'mssql', { targetSchema: 'dbo' }).statements.map((s) => s.sql);
  assert.deepEqual(sql, [
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Code] nvarchar(20) COLLATE Latin1_General_CS_AS;',
    'ALTER TABLE [dbo].[Users] ALTER COLUMN [Phone] [dbo].[PhoneNumber];',
  ]);
});

test('mssql model resolves a cross-schema relationship', () => {
  const model = buildRelationalSchema({ ...mapCatalog(sets), engine: 'mssql', database: 'app', routines: [] }, { engine: 'mssql' });
  const edges = computeRelationships(model);
  const edge = edges.find((e) => e.fromTable === 'Orders' && e.toTable === 'Users');
  assert.ok(edge);
  assert.equal(edge.fromSchema, 'sales');
  assert.equal(edge.toSchema, 'dbo');
});

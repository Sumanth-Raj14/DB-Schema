import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapCatalog } from '../server/introspectPg.js';
import { buildRelationalSchema, computeRelationships } from '../src/utils/relationalModel.js';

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

test('mssql model resolves a cross-schema relationship', () => {
  const model = buildRelationalSchema({ ...mapCatalog(sets), engine: 'mssql', database: 'app', routines: [] }, { engine: 'mssql' });
  const edges = computeRelationships(model);
  const edge = edges.find((e) => e.fromTable === 'Orders' && e.toTable === 'Users');
  assert.ok(edge);
  assert.equal(edge.fromSchema, 'sales');
  assert.equal(edge.toSchema, 'dbo');
});

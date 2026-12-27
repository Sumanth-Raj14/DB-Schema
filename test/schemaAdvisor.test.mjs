import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRelationalSchema, advisorSummary } from '../src/utils/schemaAdvisor.js';

const model = {
  engine: 'postgresql', database: 'shop',
  schemas: [{
    name: 'public',
    tables: [
      // orders: FK to customers but no index on customer_id → UNINDEXED_FK
      { schema: 'public', name: 'orders', kind: 'table',
        columns: [{ name: 'id', isPk: true }, { name: 'customer_id', isFk: true }],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
        indexes: [], uniques: [] },
      { schema: 'public', name: 'customers', kind: 'table',
        columns: [{ name: 'id', isPk: true }], primaryKey: ['id'], foreignKeys: [], indexes: [], uniques: [] },
      // logs: no PK → NO_PK; product_id looks like FK → MISSING_FK; also orphan? it has product_id candidate, no real edges → ORPHAN
      { schema: 'public', name: 'logs', kind: 'table',
        columns: [{ name: 'message' }, { name: 'product_id' }], primaryKey: [], foreignKeys: [], indexes: [], uniques: [] },
      { schema: 'public', name: 'products', kind: 'table',
        columns: [{ name: 'id', isPk: true }], primaryKey: ['id'], foreignKeys: [], indexes: [], uniques: [] },
    ],
    views: [], routines: [], sequences: [],
  }],
};

test('flags unindexed foreign keys with a CREATE INDEX fix', () => {
  const f = analyzeRelationalSchema(model);
  const fk = f.find((x) => x.code === 'UNINDEXED_FK' && x.table === 'orders');
  assert.ok(fk);
  assert.match(fk.sql, /CREATE INDEX idx_orders_customer_id ON orders \(customer_id\);/);
});

test('flags tables with no primary key', () => {
  const f = analyzeRelationalSchema(model);
  assert.ok(f.some((x) => x.code === 'NO_PK' && x.table === 'logs'));
});

test('flags likely-missing foreign keys from *_id naming', () => {
  const f = analyzeRelationalSchema(model);
  const mfk = f.find((x) => x.code === 'MISSING_FK' && x.table === 'logs');
  assert.ok(mfk);
  assert.match(mfk.sql, /REFERENCES products \(id\)/);
});

test('flags orphan tables with no relationships', () => {
  const f = analyzeRelationalSchema(model);
  assert.ok(f.some((x) => x.code === 'ORPHAN_TABLE' && x.table === 'logs'));
  // customers IS referenced, so it must not be an orphan
  assert.ok(!f.some((x) => x.code === 'ORPHAN_TABLE' && x.table === 'customers'));
});

test('summary counts warnings vs infos, warnings sorted first', () => {
  const f = analyzeRelationalSchema(model);
  const s = advisorSummary(f);
  assert.equal(s.total, f.length);
  assert.ok(s.warnings >= 2 && s.infos >= 1);
  assert.equal(f[0].severity, 'warning');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseType, sqlBase } from '../src/utils/formats/baseType.js';
import { relationalToModel } from '../src/utils/formats/fromRelational.js';
import { toPrisma, toTypeScript } from '../src/utils/formats/ormModels.js';
import { toJSONSchema } from '../src/utils/formats/jsonSchema.js';
import { toDBML } from '../src/utils/formats/dbml.js';

// A live model as buildRelationalSchema would produce it.
const liveModel = {
  schemas: [{
    name: 'public',
    tables: [{
      name: 'customers', schema: 'public', kind: 'table',
      columns: [
        { name: 'id', type: 'integer', nullable: false, isPk: true, isAutoIncrement: true },
        { name: 'email', type: 'varchar(255)', nullable: false, isUnique: true },
        { name: 'balance', type: 'numeric(12,2)', nullable: true },
        { name: 'active', type: 'boolean', nullable: false },
        { name: 'created_at', type: 'timestamptz', nullable: false },
        { name: 'meta', type: 'jsonb', nullable: true },
        { name: 'ref', type: 'uuid', nullable: true },
      ],
      foreignKeys: [], indexes: [], uniques: [], checks: [],
    }],
    views: [],
  }],
};

test('sqlBase maps real SQL types, and returns null for the unknown', () => {
  assert.equal(sqlBase('varchar(255)'), 'string');
  assert.equal(sqlBase('numeric(12,2)'), 'decimal');   // money must not become float
  assert.equal(sqlBase('timestamptz'), 'datetime');    // beats the bare 'time' rule
  assert.equal(sqlBase('date'), 'date');
  assert.equal(sqlBase('bigint'), 'bigint');           // beats the 'int' rule
  assert.equal(sqlBase('jsonb'), 'json');
  assert.equal(sqlBase('uuid'), 'uuid');
  assert.equal(sqlBase('bytea'), 'binary');
  assert.equal(sqlBase('text'), 'text');
  assert.equal(sqlBase('wat'), null);
});

test('the PLC ladder is untouched when no sqlType is present', () => {
  assert.equal(baseType({ itype: 'float', dtype: 'f32' }), 'float');
  assert.equal(baseType({ dtype: 'bit3' }), 'boolean');
  assert.equal(baseType({ dtype: 'i32' }), 'bigint');
  assert.equal(baseType({ dtype: 'u16' }), 'int');
});

test('sqlType wins over the PLC ladder, and an unknown sqlType falls back to it', () => {
  assert.equal(baseType({ sqlType: 'varchar(10)', dtype: 'u16' }), 'string');
  assert.equal(baseType({ sqlType: 'nonsense', dtype: 'i32' }), 'bigint');
});

test('relationalToModel carries real types and column flags', () => {
  const { measurements, rows } = relationalToModel(liveModel);
  assert.equal(measurements.length, 1);
  assert.equal(measurements[0].id, 'customers');       // single schema → unqualified
  assert.equal(rows.length, 7);
  const email = rows.find((r) => r.key === 'email');
  assert.equal(email.sqlType, 'varchar(255)');
  assert.equal(email.nn, true);
  assert.equal(email.uq, true);
  const id = rows.find((r) => r.key === 'id');
  assert.equal(id.pk, true);
  assert.equal(id.ai, true);
});

test('a live database now exports with HONEST types, not PLC registers', () => {
  const { measurements, rows } = relationalToModel(liveModel);

  const prisma = toPrisma(measurements, rows, {});
  assert.match(prisma, /email\s+String/);
  assert.match(prisma, /balance\s+Decimal/);   // NOT Float
  assert.match(prisma, /created_at\s+DateTime/);
  assert.match(prisma, /meta\s+Json/);
  assert.doesNotMatch(prisma, /email\s+Int/);  // the old lossy behaviour

  const ts = toTypeScript(measurements, rows, {});
  assert.match(ts, /email\s*:\s*string/);
  assert.match(ts, /active\s*:\s*boolean/);

  const js = toJSONSchema(measurements, rows, {});
  assert.match(js, /"email"[\s\S]{0,60}"type":\s*"string"/);

  const dbml = toDBML(measurements, rows, {});
  assert.match(dbml, /email\s+varchar/);
  assert.match(dbml, /created_at\s+timestamp/);
});

test('multi-schema models qualify table names', () => {
  const two = { schemas: [
    { name: 'public', tables: [{ name: 'a', kind: 'table', columns: [{ name: 'id', type: 'int' }], foreignKeys: [] }], views: [] },
    { name: 'audit', tables: [{ name: 'a', kind: 'table', columns: [{ name: 'id', type: 'int' }], foreignKeys: [] }], views: [] },
  ] };
  const { measurements } = relationalToModel(two);
  assert.deepEqual(measurements.map((m) => m.id).sort(), ['audit.a', 'public.a']);
});

test('foreign keys become the "table(col)" convention exporters expect', () => {
  const m = { schemas: [{ name: 'public', views: [], tables: [{
    name: 'orders', kind: 'table',
    columns: [{ name: 'customer_id', type: 'integer' }],
    foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
  }] }] };
  const { rows } = relationalToModel(m);
  assert.equal(rows[0].fk, 'customers(id)');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serializeSchemaForAI, buildSqlMessages, buildExplainMessages, buildQueryExplainMessages, extractSql, isReadOnlySql, dialectFor } from '../src/utils/aiSql.js';

test('buildQueryExplainMessages embeds the dialect and the query', () => {
  const { system, messages } = buildQueryExplainMessages({ sql: 'SELECT * FROM orders WHERE total > 100', engine: 'mysql' });
  assert.match(system, /Dialect: MySQL/);
  assert.match(system, /plain English/i);
  assert.equal(messages.length, 1);
  assert.match(messages[0].content, /SELECT \* FROM orders WHERE total > 100/);
  // optional schema context is included only when provided
  assert.doesNotMatch(system, /Schema \(for reference\)/);
  assert.match(buildQueryExplainMessages({ sql: 'SELECT 1', engine: 'sqlite', schemaText: 'TABLE t (id int)' }).system, /Schema \(for reference\):/);
});

const model = {
  engine: 'postgresql', database: 'shop',
  schemas: [{
    name: 'public',
    tables: [
      { schema: 'public', name: 'customers', kind: 'table',
        columns: [{ name: 'id', type: 'integer', isPk: true, nullable: false }, { name: 'email', type: 'varchar(255)', isUnique: true, nullable: false }],
        primaryKey: ['id'], foreignKeys: [], indexes: [], uniques: [] },
      { schema: 'public', name: 'orders', kind: 'table',
        columns: [{ name: 'id', type: 'integer', isPk: true, nullable: false }, { name: 'customer_id', type: 'integer', isFk: true, nullable: false }],
        primaryKey: ['id'], foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }], indexes: [], uniques: [] },
    ],
    views: [], routines: [], sequences: [],
  }],
};

test('dialectFor maps engines to dialects', () => {
  assert.equal(dialectFor('timescaledb'), 'PostgreSQL');
  assert.equal(dialectFor('mariadb'), 'MariaDB');
  assert.equal(dialectFor('sqlite'), 'SQLite');
});

test('serializeSchemaForAI emits compact table/column/FK context', () => {
  const ctx = serializeSchemaForAI(model);
  assert.match(ctx, /TABLE customers \(id integer \[PK,NN\], email varchar\(255\) \[UQ,NN\]\)/);
  assert.match(ctx, /FK: customer_id -> customers\(id\)/);
});

test('buildSqlMessages embeds dialect + schema and the user question', () => {
  const { system, messages } = buildSqlMessages({ question: 'count orders', model, engine: 'postgresql' });
  assert.match(system, /Dialect: PostgreSQL/);
  assert.match(system, /TABLE orders/);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content, 'count orders');
});

test('extractSql prefers a ```sql fenced block', () => {
  const reply = 'Here you go:\n```sql\nSELECT COUNT(*) FROM orders;\n```\nThat counts them.';
  assert.equal(extractSql(reply), 'SELECT COUNT(*) FROM orders;');
});

test('extractSql falls back to a bare SQL reply', () => {
  assert.equal(extractSql('SELECT 1;'), 'SELECT 1;');
  assert.equal(extractSql('no sql here'), '');
});

test('extractSql pulls SQL from a generic code fence', () => {
  assert.equal(extractSql('```\nWITH x AS (SELECT 1) SELECT * FROM x;\n```'), 'WITH x AS (SELECT 1) SELECT * FROM x;');
});

test('buildExplainMessages embeds schema + asks for an explanation', () => {
  const { system, messages } = buildExplainMessages({ model });
  assert.match(system, /explain/i);
  assert.match(system, /TABLE orders/);
  assert.match(messages[0].content, /how the tables relate/i);
});

test('isReadOnlySql distinguishes reads from writes', () => {
  assert.equal(isReadOnlySql('SELECT * FROM t'), true);
  assert.equal(isReadOnlySql('  with cte as (select 1) select * from cte'), true);
  assert.equal(isReadOnlySql('DELETE FROM t'), false);
  assert.equal(isReadOnlySql('UPDATE t SET x=1'), false);
});

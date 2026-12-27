import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportDBML, exportMermaid, readableType, exportSVGString } from '../src/utils/diagramExport.js';

const measurements = [{ id: 'users' }, { id: 'orders' }];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true, ai: true },
  { sub: 'users', key: 'email', dtype: 'u16', itype: 'integer', uq: true, nn: true },
  { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id', nn: true },
];

test('readableType maps model types', () => {
  assert.equal(readableType({ dtype: 'i32', itype: 'integer' }), 'bigint');
  assert.equal(readableType({ dtype: 'i16', itype: 'integer' }), 'smallint');
  assert.equal(readableType({ itype: 'float' }), 'float');
  assert.equal(readableType({ dtype: 'bit0' }), 'boolean');
  assert.equal(readableType({ dtype: 'u16' }), 'integer');
});

test('exportDBML: tables, settings, and Ref lines', () => {
  const dbml = exportDBML(measurements, rows);
  assert.match(dbml, /Table users \{/);
  assert.match(dbml, /id bigint \[pk, increment\]/);
  assert.match(dbml, /email integer \[not null, unique\]/);
  assert.match(dbml, /Ref: orders\.user_id > users\.id/);
});

test('exportMermaid: erDiagram with PK/FK and relationship', () => {
  const mmd = exportMermaid(measurements, rows);
  assert.match(mmd, /^erDiagram/);
  assert.match(mmd, /bigint id PK/);
  assert.match(mmd, /bigint user_id FK/);
  assert.match(mmd, /users \|\|--o\{ orders : "user_id"/);
});

test('exportSVGString: valid SVG with table labels, an FK edge, and escaping', () => {
  const svg = exportSVGString(measurements, rows);
  assert.match(svg, /^<\?xml/);
  assert.match(svg, /<svg /);
  assert.match(svg, />users</);
  assert.match(svg, />orders</);
  assert.match(svg, /<line /); // FK edge orders.user_id -> users
  // escaping: a column named with '<' must not break the SVG
  const svg2 = exportSVGString([{ id: 't', label: 'T<x>' }], [{ sub: 't', key: 'a<b', dtype: 'u16', itype: 'integer' }]);
  assert.match(svg2, /&lt;/);
  assert.ok(!/<x>/.test(svg2.replace(/<svg[^>]*>/, '')));
});

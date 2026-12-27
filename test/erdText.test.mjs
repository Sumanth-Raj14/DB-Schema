import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMermaidERD, toPlantUML } from '../src/utils/formats/erdText.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'user_stats', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'users', key: 'active', dtype: 'bit1' },
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true },
  { sub: 'orders', key: 'amount', itype: 'float' },
  { sub: 'orders', key: 'user_id', dtype: 'u16', fk: 'users(id)' },
  { sub: 'user_stats', key: 'total', dtype: 'i32' },
];

test('toMermaidERD: header, entities, PK/FK marks, types, relationship', () => {
  const mmd = toMermaidERD(measurements, rows, {});
  assert.match(mmd, /^erDiagram/);
  assert.match(mmd, /users \{/);
  assert.match(mmd, /orders \{/);
  assert.match(mmd, /bigint id PK/);
  assert.match(mmd, /boolean active/);
  assert.match(mmd, /float amount/);
  assert.match(mmd, /int user_id FK/);
  assert.match(mmd, /users \|\|--o\{ orders : "user_id"/);
  assert.match(mmd, /%% skipped view: user_stats/); // view skipped, not an entity
});

test('toPlantUML: start/end, entities, PK section, FK relationship', () => {
  const uml = toPlantUML(measurements, rows, {});
  assert.match(uml, /@startuml/);
  assert.match(uml, /@enduml\n$/);
  assert.match(uml, /entity "users" as users \{/);
  assert.match(uml, /\* id : bigint/);
  assert.match(uml, /user_id : int <<FK>>/);
  assert.match(uml, /users \|\|--o\{ orders/);
  assert.match(uml, /' skipped view: user_stats/);
});

test('toPlantUML: double-quote in table name stays balanced (valid syntax)', () => {
  const uml = toPlantUML([{ id: 'my"tbl' }], [{ sub: 'my"tbl', key: 'id', dtype: 'i32', pk: true }]);
  assert.doesNotMatch(uml, /"my"tbl"/); // no unescaped quote breaking the label
  assert.match(uml, /entity "my'tbl" as my_tbl \{/);
});

test('empty schema and column-less table do not throw', () => {
  assert.equal(toMermaidERD([], []), 'erDiagram\n');
  assert.equal(toPlantUML(undefined, undefined), '@startuml\n@enduml\n');
  assert.match(toMermaidERD([{ id: 't' }], []), /t \{\n {2}\}/);
});

test('parseFk defaults refColumn and bare-table form still relates', () => {
  const mmd = toMermaidERD(
    [{ id: 'a' }, { id: 'b' }],
    [{ sub: 'b', key: 'a_id', dtype: 'i32', fk: 'a' }],
    {}
  );
  assert.match(mmd, /a \|\|--o\{ b : "a_id"/);
});

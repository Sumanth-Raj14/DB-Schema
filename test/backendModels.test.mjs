import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPydantic, toJavaJPA, toGoGORM } from '../src/utils/formats/backendModels.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true }, // bigint pk
  { sub: 'users', key: 'score', itype: 'float', nn: true },      // float required
  { sub: 'users', key: 'age', dtype: 'i16' },                    // int nullable
  { sub: 'users', key: 'active', dtype: 'bit', nn: true },       // boolean required
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' }, // view row → skipped
];

test('toPydantic: BaseModel header, mapped types, Optional for nullable, skips views', () => {
  const s = toPydantic(measurements, rows);
  assert.match(s, /from pydantic import BaseModel/);
  assert.match(s, /from typing import Optional/);
  assert.match(s, /class Users\(BaseModel\):/);
  assert.match(s, /id: int/);
  assert.match(s, /score: float/);
  assert.match(s, /age: Optional\[int\] = None/); // nullable col
  assert.match(s, /active: bool/);
  assert.doesNotMatch(s, /class ActiveUsers/);
  assert.match(s, /# skipped view: active_users/);
});

test('toJavaJPA: @Entity, @Table, @Id on pk, Java types, skips views', () => {
  const s = toJavaJPA(measurements, rows);
  assert.match(s, /import jakarta\.persistence\.\*;/);
  assert.match(s, /@Entity/);
  assert.match(s, /@Table\(name = "users"\)/);
  assert.match(s, /public class Users \{/);
  assert.match(s, /@Id/);
  assert.match(s, /private Long id;/);   // bigint -> Long
  assert.match(s, /private Double score;/);
  assert.match(s, /private Integer age;/);
  assert.match(s, /private Boolean active;/);
  assert.doesNotMatch(s, /class ActiveUsers/);
});

test('toGoGORM: package, struct, gorm/json tags, pointer for nullable, skips views', () => {
  const s = toGoGORM(measurements, rows);
  assert.match(s, /package models/);
  assert.match(s, /type Users struct \{/);
  assert.match(s, /gorm:/);
  assert.match(s, /Id int64 `gorm:"column:id;primaryKey;not null" json:"id"`/);
  assert.match(s, /Score float64 /);
  assert.match(s, /Age \*int `gorm:"column:age" json:"age"`/); // nullable -> pointer
  assert.doesNotMatch(s, /type ActiveUsers/);
});

test('quotes in names are escaped for Java and Go', () => {
  const m = [{ id: 'we"ird' }];
  const r = [{ sub: 'we"ird', key: 'co"l', dtype: 'i16', nn: true }];
  const j = toJavaJPA(m, r);
  assert.match(j, /@Table\(name = "we\\"ird"\)/);
  assert.match(j, /@Column\(name = "co\\"l"/);
  const g = toGoGORM(m, r);
  assert.match(g, /column:co\\"l/);
  assert.match(g, /json:"co\\"l"/);
});

test('reserved-word column names are suffixed to stay valid Python/Java', () => {
  const m = [{ id: 'thing' }];
  const r = [
    { sub: 'thing', key: 'class', dtype: 'i16', nn: true }, // keyword in both langs
    { sub: 'thing', key: 'int', dtype: 'i16' },             // keyword in Java only
  ];
  const py = toPydantic(m, r);
  assert.match(py, /class_: int/);
  assert.doesNotMatch(py, /^ {4}class: /m); // bare keyword would be a SyntaxError
  assert.match(py, /^ {4}int: Optional\[int\] = None/m); // not a Python keyword → unchanged
  const j = toJavaJPA(m, r);
  assert.match(j, /@Column\(name = "class", nullable = false\)/); // real name preserved
  assert.match(j, /private Integer class_;/);
  assert.doesNotMatch(j, /private Integer class;/);
  assert.match(j, /private Integer int_;/); // int IS a Java keyword
});

test('skip-view-only and empty schema do not crash', () => {
  assert.doesNotThrow(() => toPydantic([{ id: 'v', objType: 'view' }], []));
  assert.doesNotThrow(() => toJavaJPA([{ id: 'v', objType: 'view' }], []));
  assert.doesNotThrow(() => toGoGORM([{ id: 'v', objType: 'view' }], []));
  assert.equal(toPydantic([], []), 'from pydantic import BaseModel\nfrom typing import Optional\n');
  assert.equal(toGoGORM([], []), 'package models\n');
  assert.doesNotThrow(() => toJavaJPA(undefined, undefined));
  // empty table (no columns) still emits a class/struct body
  assert.match(toPydantic([{ id: 't' }], []), /class T\(BaseModel\):\n {4}pass/);
});

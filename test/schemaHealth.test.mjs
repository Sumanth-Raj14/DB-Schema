import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSchema } from '../src/utils/schemaHealth.js';

test('clean schema scores 100 with no issues', () => {
  const m = [{ id: 'users' }];
  const r = [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'users', key: 'name', dtype: 'u16', itype: 'integer', nn: true },
  ];
  const { issues, score } = analyzeSchema(m, r);
  assert.equal(issues.length, 0);
  assert.equal(score.overall, 100);
});

test('flags missing primary key (architecture)', () => {
  const { issues, score } = analyzeSchema([{ id: 't' }], [{ sub: 't', key: 'a', dtype: 'u16', itype: 'integer', nn: true, uq: true }]);
  assert.ok(issues.some(i => i.dimension === 'architecture' && /no primary key/.test(i.msg)));
  assert.ok(score.architecture < 100);
});

test('flags unindexed FK (performance) and missing target table (architecture)', () => {
  const m = [{ id: 'orders' }];
  const r = [
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id' },
  ];
  const { issues } = analyzeSchema(m, r);
  assert.ok(issues.some(i => i.dimension === 'performance' && /not indexed/.test(i.msg)));
  assert.ok(issues.some(i => i.dimension === 'architecture' && /missing table/.test(i.msg)));
});

test('detects circular FK references', () => {
  const m = [{ id: 'a' }, { id: 'b' }];
  const r = [
    { sub: 'a', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'a', key: 'b_id', dtype: 'i32', itype: 'integer', fk: 'b.id', tag: true },
    { sub: 'b', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'b', key: 'a_id', dtype: 'i32', itype: 'integer', fk: 'a.id', tag: true },
  ];
  const { issues } = analyzeSchema(m, r);
  assert.ok(issues.some(i => /Circular FK/.test(i.msg)));
});

test('flags PII-looking columns (security)', () => {
  const { issues, score } = analyzeSchema([{ id: 'u' }], [
    { sub: 'u', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'u', key: 'password', dtype: 'u16', itype: 'integer' },
  ]);
  assert.ok(issues.some(i => i.dimension === 'security' && /PII/.test(i.msg)));
  assert.ok(score.security < 100);
});

test('normalization: detects repeating groups (1NF) and derived columns (3NF)', () => {
  const m = [{ id: 'orders' }];
  const r = [
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'item1', dtype: 'u16', itype: 'integer' },
    { sub: 'orders', key: 'item2', dtype: 'u16', itype: 'integer' },
    { sub: 'orders', key: 'grand_total', dtype: 'f32', itype: 'float' },
  ];
  const { suggestions } = analyzeSchema(m, r);
  assert.ok(suggestions.some(s => s.kind === 'normalization' && /repeating group/.test(s.msg)));
  assert.ok(suggestions.some(s => s.kind === 'normalization' && /derived/.test(s.msg)));
});

test('index advisor: suggests indexes for FKs and common filter columns', () => {
  const m = [{ id: 'users' }, { id: 'orders' }];
  const r = [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'users', key: 'status', dtype: 'u16', itype: 'integer' },
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id' },
  ];
  const { suggestions } = analyzeSchema(m, r);
  assert.ok(suggestions.some(s => s.kind === 'index' && /user_id/.test(s.msg)));
  assert.ok(suggestions.some(s => s.kind === 'index' && /status/.test(s.msg)));
});

test('relationship advisor: suggests FK for <entity>_id columns (singular/plural match)', () => {
  const m = [{ id: 'users' }, { id: 'orders' }];
  const r = [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', tag: true }, // indexed, no fk
  ];
  const { suggestions } = analyzeSchema(m, r);
  const rel = suggestions.find(s => s.kind === 'relationship');
  assert.ok(rel, 'expected a relationship suggestion');
  assert.match(rel.msg, /FK → users\.id/);
});

test('relationship advisor: no suggestion when FK already set or no target table', () => {
  const m = [{ id: 'orders' }];
  const r = [
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id', tag: true }, // already FK
    { sub: 'orders', key: 'widget_id', dtype: 'i32', itype: 'integer', tag: true }, // no 'widgets' table
  ];
  const { suggestions } = analyzeSchema(m, r);
  assert.equal(suggestions.filter(s => s.kind === 'relationship').length, 0);
});

test('no suggestions for a clean, indexed schema', () => {
  const { suggestions } = analyzeSchema([{ id: 'u' }], [
    { sub: 'u', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'u', key: 'name', dtype: 'u16', itype: 'integer', nn: true },
  ]);
  assert.equal(suggestions.length, 0);
});

test('score dimensions are clamped to 0..100', () => {
  const m = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}` }));
  const r = m.map(t => ({ sub: t.id, key: 'x', dtype: 'u16', itype: 'integer' })); // no PKs, no constraints
  const { score } = analyzeSchema(m, r);
  for (const d of ['architecture', 'performance', 'security', 'maintainability', 'overall']) {
    assert.ok(score[d] >= 0 && score[d] <= 100);
  }
});

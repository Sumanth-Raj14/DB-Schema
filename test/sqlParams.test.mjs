// Named parameters in the console. The driver could always take bind params;
// the console had no way to supply them. The tests that matter are the false
// positives — a ":" inside a literal, and Postgres's "::" cast — because
// rewriting either one corrupts a working query.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findParams, bindParams, coerceValue, reconcile, describeParams, STYLES,
} from '../src/utils/sqlParams.js';

/* ── detection ─────────────────────────────────────────────────────────── */

test('a named parameter is found', () => {
  const p = findParams('SELECT * FROM t WHERE id = :id');
  assert.equal(p.length, 1);
  assert.equal(p[0].name, 'id');
});

test('several parameters come back in first-appearance order', () => {
  const p = findParams('SELECT * FROM t WHERE a = :zeta AND b = :alpha');
  assert.deepEqual(p.map((x) => x.name), ['zeta', 'alpha']);
});

test('a name used twice is ONE parameter with two positions', () => {
  // The user should be asked for it once, not twice.
  const p = findParams('SELECT * FROM t WHERE a = :x OR b = :x');
  assert.equal(p.length, 1);
  assert.equal(p[0].positions.length, 2);
});

test("Postgres's :: cast is NOT a parameter", () => {
  // The most common false positive by a wide margin.
  assert.deepEqual(findParams('SELECT id::text FROM t'), []);
  assert.deepEqual(findParams("SELECT '2024-01-01'::date, x::int FROM t"), []);
});

test('a cast next to a real parameter still finds the parameter', () => {
  const p = findParams('SELECT id::text FROM t WHERE id = :wanted');
  assert.deepEqual(p.map((x) => x.name), ['wanted']);
});

test(':= assignment is not a parameter', () => {
  assert.deepEqual(findParams('BEGIN x := 1; END;'), []);
});

test('a colon inside a STRING is not a parameter', () => {
  // "12:30" and "http://" would otherwise be read as parameters.
  assert.deepEqual(findParams("SELECT * FROM t WHERE note = 'due at 12:30'"), []);
  assert.deepEqual(findParams("SELECT 'http://example.com' AS u"), []);
});

test('a colon inside a COMMENT is not a parameter', () => {
  assert.deepEqual(findParams('SELECT 1 -- pass :id here\n'), []);
  assert.deepEqual(findParams('SELECT 1 /* :id */'), []);
});

test('a bare colon with no name is ignored', () => {
  assert.deepEqual(findParams('SELECT 1 WHERE x = : '), []);
  assert.deepEqual(findParams('SELECT 1 WHERE x = :9'), [], 'a name cannot start with a digit');
});

/* ── binding per engine ────────────────────────────────────────────────── */

test('postgres gets $1, $2 in first-appearance order', () => {
  const r = bindParams('SELECT * FROM t WHERE a = :x AND b = :y', { x: 1, y: 2 }, 'postgres');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = $1 AND b = $2');
  assert.deepEqual(r.params, [1, 2]);
});

test('a repeated name reuses the SAME $n', () => {
  // That is the advantage of numbered placeholders, and getting it wrong means
  // the second occurrence silently reads another parameter's value.
  const r = bindParams('SELECT * FROM t WHERE a = :x OR b = :x', { x: 7 }, 'postgres');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = $1 OR b = $1');
  assert.deepEqual(r.params, [7]);
});

test('mysql and sqlite get ? in statement order', () => {
  const r = bindParams('SELECT * FROM t WHERE a = :x AND b = :y', { x: 'a', y: 'b' }, 'mysql');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = ? AND b = ?');
  assert.deepEqual(r.params, ['a', 'b']);
});

test('a repeated name with ? placeholders is supplied twice', () => {
  // `?` is positional, so the value has to appear once per placeholder — in
  // the order the placeholders occur.
  const r = bindParams('SELECT * FROM t WHERE a = :x OR b = :x', { x: 5 }, 'sqlite');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = ? OR b = ?');
  assert.deepEqual(r.params, [5, 5]);
});

test('sql server gets @p1 style', () => {
  const r = bindParams('SELECT * FROM t WHERE a = :x', { x: 1 }, 'mssql');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = @p1');
});

test('oracle keeps :name, which it accepts natively', () => {
  const r = bindParams('SELECT * FROM t WHERE a = :x', { x: 1 }, 'oracle');
  assert.equal(r.sql, 'SELECT * FROM t WHERE a = :x');
});

test('an unknown engine falls back to ?', () => {
  const r = bindParams('SELECT :x', { x: 1 }, 'some-new-db');
  assert.equal(r.sql, 'SELECT ?');
});

test('a missing value is reported, not silently bound as null', () => {
  const r = bindParams('SELECT * FROM t WHERE a = :x AND b = :y', { x: 1 }, 'postgres');
  assert.deepEqual(r.missing, ['y']);
});

test('a statement with no parameters is returned untouched', () => {
  const sql = 'SELECT id::text FROM t WHERE note = \'12:30\'';
  const r = bindParams(sql, {}, 'postgres');
  assert.equal(r.sql, sql);
  assert.deepEqual(r.params, []);
});

test('rewriting does not corrupt a literal that contains a colon', () => {
  const r = bindParams("SELECT * FROM t WHERE note = 'at 12:30' AND id = :id", { id: 3 }, 'postgres');
  assert.match(r.sql, /'at 12:30'/, 'the literal must survive verbatim');
  assert.match(r.sql, /id = \$1/);
});

test('right-to-left replacement keeps offsets valid with different name lengths', () => {
  const r = bindParams('SELECT :a, :bbbbbbbb, :c', { a: 1, bbbbbbbb: 2, c: 3 }, 'postgres');
  assert.equal(r.sql, 'SELECT $1, $2, $3');
});

test('every listed engine has a placeholder style', () => {
  for (const [engine, style] of Object.entries(STYLES)) {
    assert.ok(['numbered', 'question', 'at', 'named'].includes(style), `${engine}: ${style}`);
  }
});

/* ── value coercion ────────────────────────────────────────────────────── */

test('numeric text becomes a number', () => {
  // Otherwise every comparison against an integer column fails.
  assert.equal(coerceValue('42'), 42);
  assert.equal(coerceValue('-7'), -7);
  assert.equal(coerceValue('3.5'), 3.5);
});

test('a quoted value stays a string', () => {
  // The escape hatch for a numeric-looking code: '0123' must not become 123.
  assert.equal(coerceValue("'0123'"), '0123');
  assert.equal(coerceValue('"0123"'), '0123');
});

test('null, true and false are recognised', () => {
  assert.equal(coerceValue('NULL'), null);
  assert.equal(coerceValue('null'), null);
  assert.equal(coerceValue('true'), true);
  assert.equal(coerceValue('FALSE'), false);
});

test('an integer past 2^53 stays text so no digits are lost', () => {
  const big = '9007199254740993';
  assert.equal(coerceValue(big), big);
});

test('ordinary text passes through, spaces intact', () => {
  assert.equal(coerceValue(' hello world '), ' hello world ');
  assert.equal(coerceValue(''), '');
  assert.equal(coerceValue(null), null);
});

/* ── reconcile & describe ──────────────────────────────────────────────── */

test('reconcile keeps values the new statement still needs', () => {
  const found = findParams('SELECT :a, :c');
  const next = reconcile(found, { a: '1', b: '2' });
  assert.deepEqual(Object.keys(next).sort(), ['a', 'c']);
  assert.equal(next.a, '1', 'an existing value is kept');
  assert.equal(next.c, '', 'a new parameter starts empty');
  assert.equal('b' in next, false, 'a parameter no longer used is dropped');
});

test('describeParams summarises for the status bar', () => {
  assert.equal(describeParams([]), '');
  assert.match(describeParams(findParams('SELECT :a, :b')), /2 parameters: a, b/);
  assert.match(describeParams(findParams('SELECT :only')), /1 parameter: only/);
});

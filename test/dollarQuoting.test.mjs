import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskLiterals, splitStatements, inspectSql, destructiveRisks } from '../src/utils/sqlInspect.js';

// B33. PostgreSQL dollar-quoting was not masked, so a function body's
// semicolons read as statement separators: "Run all" split a PL/pgSQL function
// into fragments and sent each one to the server. That is the bug; the
// highlighting in the editor is the cosmetic half.

const FN = [
  'CREATE FUNCTION purge() RETURNS void AS $$',
  'BEGIN',
  '  DELETE FROM audit_log;',
  '  UPDATE counters SET n = 0;',
  'END',
  '$$ LANGUAGE plpgsql;',
].join('\n');

test('a function body is ONE statement, not several', () => {
  const parts = splitStatements(FN);
  assert.equal(parts.length, 1, parts.map((p) => p.text).join(' || '));
  assert.match(parts[0].text, /^CREATE FUNCTION/);
});

test('a tagged delimiter works too, and nests a plain $$ inside', () => {
  const sql = "CREATE FUNCTION f() AS $body$ SELECT '$$'; SELECT 2; $body$ LANGUAGE sql;";
  assert.equal(splitStatements(sql).length, 1);
});

test('statements after the function still split normally', () => {
  const parts = splitStatements(`${FN}\nSELECT 1;\nSELECT 2;`);
  assert.equal(parts.length, 3);
  assert.match(parts[1].text, /SELECT 1/);
  assert.match(parts[2].text, /SELECT 2/);
});

test('a DELETE inside a function body is not reported as a destructive statement', () => {
  // It is not being executed against the table now; it is text in a definition.
  assert.deepEqual(destructiveRisks(FN), []);
});

test('a real DELETE outside the body is still caught', () => {
  // The negative control: masking must not blind the checks it protects.
  const risks = destructiveRisks(`${FN}\nDELETE FROM orders;`);
  assert.deepEqual(risks.map((r) => r.id), ['no-where']);
});

test('positional parameters are not mistaken for a dollar quote', () => {
  // $1 is not a valid opening tag, so everything after it must stay visible.
  const sql = 'SELECT * FROM t WHERE a = $1 AND b = $2';
  assert.equal(maskLiterals(sql), sql, 'nothing should be masked');
  assert.equal(splitStatements('DELETE FROM t WHERE a = $1; SELECT 1;').length, 2);
});

test('an unterminated body masks to the end rather than leaving it live', () => {
  // Half-typed SQL must not read as runnable statements.
  const half = 'CREATE FUNCTION f() AS $$ BEGIN DELETE FROM t;';
  assert.equal(splitStatements(half).length, 1);
  assert.deepEqual(destructiveRisks(half), []);
});

test('masking preserves length and line structure, so offsets still point correctly', () => {
  const masked = maskLiterals(FN);
  assert.equal(masked.length, FN.length);
  assert.equal(masked.split('\n').length, FN.split('\n').length);
  // A finding in a later statement must still report its real line.
  const findings = inspectSql(`${FN}\nDELETE FROM orders;`);
  const noWhere = findings.find((f) => f.id === 'no-where');
  assert.equal(noWhere.line, 7, 'the DELETE is on line 7 of the script');
});

test('ordinary quoting is unaffected', () => {
  assert.equal(splitStatements("SELECT ';'; SELECT 2;").length, 2);
  assert.deepEqual(destructiveRisks("SELECT 'DELETE FROM t' AS note"), []);
});

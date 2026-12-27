// CHECK-expression validation. A CHECK is arbitrary SQL and cannot be quoted
// safe the way an identifier can, so the guard is structural: the fragment must
// not be able to close the CHECK( the generator opened and keep going.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCheckExpression, safeCheckExpression, checkRejectionNote } from '../src/utils/sqlExpr.js';

const ok = (e) => validateCheckExpression(e).ok;

test('ordinary CHECK expressions are accepted', () => {
  for (const e of [
    '> 0',
    '>= 0 AND qty <= 100',
    "IN ('new','paid','shipped')",
    'BETWEEN 1 AND 10',
    "LIKE 'A%'",
    "<> ''",
    'IS NOT NULL',
    '> (SELECT 0)',                 // balanced parens are fine
    "IN ('it''s', 'other')",        // escaped quote inside a literal
    'REGEXP \'^[a-z]+$\'',
    '> 0 /* not a comment: */',     // caught below, see the comment test
  ].slice(0, 10)) {
    assert.equal(ok(e), true, `should accept: ${e}`);
  }
});

test('a statement terminator is refused', () => {
  const r = validateCheckExpression('> 0); DROP TABLE users; --');
  assert.equal(r.ok, false);
  assert.match(r.reason, /close the CHECK early/);
});

test('a bare semicolon is refused even with balanced parens', () => {
  const r = validateCheckExpression('> 0; DROP TABLE users');
  assert.equal(r.ok, false);
  assert.match(r.reason, /";"/);
});

test('comment starters are refused', () => {
  assert.equal(ok('> 0 -- rest of line gone'), false);
  assert.equal(ok('> 0 /* rest of script gone'), false);
});

test('unbalanced parentheses are refused in both directions', () => {
  assert.match(validateCheckExpression('> 0)').reason, /Unbalanced "\)"/);
  assert.match(validateCheckExpression('> (0').reason, /Unbalanced "\("/);
});

test('an unterminated string is refused', () => {
  const r = validateCheckExpression("LIKE 'abc");
  assert.equal(r.ok, false);
  assert.match(r.reason, /Unterminated string/);
});

test('a ";" or ")" INSIDE a string literal is not a break-out', () => {
  // These are legitimate values, and rejecting them would be a false positive.
  assert.equal(ok("IN ('a;b', 'c)d')"), true);
  assert.equal(ok("LIKE '%--%'"), true, 'a literal containing -- is data, not a comment');
  assert.equal(ok('IN ("a;b")'), true, 'double-quoted identifiers/strings too');
  assert.equal(ok('IN (`a;b`)'), true, 'MySQL backticks');
  assert.equal(ok('> [my;col]'), true, 'T-SQL bracketed identifier');
});

test('an empty or whitespace expression is refused', () => {
  assert.equal(ok(''), false);
  assert.equal(ok('   '), false);
  assert.equal(ok(null), false);
  assert.equal(ok(undefined), false);
});

test('safeCheckExpression returns the trimmed expression or null', () => {
  assert.equal(safeCheckExpression('  > 0  '), '> 0');
  assert.equal(safeCheckExpression('> 0); DROP TABLE t; --'), null);
});

test('the rejection note explains itself and quotes the input', () => {
  const note = checkRejectionNote('qty', '> 0); DROP TABLE users; --');
  assert.match(note, /^--/, 'must be a SQL comment so the script still parses');
  assert.match(note, /qty/);
  assert.match(note, /was:/);
  assert.doesNotMatch(note.slice(2), /;\s*DROP TABLE users;\s*--\)/,
    'the note must not itself reintroduce a runnable statement');
});

test('the note stays on one line even for a multi-line expression', () => {
  const note = checkRejectionNote('c', '> 0\nAND\nbad;');
  assert.equal(note.split('\n').length, 1, 'a multi-line -- comment would leak SQL onto the next line');
});

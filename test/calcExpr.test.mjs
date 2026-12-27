// Calculated-field expressions for reports.
//
// The single most important property: this is NOT eval. A calculated field is
// authored by one person and the report is shared with others, so the engine
// must be unable to reach any global, call any method, or read anything but the
// row's own columns. The security tests are first because they are the point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileExpr, evalExpr, checkExpr } from '../src/utils/calcExpr.js';

const ROW = { qty: 3, price: 10, country: 'uk', nick: null, name: 'Ada', total: 1500 };

/* ── it is not eval ────────────────────────────────────────────────────── */

test('a column off the prototype chain is not reachable', () => {
  // `'constructor' in row` is true via Object.prototype, so a naive lookup
  // returns the Object constructor. Own-properties-only makes it null.
  assert.equal(evalExpr('constructor', ROW), null);
  assert.equal(evalExpr('toString', ROW), null);
  assert.equal(evalExpr('__proto__', ROW), null);
  assert.equal(evalExpr('hasOwnProperty', ROW), null);
});

test('there is no path to a global or a method call', () => {
  // None of these parse as anything dangerous: a bare word is a column, and
  // the only calls allowed are the fixed function list.
  assert.equal(checkExpr('window').ok, true);       // parses as a (null) column
  assert.equal(evalExpr('window', ROW), null);
  assert.equal(checkExpr('alert(1)').ok, false);    // not a known function
  assert.match(checkExpr('alert(1)').error, /Unknown function/);
  assert.equal(checkExpr('qty.constructor').ok, true);  // a column literally named "qty.constructor"
  assert.equal(evalExpr('qty.constructor', ROW), null);
  assert.equal(checkExpr('(function(){})()').ok, false);
});

test('an unknown function is refused rather than reaching for one', () => {
  assert.equal(checkExpr('eval(qty)').ok, false);
  assert.equal(checkExpr('fetch(price)').ok, false);
});

/* ── arithmetic ────────────────────────────────────────────────────────── */

test('arithmetic follows precedence', () => {
  assert.equal(evalExpr('qty * price', ROW), 30);
  assert.equal(evalExpr('2 + 3 * 4', ROW), 14);
  assert.equal(evalExpr('(2 + 3) * 4', ROW), 20);
  assert.equal(evalExpr('10 - 2 - 3', ROW), 5, 'left-associative');
  assert.equal(evalExpr('-qty + 1', ROW), -2);
});

test('division and modulo by zero yield null, not Infinity or NaN', () => {
  // A report cell reading "Infinity" is worse than a blank.
  assert.equal(evalExpr('price / 0', ROW), null);
  assert.equal(evalExpr('price % 0', ROW), null);
});

test('a blank or non-numeric operand counts as zero', () => {
  // A total should not become NaN because one cell was empty.
  assert.equal(evalExpr('qty + missing', ROW), 3);
  assert.equal(evalExpr('nick + 5', ROW), 5);
});

/* ── functions ─────────────────────────────────────────────────────────── */

test('the numeric functions work', () => {
  assert.equal(evalExpr('round(qty * price / 7, 2)', ROW), 4.29);
  assert.equal(evalExpr('round(4.6)', ROW), 5);
  assert.equal(evalExpr('abs(0 - qty)', ROW), 3);
  assert.equal(evalExpr('floor(4.9)', ROW), 4);
  assert.equal(evalExpr('ceil(4.1)', ROW), 5);
});

test('the string functions work', () => {
  assert.equal(evalExpr('upper(country)', ROW), 'UK');
  assert.equal(evalExpr('lower(name)', ROW), 'ada');
  assert.equal(evalExpr('length(name)', ROW), 3);
  assert.equal(evalExpr("concat(name, '-', country)", ROW), 'Ada-uk');
  assert.equal(evalExpr('substr(name, 2)', ROW), 'da', '1-based, like SQL');
  assert.equal(evalExpr('substr(name, 1, 2)', ROW), 'Ad');
});

test('coalesce returns the first non-null', () => {
  assert.equal(evalExpr('coalesce(nick, name)', ROW), 'Ada');
  assert.equal(evalExpr('coalesce(nick, missing, country)', ROW), 'uk');
  assert.equal(evalExpr('coalesce(name, country)', ROW), 'Ada');
});

test('if() picks a branch and does not evaluate the other side into an error', () => {
  assert.equal(evalExpr("if(qty > 2, 'big', 'small')", ROW), 'big');
  assert.equal(evalExpr("if(qty > 5, 'big', 'small')", ROW), 'small');
});

/* ── comparison, logic, ternary, concat ────────────────────────────────── */

test('comparison and the ternary', () => {
  assert.equal(evalExpr("qty > 2 ? 'big' : 'small'", ROW), 'big');
  assert.equal(evalExpr('total >= 1500', ROW), true);
  assert.equal(evalExpr('country = \'uk\'', ROW), true);
  assert.equal(evalExpr('country != \'us\'', ROW), true);
  assert.equal(evalExpr('country <> \'us\'', ROW), true, '<> is an alias for !=');
});

test('logic operators and precedence', () => {
  assert.equal(evalExpr('qty > 1 and total > 1000', ROW), true);
  assert.equal(evalExpr('qty > 5 or country = \'uk\'', ROW), true);
  assert.equal(evalExpr('not (qty > 5)', ROW), true);
  // and binds tighter than or: false or (true and true) → true.
  assert.equal(evalExpr('qty > 5 or qty > 1 and total > 1000', ROW), true);
});

test('|| concatenates, and a string is single-quoted while "double" is a column', () => {
  // Deliberately SQL-like: double quotes name a column, single quotes are a
  // string literal. A report author coming from SQL expects exactly this.
  assert.equal(evalExpr("name || ' from ' || country", ROW), 'Ada from uk');
  assert.equal(evalExpr('"country"', ROW), 'uk', 'double-quoted is the column');
});

test('loose equality compares numbers numerically and strings as text', () => {
  assert.equal(evalExpr('qty = 3', ROW), true);
  assert.equal(evalExpr("qty = '3'", ROW), true, '3 and "3" compare equal');
  assert.equal(evalExpr('nick = null', ROW), true);
});

/* ── columns ───────────────────────────────────────────────────────────── */

test('a column is matched case-insensitively', () => {
  assert.equal(evalExpr('COUNTRY', ROW), 'uk');
  assert.equal(evalExpr('Qty * 2', ROW), 6);
});

test('a column with a space is double-quoted', () => {
  assert.equal(evalExpr('"order total" + 1', { 'order total': 41 }), 42);
});

test('a missing column is null, not an error', () => {
  assert.equal(evalExpr('nonexistent', ROW), null);
  assert.equal(evalExpr("coalesce(nonexistent, 'x')", ROW), 'x');
});

/* ── runtime parameters ────────────────────────────────────────────────── */

test('a :param is supplied at evaluation time', () => {
  assert.equal(evalExpr('total > :threshold', ROW, { threshold: 1000 }), true);
  assert.equal(evalExpr('total > :threshold', ROW, { threshold: 2000 }), false);
});

test('a missing parameter is a clear error, not a silent wrong answer', () => {
  // Treating an absent :threshold as null would quietly change what the report
  // shows; failing makes the caller supply it.
  assert.throws(() => evalExpr('total > :threshold', ROW, {}), /Parameter :threshold was not supplied/);
});

test('the params and columns an expression needs are discoverable', () => {
  // So the report UI can prompt for the parameters and validate the columns.
  const c = compileExpr('qty * :rate > :cap and country = :region');
  assert.deepEqual(c.params.sort(), ['cap', 'rate', 'region']);
  assert.deepEqual(c.columns.sort(), ['country', 'qty']);
});

/* ── compile once, run many ────────────────────────────────────────────── */

test('a compiled expression evaluates against many rows', () => {
  const c = compileExpr('qty * price');
  assert.equal(c.evaluate({ qty: 2, price: 5 }), 10);
  assert.equal(c.evaluate({ qty: 4, price: 5 }), 20);
});

/* ── errors ────────────────────────────────────────────────────────────── */

test('syntax errors are caught at compile, before the report runs', () => {
  assert.equal(checkExpr('qty * ').ok, false);
  assert.equal(checkExpr('(qty + 1').ok, false);
  assert.equal(checkExpr('qty + + ').ok, false);
  assert.equal(checkExpr("'unterminated").ok, false);
  assert.equal(checkExpr('').ok, false);
  assert.match(checkExpr('').error, /Empty/);
});

test('a valid expression reports itself valid', () => {
  assert.equal(checkExpr('round(qty * price, 2)').ok, true);
  assert.equal(checkExpr("if(total > :t, 'H', 'L')").ok, true);
});

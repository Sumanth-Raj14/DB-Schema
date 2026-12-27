// Live templates for the SQL editor.
//
// A snippet is only worth having over copy-paste if a placeholder can repeat
// and the caret lands somewhere useful. Both are here, along with the escaping
// that lets a snippet contain a literal ${...}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePlaceholders, expand, defaultValues, placeholderRanges,
  BUILTIN_SNIPPETS, matchPrefix, loadSnippets, saveSnippet, deleteSnippet, allSnippets,
} from '../src/utils/snippets.js';

/* ── parsing ───────────────────────────────────────────────────────────── */

test('placeholders are found, with their defaults', () => {
  const { placeholders } = parsePlaceholders('SELECT * FROM ${table} LIMIT ${limit:100}');
  assert.deepEqual(placeholders.map((p) => [p.name, p.default]), [['table', ''], ['limit', '100']]);
});

test('a repeated placeholder is ONE entry, counted', () => {
  // Typing the table name once and having it appear three times is most of the
  // value of a snippet over a paste.
  const { placeholders } = parsePlaceholders('SELECT ${c} FROM t ORDER BY ${c}, ${c}');
  assert.equal(placeholders.length, 1);
  assert.equal(placeholders[0].count, 3);
});

test('a default given at any occurrence applies to all of them', () => {
  // A later bare ${name} must not blank a default the first one set, and a
  // default appearing only later must still be picked up.
  assert.equal(parsePlaceholders('${n:x} then ${n}').placeholders[0].default, 'x');
  assert.equal(parsePlaceholders('${n} then ${n:x}').placeholders[0].default, 'x');
});

test('numbered placeholders come first, in numeric order', () => {
  // 10 must not sort before 2, which is what a string sort would do.
  const { placeholders } = parsePlaceholders('${10:j} ${2:b} ${named} ${1:a}');
  assert.deepEqual(placeholders.map((p) => p.name), ['1', '2', '10', 'named']);
});

test('named placeholders keep the order they appear in', () => {
  const { placeholders } = parsePlaceholders('${zebra} ${apple}');
  assert.deepEqual(placeholders.map((p) => p.name), ['zebra', 'apple']);
});

test('$0 is recognised as the caret, not as a placeholder', () => {
  const r = parsePlaceholders('SELECT 1;$0');
  assert.equal(r.hasCaret, true);
  assert.deepEqual(r.placeholders, []);
});

test('an escaped brace is literal text', () => {
  // A snippet ABOUT placeholders has to be writable.
  const r = parsePlaceholders('this is a \\${literal} brace');
  assert.deepEqual(r.placeholders, []);
  assert.equal(expand('this is a \\${literal} brace').text, 'this is a ${literal} brace');
});

test('a malformed placeholder is left as text rather than breaking the snippet', () => {
  assert.deepEqual(parsePlaceholders('${unclosed').placeholders, []);
  assert.equal(expand('${unclosed').text, '${unclosed');
  assert.deepEqual(parsePlaceholders('${}').placeholders, [], 'an empty name is not a placeholder');
  assert.equal(expand('${}').text, '${}');
});

test('a template with nothing in it parses to nothing', () => {
  assert.deepEqual(parsePlaceholders('').placeholders, []);
  assert.deepEqual(parsePlaceholders(null).placeholders, []);
});

/* ── expanding ─────────────────────────────────────────────────────────── */

test('values are substituted everywhere the placeholder appears', () => {
  const { text } = expand('SELECT * FROM ${t} WHERE ${t}.id = 1', { t: 'orders' });
  assert.equal(text, 'SELECT * FROM orders WHERE orders.id = 1');
});

test('a missing value falls back to the default', () => {
  assert.equal(expand('LIMIT ${limit:100}').text, 'LIMIT 100');
  assert.equal(expand('LIMIT ${limit:100}', { limit: 5 }).text, 'LIMIT 5');
});

test('an EMPTY value is a deliberate answer, not a missing one', () => {
  // Falling through to the default here would ignore someone who cleared the
  // field on purpose.
  assert.equal(expand('WHERE 1=1 ${extra: AND x}', { extra: '' }).text, 'WHERE 1=1 ');
  assert.equal(expand('WHERE 1=1 ${extra: AND x}').text, 'WHERE 1=1  AND x');
});

test('a placeholder with no default and no value disappears', () => {
  assert.equal(expand('SELECT ${cols} FROM t').text, 'SELECT  FROM t');
});

test('the caret lands where $0 says, not at the end', () => {
  const { text, caret } = expand('SELECT $0 FROM ${t}', { t: 'orders' });
  assert.equal(text, 'SELECT  FROM orders');
  assert.equal(caret, 7);
  assert.equal(text.slice(0, caret), 'SELECT ');
});

test('with no $0 the caret is at the end', () => {
  const { text, caret } = expand('SELECT 1;');
  assert.equal(caret, text.length);
});

test('only the first $0 counts', () => {
  assert.equal(expand('a$0b$0c').caret, 1);
  assert.equal(expand('a$0b$0c').text, 'abc');
});

test('defaultValues gives the starting form', () => {
  assert.deepEqual(defaultValues('SELECT * FROM ${t} LIMIT ${n:10}'), { t: '', n: '10' });
});

/* ── tab-through ───────────────────────────────────────────────────────── */

test('each occurrence gets a range, so the editor can select it', () => {
  const ranges = placeholderRanges('SELECT ${c} FROM ${t}', { c: 'id', t: 'orders' });
  assert.deepEqual(ranges.map((r) => r.name), ['c', 't']);
  const text = expand('SELECT ${c} FROM ${t}', { c: 'id', t: 'orders' }).text;
  assert.equal(text.slice(ranges[0].start, ranges[0].end), 'id');
  assert.equal(text.slice(ranges[1].start, ranges[1].end), 'orders');
});

test('a repeated placeholder gets a range for EACH occurrence', () => {
  // The editor highlights all of them, so typing changes them together.
  const ranges = placeholderRanges('${t} ${t}', { t: 'ab' });
  assert.equal(ranges.length, 2);
  assert.deepEqual(ranges.map((r) => r.start), [0, 3]);
});

test('the caret marker does not shift the ranges', () => {
  // $0 contributes no text, so counting it would put every later range wrong.
  const ranges = placeholderRanges('$0${t}', { t: 'x' });
  assert.equal(ranges[0].start, 0);
});

/* ── the shipped library ───────────────────────────────────────────────── */

test('every built-in expands without throwing and places its caret', () => {
  for (const s of BUILTIN_SNIPPETS) {
    const r = expand(s.body, defaultValues(s.body));
    assert.ok(r.text.length, s.id);
    assert.ok(r.caret <= r.text.length, `${s.id} caret out of range`);
    assert.ok(!r.text.includes('${'), `${s.id} left an unexpanded placeholder`);
  }
});

test('every built-in has a unique prefix', () => {
  const prefixes = BUILTIN_SNIPPETS.map((s) => s.prefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
});

test('the UPDATE snippet always carries a WHERE', () => {
  // A snippet that produced an unkeyed UPDATE would be a trap in a library
  // people paste from without reading.
  const upd = BUILTIN_SNIPPETS.find((s) => s.id === 'upd');
  assert.match(upd.body, /WHERE/);
});

test('a repeated placeholder in a built-in really repeats', () => {
  // The recursive CTE names the same table four times; if that did not repeat
  // the snippet would be useless.
  const rec = BUILTIN_SNIPPETS.find((s) => s.id === 'rec');
  const { text } = expand(rec.body, { ...defaultValues(rec.body), table: 'nodes' });
  assert.equal((text.match(/nodes/g) || []).length, 2);
});

test('matching finds by prefix and by label', () => {
  assert.ok(matchPrefix('se').some((s) => s.id === 'sel'));
  assert.ok(matchPrefix('duplicate').some((s) => s.id === 'dup'), 'the label matches too');
  assert.deepEqual(matchPrefix(''), []);
  assert.deepEqual(matchPrefix('zzzz'), []);
});

/* ── the user's own ────────────────────────────────────────────────────── */

function withStorage(fn) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try { return fn(store); } finally { delete globalThis.localStorage; }
}

test('a snippet round-trips', () => {
  withStorage(() => {
    saveSnippet({ prefix: 'mine', body: 'SELECT ${x}' });
    const list = loadSnippets();
    assert.equal(list.length, 1);
    assert.equal(list[0].prefix, 'mine');
    assert.equal(list[0].label, 'mine', 'the prefix stands in for a missing label');
  });
});

test('saving the same prefix twice replaces rather than duplicates', () => {
  withStorage(() => {
    saveSnippet({ prefix: 'mine', body: 'v1' });
    saveSnippet({ prefix: 'mine', body: 'v2' });
    assert.equal(loadSnippets().length, 1);
    assert.equal(loadSnippets()[0].body, 'v2');
  });
});

test('a snippet with no prefix or no body is refused', () => {
  withStorage(() => {
    assert.throws(() => saveSnippet({ body: 'x' }), /needs a prefix/);
    assert.throws(() => saveSnippet({ prefix: 'p' }), /needs a body/);
    assert.throws(() => saveSnippet({ prefix: '  ', body: 'x' }), /needs a prefix/);
  });
});

test('deleting removes just that one', () => {
  withStorage(() => {
    saveSnippet({ prefix: 'a', body: 'x' });
    saveSnippet({ prefix: 'b', body: 'y' });
    deleteSnippet('u_a');
    assert.deepEqual(loadSnippets().map((s) => s.prefix), ['b']);
  });
});

test("a user's snippet SHADOWS a built-in with the same prefix", () => {
  // Someone who wrote their own `sel` meant to replace the shipped one, not to
  // see both in the list.
  const combined = allSnippets([{ id: 'u_sel', prefix: 'sel', label: 'Mine', body: 'x' }]);
  assert.equal(combined.filter((s) => s.prefix === 'sel').length, 1);
  assert.equal(combined[0].label, 'Mine');
  assert.equal(combined.length, BUILTIN_SNIPPETS.length, 'one replaced, not one added');
});

test('storage being unavailable is not an error', () => {
  const original = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  try {
    assert.deepEqual(loadSnippets(), []);
    assert.doesNotThrow(() => saveSnippet({ prefix: 'x', body: 'y' }));
    assert.equal(allSnippets().length, BUILTIN_SNIPPETS.length);
  } finally {
    if (original === undefined) delete globalThis.localStorage; else globalThis.localStorage = original;
  }
});

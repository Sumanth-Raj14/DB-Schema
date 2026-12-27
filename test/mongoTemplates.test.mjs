// Mongo command templates. The failure these guard against is a template that
// LOOKS right in the picker and then blows up on Run — a broken pipeline is
// worse than an empty editor, because the user assumes the shipped example is
// correct and goes hunting in their own data instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MONGO_TEMPLATES, templatesFor, searchTemplates } from '../src/utils/mongoTemplates.js';
import { parseShorthand } from '../server/drivers/mongoQuery.js';

const GROUPS = ['Basic', 'Query', 'Aggregation', 'Write'];

/**
 * Brace/bracket/paren balance, ignoring anything inside a double-quoted string
 * so a regex pattern or a value containing a bracket cannot throw it off.
 */
function unbalanced(command) {
  const pairs = { '}': '{', ']': '[', ')': '(' };
  const stack = [];
  let inStr = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[' || c === '(') stack.push(c);
    else if (pairs[c] && stack.pop() !== pairs[c]) return `unexpected ${c}`;
  }
  if (inStr) return 'unterminated string';
  return stack.length ? `unclosed ${stack.join('')}` : null;
}

test('every template has an id, group, label, description and command, all non-empty', () => {
  for (const t of MONGO_TEMPLATES) {
    for (const field of ['id', 'group', 'label', 'description', 'command']) {
      assert.equal(typeof t[field], 'string', `${t.id}: ${field} should be a string`);
      assert.ok(t[field].trim().length > 0, `${t.id}: ${field} is empty`);
    }
  }
});

test('template ids are unique, so a picker keyed by id cannot drop one', () => {
  const ids = MONGO_TEMPLATES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every command has balanced braces, brackets and parens', () => {
  for (const t of MONGO_TEMPLATES) {
    assert.equal(unbalanced(t.command), null, `${t.id}: ${t.command}`);
  }
});

test('a truncated pipeline would be caught by the balance check', () => {
  // Guards the guard: if unbalanced() ever returned null for everything, the
  // test above would pass while shipping broken templates.
  assert.ok(unbalanced('db.c.aggregate([{ "$match": { "a": 1 } }'));
  assert.ok(unbalanced('db.c.find({ "a": 1 }))'));
  assert.equal(unbalanced('db.c.find({ "a": "a ) } ] brace in a string" })'), null);
});

test('every command starts with db.<collection>. and calls a method', () => {
  for (const t of MONGO_TEMPLATES) {
    assert.match(t.command, /^db\.<collection>\.[A-Za-z]+\(/, `${t.id}: ${t.command}`);
  }
});

test('every command parses with the editor\'s own shorthand parser once placeholders are filled', () => {
  // The real correctness check: parseShorthand JSON.parses each argument, so a
  // single quote, a trailing comma or a bare key in any template fails here.
  for (const t of MONGO_TEMPLATES) {
    const filled = t.command.replace(/[<>]/g, '');
    const cmd = parseShorthand(filled);
    assert.ok(cmd, `${t.id}: parser rejected ${filled}`);
    assert.ok(cmd.op, `${t.id}: no operation parsed`);
  }
});

test('aggregation templates parse into a non-empty pipeline array', () => {
  const aggs = templatesFor('Aggregation');
  assert.ok(aggs.length > 0);
  for (const t of aggs) {
    const cmd = parseShorthand(t.command.replace(/[<>]/g, ''));
    assert.equal(cmd.op, 'aggregate', `${t.id}`);
    assert.ok(Array.isArray(cmd.pipeline) && cmd.pipeline.length > 0, `${t.id}: empty pipeline`);
    for (const stage of cmd.pipeline) {
      const [key] = Object.keys(stage);
      assert.match(key, /^\$/, `${t.id}: stage key ${key} should be an operator`);
    }
  }
});

test('groups are exactly the four named ones', () => {
  const found = [...new Set(MONGO_TEMPLATES.map((t) => t.group))].sort();
  assert.deepEqual(found, [...GROUPS].sort());
});

test('each group has templates and templatesFor returns only that group', () => {
  for (const g of GROUPS) {
    const list = templatesFor(g);
    assert.ok(list.length > 0, `${g} is empty`);
    assert.ok(list.every((t) => t.group === g));
  }
  assert.equal(MONGO_TEMPLATES.length, GROUPS.reduce((n, g) => n + templatesFor(g).length, 0));
});

test('templatesFor is case-insensitive and returns nothing for an unknown group', () => {
  assert.deepEqual(templatesFor('aggregation'), templatesFor('Aggregation'));
  assert.deepEqual(templatesFor('Nonsense'), []);
  assert.deepEqual(templatesFor(''), []);
  assert.deepEqual(templatesFor(undefined), []);
});

test('search matches the label', () => {
  const hits = searchTemplates('upsert');
  assert.ok(hits.some((t) => t.id === 'write-upsert'));
});

test('search matches the description, not just the label', () => {
  // "executionStats" appears only in the explain template's description.
  const hits = searchTemplates('executionStats');
  assert.deepEqual(hits.map((t) => t.id), ['basic-explain']);
});

test('search matches the group name', () => {
  assert.equal(searchTemplates('aggregation').length, templatesFor('Aggregation').length);
});

test('search is case-insensitive and ignores surrounding whitespace', () => {
  assert.deepEqual(searchTemplates('  LOOKUP  ').map((t) => t.id), searchTemplates('lookup').map((t) => t.id));
  assert.ok(searchTemplates('lookup').length > 0);
});

test('an empty search returns everything, so clearing the box restores the list', () => {
  assert.equal(searchTemplates('').length, MONGO_TEMPLATES.length);
  assert.equal(searchTemplates('   ').length, MONGO_TEMPLATES.length);
  assert.equal(searchTemplates(null).length, MONGO_TEMPLATES.length);
  assert.equal(searchTemplates(undefined).length, MONGO_TEMPLATES.length);
});

test('a search that matches nothing returns an empty list rather than everything', () => {
  assert.deepEqual(searchTemplates('zzzzqqq'), []);
});

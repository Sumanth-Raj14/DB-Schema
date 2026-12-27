import test from 'node:test';
import assert from 'node:assert/strict';
import { SCRIPT_TEMPLATES, templateById } from '../src/utils/scriptTemplates.js';
import { buildWorkerSource } from '../src/utils/scriptRuntime.js';

const SAMPLE = [
  { tag: 'PUMP_1', area: 'north', value: 12 },
  { tag: 'PUMP_1', area: 'north', value: 9 },
  { tag: 'VALVE_2', area: 'south', value: null },
];

/** Run a template body the way the worker does, but in-process. */
function runTemplate(code, rows) {
  // new Function on purpose: the templates ARE code, so running them is the check.
  return new Function('rows', code)(rows);
}

test('every template has the fields the UI renders', () => {
  const ids = new Set();
  for (const t of SCRIPT_TEMPLATES) {
    for (const key of ['id', 'label', 'description', 'code']) {
      assert.equal(typeof t[key], 'string', `${t.id}.${key}`);
      assert.ok(t[key].length > 0, `${t.id}.${key} is empty`);
    }
    assert.ok(!ids.has(t.id), `duplicate template id ${t.id}`);
    ids.add(t.id);
  }
  assert.ok(SCRIPT_TEMPLATES.length >= 6);
});

test('every template parses — a template that cannot be compiled is worse than none', () => {
  for (const t of SCRIPT_TEMPLATES) {
    assert.doesNotThrow(() => new Function('rows', t.code), `${t.id} does not parse`);
    // And it must still parse once wrapped, which is how it actually runs.
    assert.doesNotThrow(() => new Function('self', buildWorkerSource(t.code)), `${t.id} breaks the worker source`);
  }
});

test('every template runs on real rows and returns something', () => {
  for (const t of SCRIPT_TEMPLATES) {
    const out = runTemplate(t.code, SAMPLE);
    assert.notEqual(out, undefined, `${t.id} returned nothing`);
  }
});

test('every template survives an empty result set', () => {
  // The failure this prevents: `rows[0]` on no rows, which is exactly what you
  // get the first time a filter matches nothing.
  for (const t of SCRIPT_TEMPLATES) {
    assert.doesNotThrow(() => runTemplate(t.code, []), `${t.id} throws on zero rows`);
  }
});

test('group and count actually counts', () => {
  const out = runTemplate(templateById('group-count').code, SAMPLE);
  assert.deepEqual(out, [{ value: 'PUMP_1', count: 2 }, { value: 'VALVE_2', count: 1 }]);
});

test('find duplicates returns both halves of the duplicate pair, not one', () => {
  const out = runTemplate(templateById('duplicates').code, SAMPLE);
  assert.equal(out.length, 2);
  assert.ok(out.every((r) => r.tag === 'PUMP_1'));
});

test('CSV quoting survives a comma, a quote and a newline in a value', () => {
  const rows = [{ note: 'a,b' }, { note: 'say "hi"' }, { note: 'line1\nline2' }];
  const csv = runTemplate(templateById('to-csv').code, rows);
  assert.equal(csv.split('\n')[0], 'note');
  assert.ok(csv.includes('"a,b"'));
  assert.ok(csv.includes('"say ""hi"""'));
  assert.ok(csv.includes('"line1\nline2"'));
});

test('computing a column does not mutate the rows the grid is still showing', () => {
  const rows = [{ tag: 'A' }];
  runTemplate(templateById('computed-column').code, rows);
  assert.deepEqual(rows, [{ tag: 'A' }]);
});

test('templateById is honest about an unknown id', () => {
  assert.equal(templateById('nope'), null);
});

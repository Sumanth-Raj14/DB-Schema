// Navigable search results: per-column grouping, the path tree, and the filter
// constructor.
//
// The failure these guard: the filter is rebuilt on every keystroke, so a
// half-typed regex ("(" on the way to "(a|b)") reaches buildFilter as a real
// value. If that threw, the whole result view would unmount mid-typing. It must
// degrade to "matches nothing, here is why" instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByObject, groupByPath, buildFilter, matches } from '../src/utils/searchResults.js';

// Shape the server actually returns from POST /api/search.
const RESULTS = [
  {
    schema: 'public',
    table: 'orders',
    columns: ['code', 'note'],
    rowCount: 3,
    rows: [
      { id: 1, code: 'ACME-1', note: 'acme rush order' },
      { id: 2, code: 'ZZ-9', note: 'contains acme somewhere' },
      { id: 3, code: 'ACME-2', note: null },
    ],
  },
  {
    schema: 'sales',
    table: 'leads',
    columns: ['company'],
    rowCount: 1,
    rows: [{ id: 7, company: 'Acme Holdings', memo: 'acme' }],
  },
];

test('invalid regex does not throw and matches nothing', () => {
  for (const bad of ['(', '[a-', 'a{2,1}', '*', '(?<broken']) {
    const f = buildFilter({ text: bad, regex: true });
    assert.ok(f.error, `expected an error for ${bad}`);
    assert.equal(f.re, null);
    assert.equal(matches('anything', f), false);
    assert.match(f.sentence, /Invalid regular expression/);
    // The grouping must survive it too — that is what renders.
    assert.deepEqual(groupByObject(RESULTS, f), []);
    assert.deepEqual(groupByPath(RESULTS, f), { hits: 0, schemas: [] });
  }
});

test('every keystroke of a regex being typed is survivable', () => {
  const target = '^(ACME|ZZ)-[0-9]+$';
  let errors = 0;
  for (let i = 1; i <= target.length; i += 1) {
    const f = buildFilter({ text: target.slice(0, i), regex: true });
    if (f.error) errors += 1;
    groupByObject(RESULTS, f); // must never throw
  }
  assert.ok(errors > 0, 'some prefixes should be unparseable');
  const done = buildFilter({ text: target, regex: true });
  assert.equal(done.error, null);
  assert.equal(matches('ACME-1', done), true);
  assert.equal(matches('ACME-1x', done), false);
});

test('matches honours caseSensitive, wholeWord and regex', () => {
  assert.equal(matches('Acme Holdings', buildFilter({ text: 'acme' })), true);
  assert.equal(matches('Acme Holdings', buildFilter({ text: 'acme', caseSensitive: true })), false);
  assert.equal(matches('Acme Holdings', buildFilter({ text: 'Acme', caseSensitive: true })), true);

  const word = buildFilter({ text: 'acme', wholeWord: true });
  assert.equal(matches('acme rush order', word), true);
  assert.equal(matches('acmetastic', word), false);
  assert.equal(matches('ACME-1', word), true, 'a hyphen is a word delimiter');

  // \b would fail here; the lookarounds do not.
  const punct = buildFilter({ text: '%done', wholeWord: true });
  assert.equal(matches('status %done ok', punct), true);

  const re = buildFilter({ text: '^A.*1$', regex: true });
  assert.equal(matches('ACME-1', re), true);
  assert.equal(matches('ZZ-1', re), false);
});

test('null never matches, and an empty term is no constraint', () => {
  const f = buildFilter({ text: 'acme' });
  assert.equal(matches(null, f), false);
  assert.equal(matches(undefined, f), false);
  const none = buildFilter({});
  assert.equal(matches(null, none), false, 'empty term still must not report NULL as a hit');
  assert.equal(matches(0, none), true);
  assert.equal(matches('', none), true);
});

test('groupByObject reports only the columns that really hold a hit', () => {
  const g = groupByObject(RESULTS, buildFilter({ text: 'acme' }));
  assert.deepEqual(
    g.map((x) => [x.schema, x.table, x.column, x.hits]),
    [
      ['public', 'orders', 'code', 2],
      ['public', 'orders', 'note', 2],
      ['sales', 'leads', 'company', 1],
    ],
  );
  // The rows carried back are the matching ones, so a hit can be opened.
  assert.deepEqual(g[0].rows.map((r) => r.id), [1, 3]);
});

test('groupByObject only scans the columns the server searched', () => {
  // `memo` holds "acme" but was never in the server's WHERE clause; reporting it
  // would claim coverage the search did not have.
  const g = groupByObject(RESULTS, buildFilter({ text: 'acme' }));
  assert.equal(g.some((x) => x.column === 'memo'), false);
});

test('schema, table and column scopes narrow the grouping', () => {
  assert.deepEqual(
    groupByObject(RESULTS, buildFilter({ text: 'acme', schema: 'sales' })).map((x) => x.table),
    ['leads'],
  );
  assert.deepEqual(
    groupByObject(RESULTS, buildFilter({ text: 'acme', column: 'code' })).map((x) => x.column),
    ['code'],
  );
  assert.deepEqual(groupByObject(RESULTS, buildFilter({ text: 'acme', table: 'nope' })), []);
});

test('groupByPath nests schema > table > column with totals at every level', () => {
  const tree = groupByPath(RESULTS, buildFilter({ text: 'acme' }));
  assert.equal(tree.hits, 5);
  assert.deepEqual(tree.schemas.map((s) => [s.name, s.hits]), [['public', 4], ['sales', 1]]);
  const orders = tree.schemas[0].tables[0];
  assert.equal(orders.path, 'public.orders');
  assert.equal(orders.hits, 4);
  assert.deepEqual(orders.columns.map((c) => c.path), ['public.orders.code', 'public.orders.note']);
  assert.equal('_byT' in tree.schemas[0], false, 'internal bookkeeping must not leak');
});

test('groupers tolerate a ragged envelope', () => {
  assert.deepEqual(groupByObject(undefined), []);
  assert.deepEqual(groupByObject([null, {}, { table: 't' }], buildFilter({ text: 'x' })), []);
  assert.equal(groupByPath([{ table: 't', rows: null }], buildFilter({ text: 'x' })).hits, 0);
  // No `columns` from the server → fall back to the row's own keys.
  const g = groupByObject([{ table: 't', rows: [{ a: 'acme' }] }], buildFilter({ text: 'acme' }));
  assert.deepEqual(g.map((x) => [x.schema, x.column, x.hits]), [['', 'a', 1]]);
});

test('the sentence spells out what the filter will do', () => {
  assert.equal(
    buildFilter({ text: 'acme' }).sentence,
    'Matches values containing "acme", ignoring case, in any schema, any table, any column.',
  );
  assert.match(
    buildFilter({ text: 'acme', caseSensitive: true, wholeWord: true, schema: 'pub' }).sentence,
    /whole word "acme", case-sensitively, in schemas named like "pub"/,
  );
  assert.match(buildFilter({ regex: true }).sentence, /Matches every non-empty value/);
});

test('a literal term with regex metacharacters is not treated as a pattern', () => {
  const f = buildFilter({ text: 'a.c' });
  assert.equal(f.error, null);
  assert.equal(matches('a.c', f), true);
  assert.equal(matches('abc', f), false, 'the dot must stay literal when regex is off');
});

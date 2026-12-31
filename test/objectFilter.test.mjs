// Filtering and bookmarking objects in a large tree.
//
// Two things a search box can get wrong in ways that feel like bugs: ORing the
// words so typing more widens the results, and ranking a mid-word match above
// an exact one. Both are tested here, along with the half-typed regex that must
// not throw up through render.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFilter, matcher, matches, filterObjects, rankMatches,
  bookmarkId, loadBookmarks, toggleBookmark, bookmarksFor, pruneBookmarks,
} from '../src/utils/objectFilter.js';

const OBJECTS = [
  { name: 'orders', schema: 'public', type: 'table' },
  { name: 'order_items', schema: 'public', type: 'table' },
  { name: 'backordered_items', schema: 'public', type: 'table' },
  { name: 'reorders', schema: 'public', type: 'table' },
  { name: 'v_orders', schema: 'public', type: 'view' },
  { name: 'tmp_123', schema: 'staging', type: 'table' },
  { name: 'customer_audit', schema: 'audit', type: 'table' },
];

/* ── parsing ───────────────────────────────────────────────────────────── */

test('a bare word is one term', () => {
  assert.deepEqual(parseFilter('orders'), [{ kind: 'name', value: 'orders', negate: false }]);
});

test('several words are several terms', () => {
  assert.equal(parseFilter('a b c').length, 3);
});

test('a quoted phrase stays one term', () => {
  // Otherwise "order items" could never be searched for as a phrase.
  assert.deepEqual(parseFilter('"order items"'), [{ kind: 'name', value: 'order items', negate: false }]);
});

test('a leading ! negates', () => {
  assert.deepEqual(parseFilter('!tmp'), [{ kind: 'name', value: 'tmp', negate: true }]);
  // A bare "!" is not a negation of nothing; it is a search for "!".
  assert.deepEqual(parseFilter('!'), [{ kind: 'name', value: '!', negate: false }]);
});

test('facets are recognised, and kind: is an alias for type:', () => {
  assert.deepEqual(parseFilter('type:view'), [{ kind: 'type', value: 'view', negate: false }]);
  assert.deepEqual(parseFilter('kind:view'), [{ kind: 'type', value: 'view', negate: false }]);
  assert.deepEqual(parseFilter('schema:public'), [{ kind: 'schema', value: 'public', negate: false }]);
  assert.deepEqual(parseFilter('!type:view'), [{ kind: 'type', value: 'view', negate: true }]);
});

test('an empty filter parses to nothing', () => {
  assert.deepEqual(parseFilter(''), []);
  assert.deepEqual(parseFilter('   '), []);
  assert.deepEqual(parseFilter(null), []);
});

/* ── matching ──────────────────────────────────────────────────────────── */

test('a plain word is a substring match, case-insensitively', () => {
  const m = matcher('ORD');
  assert.equal(m('orders'), true);
  assert.equal(m('backordered'), true);
  assert.equal(m('customers'), false);
});

test('a glob anchors at both ends', () => {
  // The point of `inv*` is that it does NOT match "reinvoice".
  assert.equal(matcher('ord*')('orders'), true);
  assert.equal(matcher('ord*')('backordered'), false);
  assert.equal(matcher('*_items')('order_items'), true);
  assert.equal(matcher('*_items')('items_extra'), false);
  assert.equal(matcher('t?p')('tmp'), true);
  assert.equal(matcher('t?p')('temp'), false);
});

test('a dot in a name is a dot, not a wildcard', () => {
  // Escaping has to happen BEFORE the glob characters are put back, or every
  // regex metacharacter in a table name becomes a wildcard.
  assert.equal(matcher('a.b*')('a.bc'), true);
  assert.equal(matcher('a.b*')('axbc'), false);
});

test('a /regex/ is honoured', () => {
  assert.equal(matcher('/^tmp_\\d+$/')('tmp_123'), true);
  assert.equal(matcher('/^tmp_\\d+$/')('tmp_abc'), false);
  // Case-insensitive by default, because nothing else in this box is not.
  assert.equal(matcher('/^ORD/')('orders'), true);
});

test('a half-typed regex falls back instead of throwing', () => {
  // Someone typing "/[unclosed" mid-thought must not take the tree down.
  assert.doesNotThrow(() => matcher('/[unclosed'));
  assert.equal(matcher('/[unclosed')('a /[unclosed b'), true, 'it behaves as a plain search');
});

test('terms are ANDed, so typing more narrows', () => {
  // An OR would get wider as you type, which is the opposite of the point.
  assert.equal(matches({ name: 'order_items' }, parseFilter('order items')), true);
  assert.equal(matches({ name: 'orders' }, parseFilter('order items')), false);
});

test('facets match against the right field', () => {
  const o = { name: 'v_orders', schema: 'public', type: 'view' };
  assert.equal(matches(o, parseFilter('type:view')), true);
  assert.equal(matches(o, parseFilter('type:table')), false);
  assert.equal(matches(o, parseFilter('schema:public')), true);
  // A facet and a name term together.
  assert.equal(matches(o, parseFilter('type:view orders')), true);
});

test('an object using `kind` rather than `type` still matches', () => {
  assert.equal(matches({ name: 'v', kind: 'view' }, parseFilter('type:view')), true);
});

/* ── filtering a list ──────────────────────────────────────────────────── */

test('the list narrows', () => {
  assert.deepEqual(filterObjects(OBJECTS, 'order').map((o) => o.name).sort(),
    ['backordered_items', 'order_items', 'orders', 'reorders', 'v_orders']);
  assert.deepEqual(filterObjects(OBJECTS, 'type:view').map((o) => o.name), ['v_orders']);
  assert.deepEqual(filterObjects(OBJECTS, '/^tmp_/').map((o) => o.name), ['tmp_123']);
});

test('negation excludes', () => {
  const names = filterObjects(OBJECTS, 'order !type:view').map((o) => o.name);
  assert.ok(!names.includes('v_orders'));
  assert.ok(names.includes('orders'));
});

test('an empty filter returns everything, untouched', () => {
  assert.equal(filterObjects(OBJECTS, '').length, OBJECTS.length);
  assert.deepEqual(filterObjects(null, 'x'), []);
});

/* ── ranking ───────────────────────────────────────────────────────────── */

test('an exact match comes first, then a word boundary, then mid-word', () => {
  // Typing "orders" and getting reorders above orders is the thing that makes
  // a correct filter feel broken.
  const ranked = rankMatches(OBJECTS, 'orders').map((o) => o.name);
  assert.deepEqual(ranked, ['orders', 'v_orders', 'reorders'],
    'exact, then the _-boundary match, then the one buried mid-word');
});

test('a prefix beats a mid-word match', () => {
  const ranked = rankMatches(OBJECTS, 'order').map((o) => o.name);
  assert.ok(ranked.indexOf('order_items') < ranked.indexOf('backordered_items'));
  assert.ok(ranked.indexOf('orders') < ranked.indexOf('reorders'));
});

test('a pattern is not reordered, because there is no obvious ranking', () => {
  const patterned = rankMatches(OBJECTS, '*orders');
  assert.deepEqual(patterned.map((o) => o.name), filterObjects(OBJECTS, '*orders').map((o) => o.name));
});

/* ── bookmarks ─────────────────────────────────────────────────────────── */

/** A localStorage that works, for the tests that need one. */
function withStorage(fn) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try { return fn(store); } finally { delete globalThis.localStorage; }
}

test('a bookmark is identified by connection, schema and name together', () => {
  // The same table name in two schemas, or two connections, are different
  // bookmarks; collapsing them would make one of them unreachable.
  assert.notEqual(bookmarkId(1, 'a', 't'), bookmarkId(1, 'b', 't'));
  assert.notEqual(bookmarkId(1, 'a', 't'), bookmarkId(2, 'a', 't'));
  assert.equal(bookmarkId(1, 'A', 'T'), bookmarkId(1, 'a', 't'), 'but case does not distinguish them');
});

test('toggling adds and then removes', () => {
  withStorage(() => {
    const obj = { name: 'orders', schema: 'public', type: 'table' };
    toggleBookmark(7, obj);
    const ids = () => loadBookmarks().map((b) => b.id);
    assert.deepEqual(ids(), [bookmarkId(7, 'public', 'orders')]);
    assert.ok(!ids().includes(bookmarkId(8, 'public', 'orders')), 'not on another connection');
    toggleBookmark(7, obj);
    assert.deepEqual(ids(), []);
  });
});

test('bookmarks are listed per connection, alphabetically', () => {
  withStorage(() => {
    toggleBookmark(1, { name: 'zebra', schema: 'public' });
    toggleBookmark(1, { name: 'apple', schema: 'public' });
    toggleBookmark(2, { name: 'other', schema: 'public' });
    assert.deepEqual(bookmarksFor(1).map((b) => b.name), ['apple', 'zebra']);
    assert.deepEqual(bookmarksFor(2).map((b) => b.name), ['other']);
  });
});

test('bookmarks for objects that no longer exist are pruned', () => {
  // A dropped or renamed table would otherwise sit in the list forever and
  // fail every time it is clicked.
  withStorage(() => {
    toggleBookmark(1, { name: 'kept', schema: 'public' });
    toggleBookmark(1, { name: 'gone', schema: 'public' });
    toggleBookmark(2, { name: 'other_connection', schema: 'public' });
    const after = pruneBookmarks(1, [{ name: 'kept', schema: 'public' }]);
    assert.deepEqual(bookmarksFor(1, after).map((b) => b.name), ['kept']);
    assert.equal(bookmarksFor(2, after).length, 1, 'another connection is left alone');
  });
});

test('storage being unavailable is not an error', () => {
  // A private window or blocked site data must not take the tree down.
  const original = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  try {
    assert.deepEqual(loadBookmarks(), []);
    assert.doesNotThrow(() => toggleBookmark(1, { name: 'x' }));
  } finally {
    if (original === undefined) delete globalThis.localStorage; else globalThis.localStorage = original;
  }
});

test('a corrupt stored value reads as empty rather than throwing', () => {
  withStorage((store) => {
    store.set('bbf_object_bookmarks', 'not json');
    assert.deepEqual(loadBookmarks(), []);
    store.set('bbf_object_bookmarks', '{"not":"an array"}');
    assert.deepEqual(loadBookmarks(), []);
  });
});

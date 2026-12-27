// Object dependencies.
//
// The question is "what breaks if I drop this", and the answer is transitive:
// a view on a view on a table. The tests here are about the traversal — cycles,
// depth, and producing an order that actually works — not about the catalogue
// SQL, which the live script covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dependencySql, foreignKeyEdges, keyOf, buildGraph,
  impactOf, requiresOf, dropOrder, createOrder, describeImpact,
} from '../server/dependencies.js';

/** An edge: `dep` is built on `ref`. */
const e = (dep, ref, depType = 'view', refType = 'table') => ({
  dep_schema: 'public', dep_name: dep, dep_type: depType,
  ref_schema: 'public', ref_name: ref, ref_type: refType,
});

// t ← v1 ← v2 ← v3, plus v1 ← other
const CHAIN = buildGraph([e('v1', 't'), e('v2', 'v1'), e('v3', 'v2'), e('other', 'v1')]);

/* ── the graph ─────────────────────────────────────────────────────────── */

test('both directions are recorded from one edge list', () => {
  const g = buildGraph([e('v1', 't')]);
  assert.deepEqual([...g.dependents.get(keyOf('public', 't'))], [keyOf('public', 'v1')]);
  assert.deepEqual([...g.dependencies.get(keyOf('public', 'v1'))], [keyOf('public', 't')]);
});

test('object types survive onto the nodes', () => {
  const g = buildGraph([e('v1', 't', 'view', 'table')]);
  assert.equal(g.nodes.get(keyOf('public', 'v1')).type, 'view');
  assert.equal(g.nodes.get(keyOf('public', 't')).type, 'table');
});

test('a type learned from a later row fills in one that was missing', () => {
  // An object appears first as a bare reference and later as a row of its own.
  const g = buildGraph([e('a', 'b', 'view', null), e('b', 'c', 'view', 'table')]);
  assert.equal(g.nodes.get(keyOf('public', 'b')).type, 'view');
});

test('names are matched case-insensitively, like SQL', () => {
  const g = buildGraph([e('V1', 'T')]);
  assert.equal(g.dependents.has(keyOf('public', 't')), true);
  assert.equal(keyOf('Public', 'T'), keyOf('public', 't'));
});

test('the same schema.name in different schemas are different objects', () => {
  const g = buildGraph([
    { dep_schema: 'a', dep_name: 'v', ref_schema: 'a', ref_name: 't' },
    { dep_schema: 'b', dep_name: 'v', ref_schema: 'b', ref_name: 't' },
  ]);
  assert.equal(g.nodes.size, 4);
  assert.deepEqual([...g.dependents.get(keyOf('a', 't'))], [keyOf('a', 'v')]);
});

test('a self-edge is dropped as noise', () => {
  // A recursive view records itself in some catalogues; an object cannot break
  // itself by existing, and the edge would make every traversal look cyclic.
  const g = buildGraph([e('v', 'v')]);
  assert.equal(g.dependents.size, 0);
});

test('a malformed row is skipped rather than creating a nameless node', () => {
  const g = buildGraph([{ dep_name: 'x' }, { ref_name: 'y' }, null, e('v1', 't')]);
  assert.equal(g.nodes.size, 2);
});

/* ── what breaks if I drop this ────────────────────────────────────────── */

test('impact is transitive, and carries how far away each thing is', () => {
  // Dropping t breaks v1 directly, and v2/v3/other through it.
  const impact = impactOf(CHAIN, 'public', 't');
  assert.deepEqual(impact.map((i) => i.name).sort(), ['other', 'v1', 'v2', 'v3']);
  assert.equal(impact.find((i) => i.name === 'v1').depth, 1);
  assert.equal(impact.find((i) => i.name === 'v2').depth, 2);
  assert.equal(impact.find((i) => i.name === 'v3').depth, 3);
  assert.equal(impact.find((i) => i.name === 'other').depth, 2);
});

test('a leaf breaks nothing', () => {
  assert.deepEqual(impactOf(CHAIN, 'public', 'v3'), []);
  assert.deepEqual(impactOf(CHAIN, 'public', 'nonexistent'), []);
});

test('the reverse direction lists what an object is built on', () => {
  const needs = requiresOf(CHAIN, 'public', 'v3');
  assert.deepEqual(needs.map((n) => n.name), ['v2', 'v1', 't']);
  assert.deepEqual(needs.map((n) => n.depth), [1, 2, 3]);
});

test('an object reachable by two paths is counted once, at its shortest depth', () => {
  // d depends on b and c; both depend on a. Without a seen-set d appears twice.
  const g = buildGraph([e('b', 'a'), e('c', 'a'), e('d', 'b'), e('d', 'c')]);
  const impact = impactOf(g, 'public', 'a');
  assert.equal(impact.filter((i) => i.name === 'd').length, 1);
  assert.equal(impact.find((i) => i.name === 'd').depth, 2);
});

test('a cycle does not hang the traversal', () => {
  // Two functions calling each other. Without the seen-set this never returns.
  const g = buildGraph([e('f', 'g', 'function', 'function'), e('g', 'f', 'function', 'function')]);
  const impact = impactOf(g, 'public', 'f');
  assert.deepEqual(impact.map((i) => i.name), ['g']);
  assert.deepEqual(requiresOf(g, 'public', 'f').map((i) => i.name), ['g']);
});

/* ── ordering ──────────────────────────────────────────────────────────── */

test('drop order puts dependents before what they depend on', () => {
  const keys = ['t', 'v1', 'v2', 'v3'].map((n) => keyOf('public', n));
  const r = dropOrder(CHAIN, keys);
  assert.equal(r.complete, true);
  const at = (n) => r.order.indexOf(keyOf('public', n));
  assert.ok(at('v3') < at('v2'), 'v3 must go before v2');
  assert.ok(at('v2') < at('v1'), 'v2 must go before v1');
  assert.ok(at('v1') < at('t'), 'v1 must go before t');
});

test('create order is the exact reverse', () => {
  const keys = ['t', 'v1', 'v2'].map((n) => keyOf('public', n));
  assert.deepEqual(createOrder(CHAIN, keys).order, [...dropOrder(CHAIN, keys).order].reverse());
});

test('an object outside the set does not hold up the ordering', () => {
  // v2 depends on v1 but is NOT being dropped, so it must not block v1.
  const r = dropOrder(CHAIN, [keyOf('public', 'v1')]);
  assert.equal(r.complete, true);
  assert.deepEqual(r.order, [keyOf('public', 'v1')]);
});

test('a cycle is reported as unorderable rather than emitted in a failing order', () => {
  // There is no order that works, and pretending otherwise produces a script
  // that fails halfway through.
  const g = buildGraph([e('a', 'b'), e('b', 'a')]);
  const r = dropOrder(g, [keyOf('public', 'a'), keyOf('public', 'b')]);
  assert.equal(r.complete, false);
  assert.equal(r.order.length, 0);
  assert.deepEqual(r.cyclic.sort(), [keyOf('public', 'a'), keyOf('public', 'b')]);
});

test('the orderable part is still ordered when only some of it is cyclic', () => {
  const g = buildGraph([e('a', 'b'), e('b', 'a'), e('leaf', 'x')]);
  const r = dropOrder(g, [keyOf('public', 'a'), keyOf('public', 'b'), keyOf('public', 'leaf'), keyOf('public', 'x')]);
  assert.equal(r.complete, false);
  assert.ok(r.order.includes(keyOf('public', 'leaf')));
  assert.equal(r.cyclic.length, 2);
});

test('an empty set orders trivially', () => {
  assert.deepEqual(dropOrder(CHAIN, []), { order: [], cyclic: [], complete: true, requested: 0 });
});

/* ── foreign keys, and the sentence for the dialog ─────────────────────── */

test('foreign keys become dependency edges', () => {
  const edges = foreignKeyEdges({
    tables: [
      { name: 'orders', schema: 'public', foreignKeys: [{ columns: ['c'], refTable: 'customers' }] },
      { name: 'customers', schema: 'public', foreignKeys: [] },
    ],
  });
  assert.equal(edges.length, 1);
  assert.equal(edges[0].dep_name, 'orders');
  assert.equal(edges[0].ref_name, 'customers');
  assert.equal(edges[0].via, 'foreign key');
});

test('foreign-key extraction copes with a schemas-shaped model and with nothing', () => {
  assert.equal(foreignKeyEdges({ schemas: [{ tables: [{ name: 'a', foreignKeys: [{ refTable: 'b' }] }] }] }).length, 1);
  assert.deepEqual(foreignKeyEdges({}), []);
  assert.deepEqual(foreignKeyEdges(null), []);
});

test('the impact sentence names the objects rather than only counting them', () => {
  // "3 objects depend on this" does not tell you whether it matters.
  const s = describeImpact(impactOf(CHAIN, 'public', 't'));
  assert.match(s, /1 object depends on this directly \(v1\)/);
  assert.match(s, /3 further objects beyond those/);
  assert.equal(describeImpact([]), '', 'silence when nothing depends on it');
});

test('the sentence stays readable when many things depend on the object', () => {
  const many = buildGraph(Array.from({ length: 9 }, (_, i) => e(`v${i}`, 't')));
  const s = describeImpact(impactOf(many, 'public', 't'));
  assert.match(s, /9 objects depend on this directly/);
  assert.match(s, /and 6 more/, 'only the first three are named');
});

/* ── the per-engine SQL ────────────────────────────────────────────────── */

test('the engines with a dependency catalogue are known', () => {
  for (const k of ['postgres', 'mssql', 'oracle', 'mysql']) {
    assert.ok(dependencySql(k)?.sql, k);
  }
  assert.equal(dependencySql('sqlite'), null);
  assert.equal(dependencySql('mongodb'), null);
});

test('Postgres joins through pg_rewrite, because pg_depend alone hides views', () => {
  // A view's dependency on its table is recorded against the view's REWRITE
  // RULE, not the view — querying pg_depend directly returns nothing useful.
  const { sql } = dependencySql('postgres');
  assert.match(sql, /pg_rewrite/);
  assert.match(sql, /DISTINCT/, 'one row per column would otherwise be duplicated');
});

test('every engine query yields the same six column names', () => {
  // One graph builder consumes all of them.
  for (const k of ['postgres', 'mssql', 'oracle', 'mysql']) {
    const { sql } = dependencySql(k);
    for (const col of ['dep_schema', 'dep_name', 'dep_type', 'ref_schema', 'ref_name', 'ref_type']) {
      assert.ok(sql.includes(col), `${k} is missing ${col}`);
    }
  }
});

test('MySQL is flagged optional, because its view is 8.0.13+', () => {
  // Older servers lack VIEW_TABLE_USAGE; the caller falls back to foreign keys
  // and says the answer is partial rather than returning an empty graph.
  assert.equal(dependencySql('mysql').optional, true);
  assert.ok(!dependencySql('postgres').optional);
});

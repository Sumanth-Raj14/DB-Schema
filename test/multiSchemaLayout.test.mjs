// One ERD across several schemas.
//
// The properties worth pinning: every table is placed exactly once, tables from
// different schemas do NOT overlap (that is the whole reason for clustering),
// and edges that cross a schema boundary are separated from the ones that do
// not. A stub layout is injected so these test the clustering, not the physics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyEdges, layoutMultiSchema, crossingCount, schemaCouplings,
} from '../src/utils/multiSchemaLayout.js';
import { nodeId } from '../src/utils/erdLayout.js';

const t = (schema, name) => ({ schema, name, columns: [{ name: 'id', type: 'int' }] });
const edge = (fs, ft, ts, tt) => ({ fromSchema: fs, fromTable: ft, toSchema: ts, toTable: tt });

/**
 * A deterministic stand-in for the force layout: lays a schema's tables in a
 * column, 100 apart, in a box of known size. Lets the cluster maths be tested
 * exactly rather than against a simulation.
 */
function stubLayout(tables) {
  const positions = {};
  tables.forEach((tb, i) => { positions[nodeId(tb.schema, tb.name)] = { x: 0, y: i * 100, w: 180, h: 60 }; });
  const h = tables.length ? (tables.length - 1) * 100 + 60 : 0;
  return { positions, bounds: { w: 180, h } };
}

const TABLES = [
  t('public', 'customers'), t('public', 'orders'),
  t('audit', 'log'),
  t('staging', 'import_a'), t('staging', 'import_b'),
];
const EDGES = [
  edge('public', 'orders', 'public', 'customers'),   // within public
  edge('audit', 'log', 'public', 'customers'),        // crosses: audit → public
  edge('staging', 'import_b', 'staging', 'import_a'), // within staging
];

/* ── classifying edges ─────────────────────────────────────────────────── */

test('edges are split into within-schema and crossing', () => {
  const { within, crossing } = classifyEdges(EDGES);
  assert.equal(within.get('public').length, 1);
  assert.equal(within.get('staging').length, 1);
  assert.equal(crossing.length, 1);
  assert.equal(crossing[0].fromSchema, 'audit');
});

test('an edge to an unspecified schema counts as crossing, not within', () => {
  const { crossing } = classifyEdges([edge('public', 'a', null, 'b')]);
  assert.equal(crossing.length, 1);
});

/* ── placement ─────────────────────────────────────────────────────────── */

test('every table is placed exactly once', () => {
  const { positions } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  assert.equal(Object.keys(positions).length, TABLES.length);
  for (const tb of TABLES) assert.ok(positions[nodeId(tb.schema, tb.name)], `${tb.schema}.${tb.name} missing`);
});

test('there is one cluster box per schema', () => {
  const { clusters } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  assert.deepEqual(clusters.map((c) => c.schema).sort(), ['audit', 'public', 'staging']);
});

test('tables from different schemas do NOT overlap', () => {
  // The whole point of clustering. Check that every pair of nodes from
  // different schemas has disjoint bounding boxes.
  const { positions } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  const owner = (id) => id.split(String.fromCharCode(31))[0];
  const ids = Object.keys(positions);
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      if (owner(ids[i]) === owner(ids[j])) continue;
      const a = positions[ids[i]];
      const b = positions[ids[j]];
      const disjoint = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.ok(disjoint, `${ids[i]} and ${ids[j]} from different schemas overlap`);
    }
  }
});

test('every node sits inside its own cluster box', () => {
  const { positions, clusters } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  const box = Object.fromEntries(clusters.map((c) => [c.schema, c]));
  const owner = (id) => id.split(String.fromCharCode(31))[0];
  for (const [id, p] of Object.entries(positions)) {
    const c = box[owner(id)];
    assert.ok(p.x >= c.x && p.x + p.w <= c.x + c.w, `${id} escapes its cluster horizontally`);
    assert.ok(p.y >= c.y && p.y + p.h <= c.y + c.h, `${id} escapes its cluster vertically`);
  }
});

test('a schema is laid out using only its OWN edges', () => {
  // If the crossing edge leaked into public's layout, the stub would still
  // place things the same way (it ignores edges), so assert via the classifier
  // that public received exactly its one internal edge.
  let seenEdges = null;
  const spy = (tables, edges) => {
    if (tables[0]?.schema === 'public') seenEdges = edges;
    return stubLayout(tables);
  };
  layoutMultiSchema(TABLES, EDGES, { layout: spy });
  assert.equal(seenEdges.length, 1, 'public got its 1 internal edge, not the crossing one');
  assert.equal(seenEdges[0].fromTable, 'orders');
});

/* ── crossing edges ────────────────────────────────────────────────────── */

test('crossing edges come back keyed to node ids that exist', () => {
  const { crossingEdges, positions } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  assert.equal(crossingEdges.length, 1);
  assert.ok(positions[crossingEdges[0].fromId], 'the from node exists');
  assert.ok(positions[crossingEdges[0].toId], 'the to node exists');
});

test('a crossing edge to a table not in the diagram is dropped', () => {
  // A reference into an unloaded schema has no node to attach to; drawing it
  // would be a line to nowhere.
  const withDangling = [...EDGES, edge('public', 'orders', 'archive', 'old')];
  const { crossingEdges } = layoutMultiSchema(TABLES, withDangling, { layout: stubLayout });
  assert.equal(crossingEdges.length, 1, 'the archive edge is dropped, the audit one kept');
});

/* ── stability and edges cases ─────────────────────────────────────────── */

test('cluster order follows first-seen schema order, not Map insertion chance', () => {
  const reordered = [t('zzz', 'a'), t('aaa', 'b'), t('zzz', 'c')];
  const { clusters } = layoutMultiSchema(reordered, [], { layout: stubLayout });
  assert.deepEqual(clusters.map((c) => c.schema), ['zzz', 'aaa']);
});

test('one schema still lays out (degenerates to a single cluster)', () => {
  const { clusters, positions } = layoutMultiSchema([t('public', 'a'), t('public', 'b')], [], { layout: stubLayout });
  assert.equal(clusters.length, 1);
  assert.equal(Object.keys(positions).length, 2);
});

test('no tables produces an empty, non-throwing result', () => {
  const r = layoutMultiSchema([], [], { layout: stubLayout });
  assert.deepEqual(r.clusters, []);
  assert.deepEqual(r.crossingEdges, []);
  assert.deepEqual(r.bounds, { w: 0, h: 0 });
});

test('the overall bounds enclose every cluster', () => {
  const { clusters, bounds } = layoutMultiSchema(TABLES, EDGES, { layout: stubLayout });
  for (const c of clusters) {
    assert.ok(c.x + c.w <= bounds.w + 0.01, 'a cluster exceeds the width');
    assert.ok(c.y + c.h <= bounds.h + 0.01, 'a cluster exceeds the height');
  }
});

/* ── the summary helpers ───────────────────────────────────────────────── */

test('crossingCount is the number of boundary-crossing references', () => {
  assert.equal(crossingCount(EDGES), 1);
  assert.equal(crossingCount([]), 0);
});

test('schemaCouplings lists directed pairs, most-coupled first', () => {
  const edges = [
    edge('audit', 'log', 'public', 'customers'),
    edge('audit', 'evt', 'public', 'orders'),
    edge('staging', 'x', 'public', 'customers'),
  ];
  const couplings = schemaCouplings(edges);
  assert.deepEqual(couplings[0], { from: 'audit', to: 'public', count: 2 });
  assert.equal(couplings.length, 2);
  // Direction matters: audit→public is not public→audit.
  assert.ok(couplings.every((c) => !(c.from === 'public' && c.to === 'audit')));
});

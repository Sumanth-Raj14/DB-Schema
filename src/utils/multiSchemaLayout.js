/**
 * multiSchemaLayout.js — one ERD spanning several schemas.
 *
 * The layout engine already keys nodes by schema+name, so it CAN place tables
 * from two schemas. What it does not do is keep them apart: a single force pass
 * over `public` and `audit` and `staging` interleaves their tables into one
 * hairball, and the one thing a person wants from a cross-schema diagram — to
 * see which schema a table lives in, and which references cross a boundary — is
 * exactly what gets lost.
 *
 * So this lays out each schema on its OWN, then packs the resulting clusters
 * into a grid and shifts each cluster's coordinates into place. Within a
 * cluster the existing single-schema layout runs unchanged; between clusters
 * the only edges are the cross-schema ones, drawn as the boundary-crossing
 * relationships they are.
 *
 * Pure: tables + edges in, positions + cluster boxes + classified edges out.
 * The single-schema `layoutSchema` is injected so this module stays testable
 * without pulling the force-simulation maths in.
 */
import { layoutSchema, nodeId } from './erdLayout.js';

/** Gap between schema clusters — wide, so the boundary reads as a boundary. */
const CLUSTER_GAP = 160;
/** A heading strip above each cluster for the schema name. */
const HEADER = 44;

/**
 * Split edges into within-schema and crossing-schema.
 *
 * The crossing ones are what the whole feature is about, so they are separated
 * rather than mixed in: they route between clusters and are styled differently.
 */
export function classifyEdges(edges) {
  const within = new Map();      // schema -> edges whose both ends are in it
  const crossing = [];
  for (const e of edges || []) {
    const from = e.fromSchema ?? null;
    const to = e.toSchema ?? null;
    if (from === to && from !== null) {
      if (!within.has(from)) within.set(from, []);
      within.get(from).push(e);
    } else {
      crossing.push(e);
    }
  }
  return { within, crossing };
}

/** Pack cluster boxes into a roughly-square grid; return each one's offset. */
function packClusters(sizes, gap) {
  // Rough square: ceil(sqrt(n)) columns. Good enough — clusters are few (a
  // schema count in the tens at most), and a person reads them left to right.
  const cols = Math.max(1, Math.ceil(Math.sqrt(sizes.length)));
  const colWidth = [];
  const placements = [];
  let row = 0;
  let col = 0;
  let rowHeight = 0;
  let y = 0;
  const rowYs = [0];

  for (let i = 0; i < sizes.length; i += 1) {
    if (col === cols) {
      // New row: advance y past the tallest box in the row just finished.
      y += rowHeight + gap;
      rowYs.push(y);
      row += 1; col = 0; rowHeight = 0;
    }
    placements.push({ row, col });
    rowHeight = Math.max(rowHeight, sizes[i].h);
    colWidth[col] = Math.max(colWidth[col] || 0, sizes[i].w);
    col += 1;
  }

  // Column x offsets from the accumulated widths.
  const colX = [0];
  for (let c = 1; c < cols; c += 1) colX[c] = colX[c - 1] + (colWidth[c - 1] || 0) + gap;

  return placements.map((p, i) => ({ x: colX[p.col], y: rowYs[p.row], ...sizes[i] }));
}

/**
 * Lay out several schemas as clusters in one diagram.
 *
 * @param {Array} tables    each { schema, name, columns, ... }
 * @param {Array} edges     each { fromSchema, fromTable, toSchema, toTable }
 * @param {object} opts     passed through to layoutSchema; plus `layout` (the
 *                          single-schema function, injectable for tests)
 * @returns {{positions, clusters, crossingEdges, bounds}}
 *   positions[nodeId] = {x, y, w, h} in GLOBAL coordinates
 *   clusters = [{ schema, x, y, w, h }]  the boxes to draw and label
 */
export function layoutMultiSchema(tables, edges, opts = {}) {
  const layout = opts.layout || layoutSchema;
  const gap = opts.clusterGap ?? CLUSTER_GAP;

  // Group tables by schema, preserving first-seen order so the diagram is
  // stable between renders rather than reshuffling with Map iteration.
  const bySchema = new Map();
  for (const t of tables || []) {
    const key = t.schema ?? '';
    if (!bySchema.has(key)) bySchema.set(key, []);
    bySchema.get(key).push(t);
  }
  const schemas = [...bySchema.keys()];
  if (!schemas.length) return { positions: {}, clusters: [], crossingEdges: [], bounds: { w: 0, h: 0 } };

  const { within, crossing } = classifyEdges(edges);

  // Lay each schema out on its own, using ONLY its internal edges.
  const laid = schemas.map((schema) => {
    const result = layout(bySchema.get(schema), within.get(schema) || [], opts);
    return { schema, ...result };
  });

  // Pack the cluster boxes. Each cluster reserves a header strip on top.
  const boxes = packClusters(
    laid.map((l) => ({ w: l.bounds.w || 1, h: (l.bounds.h || 1) + HEADER })),
    gap,
  );

  const positions = {};
  const clusters = [];
  let maxX = 0;
  let maxY = 0;

  laid.forEach((l, i) => {
    const box = boxes[i];
    clusters.push({ schema: l.schema, x: box.x, y: box.y, w: box.w, h: box.h });
    maxX = Math.max(maxX, box.x + box.w);
    maxY = Math.max(maxY, box.y + box.h);
    // Shift every node in this cluster into global coordinates, below the header.
    for (const [id, pos] of Object.entries(l.positions)) {
      positions[id] = { ...pos, x: pos.x + box.x, y: pos.y + box.y + HEADER };
    }
  });

  // Re-key the crossing edges to the node ids the renderer uses, dropping any
  // whose endpoints are not both present (a reference to an unloaded schema).
  const crossingEdges = crossing
    .map((e) => ({
      ...e,
      fromId: nodeId(e.fromSchema, e.fromTable),
      toId: nodeId(e.toSchema, e.toTable),
    }))
    .filter((e) => positions[e.fromId] && positions[e.toId]);

  return { positions, clusters, crossingEdges, bounds: { w: maxX, h: maxY } };
}

/**
 * How many references cross a schema boundary — the headline number for a
 * multi-schema view, and a hint about how coupled the schemas are.
 */
export function crossingCount(edges) {
  return classifyEdges(edges).crossing.length;
}

/** The distinct pairs of schemas that reference each other, for a legend. */
export function schemaCouplings(edges) {
  const pairs = new Map();
  for (const e of classifyEdges(edges).crossing) {
    const a = e.fromSchema ?? '';
    const b = e.toSchema ?? '';
    // Directed: `orders → customers` and `customers → orders` are different
    // couplings and a reader wants to see which way the reference goes.
    const key = `${a}→${b}`;
    pairs.set(key, (pairs.get(key) || 0) + 1);
  }
  return [...pairs.entries()].map(([k, count]) => {
    const [from, to] = k.split('→');
    return { from, to, count };
  }).sort((x, y) => y.count - x.count);
}

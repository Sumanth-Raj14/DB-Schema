/**
 * reportGroups.js — nested grouping with a subtotal at every level.
 *
 * The report builder could group by one column. Real reports group by several:
 * region, then country within it, then city within that, with a subtotal line
 * at each level and a grand total at the end. Doing that by hand is where
 * grouping stops being a checkbox and starts being a feature.
 *
 * The output is a flat list of RENDER ROWS — group headers, data rows, subtotal
 * rows, the grand total — in the exact order they should appear, each tagged
 * with its kind and depth so the renderer just walks it. A tree would push the
 * flattening into the renderer, and every renderer (HTML, the on-screen table,
 * a future PDF) would have to get the walk right independently.
 *
 * Pure: rows + a spec in, render rows out.
 */
import { aggregate } from './reportBuild.js';

/** Case- and null-stable text for a group key, so ordering does not wobble. */
function keyText(v) {
  if (v === null || v === undefined || v === '') return '';
  return String(v);
}

/**
 * Group `rows` by an ordered list of columns, computing aggregates at each
 * level.
 *
 * @param {Array} rows
 * @param {object} spec
 *   groupBy    [colName, ...]           the nesting, outermost first
 *   aggregates [{col, kind, label?}]    computed for every group and the total
 *   sort       'key' | 'first'          group order: by key, or first-seen
 * @returns {{rows: Array, grandTotals: object}}
 *   Each render row: { kind: 'group'|'data'|'subtotal'|'grandtotal',
 *                      depth, key?, row?, totals?, count? }
 */
export function buildGroupedRows(rows, spec = {}) {
  const groupBy = (spec.groupBy || []).filter(Boolean);
  const aggs = spec.aggregates || [];
  const sortMode = spec.sort === 'first' ? 'first' : 'key';
  const out = [];

  const totalsFor = (subset) => {
    const t = {};
    for (const a of aggs) t[a.col] = aggregate(a.kind, subset, a.col);
    return t;
  };

  // Recurse the group levels. `depth` is how many columns deep we are.
  const walk = (subset, depth) => {
    if (depth >= groupBy.length) {
      // Leaf: emit the data rows themselves.
      for (const r of subset) out.push({ kind: 'data', depth, row: r });
      return;
    }
    const col = groupBy[depth];
    const groups = splitGroups(subset, col, sortMode);
    for (const g of groups) {
      out.push({ kind: 'group', depth, key: g.key, column: col, count: g.rows.length });
      walk(g.rows, depth + 1);
      // A subtotal only earns its place when something is aggregated; a group
      // header with an empty subtotal line under it is just noise.
      if (aggs.length) {
        out.push({
          kind: 'subtotal', depth, key: g.key, column: col, count: g.rows.length, totals: totalsFor(g.rows),
        });
      }
    }
  };

  walk(rows || [], 0);

  const grandTotals = totalsFor(rows || []);
  if ((rows || []).length && (aggs.length || groupBy.length)) {
    out.push({ kind: 'grandtotal', depth: -1, count: (rows || []).length, totals: grandTotals });
  }
  return { rows: out, grandTotals };
}

/** Split into groups, preserving either first-seen or sorted key order. */
function splitGroups(rows, col, sortMode) {
  const map = new Map();
  for (const r of rows) {
    const key = keyText((r || {})[col]);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  let entries = [...map.entries()];
  // Sorted by key is what most reports want; first-seen preserves the order the
  // query returned, for a report meant to mirror the grid exactly.
  if (sortMode === 'key') entries = entries.sort((a, b) => a[0].localeCompare(b[0]));
  return entries.map(([key, rs]) => ({ key, rows: rs }));
}

/**
 * A compact summary of the shape, for a header line.
 * "1,240 rows in 3 regions · 18 countries".
 */
export function describeGrouping(rows, spec = {}) {
  const groupBy = (spec.groupBy || []).filter(Boolean);
  const n = (rows || []).length;
  if (!groupBy.length) return `${n.toLocaleString()} row${n === 1 ? '' : 's'}`;
  const parts = [`${n.toLocaleString()} row${n === 1 ? '' : 's'}`];
  for (const col of groupBy) {
    const distinct = new Set((rows || []).map((r) => keyText((r || {})[col]))).size;
    parts.push(`${distinct} ${col}`);
  }
  return parts.join(' · ');
}

/**
 * Count of each render-row kind — used to decide whether the report has enough
 * structure to be worth a grouped layout at all.
 */
export function countKinds(renderRows) {
  const counts = { group: 0, data: 0, subtotal: 0, grandtotal: 0 };
  for (const r of renderRows || []) counts[r.kind] = (counts[r.kind] || 0) + 1;
  return counts;
}

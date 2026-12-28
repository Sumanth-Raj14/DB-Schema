/**
 * erdCompare.js — turn a schema diff into diagram tints.
 *
 * Schema comparison already existed as a list (SchemaCompareModal): a table of
 * added/removed/changed names. That answers "what differs" but not "where" —
 * on a 60-table schema a list of 9 changed names tells you nothing about which
 * corner of the model moved.
 *
 * Rather than build a second diagram engine that draws two schemas at once,
 * this maps a diff onto the ONE diagram already on screen, using the per-table
 * colour channel it already has. Overlaying two full layouts would double every
 * node and make the common case — a handful of changes — unreadable.
 *
 * Pure: diff in, {tableName: colour} out.
 */

/**
 * Status → tint key. These are the SAME keys the diagram's own colour channel
 * uses (`TINTS` in LiveDiagram), not raw hex, so a compare overlay flows through
 * the existing node styling and the SVG exporter untouched. Raw colours would
 * render as nothing in the DOM path, which looks up the key in a map.
 */
export const COMPARE_COLORS = {
  added:     'green',  // present here, absent in the other schema
  removed:   'red',
  changed:   'orange',
  identical: null,     // no tint: the unchanged majority must stay quiet
};

/** Hex equivalents for the legend swatch and anything printed (no CSS vars). */
export const COMPARE_SWATCH = { green: '#16a34a', red: '#dc2626', orange: '#d97706' };

export const COMPARE_LEGEND = [
  { status: 'added',   color: COMPARE_COLORS.added,   label: 'Only here' },
  { status: 'removed', color: COMPARE_COLORS.removed, label: 'Only in the other schema' },
  { status: 'changed', color: COMPARE_COLORS.changed, label: 'Columns differ' },
];

/**
 * Map a compareSchemas() result to per-table tints.
 *
 * @param {{added:Array, removed:Array, changed:Array, identical:Array}} diff
 * @returns {Record<string, string>} table name → colour
 */
export function compareTints(diff) {
  const out = {};
  if (!diff) return out;
  const put = (list, colour) => {
    for (const entry of list || []) {
      const name = typeof entry === 'string' ? entry : entry?.name;
      if (name) out[name] = colour;
    }
  };
  // Order matters only if a name appears twice, which compareSchemas does not
  // produce; assigning changed last keeps it winning if that ever changes.
  put(diff.added, COMPARE_COLORS.added);
  put(diff.removed, COMPARE_COLORS.removed);
  put(diff.changed, COMPARE_COLORS.changed);
  return out;
}

/**
 * A one-line summary for the diagram's status strip.
 * Says "identical" plainly rather than showing three zeroes, because three
 * zeroes reads like the comparison failed to run.
 */
export function compareSummary(diff) {
  if (!diff) return '';
  const a = (diff.added || []).length;
  const r = (diff.removed || []).length;
  const c = (diff.changed || []).length;
  const summary = 'Schemas are identical';
  if (!a && !r && !c) return summary;
  const bits = [];
  if (a) bits.push(`${a} only here`);
  if (r) bits.push(`${r} only there`);
  if (c) bits.push(`${c} changed`);
  return bits.join(' · ');
}

/**
 * Tables the diff says nothing about, so the caller can dim them. Returns a Set
 * of names present in the diagram but unchanged.
 */
export function unchangedTables(diff, tableNames) {
  const touched = new Set(Object.keys(compareTints(diff)));
  return new Set((tableNames || []).filter((n) => !touched.has(n)));
}

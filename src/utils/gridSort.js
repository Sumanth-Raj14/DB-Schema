/**
 * gridSort.js — multi-column sort state for the data grid.
 *
 * The grid sorted by one column: clicking a second header replaced the first.
 * "Country, then name within it" was not expressible. This is the small state
 * machine behind shift-click-to-add, kept pure so the ordering rules are
 * testable without a grid.
 */

/** Cap the depth. Beyond a few columns nobody can read the result anyway. */
export const MAX_SORT_COLUMNS = 8;

/**
 * Advance the sort after a header click.
 *
 * Plain click  — sort by this column alone, cycling ASC → DESC → off.
 * Shift-click  — add this column after the existing ones, or cycle it in place.
 *
 * Cycling to "off" removes the column rather than leaving a no-op term, so the
 * list always reflects what is actually applied.
 */
export function nextSort(current, column, { additive = false } = {}) {
  const list = Array.isArray(current) ? current : [];
  const existing = list.find((t) => t.col === column);

  if (!additive) {
    // A plain click on the ONLY sorted column cycles it; on any other column it
    // replaces the whole sort, which is what a single-sort grid always did.
    if (existing && list.length === 1) {
      return existing.dir === 'ASC' ? [{ col: column, dir: 'DESC' }] : [];
    }
    return [{ col: column, dir: 'ASC' }];
  }

  if (!existing) {
    if (list.length >= MAX_SORT_COLUMNS) return list;
    return [...list, { col: column, dir: 'ASC' }];
  }
  return list
    .map((t) => (t.col === column ? { ...t, dir: t.dir === 'ASC' ? 'DESC' : null } : t))
    .filter((t) => t.dir);
}

/** The 1-based position of a column in the sort, or 0 if it is not sorted. */
export function sortPosition(current, column) {
  const i = (current || []).findIndex((t) => t.col === column);
  return i === -1 ? 0 : i + 1;
}

export function sortDirection(current, column) {
  return (current || []).find((t) => t.col === column)?.dir || null;
}

/** A human summary for the status line. */
export function describeSort(current) {
  const list = current || [];
  if (!list.length) return 'unsorted';
  return list.map((t) => `${t.col} ${t.dir.toLowerCase()}`).join(', then ');
}

/* ── frozen columns ──────────────────────────────────────────────────────── */

/**
 * Left offsets for pinned columns, so they can be positioned sticky.
 *
 * Each frozen column sits at the summed width of the ones before it; the last
 * one carries a flag so the caller can draw the separating edge.
 */
export function frozenOffsets(columns, frozenCount, widths = {}, defaultWidth = 180) {
  const n = Math.max(0, Math.min(Number(frozenCount) || 0, (columns || []).length));
  const out = {};
  let x = 0;
  for (let i = 0; i < n; i++) {
    const name = typeof columns[i] === 'string' ? columns[i] : columns[i]?.name;
    if (!name) continue;
    out[name] = { left: x, last: i === n - 1 };
    x += widths[name] ?? defaultWidth;
  }
  return out;
}

/** Total width taken by the frozen block, for the leading spacer. */
export function frozenWidth(columns, frozenCount, widths = {}, defaultWidth = 180) {
  const offsets = frozenOffsets(columns, frozenCount, widths, defaultWidth);
  const names = Object.keys(offsets);
  if (!names.length) return 0;
  const last = names[names.length - 1];
  return offsets[last].left + (widths[last] ?? defaultWidth);
}

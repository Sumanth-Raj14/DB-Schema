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

/** Remove one column from the sort. */
export function removeSort(current, column) {
  return (current || []).filter((t) => t.col !== column);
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

/**
 * Sort rows client-side, for buffers already fetched.
 *
 * The grid normally sorts server-side, but a saved layout applied to a loaded
 * buffer should reorder immediately rather than waiting for a refetch.
 * Comparison is type-aware: string compare on numbers puts 10 before 9.
 */
export function sortRows(rows, order) {
  const terms = (order || []).filter((t) => t && t.col);
  if (!terms.length) return rows || [];

  const cmp = (a, b) => {
    for (const t of terms) {
      const av = a?.[t.col];
      const bv = b?.[t.col];
      let d = compareValues(av, bv);
      if (t.dir === 'DESC') d = -d;
      if (d !== 0) return d;
    }
    return 0;
  };
  // Copy first: sorting the caller's array in place would mutate the buffer the
  // virtual scroller is reading from.
  return [...(rows || [])].sort(cmp);
}

export function compareValues(a, b) {
  // NULLs sort last in both directions, which is what a reader expects even
  // though SQL engines disagree with each other about it.
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;

  const na = typeof a === 'number' ? a : Number(a);
  const nb = typeof b === 'number' ? b : Number(b);
  const bothNumeric = !Number.isNaN(na) && !Number.isNaN(nb)
    && String(a).trim() !== '' && String(b).trim() !== '';
  if (bothNumeric) return na === nb ? 0 : (na < nb ? -1 : 1);

  if (a instanceof Date || b instanceof Date) {
    const da = new Date(a).getTime();
    const db = new Date(b).getTime();
    if (!Number.isNaN(da) && !Number.isNaN(db)) return da === db ? 0 : (da < db ? -1 : 1);
  }

  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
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

/**
 * gridPrefs.js — per-table data-grid preferences: saved filters and named
 * column layouts.
 *
 * These describe how one person likes to LOOK at a table, not what the table
 * is, so they live in localStorage next to the other per-user state
 * (connectionPrefs.js) rather than in the server store.
 *
 * Everything here is pure apart from the two storage calls, so the merge rules
 * — which are the part that can actually be wrong — are unit-testable.
 */

const FILTER_KEY = 'bbf_grid_filters';
const LAYOUT_KEY = 'bbf_grid_layouts';

// ASCII unit separator: cannot occur in an identifier, so no pair of
// (connection, schema, table) values can collide into one key.
const SEP = String.fromCharCode(31);

/** Scope key for one table. Connection-scoped: the same table name in two databases is two tables. */
export function tableKey(connectionId, schema, table) {
  return [connectionId ?? '', schema || '', table || ''].join(SEP);
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota / unavailable */ }
}

const listOf = (key, scope) => {
  const all = read(key);
  return Array.isArray(all[scope]) ? all[scope] : [];
};

/** Replace `name` if it exists (case-insensitive), else append. Newest edit wins. */
function upsert(list, entry) {
  const i = list.findIndex((e) => e.name.toLowerCase() === entry.name.toLowerCase());
  if (i < 0) return [...list, entry];
  const next = list.slice();
  next[i] = entry;
  return next;
}

function persist(key, scope, list) {
  const all = read(key);
  if (list.length) all[scope] = list; else delete all[scope];
  write(key, all);
  return list;
}

/**
 * A store of named things, scoped per table. `build(name, value)` shapes the
 * entry so each store decides what it actually keeps.
 * Shared so form layouts don't grow a third copy of this same logic.
 */
export function namedStore(key, build) {
  return {
    load: (scope) => listOf(key, scope),
    save: (scope, name, value) => {
      const clean = String(name || '').trim();
      // A blank name can never be recalled, so it is not a save.
      if (!clean) return listOf(key, scope);
      return persist(key, scope, upsert(listOf(key, scope), build(clean, value)));
    },
    remove: (scope, name) => persist(key, scope, listOf(key, scope).filter((e) => e.name !== name)),
  };
}

// ── Saved filters ────────────────────────────────────────────────────────────
// A filter set is the grid's applied filters ({column: value}) plus the sort,
// because "my open tickets, newest first" is one thought, not two.

export function loadFilters(scope) {
  return listOf(FILTER_KEY, scope);
}

/** @returns the new list. A blank name is refused — an unnamed filter can't be recalled. */
export function saveFilter(scope, name, filters, sort = null) {
  const clean = String(name || '').trim();
  if (!clean) return loadFilters(scope);
  // Drop blanks: an empty filter box is not a condition.
  const kept = Object.fromEntries(
    Object.entries(filters || {}).filter(([, v]) => v !== '' && v != null),
  );
  return persist(FILTER_KEY, scope, upsert(loadFilters(scope), { name: clean, filters: kept, sort }));
}

export function deleteFilter(scope, name) {
  return persist(FILTER_KEY, scope, loadFilters(scope).filter((f) => f.name !== name));
}

// ── Named column layouts ─────────────────────────────────────────────────────
// A layout is an order plus a hidden set. Both are stored as column NAMES, so a
// layout survives a schema change: unknown names are dropped and new columns
// appear at the end rather than vanishing.

export function loadLayouts(scope) {
  return listOf(LAYOUT_KEY, scope);
}

export function saveLayout(scope, name, layout) {
  const clean = String(name || '').trim();
  if (!clean) return loadLayouts(scope);
  const entry = {
    name: clean,
    order: [...new Set((layout?.order || []).map(String))],
    hidden: [...new Set((layout?.hidden || []).map(String))],
  };
  return persist(LAYOUT_KEY, scope, upsert(loadLayouts(scope), entry));
}

export function deleteLayout(scope, name) {
  return persist(LAYOUT_KEY, scope, loadLayouts(scope).filter((l) => l.name !== name));
}

/**
 * Apply a layout to the real column list.
 *
 * Ordering is by the saved order first, then anything the layout has never seen
 * in its original position — so adding a column to the table makes it show up
 * instead of silently disappearing behind a stale layout. Hiding every column
 * is treated as no layout at all; a grid with no columns is a bug, not a view.
 */
export function applyLayout(columns, layout) {
  const cols = columns || [];
  if (!layout) return cols;
  const hidden = new Set(layout.hidden || []);
  const visible = cols.filter((c) => !hidden.has(c.name));
  if (!visible.length) return cols;

  const rank = new Map((layout.order || []).map((name, i) => [name, i]));
  // Unsaved columns keep their natural position, biased to the end.
  const fallback = rank.size;
  return visible
    .map((c, i) => ({ c, key: rank.has(c.name) ? rank.get(c.name) : fallback + i }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.c);
}

/**
 * bulkScope.js — which rows a bulk "set one column" is about to change.
 *
 * "Set column" used to mean exactly one thing: the rows you ticked. Widening it
 * to the whole filtered table turns a grid convenience into an UPDATE that can
 * rewrite a table, so the arithmetic that decides how many rows are at stake
 * lives here, as pure functions, instead of inside the component — the part
 * that can be wrong is the part that must be testable.
 *
 * The one rule worth stating out loud: an EMPTY filter with the 'filtered'
 * scope is `UPDATE t SET c = v` with no WHERE. Every row. That is refused here
 * and again on the server; see `usableFilters`.
 */

/**
 * Filter operators the server's WHERE builder accepts.
 *
 * Exported because server/routes/data.js `buildWhere` imports them: the UI
 * counts rows with the same whitelist the server builds SQL from, so the count
 * a user confirms and the rows the UPDATE touches cannot disagree.
 */
export const VALUE_OPS = new Set(['=', '!=', '<', '>', '<=', '>=', 'LIKE']);
export const NULL_OPS = new Set(['IS NULL', 'IS NOT NULL']);

/** The scopes, in widening order — also the order they appear in the picker. */
export const BULK_SCOPES = [
  { id: 'selected', label: 'Selected rows' },
  { id: 'loaded', label: 'All loaded rows' },
  { id: 'filtered', label: 'Every row matching the filter' },
];

/**
 * The filters that will actually become a WHERE clause.
 *
 * This mirrors `buildWhere`'s skips exactly — no `col`, or an operator outside
 * the whitelist, and the filter is DROPPED. Dropped silently, which is the
 * trap: a filters array that looks full can build an empty WHERE. So "is this
 * filtered update safe" is answered by counting the clauses that survive, never
 * by `filters.length`.
 */
export function usableFilters(filters) {
  if (!Array.isArray(filters)) return [];
  return filters.filter((f) => {
    if (!f || !f.col) return false;
    const op = String(f.op || '=').toUpperCase();
    return VALUE_OPS.has(op) || NULL_OPS.has(op);
  });
}

/**
 * The loaded rows a client-side scope will update, one parameterized statement
 * each.
 *
 * `editable` is the "this row has a usable primary key" test — a row without
 * one cannot be addressed, so it is not a target in any scope.
 *
 * 'filtered' returns [] on purpose. That scope is a single server-side UPDATE;
 * returning the loaded page for it would update one page and let the caller
 * report that it had updated the table.
 */
export function scopeRows(scope, rows, { editable, isSelected }) {
  if (scope === 'filtered') return [];
  const list = Array.isArray(rows) ? rows : [];
  if (scope === 'loaded') return list.filter((r) => editable(r));
  return list.filter((r) => editable(r) && isSelected(r));
}

/**
 * May this filtered update run, and how many rows does it claim?
 *
 * `total` is the server's COUNT(*) taken with these same filters. It can be
 * null — the grid stops asking for a count once it is appending scroll chunks —
 * and a null count is reported as unknown rather than guessed at, because the
 * number is what the user is being asked to approve.
 *
 * @returns {{ ok: boolean, count: number|null, reason?: string }}
 */
export function checkFilteredScope(filters, total) {
  if (usableFilters(filters).length === 0) {
    return {
      ok: false,
      count: null,
      reason: 'No filter is active, so this would change every row in the table. Filter the grid first.',
    };
  }
  const count = Number.isFinite(total) && total >= 0 ? Math.floor(total) : null;
  if (count === 0) return { ok: false, count: 0, reason: 'No rows match the current filter.' };
  return { ok: true, count };
}

/** How many rows a scope will change, or null when only the server knows. */
export function scopeCount(scope, { rowCount = 0, total = null } = {}) {
  if (scope !== 'filtered') return rowCount;
  return Number.isFinite(total) && total >= 0 ? Math.floor(total) : null;
}

/**
 * The sentence a user has to agree with before the update runs. Says the number
 * and the table, because "are you sure?" on its own is a button people learn to
 * click through.
 */
export function describeBulkScope(scope, { count = null, table = 'this table', column = '' } = {}) {
  const what = column ? `Set ${column} on ` : 'Update ';
  const n = count == null ? 'an unknown number of' : count.toLocaleString();
  if (scope === 'filtered') return `${what}${n} row(s) in ${table} matching the current filter. This cannot be undone.`;
  if (scope === 'loaded') return `${what}${n} loaded row(s) in ${table}.`;
  return `${what}${n} selected row(s) in ${table}.`;
}

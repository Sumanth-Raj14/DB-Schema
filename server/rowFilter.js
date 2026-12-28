/**
 * rowFilter.js — the data grid's filters and sorting, done here rather than by
 * the database, for the engines that cannot do them.
 */

/** SQL's LIKE as a regular expression. */
export const likePattern = (like) => `^${String(like).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`;

// Numbers a JavaScript number cannot hold arrive as text, and so do Inf and NaN.
const isNumber = (v) => typeof v === 'number' || /^[+-]?(\d+(\.\d+)?(e[+-]?\d+)?|Inf)$/i.test(v);
const toNumber = (v) => (typeof v === 'number' ? v : Number(String(v).replace(/Inf$/i, 'Infinity')));

/** Does the row pass one filter? A filter's value arrives as text. As in SQL, a missing value passes only IS NULL. */
export function matches(row, { col, op, value }) {
  const v = row[col] ?? null;
  if (op === 'IS NULL' || v === null) return op === 'IS NULL' && v === null;
  if (op === 'IS NOT NULL') return true;
  if (op === 'LIKE') return new RegExp(likePattern(value), 'is').test(String(v));
  if (op === '=' || op === '!=') {
    const same = typeof v === 'number' ? isNumber(value) && v === toNumber(value) : String(v) === String(value);
    return same === (op === '=');
  }
  if (typeof v === 'number' && !isNumber(value)) return false;
  const [a, b] = isNumber(v) && isNumber(value) ? [toNumber(v), toNumber(value)] : [String(v), String(value)];
  return { '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[op];
}

/** Sort rows in place by [{ col, dir }]. A missing value counts as the lowest. */
export function sortRows(rows, terms) {
  const by = terms.map(({ col, dir }) => {
    const numbers = rows.every((r) => r[col] == null || r[col] === 'NaN' || isNumber(r[col]));
    const at = (r) => (r[col] == null || (numbers && r[col] === 'NaN') ? null : numbers ? toNumber(r[col]) : String(r[col]));
    return { at, sign: dir === 'DESC' ? -1 : 1 };
  });
  return rows.sort((x, y) => {
    for (const { at, sign } of by) {
      const [a, b] = [at(x), at(y)];
      if (a !== b) return a === null || (b !== null && a < b) ? -sign : sign;
    }
    return 0;
  });
}

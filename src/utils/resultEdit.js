/**
 * resultEdit.js — decide whether a query's results can be edited in place.
 *
 * The data grid has always been editable; the SQL editor's result grid was
 * read-only, so correcting a value you just found meant retyping it as an
 * UPDATE. Making it editable is only safe when the rows map unambiguously back
 * to storage, and the interesting work is deciding when they do NOT:
 *
 *   SELECT * FROM orders                      editable
 *   SELECT id, total FROM orders              editable (id is the key)
 *   SELECT total FROM orders                  NOT — no key, no way to say which row
 *   SELECT a.x, b.y FROM a JOIN b             NOT — a cell belongs to two tables
 *   SELECT count(*) FROM orders               NOT — the row is not a row
 *   SELECT * FROM v_orders                    NOT — a view may not be updatable
 *
 * Refusing loudly is the whole point. Silently writing to the wrong table is
 * the failure that loses data.
 */
// maskForRefactor, NOT maskLiterals: the inspector masks "..." as a string,
// which would hide the double-quoted table name this module exists to read.
import { maskForRefactor as maskLiterals } from './sqlRefactor.js';

/**
 * Work out the single source table of a SELECT, or null.
 * Deliberately conservative: anything it does not fully understand is null.
 */
export function singleSourceTable(sql) {
  const masked = maskLiterals(String(sql ?? ''));

  // Only a plain SELECT. A CTE, a UNION or a subquery in FROM all mean the rows
  // may not come from one place.
  if (!/^\s*select\b/i.test(masked)) return null;
  if (/\bunion\b|\bintersect\b|\bexcept\b/i.test(masked)) return null;
  if (/\bjoin\b/i.test(masked)) return null;
  if (/^\s*with\b/i.test(masked)) return null;

  // Find the FIRST `from` keyword and look at what follows it directly. The
  // identifier pattern below would happily skip past `FROM (` and match the
  // inner `FROM a` of a subquery, reporting that inner table as the source.
  const firstFrom = /\bfrom\b/i.exec(masked);
  if (!firstFrom) return null;
  const afterFrom = masked.slice(firstFrom.index + 4).trimStart();
  if (afterFrom.startsWith('(')) return null;

  const fromMatch = /\bfrom\s+([a-zA-Z_"[`][\w."'`[\]]*)/i.exec(masked);
  if (!fromMatch || fromMatch.index !== firstFrom.index) return null;

  // A comma in the FROM clause is an old-style join.
  const clauseEnd = /\b(where|group|order|having|limit|offset|fetch)\b/i.exec(afterFrom);
  const clause = afterFrom.slice(0, clauseEnd ? clauseEnd.index : afterFrom.length);
  if (clause.includes(',')) return null;

  const raw = fromMatch[1].replace(/["`[\]]/g, '');
  const parts = raw.split('.').filter(Boolean);
  if (!parts.length || parts.length > 2) return null;

  return parts.length === 2
    ? { schema: parts[0], name: parts[1] }
    : { schema: null, name: parts[0] };
}

/** Does the statement select whole rows, or computed values? */
export function hasAggregatesOrExpressions(sql) {
  const masked = maskLiterals(String(sql ?? ''));
  const select = /\bselect\b([\s\S]*?)\bfrom\b/i.exec(masked);
  if (!select) return true;
  const list = select[1];

  // A function call, concatenation or arithmetic means at least one column is
  // computed, and a computed column cannot be written back.
  //
  // Checked BEFORE any "SELECT * is fine" shortcut: `count(*)` contains an
  // asterisk, so treating a star as proof of a plain column list declared every
  // aggregate query editable.
  if (/\w+\s*\(/.test(list)) return true;
  if (/\|\|/.test(list)) return true;
  if (/\bdistinct\b/i.test(list)) return true;
  if (/[+\-/]\s*\w/.test(list)) return true;
  // Multiplication only counts between two operands — a bare `*` or `t.*` is a
  // column list, not arithmetic.
  if (/\w\s*\*\s*\w/.test(list)) return true;

  return false;
}

/**
 * Decide editability.
 *
 * @param {string} sql
 * @param {string[]} fields        column names in the result
 * @param {Array} tables           introspected tables (relational model)
 * @returns {{ editable, table, schema, pkCols, reason }}
 */
export function resultEditability(sql, fields = [], tables = []) {
  const no = (reason) => ({ editable: false, table: null, schema: null, pkCols: [], reason });

  const src = singleSourceTable(sql);
  if (!src) return no('Results are editable only for a plain SELECT from one table — this query joins, unions or nests.');

  if (hasAggregatesOrExpressions(sql)) {
    return no('This query returns computed values, which cannot be written back to a column.');
  }

  const match = (tables || []).find((t) => {
    if (String(t.name).toLowerCase() !== src.name.toLowerCase()) return false;
    return !src.schema || String(t.schema || '').toLowerCase() === src.schema.toLowerCase();
  });
  if (!match) return no(`"${src.name}" is not a table on this connection.`);

  const kind = String(match.type || match.kind || 'table').toLowerCase();
  if (kind.includes('view')) {
    return no(`"${src.name}" is a view. Views are not always updatable, so editing is disabled here.`);
  }

  const pk = match.primaryKey || [];
  if (!pk.length) {
    return no(`"${src.name}" has no primary key, so there is no safe way to identify the row to update.`);
  }

  const present = new Set((fields || []).map((f) => String(f).toLowerCase()));
  const missing = pk.filter((c) => !present.has(String(c).toLowerCase()));
  if (missing.length) {
    return no(`Add ${missing.join(', ')} to the SELECT — the primary key has to be in the results to edit them.`);
  }

  return {
    editable: true,
    table: match.name,
    schema: match.schema || null,
    pkCols: pk,
    reason: '',
  };
}

/** The primary-key values identifying one row. */
export function pkFor(row, pkCols) {
  const pk = {};
  for (const c of pkCols || []) {
    const key = Object.keys(row || {}).find((k) => k.toLowerCase() === String(c).toLowerCase());
    if (key === undefined) return null;
    const v = row[key];
    // A NULL in the key means the row cannot be addressed.
    if (v === null || v === undefined) return null;
    pk[c] = v;
  }
  return Object.keys(pk).length ? pk : null;
}

/** Which result columns may be edited: everything except the key itself. */
export function editableColumns(fields, pkCols) {
  const keys = new Set((pkCols || []).map((c) => String(c).toLowerCase()));
  return (fields || []).filter((f) => !keys.has(String(f).toLowerCase()));
}

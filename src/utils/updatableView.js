/**
 * updatableView.js — may we edit the ROWS behind a VIEW?
 *
 * Answered from the relational model we already introspected, never by asking
 * the server: it costs no round trip and it still answers when the connection
 * is down. The engines disagree about which views they will write through, but
 * they agree about the cost of guessing wrong: an UPDATE through a view the
 * engine will not resolve fails loudly at best, and at worst writes to the
 * WRONG ROW, because an UPDATE whose WHERE cannot pin one row still updates
 * something.
 *
 * So every rule here fails closed. Anything that cannot be read out of the
 * view's own SELECT text is "not updatable", and the reason names the clause,
 * because a grid that is silently read-only reads as a bug.
 *
 * On the per-engine rules: PostgreSQL, MySQL, SQL Server and Oracle each
 * publish their own list, and the lists overlap almost entirely — one base
 * table, no DISTINCT / GROUP BY / HAVING / set operation / window function /
 * aggregate. Where they differ (MySQL also bars a derived table in the FROM;
 * SQL Server bars TOP with ORDER BY; PostgreSQL bars LIMIT and OFFSET) we
 * apply the union of them rather than four near-identical tables, because
 * applying a rule too widely only ever costs a usable edit, while applying one
 * too narrowly costs a row. The one genuinely engine-specific rule left —
 * SQL Server's TOP+ORDER BY — is below on its own.
 *
 * Anything past these rules needs an INSTEAD OF trigger, and a trigger is not
 * in the introspected model, so we cannot see it and must assume there is none.
 */

import { maskLiterals, splitTopLevel } from './sqlInspect.js';

/** Engines whose auto-updatable-view rules are implemented here. */
const ENGINE_NAMES = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mssql: 'SQL Server',
  oracle: 'Oracle',
};

// Aggregates across the four dialects. The trailing `\s*\(` is what keeps a
// column named `max_qty` or a function named `summary()` from matching.
const AGGREGATE_RE = /\b(count|sum|avg|min|max|total|group_concat|string_agg|array_agg|json_agg|jsonb_agg|listagg|stddev\w*|var\w*|bit_and|bit_or|bool_and|bool_or|every|percentile_cont|percentile_disc|checksum_agg|stringagg)\s*\(/i;

/**
 * Clauses that stop the engine resolving a write back to one base row. Order is
 * the order they are reported in; the first match wins, so put the clause a
 * reader is most likely to recognise first.
 */
const CLAUSE_BLOCKERS = [
  [/\b(union|intersect|except|minus)\b/i, 'a set operation (UNION / INTERSECT / EXCEPT)'],
  [/\bdistinct\b/i, 'DISTINCT'],
  [/\bgroup\s+by\b/i, 'GROUP BY'],
  [/\bhaving\b/i, 'HAVING'],
  [/\bover\s*\(/i, 'a window function'],
  [AGGREGATE_RE, 'an aggregate function'],
  [/\b(limit|offset)\b/i, 'LIMIT / OFFSET'],
  [/\bfetch\s+(first|next)\b/i, 'FETCH FIRST'],
];

/** Where the FROM clause stops: the next clause keyword, or end of statement. */
const AFTER_FROM_RE = /\b(where|group|having|order|limit|offset|fetch|union|intersect|except|minus|window|connect|start|for)\b/i;

/** A table reference, quoted the way any of the four dialects quote one. */
const IDENT = '"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*';
const TABLE_REF_RE = new RegExp(`^\\s*(?:(${IDENT})\\s*\\.\\s*)?(${IDENT})`);

const unquote = (s) => String(s || '').replace(/^["`[]|["`\]]$/g, '');
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Can the rows of this view be edited in place?
 *
 * @param {object} view    A model Table with kind 'view' | 'materialized_view'.
 * @param {string} engineKind  CATALOG_BY_TYPE[type].kind — the wire protocol,
 *   never the engine's display name. Matching names has already caused a real
 *   bug here: every Postgres-compatible fork has its own name and the same kind.
 * @param {Array}  [tables]  The model's tables, used to find the base table's
 *   primary key. Without it the key cannot be confirmed, and an unconfirmed key
 *   is a WHERE that may match more than one row — so the answer is then "no".
 * @returns {{updatable: boolean, reason: string, keyColumns: string[]}}
 */
export function isUpdatable(view, engineKind, tables = []) {
  const no = (reason) => ({ updatable: false, reason, keyColumns: [] });

  if (!view) return no('No view selected.');

  const engine = ENGINE_NAMES[engineKind];
  if (engineKind === 'sqlite') {
    return no('SQLite cannot write through a view at all — it needs an INSTEAD OF trigger on the view, and the schema model cannot show us one. Edit the base table instead.');
  }
  if (!engine) {
    return no('Editing rows through a view is only supported for PostgreSQL, MySQL, SQL Server and Oracle. Edit the base table instead.');
  }

  // A materialized view is a stored copy of the result, not a window onto the
  // base rows: writing to it would change a cache, so no engine allows it.
  if (view.kind === 'materialized_view') {
    return no(`A materialized view holds a stored copy of the result, so ${engine} cannot update it. Edit the base table and refresh the view.`);
  }

  const def = String(view.definition || '').trim();
  if (!def) {
    return no('Introspection did not return this view\'s SELECT text, so there is no way to tell which base row an edit would hit. Edit the base table instead.');
  }

  // Mask first, then slice both strings at the SAME offsets: maskLiterals keeps
  // the length, so a keyword inside 'group by' as a string literal cannot
  // change the verdict, while the real (quoted, mixed-case) table name is still
  // readable from the raw text at the offset the masked text found.
  const maskedAll = maskLiterals(def);
  const head = /^\s*create\s+(?:or\s+replace\s+)?(?:\w+\s+)*?view\b[\s\S]*?\bas\b/i.exec(maskedAll);
  const from = head ? head[0].length : 0;
  const masked = maskedAll.slice(from);
  const raw = def.slice(from);

  // A CTE is not a base table, and which base row a CTE row came from is not
  // something the model can answer.
  if (/^\s*with\b/i.test(masked)) {
    return no(`${engine} cannot write through a view defined with a WITH (CTE) — edit the base table instead.`);
  }

  for (const [re, what] of CLAUSE_BLOCKERS) {
    if (re.test(masked)) {
      return no(`${engine} cannot write through a view whose SELECT uses ${what} — edit the base table instead, or give the view an INSTEAD OF trigger.`);
    }
  }

  // The one rule that really is a single engine's: SQL Server will not write
  // through TOP with ORDER BY, because which rows the view then contains
  // depends on the sort rather than on the base rows. TOP on its own is fine.
  if (engineKind === 'mssql' && /\btop\b/i.test(masked) && /\border\s+by\b/i.test(masked)) {
    return no('SQL Server cannot write through a view that uses TOP together with ORDER BY — edit the base table instead.');
  }

  const fromAt = /\bfrom\b/i.exec(masked);
  if (!fromAt) {
    return no('This view selects no table (there is no FROM clause), so there is nothing to write to.');
  }
  const clauseStart = fromAt.index + fromAt[0].length;
  const stop = AFTER_FROM_RE.exec(masked.slice(clauseStart));
  const clauseEnd = stop ? clauseStart + stop.index : masked.length;
  const maskedFrom = masked.slice(clauseStart, clauseEnd);
  const rawFrom = raw.slice(clauseStart, clauseEnd);

  if (/\bselect\b/i.test(maskedFrom)) {
    return no(`${engine} cannot write through a view whose FROM clause is a subquery (a derived table) — edit the base table instead.`);
  }
  if (/\bjoin\b/i.test(maskedFrom) || splitTopLevel(maskedFrom).length > 1) {
    return no(`${engine} can only write through a view that reads ONE table, and this one joins several — edit the base table instead, or give the view an INSTEAD OF trigger.`);
  }

  const ref = TABLE_REF_RE.exec(rawFrom);
  if (!ref) {
    return no('The FROM clause of this view could not be read, so the base table is unknown. Edit the base table instead.');
  }
  const baseSchema = ref[1] ? unquote(ref[1]) : null;
  const baseName = unquote(ref[2]);

  // Key-preserved, which is Oracle's word for the condition all four engines
  // need: the base table's primary key has to survive into the view, or the
  // UPDATE's WHERE cannot pin exactly one row.
  const base = (tables || []).find((t) => t && t.kind === 'table' && eq(t.name, baseName)
    && (!baseSchema || !t.schema || eq(t.schema, baseSchema)));
  if (!base) {
    return no(`The base table "${baseName}" is not in the introspected schema, so its primary key is unknown — an edit could not identify a single row. Refresh, or edit "${baseName}" directly.`);
  }

  const pk = base.primaryKey?.length
    ? base.primaryKey
    : (base.columns || []).filter((c) => c.isPk).map((c) => c.name);
  if (!pk.length) {
    return no(`The base table "${baseName}" has no primary key, so an edit through this view could not identify a single row.`);
  }

  // Matched by name, so a view that RENAMES the key column (`id AS ref`) reads
  // as not updatable. Resolving an alias means parsing the select list, and a
  // select-list parser that is wrong once hands an edit the wrong key column —
  // the exact failure this module exists to prevent.
  // ponytail: name match only; parse the select list if aliased keys show up.
  const keyColumns = pk.map((name) => (view.columns || []).find((c) => eq(c.name, name))?.name);
  const missing = pk.filter((_, i) => !keyColumns[i]);
  if (missing.length) {
    return no(`This view does not expose ${baseName}'s primary key (${missing.join(', ')}), so an edit could not identify a single row — add ${missing.length > 1 ? 'those columns' : 'that column'} to the view's SELECT.`);
  }

  return {
    updatable: true,
    reason: `Rows come from one table, ${baseName}, and carry its primary key (${keyColumns.join(', ')}), so an edit identifies exactly one row.`,
    keyColumns,
  };
}

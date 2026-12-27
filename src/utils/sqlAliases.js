/**
 * sqlAliases.js — which table does "o." mean, in the statement being typed.
 *
 * Completion fires on the keystroke after the dot, when the statement is still
 * invalid SQL ("SELECT o.| FROM orders o"). So this reads aliases lexically
 * from whatever text exists rather than parsing a statement, for the same
 * reason sqlInspect does: a real parser would reject the half-typed input that
 * is the only input this ever sees.
 *
 * sqlRefactor.findAliases covers the rename case and is deliberately left
 * alone — it only reports references that HAVE an alias, and keeps the schema
 * glued to the table name. Completion needs the opposite: "FROM orders" with no
 * alias still has to answer for "orders.", and the schema has to come back
 * separately so the caller can look the table up in the model.
 */

import { maskLiterals } from './sqlInspect.js';

const IDENT = '[A-Za-z_][\\w$]*';

/**
 * Words that may legally follow a table reference. Without this, "FROM orders
 * WHERE x = 1" reports an alias called "where" and "orders." then completes
 * nothing. An explicit AS overrides the list, because "FROM t AS left" really
 * did name the alias.
 */
const NOT_AN_ALIAS = new Set([
  'as', 'on', 'using', 'where', 'group', 'order', 'having', 'limit', 'offset',
  'fetch', 'union', 'intersect', 'except', 'join', 'inner', 'left', 'right',
  'full', 'cross', 'natural', 'outer', 'lateral', 'set', 'values', 'returning',
  'window', 'for', 'tablesample', 'with',
]);

const refStart = new RegExp(`^\\s*(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?`);
const refAlias = new RegExp(`^(\\s+(?:as\\s+)?)(${IDENT})`, 'i');

/** Index just past the balanced group opening at `open`. */
function endOfGroup(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/**
 * Read one table reference starting at `i`. Returns `table: null` for a derived
 * table — the group is still consumed so the caller can keep walking a comma
 * list, but nothing is emitted, because "(SELECT …) x" has no table whose
 * columns we could offer. The aliases INSIDE the subquery are found anyway:
 * the scan below is a flat pass over the whole string, so the subquery's own
 * FROM is just the next match.
 */
function readRef(masked, i) {
  const lead = /^\s*/.exec(masked.slice(i))[0].length;
  if (masked[i + lead] === '(') {
    let end = endOfGroup(masked, i + lead);
    const after = refAlias.exec(masked.slice(end));
    if (after) end += after[0].length;
    return { table: null, end };
  }

  const m = refStart.exec(masked.slice(i));
  if (!m) return null;
  const schema = m[2] ? m[1] : null;
  const table = m[2] || m[1];
  let end = i + m[0].length;

  let alias = table;
  const a = refAlias.exec(masked.slice(end));
  if (a && (/\bas\s+$/i.test(a[1]) || !NOT_AN_ALIAS.has(a[2].toLowerCase()))) {
    alias = a[2];
    end += a[0].length;
  }
  return { alias, table, schema, end };
}

/**
 * Every table reference in the text, as `{ alias, table, schema }`.
 * A reference with no alias answers to its own name, so "FROM orders" lets
 * "orders." complete.
 *
 * ponytail: lexical, so EXTRACT(MONTH FROM d) reads as a table "d", and a
 * quoted identifier is blanked by maskLiterals and misread. Both only ever
 * produce an alias nobody types; upgrade to a real dialect parser if the
 * completion list starts showing junk.
 */
export function parseAliases(sql) {
  const masked = maskLiterals(sql);
  const out = [];
  const anchor = /\b(from|join)\b/gi;
  let m;
  while ((m = anchor.exec(masked)) !== null) {
    let i = m.index + m[0].length;
    const isFrom = m[1].toLowerCase() === 'from';
    for (;;) {
      const ref = readRef(masked, i);
      if (!ref) break;
      if (ref.table) out.push({ alias: ref.alias, table: ref.table, schema: ref.schema });
      i = ref.end;
      // Only FROM takes a comma list; JOIN takes exactly one reference.
      const comma = isFrom && /^\s*,/.exec(masked.slice(i));
      if (!comma) break;
      i += comma[0].length;
    }
  }
  return out;
}

/** What `alias` refers to, matched case-insensitively, or null. */
export function tableForAlias(sql, alias) {
  const want = String(alias ?? '').toLowerCase();
  if (!want) return null;
  const hit = parseAliases(sql).find((a) => a.alias.toLowerCase() === want);
  return hit ? { table: hit.table, schema: hit.schema } : null;
}

// The alias, its dot, and any column prefix already typed. The prefix is part
// of the match because completion re-runs on every keystroke after the dot:
// "o.na" must still resolve to orders, or the list vanishes as soon as the
// user types a letter.
const beforeCaret = new RegExp(`(${IDENT})\\s*\\.\\s*(?:${IDENT})?$`);

/**
 * What the alias immediately before the caret refers to, or null if the caret
 * is not after one. Masking first means a dot inside a string or comment never
 * triggers completion.
 */
export function aliasContext(sql, cursorOffset) {
  const src = String(sql ?? '');
  const at = Math.max(0, Math.min(Number(cursorOffset) || 0, src.length));
  const m = beforeCaret.exec(maskLiterals(src).slice(0, at));
  if (!m) return null;
  const hit = tableForAlias(src, m[1]);
  return hit ? { alias: m[1], table: hit.table, schema: hit.schema } : null;
}

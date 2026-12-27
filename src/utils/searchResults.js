/**
 * searchResults.js — turn the flat "search all tables" envelope into something
 * navigable, and let the user narrow it without re-querying the server.
 *
 * The server answers with one entry per TABLE: the text columns it searched and
 * the first N matching rows. That is enough to say "something matched here" and
 * nothing more — you cannot see WHICH column held the hit, and you cannot
 * refine without paying for another full scan of every table. Both groupings
 * below re-derive the per-column truth on the client from rows already in hand.
 *
 * Pure: envelope + filter in, plain data out. No React, no network.
 */

/** Case-insensitive substring test used for the schema/table/column scopes. */
function contains(haystack, needle) {
  if (!needle) return true;
  return String(haystack ?? '').toLowerCase().includes(String(needle).toLowerCase());
}

/** Escape a literal so it can be embedded in a RegExp source. */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build the regex that carries every flag, or an error.
 *
 * Whole-word uses `(?<!\w)`/`(?!\w)` rather than `\b`, because `\b` is relative
 * to the pattern's own edge characters: `\b%x\b` can never match "%x" since
 * there is no word boundary before "%". The lookarounds mean the same thing for
 * word-ish terms and stay correct for terms that start or end with punctuation.
 */
function compile({ text, regex, wholeWord, caseSensitive }) {
  const src = regex ? String(text) : escapeRe(text);
  const body = wholeWord ? `(?<!\\w)(?:${src})(?!\\w)` : src;
  return new RegExp(body, caseSensitive ? '' : 'i');
}

/** Human sentence for the filter bar, so the flags are not guesswork. */
function describe(f) {
  if (f.error) return `Invalid regular expression — nothing will match: ${f.error}`;
  if (!f.text) {
    const scope = scopeSentence(f);
    return `Matches every non-empty value${scope ? ` in ${scope}` : ''}.`;
  }
  const q = JSON.stringify(f.text);
  const what = f.regex
    ? `Matches values matching the regular expression ${q}`
    : f.wholeWord
      ? `Matches values containing the whole word ${q}`
      : `Matches values containing ${q}`;
  const how = [f.caseSensitive ? 'case-sensitively' : 'ignoring case'];
  if (f.regex && f.wholeWord) how.push('whole words only');
  return `${what}, ${how.join(', ')}, in ${scopeSentence(f)}.`;
}

function scopeSentence(f) {
  return [
    f.schema ? `schemas named like ${JSON.stringify(f.schema)}` : 'any schema',
    f.table ? `tables named like ${JSON.stringify(f.table)}` : 'any table',
    f.column ? `columns named like ${JSON.stringify(f.column)}` : 'any column',
  ].join(', ');
}

/**
 * Build a structured filter from the constructor's parts.
 *
 * @param {object} parts { text, schema, table, column, caseSensitive, wholeWord, regex }
 * @returns {object} the normalised parts plus:
 *   re        {RegExp|null} compiled matcher, null when there is no text constraint
 *   error     {string|null} regex syntax error — the filter then matches NOTHING
 *   sentence  {string}      plain-English description of what it will match
 *
 * A half-typed regex ("(" the instant before "(a)") is the normal state of an
 * input the user is still typing in. Throwing there would kill the whole result
 * view mid-keystroke, so an unparseable pattern becomes a filter that matches
 * nothing and carries the message — the user sees why, and keeps typing.
 */
export function buildFilter(parts = {}) {
  const f = {
    text: String(parts.text ?? ''),
    schema: String(parts.schema ?? ''),
    table: String(parts.table ?? ''),
    column: String(parts.column ?? ''),
    caseSensitive: !!parts.caseSensitive,
    wholeWord: !!parts.wholeWord,
    regex: !!parts.regex,
    re: null,
    error: null,
  };
  if (f.text) {
    try {
      f.re = compile(f);
    } catch (e) {
      f.re = null;
      f.error = e.message;
    }
  }
  f.sentence = describe(f);
  return f;
}

/**
 * Does one cell value satisfy the filter's VALUE constraint?
 * (The schema/table/column scopes are applied by the groupers, not here.)
 *
 * NULL never matches: SQL's LIKE does not match NULL either, and a search that
 * reported every empty cell as a hit would bury the real ones.
 */
export function matches(value, filter) {
  const f = filter || {};
  if (f.error) return false;
  if (value == null) return false;
  if (!f.text) return true;
  if (!f.re) return false;
  return f.re.test(String(value));
}

/**
 * Columns to scan for a server match entry.
 *
 * Only the columns the server actually searched. A client-side scan of every
 * returned column would "find" hits in columns the server never looked at —
 * and since only the first N matching rows came back, that list would be an
 * arbitrary sample, not an answer. Better to under-report than to lie about
 * coverage.
 */
function columnsOf(m) {
  if (Array.isArray(m.columns) && m.columns.length) return m.columns;
  const rows = Array.isArray(m.rows) ? m.rows : [];
  return rows.length ? Object.keys(rows[0]) : [];
}

/**
 * Flat per-object view: one entry per (schema, table, column) that really has a
 * hit, with the matching rows attached so a result can be opened in place.
 *
 * @param {Array} results server `matches` array
 * @param {object} [filter] from buildFilter; omitted → everything non-null
 * @returns {Array<{schema,table,column,hits,rows}>}
 */
export function groupByObject(results, filter) {
  const f = filter || buildFilter({});
  const out = [];
  for (const m of results || []) {
    if (!m || !contains(m.schema, f.schema) || !contains(m.table, f.table)) continue;
    const rows = Array.isArray(m.rows) ? m.rows : [];
    for (const column of columnsOf(m)) {
      if (!contains(column, f.column)) continue;
      const hitRows = rows.filter((r) => matches(r && r[column], f));
      if (!hitRows.length) continue;
      out.push({ schema: m.schema || '', table: m.table, column, hits: hitRows.length, rows: hitRows });
    }
  }
  return out;
}

/**
 * Tree view of the same hits: schema > table > column.
 *
 * Built on groupByObject so the two views can never disagree about what counts
 * as a hit. Every node carries its own `hits` total and a dotted `path`, so the
 * renderer only walks — it never re-counts.
 *
 * @returns {{hits:number, schemas:Array}}
 */
export function groupByPath(results, filter) {
  const schemas = [];
  const byS = new Map();
  let total = 0;

  for (const g of groupByObject(results, filter)) {
    let sNode = byS.get(g.schema);
    if (!sNode) {
      sNode = { name: g.schema, path: g.schema, hits: 0, tables: [], _byT: new Map() };
      byS.set(g.schema, sNode);
      schemas.push(sNode);
    }
    const tPath = g.schema ? `${g.schema}.${g.table}` : g.table;
    let tNode = sNode._byT.get(g.table);
    if (!tNode) {
      tNode = { name: g.table, schema: g.schema, path: tPath, hits: 0, columns: [] };
      sNode._byT.set(g.table, tNode);
      sNode.tables.push(tNode);
    }
    tNode.columns.push({
      name: g.column, schema: g.schema, table: g.table,
      path: `${tPath}.${g.column}`, hits: g.hits, rows: g.rows,
    });
    tNode.hits += g.hits;
    sNode.hits += g.hits;
    total += g.hits;
  }

  for (const sNode of schemas) delete sNode._byT; // bookkeeping, not part of the shape
  return { hits: total, schemas };
}

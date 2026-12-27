/**
 * sqlParams.js — named parameters in the SQL console.
 *
 * The driver layer has threaded bind parameters to every engine for a long time
 * (`drivers.js` takes `opts.params`), but the console had no way to supply them:
 * you either pasted a literal in, or you did not test the query you were about
 * to ship. Pasting a literal is also how a value with a quote in it becomes a
 * syntax error, and how people learn the wrong lesson about escaping.
 *
 * Syntax: `:name` — the form Oracle, JDBC, Sybase and most ORMs use.
 *
 * Detection is masked-aware: `:name` inside a string literal or a comment is
 * not a parameter, and neither is Postgres's `::type` cast, which is by far the
 * most common false positive.
 */
import { maskLiterals } from './sqlInspect.js';

/** Placeholder styles each engine actually accepts. */
export const STYLES = {
  postgres: 'numbered',   // $1, $2
  mysql: 'question',      // ?
  sqlite: 'question',
  mssql: 'at',            // @p1
  oracle: 'named',        // :name — already native
  duckdb: 'question',
  standard: 'question',
};

/**
 * Find the named parameters in a statement, in first-appearance order.
 *
 * Returns `[{ name, positions: [offset…] }]`. A name used twice is ONE
 * parameter with two positions — the user should be asked for it once.
 */
export function findParams(sql) {
  const src = String(sql ?? '');
  const masked = maskLiterals(src);
  const out = [];
  const byName = new Map();

  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== ':') continue;

    // `::` is a Postgres cast (`id::text`), not a parameter. Skip both colons
    // so the second one cannot be read as the start of one either.
    if (masked[i + 1] === ':') { i++; continue; }
    // `:=` is an assignment in PL/SQL and T-SQL.
    if (masked[i + 1] === '=') { i++; continue; }

    // A parameter name starts with a letter or underscore.
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(masked.slice(i + 1));
    if (!m) continue;

    const name = m[0];
    if (!byName.has(name)) {
      byName.set(name, { name, positions: [] });
      out.push(byName.get(name));
    }
    byName.get(name).positions.push(i);
    i += name.length;
  }
  return out;
}

/**
 * Rewrite `:name` into the placeholder the engine expects, and return the
 * values in matching order.
 *
 * @returns {{ sql: string, params: any[], missing: string[] }}
 */
export function bindParams(sql, values = {}, engine = 'standard') {
  const src = String(sql ?? '');
  const found = findParams(src);
  if (!found.length) return { sql: src, params: [], missing: [] };

  const style = STYLES[engine] || STYLES.standard;
  const missing = found.filter((p) => !(p.name in values)).map((p) => p.name);

  // Every occurrence, right-to-left, so earlier offsets stay valid.
  const sites = found.flatMap((p) => p.positions.map((at) => ({ at, name: p.name })))
    .sort((a, b) => b.at - a.at);

  const params = [];
  const indexOf = new Map();   // name -> 1-based position, for the numbered styles

  // Assign numbers in first-appearance order, not in replacement order.
  for (const p of found) {
    if (style === 'numbered' || style === 'at') {
      indexOf.set(p.name, params.length + 1);
      params.push(values[p.name] ?? null);
    }
  }

  let out = src;
  for (const site of sites) {
    const len = site.name.length + 1;   // include the ':'
    let ph;
    if (style === 'numbered') ph = `$${indexOf.get(site.name)}`;
    else if (style === 'at') ph = `@p${indexOf.get(site.name)}`;
    else if (style === 'named') ph = `:${site.name}`;   // Oracle takes it as-is
    else ph = '?';
    out = out.slice(0, site.at) + ph + out.slice(site.at + len);
  }

  if (style === 'question') {
    // `?` is positional, so a name used twice needs its value supplied twice —
    // in the order the placeholders appear in the statement.
    const ordered = [...sites].sort((a, b) => a.at - b.at);
    for (const site of ordered) params.push(values[site.name] ?? null);
  }

  return { sql: out, params, missing };
}

/**
 * Coerce a text field into the value to bind.
 *
 * The inputs are text boxes, so "42" has to become a number or every comparison
 * against an integer column fails. An explicitly quoted value stays a string,
 * which is the escape hatch for a numeric-looking code like a postcode.
 */
export function coerceValue(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  const t = s.trim();
  if (t === '') return '';
  if (/^null$/i.test(t)) return null;
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  // A quoted value is a deliberate string: '0123' must not become 123.
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  if (/^-?\d+$/.test(t)) {
    const n = Number(t);
    // Beyond 2^53 a JS number silently loses digits, so keep it as text and let
    // the driver hand the full value to the engine.
    return Number.isSafeInteger(n) ? n : t;
  }
  if (/^-?\d*\.\d+$/.test(t)) return Number(t);
  return s;
}

/** Merge previously entered values with the parameters a new statement needs. */
export function reconcile(found, previous = {}) {
  const next = {};
  for (const p of found) next[p.name] = previous[p.name] ?? '';
  return next;
}

/** A one-line summary for the status bar. */
export function describeParams(found) {
  if (!found.length) return '';
  return `${found.length} parameter${found.length === 1 ? '' : 's'}: ${found.map((p) => p.name).join(', ')}`;
}

/**
 * sqlRefactor.js — rename, find-usages and extract-CTE for SQL text.
 *
 * Renaming a table today means find-and-replace, which either misses the quoted
 * occurrences or corrupts a string literal that happens to contain the word.
 * DataGrip does this properly; this is the same idea at the text level.
 *
 * Everything works over a masked copy (comments and single-quoted strings
 * blanked, length preserved), so an identifier inside a comment or a literal is
 * never touched — that is the whole difference between a refactor and a
 * find-and-replace. See maskForRefactor for why this masking is not the same as
 * the inspector's.
 */
/**
 * Refactoring needs DIFFERENT masking from inspection.
 *
 * sqlInspect masks `"..."` as a string, which is right when hunting keywords
 * (MySQL will accept a double-quoted string). Here it is wrong: in standard SQL
 * `"orders"` is the identifier we are trying to rename, and masking it makes it
 * invisible. So only single-quoted strings and comments are blanked; every
 * identifier-quoting style stays visible.
 */
export function maskForRefactor(sql) {
  const src = String(sql ?? '');
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '-' && next === '-') {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      while (i < stop) { out[i] = ' '; i++; }
      continue;
    }
    if (c === "'") {
      out[i] = ' ';
      i++;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") { out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
        if (src[i] === "'") { out[i] = ' '; i++; break; }
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

/** Quote styles an identifier may already be wearing. */
const QUOTES = [
  { open: '"', close: '"' },
  { open: '`', close: '`' },
  { open: '[', close: ']' },
];

/**
 * Every occurrence of an identifier, as `{ start, end, quoted, qualified }`.
 *
 * Matches the bare word and the quoted forms. Case-insensitive by default,
 * because SQL identifiers usually are — but the ORIGINAL case is preserved in
 * the returned slice so a caller can report it accurately.
 */
export function findUsages(sql, name, opts = {}) {
  const src = String(sql ?? '');
  const ident = String(name ?? '').trim();
  if (!src || !ident) return [];

  const masked = maskForRefactor(src);
  const flags = opts.caseSensitive ? 'g' : 'gi';
  const esc = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = [];

  // Bare identifier on word boundaries.
  const bare = new RegExp(`\\b${esc}\\b`, flags);
  let m;
  while ((m = bare.exec(masked)) !== null) {
    // A word preceded by "." is the second half of schema.table — still a usage
    // of that name, but flag it so a rename can decide.
    const before = masked.slice(Math.max(0, m.index - 1), m.index);
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      text: src.slice(m.index, m.index + m[0].length),
      quoted: false,
      qualified: before === '.',
    });
  }

  // Quoted forms.
  for (const q of QUOTES) {
    const qe = q.open.replace(/[[\]]/g, '\\$&');
    const qc = q.close.replace(/[[\]]/g, '\\$&');
    const re = new RegExp(`${qe}${esc}${qc}`, flags);
    while ((m = re.exec(masked)) !== null) {
      out.push({
        start: m.index,
        end: m.index + m[0].length,
        text: src.slice(m.index, m.index + m[0].length),
        quoted: true,
        qualified: masked.slice(Math.max(0, m.index - 1), m.index) === '.',
      });
    }
  }

  // A bare match also fires INSIDE a quoted one ("orders" contains orders), so
  // the same occurrence would be replaced twice and the text corrupted. Keep
  // the widest span at each position.
  out.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const kept = [];
  for (const h of out) {
    const last = kept[kept.length - 1];
    if (last && h.start < last.end) continue; // overlaps the one we already kept
    kept.push(h);
  }
  return kept;
}

/** Whether a name needs quoting to survive as an identifier. */
export function needsQuoting(name) {
  return !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(String(name ?? ''));
}

/**
 * Rename an identifier throughout a script.
 *
 * Replaces right-to-left so earlier offsets stay valid, keeps whatever quoting
 * each occurrence already had, and adds quoting if the NEW name needs it even
 * where the old one did not.
 */
export function renameIdentifier(sql, from, to, opts = {}) {
  const src = String(sql ?? '');
  const target = String(to ?? '').trim();
  if (!target) return { sql: src, count: 0 };

  const hits = findUsages(src, from, opts);
  if (!hits.length) return { sql: src, count: 0 };

  const quoteChar = opts.quote || '"';
  let out = src;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    let replacement;
    if (h.quoted) {
      // Keep the style that is already there: swapping [x] for "x" changes the
      // dialect the script is written in.
      const open = src[h.start];
      const close = src[h.end - 1];
      replacement = `${open}${target}${close}`;
    } else if (needsQuoting(target)) {
      replacement = `${quoteChar}${target}${quoteChar}`;
    } else {
      replacement = target;
    }
    out = out.slice(0, h.start) + replacement + out.slice(h.end);
  }
  return { sql: out, count: hits.length };
}

/**
 * A one-line preview per usage, for a find-usages list.
 * `line` is 1-based; `text` is the whole source line with the hit marked.
 */
export function usageLines(sql, name, opts = {}) {
  const src = String(sql ?? '');
  const hits = findUsages(src, name, opts);
  return hits.map((h) => {
    const before = src.slice(0, h.start);
    const line = before.split('\n').length;
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineEndRel = src.slice(h.start).indexOf('\n');
    const lineEnd = lineEndRel === -1 ? src.length : h.start + lineEndRel;
    return {
      line,
      column: h.start - lineStart + 1,
      text: src.slice(lineStart, lineEnd).trim(),
      start: h.start,
      end: h.end,
      quoted: h.quoted,
      qualified: h.qualified,
    };
  });
}

/**
 * Extract a selected sub-SELECT into a CTE.
 *
 * `SELECT * FROM (SELECT …) t` becomes `WITH name AS (SELECT …) SELECT * FROM name t`,
 * which is the readability refactor people actually want on a long query.
 *
 * Returns `{ ok, sql, reason }`. It refuses rather than guessing when the
 * selection is not a self-contained SELECT — a half-extracted query is worse
 * than none.
 */
export function extractCte(sql, start, end, cteName = 'cte') {
  const src = String(sql ?? '');
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  const selection = src.slice(from, to).trim();

  if (!selection) return { ok: false, reason: 'Nothing is selected.' };
  if (!/^\(?\s*(select|with)\b/i.test(selection)) {
    return { ok: false, reason: 'Select a complete SELECT statement to extract.' };
  }
  if (needsQuoting(cteName)) {
    return { ok: false, reason: `"${cteName}" is not a usable name for a CTE.` };
  }

  // Strip one layer of wrapping parens so the CTE body is not double-wrapped.
  let body = selection;
  if (body.startsWith('(') && body.endsWith(')') && balanced(body.slice(1, -1))) {
    body = body.slice(1, -1).trim();
  }
  if (!balanced(body)) return { ok: false, reason: 'The selection has unbalanced parentheses.' };

  const rest = (src.slice(0, from) + cteName + src.slice(to)).trim();

  // If the query already has a WITH, add to it rather than nesting a second one.
  const masked = maskForRefactor(rest);
  const withAt = /^\s*with\b/i.exec(masked);
  if (withAt) {
    const insertAt = rest.toLowerCase().indexOf('with') + 4;
    return {
      ok: true,
      sql: `${rest.slice(0, insertAt)} ${cteName} AS (\n${indent(body)}\n),${rest.slice(insertAt)}`,
    };
  }

  return { ok: true, sql: `WITH ${cteName} AS (\n${indent(body)}\n)\n${rest}` };
}

function indent(text, pad = '  ') {
  return String(text).split('\n').map((l) => pad + l).join('\n');
}

function balanced(text) {
  const masked = maskForRefactor(text);
  let d = 0;
  for (const c of masked) {
    if (c === '(') d++;
    else if (c === ')') { d--; if (d < 0) return false; }
  }
  return d === 0;
}

/**
 * Table aliases declared in a script: `FROM orders o` / `JOIN x AS y`.
 * Used so a rename of the table also offers to update its alias sites.
 */
export function findAliases(sql) {
  const masked = maskForRefactor(String(sql ?? ''));
  const out = [];
  const re = /\b(?:from|join)\s+([a-zA-Z_][\w$]*(?:\s*\.\s*[a-zA-Z_][\w$]*)?)\s+(?:as\s+)?([a-zA-Z_][\w$]*)\b/gi;
  let m;
  const KEYWORDS = new Set(['on', 'where', 'group', 'order', 'having', 'limit', 'join', 'inner',
    'left', 'right', 'full', 'cross', 'union', 'set', 'using', 'natural', 'outer']);
  while ((m = re.exec(masked)) !== null) {
    const alias = m[2];
    // "FROM orders WHERE" would otherwise read WHERE as the alias.
    if (KEYWORDS.has(alias.toLowerCase())) continue;
    out.push({ table: m[1].replace(/\s+/g, ''), alias, offset: m.index });
  }
  return out;
}

/**
 * sqlFormat.js — dependency-free SQL pretty-printer.
 *
 * `formatSql()` uppercases SQL keywords, puts major clauses on their own lines,
 * indents the select-list and boolean conditions, and normalises whitespace —
 * while preserving string literals ('...' with '' escapes), comments (-- line
 * and block) and quoted identifiers ("...", `...`, [...]) EXACTLY (never uppercased or
 * reflowed inside them).
 *
 * Idempotent by construction: every run first masks literals/comments, then
 * collapses all whitespace to single spaces. So re-formatting already-formatted
 * SQL canonicalises to the same intermediate form and yields identical output.
 * (The transform only ever inserts/removes whitespace and changes keyword case —
 * both erased by the canonical step — and never adds or drops other tokens.)
 */

// Private-use-area sentinels so masking never collides with real SQL and never
// trips ESLint's no-control-regex (unlike NUL / \x01 control chars).
const PH_OPEN = '';      // placeholder open  ⟨
const PH_CLOSE = '';     // placeholder close ⟩
const NL_MARK = '';      // "hard line break" after a -- line comment

const PH_RE = new RegExp(PH_OPEN + '(\\d+)' + PH_CLOSE, 'g');

// Genuine SQL reserved words we uppercase. Deliberately excludes ambiguous
// common column names (name, status, value, type, …) so identifiers stay intact.
const KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BETWEEN', 'BY', 'CASE', 'CAST',
  'COLUMN', 'CONSTRAINT', 'CREATE', 'CROSS', 'DEFAULT', 'DELETE', 'DESC',
  'DISTINCT', 'DROP', 'ELSE', 'END', 'EXCEPT', 'EXISTS', 'FALSE', 'FOREIGN',
  'FROM', 'FULL', 'GROUP', 'HAVING', 'ILIKE', 'IN', 'INDEX', 'INNER', 'INSERT',
  'INTERSECT', 'INTO', 'IS', 'JOIN', 'KEY', 'LEFT', 'LIKE', 'LIMIT', 'NOT',
  'NULL', 'OFFSET', 'ON', 'OR', 'ORDER', 'OUTER', 'OVER', 'PARTITION',
  'PRIMARY', 'REFERENCES', 'RETURNING', 'RIGHT', 'SELECT', 'SET', 'TABLE',
  'THEN', 'TRUE', 'UNION', 'UPDATE', 'USING', 'VALUES', 'VIEW', 'WHEN',
  'WHERE', 'WITH', 'WITHIN',
]);

// Clause leads that each begin a new line. Order-independent: the matcher sorts
// by length so multi-word leads win over their prefixes (LEFT JOIN over JOIN,
// UNION ALL over UNION, DELETE FROM over FROM).
const CLAUSE_LEADS = [
  'SELECT', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'FROM',
  'LEFT OUTER JOIN', 'RIGHT OUTER JOIN', 'FULL OUTER JOIN',
  'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'FULL JOIN', 'CROSS JOIN', 'JOIN',
  'WHERE', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET',
  'UNION ALL', 'UNION', 'ON',
];

const LEAD_RE = new RegExp(
  '\\b(?:' +
    CLAUSE_LEADS.slice().sort((a, b) => b.length - a.length)
      .map((k) => k.replace(/ /g, '\\s+')).join('|') +
  ')\\b',
  'gi',
);

const SELECT_HEAD_RE = /^SELECT(?:\s+(?:DISTINCT|ALL))?\b/i;
const BOOL_HEAD_RE = /^(?:WHERE|HAVING|ON)\b/i;

/**
 * Replace strings, comments and quoted identifiers with opaque placeholders so
 * the rest of the pipeline can freely reflow/uppercase the surrounding code.
 * Line comments additionally emit a NL_MARK so following tokens can never be
 * swallowed onto the comment's line.
 * @returns {{ masked: string, masks: string[] }}
 */
function mask(sql) {
  const masks = [];
  let out = '';
  let i = 0;
  const n = sql.length;
  const put = (text, tail) => {
    out += PH_OPEN + masks.length + PH_CLOSE + (tail || '');
    masks.push(text);
  };
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (c === '-' && d === '-') {                 // -- line comment
      let j = i + 2;
      while (j < n && sql[j] !== '\n') j++;
      put(sql.slice(i, j), NL_MARK);
      i = j;
    } else if (c === '/' && d === '*') {          // /* block comment */
      let j = i + 2;
      while (j < n && !(sql[j] === '*' && sql[j + 1] === '/')) j++;
      j = Math.min(n, j + 2);
      put(sql.slice(i, j));
      i = j;
    } else if (c === "'") {                        // 'string' with '' escape
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { j += 2; continue; }
          j++; break;
        }
        j++;
      }
      put(sql.slice(i, j));
      i = j;
    } else if (c === '"') {                        // "quoted ident" with "" escape
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') { j += 2; continue; }
          j++; break;
        }
        j++;
      }
      put(sql.slice(i, j));
      i = j;
    } else if (c === '[' && /[A-Za-z_]/.test(d) && !/[\w\])]/.test(sql[i - 1] ?? '')) { // [mssql ident], not x[1]
      const end = sql.indexOf(']', i);
      const j = end < 0 ? n : end + 1;
      put(sql.slice(i, j));
      i = j;
    } else if (c === '`') {                        // `mysql ident`
      let j = i + 1;
      while (j < n && sql[j] !== '`') j++;
      j = Math.min(n, j + 1);
      put(sql.slice(i, j));
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return { masked: out, masks };
}

function unmask(code, masks) {
  return code.replace(PH_RE, (_, n) => masks[Number(n)]);
}

// Count real parentheses (placeholders carry none — they were masked out).
function countChar(s, ch) {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n++;
  return n;
}

// Split on commas at paren depth 0, keeping each item's trailing comma.
function splitCommasTopLevel(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) { parts.push(s.slice(start, i + 1)); start = i + 1; }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p.length);
}

// Split boolean conditions on AND / OR at paren depth 0. The first element is
// the leading predicate; each subsequent element starts with AND/OR.
function splitBoolTopLevel(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '(') { depth++; i++; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); i++; continue; }
    if (depth === 0 && (i === 0 || /\s/.test(s[i - 1]))) {
      const m = /^(AND|OR)\b/i.exec(s.slice(i));
      if (m) {
        if (i > start) parts.push(s.slice(start, i).trim());
        start = i;
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  parts.push(s.slice(start).trim());
  return parts.filter((p) => p.length);
}

// Turn one clause line into indented sub-lines ({ rel, text }).
function renderClauseLine(line) {
  const sel = SELECT_HEAD_RE.exec(line);
  if (sel) {
    const head = sel[0].trim();
    const body = line.slice(sel[0].length).trim();
    if (!body) return [{ rel: 0, text: head }];
    const cols = splitCommasTopLevel(body);
    if (cols.length <= 1) return [{ rel: 0, text: `${head} ${body}` }];
    return [{ rel: 0, text: head }, ...cols.map((c) => ({ rel: 1, text: c }))];
  }
  const boolM = BOOL_HEAD_RE.exec(line);
  if (boolM) {
    const head = boolM[0];
    const body = line.slice(head.length).trim();
    if (!body) return [{ rel: 0, text: head }];
    const preds = splitBoolTopLevel(body);
    if (preds.length <= 1) return [{ rel: 0, text: `${head} ${body}` }];
    return [
      { rel: 0, text: `${head} ${preds[0]}` },
      ...preds.slice(1).map((p) => ({ rel: 1, text: p })),
    ];
  }
  return [{ rel: 0, text: line }];
}

// Assemble clause lines with paren-depth base indentation + per-clause breaks.
function assemble(code, unit) {
  const lines = code.split('\n').map((l) => l.trim()).filter((l) => l.length);
  const out = [];
  let depth = 0;
  for (const line of lines) {
    const leadClose = (line.match(/^\)+/) || [''])[0].length;
    const base = Math.max(0, depth - leadClose);
    for (const sub of renderClauseLine(line)) {
      out.push(unit.repeat(base + sub.rel) + sub.text);
    }
    depth = Math.max(0, depth + countChar(line, '(') - countChar(line, ')'));
  }
  return out.join('\n');
}

/**
 * Format a SQL string.
 * @param {string} sql
 * @param {{ uppercaseKeywords?: boolean, indent?: number }} [opts]
 * @returns {string}
 */
export function formatSql(sql, opts = {}) {
  const { uppercaseKeywords = true, indent = 2 } = opts;
  const src = sql == null ? '' : String(sql);
  if (!src.trim()) return '';

  const unit = ' '.repeat(Math.max(0, indent));
  const { masked, masks } = mask(src);

  // Canonical form: collapse every whitespace run to one space (NL_MARK and
  // placeholders are non-whitespace, so they survive), then tidy the marks.
  let code = masked.replace(/\s+/g, ' ').trim();
  code = code.replace(new RegExp(` *${NL_MARK} *`, 'g'), NL_MARK);

  // Uppercase reserved words only (placeholders/marks contain no letters).
  if (uppercaseKeywords) {
    code = code.replace(/[A-Za-z_][A-Za-z0-9_$]*/g, (w) => (
      KEYWORDS.has(w.toUpperCase()) ? w.toUpperCase() : w
    ));
  }

  // Break before each clause lead, then realise line-comment marks.
  code = code.replace(LEAD_RE, (m) => `\n${m}`);
  code = code.split(NL_MARK).join('\n');
  code = code.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{2,}/g, '\n').trim();

  code = assemble(code, unit);
  return unmask(code, masks);
}

export default formatSql;

/**
 * sqlInspect.js — inspections for SQL in the editor, with quick-fixes.
 *
 * The editor highlights and autocompletes but never says "this is going to hurt
 * you". DataGrip's inspections are the difference: they catch the mistakes that
 * are still valid SQL — an UPDATE with no WHERE, a cross join written by
 * accident, `SELECT *` in something you will paste into code, a LIKE that
 * cannot use an index.
 *
 * Pure and schema-aware-optional: pass the relational model to get the checks
 * that need it (unknown table, unknown column), omit it for the rest.
 *
 * Deliberately NOT a SQL parser. A parser here would be wrong for some dialect
 * and would then flag valid code, which is worse than missing a warning. These
 * are lexical checks over a string with comments and literals masked out, so
 * `-- update without where` in a comment is never reported.
 */

export const SEVERITY = { error: 3, warning: 2, info: 1 };

/**
 * Blank out comments and string literals so a keyword inside them is never
 * matched, while keeping the string the same LENGTH — offsets stay valid, so a
 * finding can point at the real character in the editor.
 */
export function maskLiterals(sql) {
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
    // PostgreSQL dollar-quoting: $$ … $$ or $tag$ … $tag$. Without this a
    // function body's semicolons look like statement separators, so a script
    // containing a PL/pgSQL function was split into broken fragments and each
    // fragment was sent to the server on its own.
    //
    // A tag must start with a letter or underscore, which is what keeps the
    // positional parameters $1, $2 from being read as an opening delimiter.
    if (c === '$') {
      const open = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
      if (open) {
        const delim = open[0];
        const end = src.indexOf(delim, i + delim.length);
        // Unterminated: mask to the end rather than leaving the body live,
        // because a half-typed function must not read as runnable statements.
        const stop = end === -1 ? src.length : end + delim.length;
        while (i < stop) { if (src[i] !== '\n') out[i] = ' '; i++; }
        continue;
      }
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      out[i] = ' ';
      i++;
      while (i < src.length) {
        if (src[i] === quote && src[i + 1] === quote) { out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
        if (src[i] === quote) { out[i] = ' '; i++; break; }
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

/**
 * Split on commas that are not inside parentheses. Input is already masked.
 *
 * Empty parts are KEPT. The input is masked, so a string literal has already
 * become blanks: dropping empties counted `VALUES ('x,y', 2)` as one value and
 * reported a mismatch that was not there. A false warning on correct SQL is
 * worse than no warning, because it teaches people to ignore the panel.
 * Only a wholly empty group — `()` — has no parts.
 */
export function splitTopLevel(text) {
  if (!String(text).trim()) return [];
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of String(text)) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim());
}

/** The contents of the balanced parenthesised group that starts at `open`. */
export function readGroup(text, open) {
  if (text[open] !== '(') return '';
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

/** Split into statements on top-level semicolons, keeping each one's offset. */
export function splitStatements(sql) {
  const src = String(sql);
  const masked = maskLiterals(src);
  const out = [];

  // The offset must point at the statement's first real character, not at the
  // whitespace after the previous ";". Otherwise a finding on line 4 reports as
  // line 1, because the offset lands on the newline that precedes it.
  const push = (from, to) => {
    const raw = src.slice(from, to);
    if (!raw.trim()) return;
    const lead = raw.length - raw.trimStart().length;
    out.push({
      text: raw.slice(lead),
      masked: masked.slice(from + lead, to),
      offset: from + lead,
    });
  };

  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== ';') continue;
    push(start, i);
    start = i + 1;
  }
  push(start, src.length);
  return out;
}

const lineOf = (sql, offset) => String(sql).slice(0, offset).split('\n').length;

/** First index of a case-insensitive keyword as a whole word, or -1. */
function findWord(masked, word, from = 0) {
  const re = new RegExp(`\\b${word}\\b`, 'i');
  const m = re.exec(masked.slice(from));
  return m ? from + m.index : -1;
}

const has = (masked, word) => findWord(masked, word) !== -1;

/**
 * Inspect one script.
 *
 * @param {string} sql
 * @param {object} [opts] { model, dialect }
 * @returns {Array<{id,severity,message,why,line,offset,length,statement,fix?}>}
 *   `fix` is `{ label, apply(sql) -> string }` when a mechanical fix exists.
 */
export function inspectSql(sql, opts = {}) {
  const src = String(sql ?? '');
  if (!src.trim()) return [];
  const findings = [];
  const model = opts.model || null;

  const known = buildKnown(model);

  for (const stmt of splitStatements(src)) {
    const m = stmt.masked;
    const add = (f) => findings.push({
      ...f,
      line: lineOf(src, stmt.offset + (f.offset ?? 0)),
      offset: stmt.offset + (f.offset ?? 0),
      statement: stmt.text.trim().slice(0, 90),
    });

    const isUpdate = /^\s*update\b/i.test(m);
    const isDelete = /^\s*delete\b/i.test(m);
    const isSelect = /^\s*(select|with)\b/i.test(m);

    // ── the one that actually loses data ─────────────────────────────────────
    if ((isUpdate || isDelete) && !has(m, 'where')) {
      add({
        id: 'no-where',
        severity: 'error',
        message: `${isUpdate ? 'UPDATE' : 'DELETE'} with no WHERE — this affects every row in the table.`,
        why: 'Valid SQL, and the single most common way to lose a table. If you meant every row, say so explicitly with WHERE 1=1.',
        length: 6,
        fix: {
          label: 'Add WHERE 1=1 to say "yes, every row"',
          apply: (text) => text.replace(stmt.text, `${stmt.text.trimEnd()} WHERE 1=1`),
        },
      });
    }

    // ── DDL that drops things ────────────────────────────────────────────────
    if (/^\s*drop\s+(table|database|schema)\b/i.test(m)) {
      add({
        id: 'drop-object',
        severity: 'warning',
        message: 'DROP removes the object and its data permanently.',
        why: 'There is no undo. Consider renaming instead, so the data is still there if this turns out to be wrong.',
        length: 4,
      });
    }
    if (/^\s*truncate\b/i.test(m)) {
      add({
        id: 'truncate',
        severity: 'warning',
        message: 'TRUNCATE empties the table and usually cannot be rolled back.',
        why: 'Unlike DELETE, most engines do not log TRUNCATE row by row, so a transaction may not save you.',
        length: 8,
      });
    }

    // ── the accidental cross join ────────────────────────────────────────────
    // INSERT whose column list and value list are different lengths. The
    // engine rejects it, but only after a round trip and with a message that
    // names a position rather than the two counts. Counted lexically on the
    // MASKED text, so a comma inside a string literal or inside a function
    // call's own argument list does not inflate either side.
    const insHead = /^\s*insert\s+into\s+[^(]*\(/i.exec(m);
    if (insHead) {
      const colOpen = insHead[0].length - 1;
      const cols = splitTopLevel(readGroup(m, colOpen));
      const afterCols = m.indexOf(')', colOpen);
      const valuesAt = afterCols === -1 ? -1 : m.toLowerCase().indexOf('values', afterCols);
      if (valuesAt !== -1) {
        const valOpen = m.indexOf('(', valuesAt);
        if (valOpen !== -1) {
          const vals = splitTopLevel(readGroup(m, valOpen));
          if (cols.length && vals.length && cols.length !== vals.length) {
            add({
              id: 'insert-arity',
              severity: 'error',
              offset: 0,
              message: `INSERT lists ${cols.length} column${cols.length === 1 ? '' : 's'} but ${vals.length} value${vals.length === 1 ? '' : 's'}.`,
              why: 'The engine will reject this, but its error names a position rather than the two counts. The lists must be the same length, in the same order.',
              length: 6,
            });
          }
        }
      }
    }

    if (isSelect) {
      const fromIdx = findWord(m, 'from');
      if (fromIdx !== -1) {
        const clause = m.slice(fromIdx, hasClauseEnd(m, fromIdx));
        // "FROM a, b" with no WHERE joining them multiplies the two tables.
        if (clause.includes(',') && !has(m, 'where') && !has(m, 'join')) {
          add({
            id: 'cross-join',
            severity: 'warning',
            offset: fromIdx,
            message: 'Comma-separated tables with no WHERE — this is a cross join.',
            why: 'Every row of each table is paired with every row of the other. Two 10,000-row tables give 100 million rows.',
            length: 4,
          });
        }
      }

      if (/\bselect\s+\*/i.test(m)) {
        const at = m.search(/\bselect\s+\*/i);
        add({
          id: 'select-star',
          severity: 'info',
          offset: at,
          message: 'SELECT * returns whatever columns exist today.',
          why: 'Fine while exploring. In saved code it breaks the day someone adds or reorders a column, and it moves data you do not use.',
          length: 8,
        });
      }

      // ORDER BY without LIMIT on a plain SELECT: sorts the whole table to show
      // you the first screenful.
      if (has(m, 'order') && !/\b(limit|top|fetch|offset)\b/i.test(m)) {
        add({
          id: 'order-without-limit',
          severity: 'info',
          offset: findWord(m, 'order'),
          message: 'ORDER BY with no LIMIT sorts every matching row.',
          why: 'The grid only shows a screenful, but the database still sorts the whole result first.',
          length: 5,
          fix: {
            label: 'Add LIMIT 100',
            apply: (text) => text.replace(stmt.text, `${stmt.text.trimEnd()} LIMIT 100`),
          },
        });
      }
    }

    // ── things that quietly stop using an index ──────────────────────────────
    const leadingWildcard = /\blike\s+'%/i.exec(stmt.text);
    if (leadingWildcard) {
      add({
        id: 'leading-wildcard',
        severity: 'info',
        offset: leadingWildcard.index,
        message: "LIKE '%…' cannot use a normal index.",
        why: 'A B-tree index is ordered by the start of the value, so a leading wildcard forces a full scan. Full-text search or a trigram index is the fix if this is hot.',
        length: 4,
      });
    }

    const notEqualsNull = /(?:<>|!=|=)\s*null\b/i.exec(m);
    if (notEqualsNull) {
      add({
        id: 'equals-null',
        severity: 'error',
        offset: notEqualsNull.index,
        message: '= NULL / <> NULL never matches anything.',
        why: 'NULL means unknown, and nothing equals unknown — not even NULL. Use IS NULL or IS NOT NULL.',
        length: notEqualsNull[0].length,
        fix: {
          label: 'Use IS NULL / IS NOT NULL',
          apply: (text) => text.replace(/(<>|!=)\s*null\b/gi, 'IS NOT NULL').replace(/=\s*null\b/gi, 'IS NULL'),
        },
      });
    }

    // ── schema-aware checks, only when a model was supplied ──────────────────
    if (known) {
      for (const ref of tableRefs(m)) {
        if (!known.tables.has(ref.name.toLowerCase())) {
          const near = nearest(ref.name, [...known.tables]);
          add({
            id: 'unknown-table',
            severity: 'error',
            offset: ref.offset,
            message: `No table called "${ref.name}" in this database.`,
            why: near ? `Did you mean "${near}"?` : 'Check the schema name, or refresh the object list if it was just created.',
            length: ref.name.length,
            ...(near ? {
              fix: {
                label: `Change to "${near}"`,
                apply: (text) => text.replace(new RegExp(`\\b${ref.name}\\b`), near),
              },
            } : {}),
          });
        }
      }
    }
  }

  return findings.sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity] || a.offset - b.offset);
}

/** End of the FROM clause: the next major keyword, or the end of the statement. */
function hasClauseEnd(masked, from) {
  const rest = masked.slice(from + 4);
  const m = /\b(where|group|order|having|limit|union|join)\b/i.exec(rest);
  return m ? from + 4 + m.index : masked.length;
}

/** Table names following FROM / JOIN / UPDATE / INTO. */
export function tableRefs(masked) {
  const out = [];
  const re = /\b(?:from|join|update|into)\s+([a-zA-Z_][\w$]*)(?:\s*\.\s*([a-zA-Z_][\w$]*))?/gi;
  let m;
  while ((m = re.exec(masked)) !== null) {
    // schema.table → the table is the second capture
    const name = m[2] || m[1];
    const offset = m.index + m[0].lastIndexOf(name);
    out.push({ name, offset, qualified: !!m[2] });
  }
  return out;
}

function buildKnown(model) {
  if (!model) return null;
  const tables = new Set();
  const columns = new Map();
  const all = model.tables
    || (model.schemas || []).flatMap((s) => [...(s.tables || []), ...(s.views || [])]);
  for (const t of all || []) {
    if (!t?.name) continue;
    tables.add(String(t.name).toLowerCase());
    columns.set(String(t.name).toLowerCase(), new Set((t.columns || []).map((c) => String(c.name).toLowerCase())));
  }
  return tables.size ? { tables, columns } : null;
}

/** Closest candidate by edit distance, if it is close enough to be worth naming. */
export function nearest(word, candidates) {
  const w = String(word).toLowerCase();
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = editDistance(w, c);
    if (d < bestD) { bestD = d; best = c; }
  }
  // A suggestion that is more than a third wrong is noise, not help.
  return best && bestD <= Math.max(1, Math.floor(w.length / 3)) ? best : null;
}

export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

/** Apply one finding's quick-fix, returning the new script. */
export function applyFix(sql, finding) {
  if (!finding?.fix?.apply) return sql;
  return finding.fix.apply(String(sql));
}

/** Counts for a status line. */
export function summarize(findings) {
  const n = { error: 0, warning: 0, info: 0 };
  for (const f of findings || []) n[f.severity] = (n[f.severity] || 0) + 1;
  return n;
}

/**
 * The inspections that should stop the Run button, not just colour a gutter.
 *
 * These checks already existed but were advisory: the panel listed "DELETE with
 * no WHERE" while the statement ran anyway, which is the one case where a
 * warning after the fact is worth nothing. Returned as findings so the caller
 * can show exactly which statement is the problem.
 *
 * Deliberately narrow. `select-star` and `leading-wildcard` are style; they
 * must never interrupt, because a confirmation people see every run is a
 * confirmation they stop reading.
 */
export const DESTRUCTIVE_IDS = new Set(['no-where', 'drop-object', 'truncate']);

export function destructiveRisks(sql, opts = {}) {
  return inspectSql(sql, opts).filter((f) => DESTRUCTIVE_IDS.has(f.id));
}

/** One line per risk, for the confirmation body. */
export function describeRisks(risks) {
  return (risks || []).map((r) => `• ${r.message}\n    ${r.statement}`).join('\n\n');
}

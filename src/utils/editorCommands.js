/**
 * editorCommands.js — the decidable half of the SQL editor's commands.
 *
 * Everything here is a pure function over a document string, so the part that
 * can be wrong is testable without CodeMirror, a DOM or a server. The editor
 * component is left with "read the doc, call one of these, dispatch the
 * result", which is the part that cannot be unit-tested anyway.
 *
 * Why these live together rather than next to CodeMirror: a selection that
 * silently runs the WHOLE script, or a replace that escapes the range it was
 * scoped to, are data-loss bugs. They deserve tests that do not need a browser.
 */

import { maskLiterals, splitStatements } from './sqlInspect.js';

/* ───────────────────────── run the selection ───────────────────────── */

/**
 * What a Run should actually execute.
 *
 * With a selection, ONLY the selected text — the failure this prevents is
 * selecting one statement out of a twenty-statement migration, pressing Run,
 * and watching all twenty go to production.
 *
 * A selection that holds nothing runnable (whitespace, or only comments) falls
 * back to the whole document rather than refusing: a stray drag must not turn
 * Run into a no-op, because the user would just press it again.
 *
 * @param {string} doc
 * @param {{from:number,to:number}} [sel]
 * @returns {string}
 */
export function textToRun(doc, sel) {
  const src = String(doc ?? '');
  const from = Math.max(0, Math.min(src.length, sel?.from ?? 0));
  const to = Math.max(0, Math.min(src.length, sel?.to ?? 0));
  if (from === to) return src.trim();
  const picked = src.slice(Math.min(from, to), Math.max(from, to));
  // Masked, so a selection of nothing but `-- a comment` counts as empty.
  if (!maskLiterals(picked).trim()) return src.trim();
  return picked.trim();
}

/* ───────────────────────── moving things ───────────────────────── */

/**
 * Swap a line with its neighbour.
 *
 * @param {string} doc
 * @param {number} lineIndex 0-based
 * @param {-1|1} dir
 * @returns {{doc:string,newLineIndex:number}} unchanged at the document edges
 */
export function moveLine(doc, lineIndex, dir) {
  const lines = String(doc ?? '').split('\n');
  const i = lineIndex;
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || i >= lines.length || j < 0 || j >= lines.length) {
    return { doc: String(doc ?? ''), newLineIndex: Math.max(0, Math.min(lines.length - 1, i)) };
  }
  const next = lines.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return { doc: next.join('\n'), newLineIndex: j };
}

/** Character offset of the start of a 0-based line — where to put the caret. */
export function lineStart(doc, lineIndex) {
  const lines = String(doc ?? '').split('\n');
  let at = 0;
  for (let i = 0; i < lineIndex && i < lines.length; i += 1) at += lines[i].length + 1;
  return at;
}

/**
 * Swap the statement containing `offset` with its neighbour.
 *
 * Only the statement BODIES move; the semicolons and the whitespace between
 * them stay where they are. Moving the separators too is what turns
 * `a;\nb;` into `b;a;\n` and loses the formatting the author chose.
 *
 * @param {string} doc
 * @param {number} offset caret position
 * @param {-1|1} dir
 * @returns {{doc:string,newOffset:number}} unchanged when there is no neighbour
 */
export function moveStatement(doc, offset, dir) {
  const src = String(doc ?? '');
  const stmts = splitStatements(src);
  const unchanged = { doc: src, newOffset: offset };
  if (stmts.length < 2) return unchanged;

  // The statement the caret is in, or the last one that starts before it — a
  // caret sitting on the semicolon or in the gap still belongs to the statement
  // above it, which is where the user thinks they are.
  let idx = stmts.findIndex((s) => offset >= s.offset && offset <= s.offset + s.text.length);
  if (idx === -1) {
    for (let k = 0; k < stmts.length; k += 1) if (stmts[k].offset <= offset) idx = k;
  }
  if (idx === -1) idx = 0;

  const other = idx + (dir < 0 ? -1 : 1);
  if (other < 0 || other >= stmts.length) return unchanged;

  const [a, b] = idx < other ? [stmts[idx], stmts[other]] : [stmts[other], stmts[idx]];
  const aEnd = a.offset + a.text.length;
  const bEnd = b.offset + b.text.length;
  const nextDoc = src.slice(0, a.offset) + b.text + src.slice(aEnd, b.offset) + a.text + src.slice(bEnd);

  // Where the statement the user was standing in ended up.
  const newOffset = idx < other
    ? a.offset + b.text.length + (b.offset - aEnd)   // moved down: it now sits where b was
    : a.offset;                                      // moved up: it now starts where a did
  return { doc: nextDoc, newOffset };
}

/* ───────────────────────── find / replace ───────────────────────── */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replace inside ONE range and nowhere else.
 *
 * The range is sliced out first and the pattern is run against the slice, which
 * is what makes "replace in selection" actually mean it: a greedy `.*` or a `$`
 * anchor cannot reach past `to`, because the text past `to` is not there to
 * match. Doing it the other way — matching the whole document and filtering by
 * index — is where "replace in selection" quietly edits the rest of the file.
 *
 * @param {string} doc
 * @param {{from:number,to:number}} range
 * @param {string} find
 * @param {string} replace
 * @param {{regex?:boolean,caseSensitive?:boolean}} [opts]
 * @returns {{doc:string,count:number,error?:string}}
 */
export function replaceInRange(doc, range, find, replace, opts = {}) {
  const src = String(doc ?? '');
  const from = Math.max(0, Math.min(src.length, range?.from ?? 0));
  const to = Math.max(from, Math.min(src.length, range?.to ?? src.length));
  const needle = String(find ?? '');
  if (!needle) return { doc: src, count: 0 };

  let re;
  try {
    re = new RegExp(opts.regex ? needle : escapeRe(needle), opts.caseSensitive ? 'g' : 'gi');
  } catch (e) {
    // A half-typed regex is the normal state of the box while someone types it.
    // Reporting it beats throwing out of a keystroke handler.
    return { doc: src, count: 0, error: e.message };
  }

  const slice = src.slice(from, to);
  let count = 0;
  const replaced = slice.replace(re, (...args) => {
    const match = args[0];
    // A zero-length match (`a*`, `^`) would otherwise insert the replacement
    // between every character. Left alone and not counted.
    if (match === '') return match;
    count += 1;
    if (opts.regex) {
      // $1 … $9 and $& come from the match; anything else is literal.
      const groups = args.slice(1, -2);
      return String(replace ?? '').replace(/\$(\d|&|\$)/g, (_, k) => {
        if (k === '$') return '$';
        if (k === '&') return match;
        return groups[Number(k) - 1] ?? '';
      });
    }
    return String(replace ?? '');
  });

  if (!count) return { doc: src, count: 0 };
  return { doc: src.slice(0, from) + replaced + src.slice(to), count };
}

/* ───────────────────────── paste from code ───────────────────────── */

const SIMPLE_ESCAPES = { n: '\n', r: '\r', t: '\t', 0: '\0', '\\': '\\', "'": "'", '"': '"', '`': '`' };

/**
 * Does this text open with a host-language string literal?
 *
 * This guard is the whole reason unquoteCode is safe to point at a selection.
 * Ordinary SQL is full of quoted literals — `WHERE name = 'abc'` — and a
 * function that keeps only the quoted parts would reduce that to `abc`. So the
 * text has to LOOK like a pasted expression: a literal, optionally behind an
 * assignment (`String sql =`) or a call (`cursor.execute(`).
 */
export function looksLikeCodeString(text) {
  const t = String(text ?? '').trim();
  const body = t
    .replace(/^[\w$.\s]*=\s*/, '')      // String sql =  /  var q =
    .replace(/^[\w$.]+\(\s*/, '');      // cursor.execute(  /  conn.query(
  return /^(@|[rRbBuUfF]{1,2})?["']/.test(body);
}

/**
 * Turn a string literal pasted out of source code back into plain SQL.
 *
 * Handles what people actually paste:
 *   Java / C#   "SELECT * " + "FROM users WHERE id = " + id
 *   C# verbatim @"SELECT * FROM ""order"""
 *   Python      """SELECT *\nFROM users""" and implicit "a" "b" concatenation
 *   escapes     \n \t \" \' \\
 *
 * The interpolated expressions between literals become `?`. Dropping them
 * instead would produce `WHERE id =  AND x`, which is broken SQL that still
 * looks plausible — a placeholder says plainly that a value belonged there.
 *
 * Text that is not a pasted literal comes back unchanged, so running this on
 * plain SQL — which has quoted literals of its own — is a no-op.
 *
 * @param {string} text
 * @returns {string}
 */
export function unquoteCode(text) {
  const src = String(text ?? '');
  if (!looksLikeCodeString(src)) return src;
  const parts = [];      // { literal: boolean, value: string }
  let i = 0;
  let found = false;

  const unescape = (body) => body.replace(/\\(u\{?[0-9a-fA-F]+\}?|x[0-9a-fA-F]{2}|.)/gs, (m, esc) => {
    if (esc[0] === 'u' || esc[0] === 'x') {
      const hex = esc.replace(/[^0-9a-fA-F]/g, '');
      const code = parseInt(hex, 16);
      return Number.isNaN(code) ? m : String.fromCodePoint(code);
    }
    return Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, esc) ? SIMPLE_ESCAPES[esc] : esc;
  });

  while (i < src.length) {
    // Raw / verbatim prefixes: @"…" (C#), r"…" / rb"…" (Python). Backslashes
    // inside these are data, so they must not be unescaped.
    const rawPrefix = /^(@|[rRbBuUfF]{1,2})(?=["'])/.exec(src.slice(i));
    const q = src[i + (rawPrefix ? rawPrefix[0].length : 0)];

    if (q === '"' || q === "'") {
      const start = i;
      i += rawPrefix ? rawPrefix[0].length : 0;
      const raw = !!rawPrefix;
      const triple = src.slice(i, i + 3) === q.repeat(3);
      const delim = triple ? q.repeat(3) : q;
      i += delim.length;
      let body = '';
      let closed = false;
      while (i < src.length) {
        if (!raw && src[i] === '\\' && i + 1 < src.length) { body += src.slice(i, i + 2); i += 2; continue; }
        // C# verbatim doubles the quote to escape it: @"a ""b""".
        if (raw && !triple && src[i] === q && src[i + 1] === q) { body += q; i += 2; continue; }
        if (src.startsWith(delim, i)) { i += delim.length; closed = true; break; }
        body += src[i];
        i += 1;
      }
      if (!closed) {
        // Unterminated: treat the opener as ordinary text rather than
        // swallowing the rest of the paste.
        parts.push({ literal: false, value: src.slice(start) });
        i = src.length;
        break;
      }
      found = true;
      parts.push({ literal: true, value: raw ? body : unescape(body) });
      continue;
    }
    parts.push({ literal: false, value: src[i] });
    i += 1;
  }

  if (!found) return src;

  // Glue the literals together. Whatever sat between two of them was code: if
  // it names anything (`+ id +`) a value belonged there and becomes `?`; if it
  // is only `+` and whitespace it was just a line break in the source.
  // Both halves matter: a concatenation operator says the gap is joining
  // something on, and a name says that something was a value rather than a line
  // break. `, params)` — the bind list of execute() — has neither and is left
  // alone, which is why the trailing gap is checked the same way.
  const heldAValue = (gap) => /[+.&|%]/.test(gap) && /[A-Za-z_$][\w$]*/.test(gap);
  let out = '';
  let gap = '';
  let seen = false;
  for (const part of parts) {
    if (part.literal) {
      if (seen && heldAValue(gap)) out += '?';
      out += part.value;
      seen = true;
      gap = '';
    } else if (seen) {
      gap += part.value;
    }
  }
  // Trailing interpolation: `"… WHERE id = " + id;` must not end mid-predicate.
  if (heldAValue(gap)) out += '?';
  return out.trim();
}

/* ───────────────────────── DDL detection ───────────────────────── */

const DDL_VERBS = new Set(['CREATE', 'DROP', 'ALTER', 'TRUNCATE']);

/**
 * Does this script change the shape of the database?
 *
 * Checked on the MASKED text so `-- drop this later` and `'ALTER'` in a string
 * never trigger a schema reload. Any statement counts: a script that creates a
 * table and then selects from it still invalidates the object list.
 */
export function isDdl(sql) {
  for (const stmt of splitStatements(String(sql ?? ''))) {
    const verb = (stmt.masked.trim().match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
    if (DDL_VERBS.has(verb)) return true;
  }
  return false;
}

/* ───────────────────────── completion ranking ───────────────────────── */

const isWordStart = (s, i) => i === 0
  || /[^A-Za-z0-9]/.test(s[i - 1])
  || (/[a-z0-9]/.test(s[i - 1]) && /[A-Z]/.test(s[i]));

/**
 * Score `candidate` against what was typed, the way an IDE's "sfu" finds
 * `select_from_users`.
 *
 * Subsequence matching, case-insensitive, with bonuses that make the obvious
 * answer win: a prefix beats a mid-word hit, a word start beats a letter in the
 * middle of a word, and a run of adjacent characters beats a scattered one.
 * Shorter candidates break ties, because `id` should outrank `identity_hash`
 * for "id".
 *
 * @returns {number|null} higher is better; null when it does not match at all
 */
export function fuzzyScore(typed, candidate) {
  const cand = String(candidate ?? '');
  const pat = String(typed ?? '');
  if (!pat) return 0;
  if (!cand) return null;

  const lowCand = cand.toLowerCase();
  const lowPat = pat.toLowerCase();

  let score = 0;
  let at = 0;
  let prev = -2;
  for (const ch of lowPat) {
    const hit = lowCand.indexOf(ch, at);
    if (hit === -1) return null;
    if (isWordStart(cand, hit)) score += 10;
    if (hit === prev + 1) score += 5;
    prev = hit;
    at = hit + 1;
  }
  if (lowCand.startsWith(lowPat)) score += 20;
  if (lowCand === lowPat) score += 30;
  // Tie-break toward the shorter name, without ever letting length alone flip a
  // real bonus (candidates here are identifiers, not sentences).
  score -= Math.min(9, cand.length * 0.1);
  return score;
}

/**
 * Rank identifiers for the completion list.
 *
 * @param {string} typed
 * @param {Array<{label:string,detail?:string}>} candidates
 * @returns {Array<{label:string,detail?:string,score:number}>}
 */
export function rankCompletions(typed, candidates) {
  const out = [];
  for (const c of candidates || []) {
    const label = typeof c === 'string' ? c : c?.label;
    if (!label) continue;
    const score = fuzzyScore(typed, label);
    if (score === null) continue;
    out.push({ ...(typeof c === 'string' ? { label } : c), score });
  }
  return out.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
}

/**
 * The table whose columns belong in a MySQL-style `INSERT INTO t SET …`.
 *
 * `INSERT … SET` is the one place the built-in SQL completion offers nothing:
 * it is not a SELECT, so there is no FROM clause to read the table out of, and
 * the columns are exactly what you are about to type.
 *
 * @returns {string|null} the table name, when the caret is inside that SET list
 */
export function insertSetTable(doc, pos) {
  const src = String(doc ?? '');
  const masked = maskLiterals(src);
  const head = masked.slice(0, Math.max(0, Math.min(masked.length, pos)));
  // The LAST INSERT before the caret, since an earlier one in the same script
  // is a different statement.
  const re = /\binsert\s+into\s+(?:[A-Za-z_][\w$]*\s*\.\s*)?([A-Za-z_][\w$]*)/gi;
  let ins = null;
  for (let m = re.exec(head); m; m = re.exec(head)) ins = m;
  if (!ins) return null;
  const rest = head.slice(ins.index + ins[0].length);
  // A semicolon means that INSERT already ended; the caret is somewhere else.
  if (rest.includes(';')) return null;
  return /\bset\b/i.test(rest) ? ins[1] : null;
}

/**
 * Qualify a table for a generated statement.
 *
 * With a default schema chosen, a table in it is written bare and a table
 * outside it is written `schema.table`. Writing every name bare is how
 * `SELECT * FROM orders` fails on SQL Server when `orders` lives in `sales`.
 */
export function qualifyTable(table, defaultSchema) {
  const name = typeof table === 'string' ? table : table?.name;
  if (!name) return '';
  const schema = typeof table === 'string' ? null : table?.schema;
  if (!schema || !defaultSchema) return name;
  return String(schema) === String(defaultSchema) ? name : `${schema}.${name}`;
}

/**
 * What the default-schema menu should offer, by WIRE PROTOCOL — never by engine
 * name, which is how Supabase and Neon once lost their Postgres behaviour here.
 *
 * MySQL has no schema namespace below the database: its `information_schema`
 * calls them schemata, but `USE db` is the only "default schema" there is, so
 * the databases ARE the schemas. SQL Server has real schemas inside a database,
 * so those come from what introspection found.
 *
 * Every other engine gets an empty list and no menu.
 */
export function defaultSchemaOptions(kind, { databases = [], tables = [] } = {}) {
  if (kind === 'mysql') return [...new Set(databases.filter(Boolean).map(String))];
  if (kind === 'mssql') {
    return [...new Set((tables || []).map((t) => t?.schema).filter(Boolean).map(String))].sort();
  }
  return [];
}

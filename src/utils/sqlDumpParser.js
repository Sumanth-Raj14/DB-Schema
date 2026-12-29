// ─────────────────────────────────────────────────────────────────────────────
//  sqlDumpParser.js — a pure, dependency-free SQL-dump parser that RECOVERS
//  FOREIGN KEYS (and primary keys, uniques, checks) from real CREATE TABLE
//  dumps (PostgreSQL / MySQL / SQL Server / generic).
//
//  The previous reverse-engineer path used `sql.match(/CREATE TABLE .../)` and
//  split the body on bare commas — which shattered `numeric(10,2)` into two
//  pieces and EXPLICITLY dropped PRIMARY/FOREIGN/CONSTRAINT lines, so every
//  relationship was lost. This module replaces that with a proper depth- and
//  quote-aware scanner.
//
//  API
//  ───
//    parseSqlDump(sql) → {
//      tables: [{
//        name, schema,
//        columns:     [{ name, type, nullable, default, isPk, isUnique, isAutoIncrement }],
//        primaryKey:  [colName, ...],
//        foreignKeys: [{ columns:[...], refSchema, refTable, refColumns:[...], onDelete, onUpdate }],
//        uniques:     [{ columns:[...] }],
//        checks:      [{ definition }],
//      }, ...]
//    }
//
//  It is intentionally framework-free and side-effect-free so it can be unit
//  tested in Node and reused on either side of the wire.
// ─────────────────────────────────────────────────────────────────────────────

/** Type words that continue a multi-word type (e.g. DOUBLE PRECISION, INT UNSIGNED). */
const TYPE_CONT = new Set(['PRECISION', 'VARYING', 'UNSIGNED', 'SIGNED', 'ZEROFILL']);

/** Keywords that, at the head of a table-body definition, mean a table constraint. */
const CONSTRAINT_KW = new Set([
  'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'KEY', 'INDEX',
  'FULLTEXT', 'SPATIAL', 'EXCLUDE', 'PERIOD',
]);

/* ── low-level span readers ─────────────────────────────────────────────── */

// Read a quoted span ('...', "...", `...`) starting at `i`, honouring doubled-
// quote escapes and (for single quotes) MySQL backslash escapes. Returns the raw
// text (quotes included) and the index just past the closing quote.
function readQuoted(s, i) {
  const q = s[i];
  const n = s.length;
  let j = i + 1;
  while (j < n) {
    const c = s[j];
    if (c === '\\' && q === "'") { j += 2; continue; }   // \' \\ etc. (MySQL)
    if (c === q) {
      if (s[j + 1] === q) { j += 2; continue; }           // doubled escape ''  ""  ``
      j++; break;                                          // closing quote
    }
    j++;
  }
  return { text: s.slice(i, j), next: j };
}

// Read a [bracketed identifier] (SQL Server) starting at `i`, honouring the `]]`
// escape. Returns the raw text and the index just past the closing bracket.
function readBracket(s, i) {
  const n = s.length;
  let j = i + 1;
  while (j < n) {
    if (s[j] === ']') {
      if (s[j + 1] === ']') { j += 2; continue; }
      j++; break;
    }
    j++;
  }
  return { text: s.slice(i, j), next: j };
}

// Cassandra, BigQuery and Hive write a type inside a type: map<text, list<int>>.
// If the `<` at `i` opens one, the index just past its `>`; otherwise 0.
const NESTED_TYPE = /\b(?:map|list|set|tuple|frozen|vector|array|struct)\s*$/i;
function typeArgsEnd(s, i) {
  if (s[i] !== '<' || !NESTED_TYPE.test(s.slice(Math.max(0, i - 12), i))) return 0;
  for (let j = i, depth = 0; j < s.length; j++) {
    if (s[j] === '<') depth++;
    else if (s[j] === '>' && --depth === 0) return j + 1;
  }
  return 0;
}

// Given `s[open] === '('`, return the balanced inner body and the index of the
// matching ')'. Respects nested parens, quotes and brackets.
function extractParenBody(s, open) {
  const n = s.length;
  let depth = 0;
  for (let i = open; i < n; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') { i = readQuoted(s, i).next - 1; continue; }
    if (c === '[') { i = readBracket(s, i).next - 1; continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return { body: s.slice(open + 1, i), end: i };
    }
  }
  return { body: s.slice(open + 1), end: n - 1 };           // unbalanced input
}

/* ── comment stripping ──────────────────────────────────────────────────── */

// Remove -- line comments, # line comments (MySQL) and /* block */ comments,
// WITHOUT touching comment-like sequences inside string/quoted-identifier spans.
function stripComments(sql) {
  const n = sql.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (c === "'" || c === '"' || c === '`') { const r = readQuoted(sql, i); out += r.text; i = r.next; continue; }
    if (c === '[') { const r = readBracket(sql, i); out += r.text; i = r.next; continue; }
    if (c === '-' && c2 === '-') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '#') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;                 // skip closing */
      out += ' ';             // keep a token boundary
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/* ── top-level splitting ────────────────────────────────────────────────── */

// Split `s` on `sep` only where paren-depth is 0 and not inside a quote/bracket.
// Preserves the original substrings (so `numeric(10,2)` survives intact).
function splitTopLevel(s, sep) {
  const parts = [];
  const n = s.length;
  let depth = 0, start = 0, i = 0;
  while (i < n) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') { i = readQuoted(s, i).next; continue; }
    if (c === '[') { i = readBracket(s, i).next; continue; }
    if (typeArgsEnd(s, i)) { i = typeArgsEnd(s, i); continue; }
    if (c === '(') { depth++; i++; continue; }
    if (c === ')') { if (depth > 0) depth--; i++; continue; }
    if (c === sep && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; i++; continue; }
    i++;
  }
  parts.push(s.slice(start));
  return parts;
}

/* ── tokenizer ──────────────────────────────────────────────────────────── */

// Tokenize a single definition/clause into { t, v[, body] } tokens.
//   t: 'word' | 'num' | 'q' (quoted) | 'bracket' | 'paren' | 'punct'
function tokenize(s) {
  const toks = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'" || c === '"' || c === '`') { const r = readQuoted(s, i); toks.push({ t: 'q', v: r.text }); i = r.next; continue; }
    if (c === '[') { const r = readBracket(s, i); toks.push({ t: 'bracket', v: r.text }); i = r.next; continue; }
    if (c === '(') { const r = extractParenBody(s, i); toks.push({ t: 'paren', v: s.slice(i, r.end + 1), body: r.body }); i = r.end + 1; continue; }
    // As an array suffix is: a part of the type before it.
    if (typeArgsEnd(s, i)) { const end = typeArgsEnd(s, i); toks.push({ t: 'bracket', v: s.slice(i, end) }); i = end; continue; }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(s[j])) j++;
      toks.push({ t: 'word', v: s.slice(i, j) });
      i = j; continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < n && /[0-9.]/.test(s[j])) j++;
      toks.push({ t: 'num', v: s.slice(i, j) });
      i = j; continue;
    }
    toks.push({ t: 'punct', v: c });
    i++;
  }
  return toks;
}

/* ── identifier helpers ─────────────────────────────────────────────────── */

// Strip surrounding quotes/brackets and un-double internal escapes.
function unquote(s) {
  const v = String(s || '').trim();
  if (v.length >= 2) {
    const a = v[0], b = v[v.length - 1];
    if (a === '"' && b === '"') return v.slice(1, -1).replace(/""/g, '"');
    if (a === '`' && b === '`') return v.slice(1, -1).replace(/``/g, '`');
    if (a === "'" && b === "'") return v.slice(1, -1).replace(/''/g, "'");
    if (a === '[' && b === ']') return v.slice(1, -1).replace(/]]/g, ']');
  }
  return v;
}

function unquoteTok(tok) {
  if (!tok) return '';
  if (tok.t === 'q' || tok.t === 'bracket') return unquote(tok.v);
  return tok.v;
}

// Read one (possibly quoted / bracketed) identifier part from raw text at `i`.
function readNamePart(s, i) {
  const c = s[i];
  if (c === '"' || c === '`') { const r = readQuoted(s, i); return { part: unquote(r.text), next: r.next }; }
  if (c === '[') { const r = readBracket(s, i); return { part: unquote(r.text), next: r.next }; }
  let j = i;
  while (j < s.length && /[A-Za-z0-9_$]/.test(s[j])) j++;
  return { part: s.slice(i, j), next: j };
}

// Parse a dotted, optionally-quoted name (db.schema.table) from raw text.
function parseQualifiedName(s, i) {
  const parts = [];
  let idx = i;
  for (;;) {
    while (idx < s.length && /\s/.test(s[idx])) idx++;
    const r = readNamePart(s, idx);
    if (r.next === idx) break;                 // nothing consumed
    parts.push(r.part);
    idx = r.next;
    let k = idx;
    while (k < s.length && /\s/.test(s[k])) k++;
    if (s[k] === '.') { idx = k + 1; continue; }
    break;
  }
  const name = parts.length ? parts[parts.length - 1] : '';
  const schema = parts.length > 1 ? parts[parts.length - 2] : null;
  return { schema, name, next: idx };
}

// Read a dotted identifier from a token stream (used after REFERENCES).
function readQualifiedFromTokens(toks, i) {
  const parts = [];
  while (toks[i] && (toks[i].t === 'word' || toks[i].t === 'q' || toks[i].t === 'bracket')) {
    parts.push(unquoteTok(toks[i])); i++;
    if (toks[i] && toks[i].t === 'punct' && toks[i].v === '.') { i++; continue; }
    break;
  }
  const name = parts.length ? parts[parts.length - 1] : '';
  const schema = parts.length > 1 ? parts[parts.length - 2] : null;
  return { schema, name, next: i };
}

// Parse a parenthesised column list body ("a, b(10) ASC, \"c\"") → ['a','b','c'].
function parseColList(body) {
  return splitTopLevel(body, ',')
    .map((s) => s.trim())
    .filter(Boolean)
    // Cassandra's partition key is a list in the list: PRIMARY KEY ((a, b), c).
    .flatMap((part) => { const t = tokenize(part); return t[0]?.t === 'paren' ? parseColList(t[0].body) : t.length ? unquoteTok(t[0]) : ''; })
    .filter(Boolean);
}

/* ── referential-action + REFERENCES parsing ────────────────────────────── */

function readAction(toks, i) {
  const tk = toks[i];
  if (!tk || tk.t !== 'word') return { action: null, next: i };
  const u = tk.v.toUpperCase();
  if (u === 'SET' && toks[i + 1] && toks[i + 1].t === 'word') return { action: 'SET ' + toks[i + 1].v.toUpperCase(), next: i + 2 };
  if (u === 'NO' && toks[i + 1] && toks[i + 1].t === 'word') return { action: 'NO ' + toks[i + 1].v.toUpperCase(), next: i + 2 };
  return { action: u, next: i + 1 };
}

function readOnClauses(toks, i) {
  let onDelete = null, onUpdate = null;
  while (toks[i] && toks[i].t === 'word' && /^on$/i.test(toks[i].v) && toks[i + 1] && toks[i + 1].t === 'word') {
    const which = toks[i + 1].v.toUpperCase();
    const r = readAction(toks, i + 2);
    if (which === 'DELETE') onDelete = r.action;
    else if (which === 'UPDATE') onUpdate = r.action;
    else break;
    i = r.next;
  }
  return { onDelete, onUpdate, next: i };
}

// Parse the tail of a REFERENCES clause. `fkColumns` are the referencing columns.
function readReferences(toks, i, fkColumns) {
  const q = readQualifiedFromTokens(toks, i);
  i = q.next;
  let refColumns = [];
  if (toks[i] && toks[i].t === 'paren') { refColumns = parseColList(toks[i].body); i++; }
  const on = readOnClauses(toks, i);
  return {
    fk: { columns: fkColumns, refSchema: q.schema || null, refTable: q.name, refColumns, onDelete: on.onDelete, onUpdate: on.onUpdate },
    next: on.next,
  };
}

/* ── column definition parsing ──────────────────────────────────────────── */

// Read a DEFAULT value token (string / number / keyword / function call).
function readDefault(toks, i) {
  let value = '';
  if (toks[i] && toks[i].t === 'punct' && (toks[i].v === '-' || toks[i].v === '+')) { value += toks[i].v; i++; }
  const tk = toks[i];
  if (!tk) return { value: value || null, next: i };
  if (tk.t === 'q' || tk.t === 'num') { value += tk.v; i++; }
  else if (tk.t === 'word') {
    value += tk.v; i++;
    if (toks[i] && toks[i].t === 'paren') { value += toks[i].v; i++; }   // now(), nextval(...)
  } else if (tk.t === 'paren') { value += tk.v; i++; }
  else { i++; }
  return { value: value || null, next: i };
}

function parseColumn(toks, table) {
  let i = 0;
  const name = unquoteTok(toks[i]); i++;
  if (!name) return;

  // Type: base word + optional (args) + continuation words (DOUBLE PRECISION …) + array [].
  let type = '', baseType = '';
  // SQL Server writes its scripts as [Id] [int], or [Id] [dbo].[MyType].
  while (toks[i]?.t === 'bracket' && toks[i].v[0] === '[' && toks[i + 1]?.v === '.') i += 2;
  if (toks[i]?.t === 'bracket' && toks[i].v[0] === '[') toks[i] = { t: 'word', v: unquote(toks[i].v) };
  if (toks[i] && toks[i].t === 'word') {
    baseType = toks[i].v; type = toks[i].v; i++;
    let argsDone = false;
    while (i < toks.length) {
      const tk = toks[i];
      if (tk.t === 'paren' && !argsDone) { type += tk.v; argsDone = true; i++; continue; }
      if (tk.t === 'bracket') { type += tk.v; i++; continue; }          // array suffix
      if (tk.t === 'word') {
        const u = tk.v.toUpperCase();
        if (TYPE_CONT.has(u)) { type += ' ' + tk.v; i++; continue; }
        if ((u === 'WITH' || u === 'WITHOUT') && toks[i + 1] && /^time$/i.test(toks[i + 1].v) && toks[i + 2] && /^zone$/i.test(toks[i + 2].v)) {
          type += ' ' + tk.v + ' TIME ZONE'; i += 3; continue;
        }
      }
      break;
    }
  }

  const col = { name, type: type || 'unknown', nullable: true, default: null, isPk: false, isUnique: false, isAutoIncrement: false };
  if (/^(serial|bigserial|smallserial|serial2|serial4|serial8)$/i.test(baseType)) col.isAutoIncrement = true;

  while (i < toks.length) {
    const tk = toks[i];
    if (tk.t !== 'word') { i++; continue; }
    const u = tk.v.toUpperCase();
    if (u === 'NOT' && toks[i + 1] && /^null$/i.test(toks[i + 1].v)) { col.nullable = false; i += 2; continue; }
    if (u === 'NULL') { i++; continue; }
    if (u === 'PRIMARY' && toks[i + 1] && /^key$/i.test(toks[i + 1].v)) { col.isPk = true; col.nullable = false; i += 2; continue; }
    if (u === 'UNIQUE') { col.isUnique = true; i++; if (toks[i] && toks[i].t === 'word' && /^key$/i.test(toks[i].v)) i++; continue; }
    if (u === 'AUTO_INCREMENT' || u === 'AUTOINCREMENT') { col.isAutoIncrement = true; i++; continue; }
    if (u === 'IDENTITY') { col.isAutoIncrement = true; i++; if (toks[i] && toks[i].t === 'paren') i++; continue; }
    if (u === 'GENERATED') { col.isAutoIncrement = true; i++; continue; }
    if (u === 'DEFAULT') { const r = readDefault(toks, i + 1); col.default = r.value; i = r.next; continue; }
    if (u === 'REFERENCES') { const r = readReferences(toks, i + 1, [name]); if (r.fk.refTable) table.foreignKeys.push(r.fk); i = r.next; continue; }
    if (u === 'COLLATE') { i += 2; continue; }
    if (u === 'COMMENT') { i++; if (toks[i]) i++; continue; }
    if (u === 'CONSTRAINT') { i += 2; continue; }                      // inline constraint name
    if (u === 'CHECK') { i++; if (toks[i] && toks[i].t === 'paren') { table.checks.push({ definition: `CHECK ${toks[i].v}` }); i++; } continue; }
    i++;
  }

  table.columns.push(col);
  if (col.isPk && !table.primaryKey.some((c) => c.toLowerCase() === name.toLowerCase())) table.primaryKey.push(name);
}

/* ── table-level constraint parsing ─────────────────────────────────────── */

function firstParenFrom(toks, i) {
  for (let k = i; k < toks.length; k++) if (toks[k].t === 'paren') return { body: toks[k].body, index: k };
  return null;
}

function parseTableConstraint(toks, start, kw, table, def) {
  if (kw === 'PRIMARY') { const p = firstParenFrom(toks, start); if (p) table.primaryKey = parseColList(p.body); return; }
  if (kw === 'UNIQUE') { const p = firstParenFrom(toks, start); if (p) table.uniques.push({ columns: parseColList(p.body) }); return; }
  if (kw === 'CHECK') { const p = firstParenFrom(toks, start); if (p) table.checks.push({ definition: def.trim() }); return; }
  if (kw === 'FOREIGN') {
    const cp = firstParenFrom(toks, start);
    if (!cp) return;
    const columns = parseColList(cp.body);
    let k = cp.index + 1;
    while (k < toks.length && !(toks[k].t === 'word' && /^references$/i.test(toks[k].v))) k++;
    if (k < toks.length) { const r = readReferences(toks, k + 1, columns); if (r.fk.refTable) table.foreignKeys.push(r.fk); }
  }
  // KEY / INDEX / FULLTEXT / SPATIAL / EXCLUDE / PERIOD → non-tracked, ignore.
}

// Dispatch one table-body definition to column- or constraint-parsing.
function classifyDef(def, table) {
  const toks = tokenize(def);
  if (!toks.length) return;
  let i = 0;
  let kw = toks[0].t === 'word' ? toks[0].v.toUpperCase() : null;
  if (kw === 'CONSTRAINT' && toks.length > 2) {
    i = 2;                                                   // skip CONSTRAINT <name>
    kw = toks[i] && toks[i].t === 'word' ? toks[i].v.toUpperCase() : null;
    if (kw && CONSTRAINT_KW.has(kw)) { parseTableConstraint(toks, i, kw, table, def); return; }
    return;                                                  // named constraint we don't track
  }
  if (kw && CONSTRAINT_KW.has(kw)) { parseTableConstraint(toks, i, kw, table, def); return; }
  parseColumn(toks, table);
}

// Post-process: reflect PK / single-column UNIQUE membership onto column flags.
function finalizeTable(table) {
  const pk = new Set(table.primaryKey.map((c) => c.toLowerCase()));
  const uq = new Set();
  table.uniques.forEach((u) => { if (u.columns.length === 1) uq.add(u.columns[0].toLowerCase()); });
  table.columns.forEach((c) => {
    const lc = c.name.toLowerCase();
    if (pk.has(lc)) { c.isPk = true; c.nullable = false; }
    if (uq.has(lc)) c.isUnique = true;
  });
}

/* ── statement handlers ─────────────────────────────────────────────────── */

const CREATE_HEAD = /^\s*create\s+(?:(?:global|local)\s+)?(?:temp\w*\s+|unlogged\s+)*table\s+(?:if\s+not\s+exists\s+)?/i;

function parseCreateTable(stmt) {
  const m = stmt.match(CREATE_HEAD);
  if (!m) return null;
  const { schema, name, next } = parseQualifiedName(stmt, m[0].length);
  if (!name) return null;

  const table = { name, schema: schema || null, columns: [], primaryKey: [], foreignKeys: [], uniques: [], checks: [] };
  const open = stmt.indexOf('(', next);
  if (open === -1) return table;                              // e.g. CREATE TABLE x AS SELECT …

  const { body } = extractParenBody(stmt, open);
  splitTopLevel(body, ',').map((d) => d.trim()).filter(Boolean).forEach((def) => classifyDef(def, table));
  finalizeTable(table);
  return table;
}

// Apply `ALTER TABLE … ADD [CONSTRAINT …] FOREIGN KEY/PRIMARY KEY/UNIQUE/CHECK …`.
/** Two schemas may each have a table of this name. */
function findTable(tables, name, schema) {
  const same = tables.filter((t) => t.name.toLowerCase() === name.toLowerCase());
  return same.find((t) => (t.schema || '').toLowerCase() === (schema || '').toLowerCase()) ?? same.find((t) => !t.schema || !schema);
}

function applyAlterTable(stmt, tables) {
  const m = stmt.match(/^\s*alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?/i);
  if (!m) return;
  const { name, schema, next } = parseQualifiedName(stmt, m[0].length);
  if (!name) return;
  let table = findTable(tables, name, schema);

  // SQL Server: ALTER TABLE t WITH CHECK ADD CONSTRAINT …
  splitTopLevel(stmt.slice(next).replace(/^\s*with\s+(no)?check(?=\s+add\b)/i, ''), ',').forEach((clause) => {
    const toks = tokenize(clause);
    let i = 0;
    if (!(toks[i] && toks[i].t === 'word' && /^add$/i.test(toks[i].v))) return;   // only ADD clauses
    i++;
    if (toks[i] && toks[i].t === 'word' && /^column$/i.test(toks[i].v)) return;   // ADD COLUMN, not a constraint
    if (toks[i] && toks[i].t === 'word' && /^constraint$/i.test(toks[i].v)) i += 2;
    const kw = toks[i] && toks[i].t === 'word' ? toks[i].v.toUpperCase() : null;
    if (kw !== 'FOREIGN' && kw !== 'PRIMARY' && kw !== 'UNIQUE' && kw !== 'CHECK') return;
    if (!table) {
      table = { name, schema: schema || null, columns: [], primaryKey: [], foreignKeys: [], uniques: [], checks: [] };
      tables.push(table);
    }
    parseTableConstraint(toks, i, kw, table, clause.trim());
    if (kw !== 'FOREIGN') finalizeTable(table);
  });
}

/* ── public entry point ─────────────────────────────────────────────────── */

/**
 * Parse a SQL dump into a relational model.
 * @param {string} sql  One or more CREATE TABLE / ALTER TABLE statements.
 * @returns {{ tables: Array }}
 */
export function parseSqlDump(sql) {
  // GO (SQL Server) and / (Oracle) on a line of their own end a statement too,
  // and SQL Server lets the semicolon between two of them go.
  const clean = stripComments(String(sql || '')).replace(/^[ \t]*(GO([ \t]+\d+)?|\/)[ \t]*\r?$/gim, ';').replace(/^(?=[ \t]*(create|alter)[ \t]+(\w+[ \t]+){0,2}table\b)/gim, ';');
  const statements = splitTopLevel(clean, ';').map((s) => s.trim()).filter(Boolean);

  const tables = [];
  for (const stmt of statements) {
    if (CREATE_HEAD.test(stmt)) {
      const t = parseCreateTable(stmt);
      if (t) {
        // Merge if a stub was created earlier by an ALTER; otherwise append.
        const existing = findTable(tables, t.name, t.schema);
        if (existing) {
          existing.columns = t.columns;
          existing.primaryKey = t.primaryKey.length ? t.primaryKey : existing.primaryKey;
          existing.foreignKeys = existing.foreignKeys.concat(t.foreignKeys);
          existing.uniques = existing.uniques.concat(t.uniques);
          existing.checks = existing.checks.concat(t.checks);
          existing.schema = t.schema || existing.schema;
          finalizeTable(existing);
        } else {
          tables.push(t);
        }
      }
    } else if (/^\s*alter\s+table\b/i.test(stmt)) {
      applyAlterTable(stmt, tables);
    }
  }
  return { tables };
}

export default parseSqlDump;

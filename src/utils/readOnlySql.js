/**
 * readOnlySql.js — is this SQL text one plainly read-only statement?
 *
 * Pure, so the server's write gate (server/writeGate.js re-exports it) and
 * browser code such as the report scripts run the SAME check, not two copies
 * that drift apart the first time one of them is tightened.
 *
 * Load-bearing where the ENGINE cannot enforce read-only itself (SQL Server,
 * DuckDB, ODBC, JDBC, Oracle, the warehouses), and for read-only transaction
 * sessions, where a second statement in the same string is exactly how a
 * "read" could smuggle in something else.
 *
 * It is a lexical check, and lexing is where it can be fooled: checker and
 * engine must agree on where every string, identifier and comment ends.
 * maskLiterals only knows quote doubling. MySQL also reads a backslash inside
 * quotes as an escape (PostgreSQL does in E'' strings), T-SQL has [bracketed]
 * identifiers that may contain quote characters, T-SQL and PostgreSQL nest
 * block comments, and MySQL starts a comment with #. Text one reading sees as a
 * single harmless SELECT can be a SELECT and a DELETE to the engine. Behind
 * ODBC or JDBC the dialect is not even known, and a wrong guess is a write — so
 * the text is read BOTH ways, and approved only when both readings agree that
 * it is one read. Any disagreement is a refusal.
 */
import { splitStatements, maskLiterals } from './sqlInspect.js';

/**
 * Statements that may run in read-only mode. An allow-list, not a deny-list: a
 * warehouse dialect has write verbs no deny-list anticipates (COPY INTO, PUT,
 * UNDROP, OPTIMIZE…), so anything not recognisably a read is refused.
 */
const READ_VERBS = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'VALUES', 'TABLE', 'LIST',
  'TQL']);   // GreptimeDB's PromQL: EVAL, EXPLAIN and ANALYZE, all reads

/**
 * Write keywords that may appear INSIDE a read-looking statement (a
 * data-modifying CTE, SELECT … INTO). Not REPLACE: that is also an everyday
 * string function, and MySQL's REPLACE INTO runs on an engine with a native
 * read-only session anyway.
 */
// TRUNCATE( is MySQL's rounding function: the statement names a table, which no engine puts in brackets.
const EMBEDDED_WRITES = /\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|TRUNCATE(?!\s*\()|DROP|ALTER|CREATE|GRANT|REVOKE|COPY|CALL|EXEC|EXECUTE|INTO)\b/i;

/**
 * Functions that change something even when called from a SELECT: sequence
 * advancers and setters, the function form of SET, session/backend
 * terminators, remote execution (dblink, and SQL Server's pass-through rowset
 * functions, which send arbitrary text to another server), large-object
 * writers (lo_export writes a file on the database host).
 *
 * Defence in depth ONLY. A lexical check can never see what an arbitrary
 * function does — any user-defined function may write, and Oracle's autonomous
 * transactions commit from inside a query — so this list catches the
 * well-known built-ins, and the engine's own permissions remain the real
 * boundary.
 */
const SIDE_EFFECT_NAMES = [
  'nextval', 'setval', 'set_config',
  'pg_terminate_backend', 'pg_cancel_backend',
  'openquery', 'openrowset', 'opendatasource', 'dbms_sql',
  'lo_import', 'lo_export', 'lo_create', 'lo_creat', 'lo_unlink', 'lo_put',
  'lo_from_bytea', 'lowrite', 'lo_truncate', 'lo_truncate64',
  // PostgreSQL server administration: configuration, logs, WAL, replication,
  // statistics, NOTIFY, and adminpack's file writers.
  'pg_reload_conf', 'pg_rotate_logfile', 'pg_switch_wal', 'pg_switch_xlog', 'pg_promote',
  'pg_create_restore_point', 'pg_notify', 'pg_stat_reset(?:_\\w+)?', 'pg_stat_statements_reset',
  'pg_backup_start', 'pg_backup_stop', 'pg_start_backup', 'pg_stop_backup',
  'pg_(?:wal|xlog)_replay_(?:pause|resume)', 'pg_(?:create|copy)_(?:physical|logical)_replication_slot',
  'pg_drop_replication_slot', 'pg_replication_slot_advance', 'pg_replication_origin_\\w+',
  'pg_logical_emit_message', 'pg_log_backend_memory_contexts', 'pg_import_system_collations',
  'pg_file_write', 'pg_file_rename', 'pg_file_unlink', 'pg_file_sync',
  // QuestDB and GreptimeDB: server administration spelled as a function.
  'reload_config', 'flush_query_cache', 'hydrate_table_metadata', 'simulate_crash', 'cancel_query',
  '(?:flush|compact)_(?:table|region)', 'migrate_region',
  // Snowflake: ending other people's queries and sessions, resuming pipes and tasks.
  'system\\$\\w*(?:abort|cancel)\\w*', 'system\\$pipe_force_resume', 'system\\$task_dependents_enable',
].join('|');
// dblink's functions count only as calls: a column named dblink_host is not one.
const DBLINK = 'dblink(?:_\\w+)?';
const SIDE_EFFECTS = new RegExp(`\\b(?:${SIDE_EFFECT_NAMES})\\b|\\b${DBLINK}\\s*\\(|\\bNEXT\\s+VALUE\\s+FOR\\b`, 'i');
// Both maskers blank quoted identifiers, so `"setval"(…)` — which PostgreSQL
// resolves to the very same function — would otherwise pass. Matched on the raw
// text: a string literal that happens to hold `"setval"` is refused too, which
// is the safe side to be wrong on.
const QUOTED_SIDE_EFFECTS = new RegExp(`["\`[]\\s*(?:${SIDE_EFFECT_NAMES}|${DBLINK})\\s*["\`\\]]`, 'i');

/**
 * Text this checker cannot read exactly, refused rather than guessed at:
 * on the engines that rely on this check, a wrong guess is a write. Tested
 * against the RAW text — see the dollar-quote note in readOnlyStatement.
 */
const UNREADABLE = [
  [/\$[A-Za-z_]*\$/, 'Dollar-quoted text cannot be checked here while the server is read-only.'],
  // MySQL EXECUTES the body of /*! … */ (and MariaDB /*M! … */): a comment
  // to this checker, code to the engine.
  [/\/\*M?!/, 'MySQL executable comments (/*! … */) cannot be checked here while the server is read-only.'],
  // U&"\0073etval" is setval: unicode escapes hide a name from the list above.
  [/\bU&["']/i, 'Unicode-escaped text (U&"…") cannot be checked here while the server is read-only.'],
];
// Oracle's q'[ … ]' ends at its own delimiter, which neither reading knows. But
// 'YYYY-"Q"Q' only ends in a q. Up to the first q'[ the engine reads the text as
// one of the two readings does, so it is one where either has the q as code.
const Q_QUOTE = /\b[nN]?[qQ]'/g;
const qQuoted = (src, readings) => [...src.matchAll(Q_QUOTE)].some((m) => readings.some((masked) => /[nNqQ]/.test(masked[m.index])));

const AMBIGUOUS = 'This text reads differently depending on whether the engine treats a backslash inside quotes as an escape, '
  + 'brackets as quoted names, # as a comment, or nests block comments — so it cannot be checked safely while the server is read-only. '
  + 'Remove the ambiguity (for example write a lone backslash as CHAR(92) / CHR(92)) and try again.';

/**
 * The handful of PRAGMAs that only ever read.
 *
 * PRAGMA as a whole stays off the read list because most of it sets session
 * state. But a syntactic "no `=` means it is a query" rule would be WRONG and
 * dangerously so: `PRAGMA optimize` runs ANALYZE and `PRAGMA wal_checkpoint`
 * writes the database file, both in the no-argument form. So this is an
 * allow-list of names, not a shape, and it is deliberately short — these are
 * the diagnostics and size counters, nothing that can be assigned a value.
 */
export const READ_ONLY_PRAGMAS = new Set([
  'integrity_check', 'quick_check', 'foreign_key_check',
  'page_count', 'freelist_count', 'page_size',
]);

/** True for `PRAGMA integrity_check` / `PRAGMA main.quick_check(4)`, false for any assignment. */
export function readOnlyPragma(masked) {
  const m = String(masked).trim().match(/^PRAGMA\s+(?:([A-Za-z_][\w$]*)\s*\.\s*)?([A-Za-z_][\w$]*)\s*(\(([^()]*)\))?\s*;?\s*$/i);
  if (!m) return false;                       // anything with `=`, or trailing text, fails to match
  return READ_ONLY_PRAGMAS.has(m[2].toLowerCase());
}

/**
 * How an engine reads text, for the second reading. With the engine unknown
 * (ODBC, JDBC, a caller that does not say) every quirk is on at once, so the
 * readings disagree wherever ANY engine might.
 *
 *   backslash  'all': escapes inside quotes · 'e': only in E'…' strings · 'none'
 *   brackets   [ … ] is a quoted name (T-SQL, SQLite)
 *   hash       # starts a line comment (MySQL)
 *   nest       block comments nest (T-SQL, PostgreSQL)
 *   dashSpace  -- is a comment only when whitespace follows (MySQL)
 *
 * The doubling-only reading is the "quirk off" reading of every one of these,
 * so a profile may switch a quirk off ONLY where the engine certainly lacks it:
 * a quirk wrongly left on costs a refusal, one wrongly switched off is a hole.
 * PostgreSQL keeps backslash 'all' because standard_conforming_strings=off
 * makes every string a backslash string; MySQL keeps it because
 * NO_BACKSLASH_ESCAPES turns it off — both settings live on the server.
 */
export const ANY_ENGINE = Object.freeze({ backslash: 'all', brackets: true, hash: true, nest: true, dashSpace: true });
export const LEXING = Object.freeze({
  mssql:    Object.freeze({ backslash: 'none', brackets: true,  hash: false, nest: true,  dashSpace: false }),
  sqlite:   Object.freeze({ backslash: 'none', brackets: true,  hash: false, nest: false, dashSpace: false }),
  oracle:   Object.freeze({ backslash: 'none', brackets: false, hash: false, nest: false, dashSpace: false }),
  duckdb:   Object.freeze({ backslash: 'e',    brackets: false, hash: false, nest: true,  dashSpace: false }),
  postgres: Object.freeze({ backslash: 'all',  brackets: false, hash: false, nest: true,  dashSpace: false }),
  mysql:    Object.freeze({ backslash: 'all',  brackets: false, hash: true,  nest: false, dashSpace: true }),
});
const lexingFor = (kind) => (typeof kind === 'string' && Object.hasOwn(LEXING, kind) ? LEXING[kind] : ANY_ENGINE);

/**
 * The second reading: mask comments, strings and identifiers as the engine
 * (see LEXING) would. Same length as the input, like maskLiterals, and it also
 * says whether anything was left open at the end — maskLiterals silently masks
 * to the end instead.
 *
 * Dollar quoting is deliberately absent: dollar-quoted text is refused before
 * this reading is consulted.
 *
 * @returns {{ masked: string, unterminated: boolean }}
 */
export function maskLiteralsStrict(sql, lex = ANY_ENGINE) {
  const src = String(sql ?? '');
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (src[k] !== '\n') out[k] = ' '; };
  let unterminated = false;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    const dashComment = c === '-' && next === '-' && (!lex.dashSpace || i + 2 >= src.length || /\s/.test(src[i + 2]));
    if (dashComment || (lex.hash && c === '#')) {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      // Nested: `/* /* */ … */` is one comment to SQL Server and PostgreSQL,
      // where a non-nesting reader would resume at the first `*/`.
      let depth = 0;
      let j = i;
      while (j < src.length) {
        if (src[j] === '/' && src[j + 1] === '*' && (lex.nest || depth === 0)) { depth++; j += 2; continue; }
        if (src[j] === '*' && src[j + 1] === '/') { depth--; j += 2; if (depth === 0) break; continue; }
        j++;
      }
      if (depth > 0) unterminated = true;
      blank(i, j);
      i = j;
      continue;
    }
    const close = c === '[' && lex.brackets ? ']' : (c === "'" || c === '"' || c === '`') ? c : null;
    if (close) {
      // A backslash escapes the next character in quotes, never in brackets:
      // T-SQL's only escape inside [ … ] is ]]. 'e' engines escape only in E'…',
      // where the E is a token of its own, not the end of a name like date'…'.
      const escapes = close !== ']' && (lex.backslash === 'all'
        || (lex.backslash === 'e' && c === "'" && /[eE]/.test(src[i - 1] ?? '') && !/[\w$]/.test(src[i - 2] ?? '')));
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        if (escapes && src[j] === '\\') { j += 2; continue; }
        if (src[j] === close && src[j + 1] === close) { j += 2; continue; }
        if (src[j] === close) { j++; closed = true; break; }
        j++;
      }
      if (!closed) unterminated = true;
      j = Math.min(j, src.length);
      blank(i, j);
      i = j;
      continue;
    }
    i++;
  }
  return { masked: out.join(''), unterminated };
}

/**
 * Does the doubling-only reading (maskLiterals) leave a string, comment or
 * dollar body open at the end? maskLiterals cannot say, so ask it with a
 * sentinel on a fresh line: a line comment ends at the newline, an open string
 * or block comment swallows the sentinel.
 */
function openUnderStandardReading(src) {
  return !maskLiterals(`${src}\nX`).endsWith('X');
}

/** Judge one reading's statements (already masked). @returns {{ ok, reason?, verb? }} */
function judge(maskedStatements) {
  if (maskedStatements.length === 0) return { ok: false, reason: 'There is no statement to run.' };
  if (maskedStatements.length > 1) {
    return { ok: false, reason: 'Only one statement can run here while the server is read-only.' };
  }
  const masked = maskedStatements[0].trim();
  // MariaDB's EXPLAIN ANALYZE is ANALYZE SELECT …: it runs that read and times it.
  // ANALYZE TABLE writes statistics, and stays refused.
  // A query may stand in brackets: (SELECT …) UNION ALL (SELECT …).
  const verb = (masked.replace(/^[(\s]+/, '').replace(/^ANALYZE\s+(?=(?:SELECT|WITH)\b)/i, '').match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
  // PRAGMA is not a read verb in general, but the named diagnostics are reads
  // and refusing them meant "check this database for corruption" needed the
  // server put into write mode, which is the opposite of what it should need.
  if (verb === 'PRAGMA' && readOnlyPragma(masked)) return { ok: true, verb };
  if (!READ_VERBS.has(verb)) {
    return { ok: false, reason: `${verb || 'That statement'} is not a read, and this server is read-only.` };
  }
  // Checked for EVERY verb, not only SELECT/WITH: engines such as SQL Server
  // accept several statements with no separator between them.
  // SHOW CREATE TABLE prints a definition; the CREATE in it is not a write.
  const body = verb === 'SHOW' ? masked.replace(/^SHOW\s+CREATE\b/i, 'SHOW') : masked;
  if (EMBEDDED_WRITES.test(body)) {
    return { ok: false, reason: 'That statement contains a write, and this server is read-only.' };
  }
  if (SIDE_EFFECTS.test(masked)) {
    return { ok: false, reason: 'That statement calls a function that changes the database or the server, and this server is read-only.' };
  }
  return { ok: true, verb };
}

/**
 * Is this text a single, plainly read-only statement?
 *
 * Approved only when the doubling-only reading (maskLiterals) and the strict
 * reading (maskLiteralsStrict) BOTH find exactly one statement, the same
 * leading verb, and no write — and neither leaves anything unterminated.
 *
 * @param {{ kind?: string }} [opts]  the engine kind (drivers.js resolveKind).
 *   A known kind reads the text as that engine does (LEXING), so SQL Server's
 *   'C:\Temp\' is not refused for a MySQL quirk SQL Server does not have.
 * @returns {{ ok: boolean, reason?: string }}
 */
export function readOnlyStatement(sql, { kind } = {}) {
  const src = String(sql ?? '');
  const statements = splitStatements(src).filter((s) => s.masked.trim());
  // Counted first so the familiar reasons ("one statement") stay the ones
  // people see for the common cases.
  if (statements.length === 0) return { ok: false, reason: 'There is no statement to run.' };
  if (statements.length > 1) {
    return { ok: false, reason: 'Only one statement can run here while the server is read-only.' };
  }
  // Tested against the RAW text, not the masked text. maskLiterals understands
  // dollar-quoting now, so the masked string no longer contains the delimiters
  // and a masked-text test silently stopped firing — a parser improvement
  // quietly loosening a security gate. Better masking elsewhere is not a reason
  // to relax a refusal here.
  for (const [pattern, reason] of UNREADABLE) {
    if (pattern.test(src)) return { ok: false, reason };
  }
  const strict = maskLiteralsStrict(src, lexingFor(kind));
  if (qQuoted(src, [maskLiterals(src), strict.masked])) {
    return { ok: false, reason: "Oracle q-quoted text (q'[…]') cannot be checked here while the server is read-only." };
  }
  if (openUnderStandardReading(src)) {
    return { ok: false, reason: 'A quote, identifier or comment is never closed, so where the statement ends cannot be checked while the server is read-only.' };
  }
  if (strict.unterminated) {
    return { ok: false, reason: `A quote, [bracket] or comment is never closed under one reading of this text. ${AMBIGUOUS}` };
  }
  const standard = judge(statements.map((s) => s.masked));
  if (!standard.ok) return standard;
  if (QUOTED_SIDE_EFFECTS.test(src)) {
    return { ok: false, reason: 'That statement calls a function that changes the database or the server, and this server is read-only.' };
  }
  const other = judge(strict.masked.split(';').filter((s) => s.trim()));
  if (!other.ok || other.verb !== standard.verb) return { ok: false, reason: AMBIGUOUS };
  return { ok: true };
}

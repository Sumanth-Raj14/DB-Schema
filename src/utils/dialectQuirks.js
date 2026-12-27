/**
 * dialectQuirks.js — the MySQL/MariaDB quirks that a driver gets wrong because
 * the `mysql` command-line client hides them.
 *
 * Pure string work: no driver, no DOM. Both exports are safe to run over SQL a
 * user pasted, before anything is sent anywhere.
 */

/* ────────────────────────────────────────────────────────────────────────────
 * 1. DELIMITER
 *
 * DELIMITER is a CLIENT command. The mysql CLI consumes it to learn where one
 * statement ends; a driver has no such layer and forwards it to the server,
 * which answers with a syntax error. Every dump and every stored-procedure
 * script copied off a wiki contains it, so pasting one into our editor failed
 * on line 1 with a message that pointed nowhere useful.
 *
 * Removing the DELIMITER lines alone is not enough — it leaves `END$$` behind,
 * which is still a syntax error. The body has to be re-split on the custom
 * delimiter and that delimiter turned back into a semicolon, while the
 * semicolons INSIDE the body (which is the entire reason the script changed
 * the delimiter) are left alone.
 * ──────────────────────────────────────────────────────────────────────────── */

const DEFAULT_DELIMITER = ';';

// `DELIMITER <token>` alone on a line — the only place the CLI accepts it.
// The leading whitespace is captured so we can look up the real 'D' in the
// masked copy and reject the word when it turns out to be inside a literal.
const DELIMITER_CMD = /^([ \t]*)DELIMITER[ \t]+(\S+)[ \t]*(?:\r?\n|$)/i;

// `DELIMITER '$$'` is accepted by the CLI, so take the quotes off.
const unquote = (token) => token.replace(/^(['"`])([\s\S]*)\1$/, '$2');

const isMariaDb = (engineKind) => /^maria/.test(String(engineKind ?? '').toLowerCase());

/**
 * Blank out comments and string literals, keeping the string the same LENGTH so
 * every offset still lines up with the original.
 *
 * Deliberately NOT `maskLiterals` from sqlInspect.js: that one honours
 * PostgreSQL dollar-quoting, so in a MySQL script `DELIMITER $$ … END$$` the
 * whole procedure body reads as one `$$`-quoted literal and gets erased —
 * exactly the text we need to see here. The MySQL-only differences are worth
 * the duplication: `#` line comments, backslash escapes inside strings (on by
 * default in MySQL, unlike ANSI SQL), and no dollar-quoting at all.
 *
 * ponytail: backslash escapes are assumed on, because sql_mode is a server
 * setting we do not have here. Under NO_BACKSLASH_ESCAPES a `'a\'` is a closed
 * literal that we read as still open, so we mask further than we should — which
 * costs a missed statement boundary, never a corrupted rewrite. Pass sql_mode in
 * if that ever matters.
 */
function mask(src) {
  const out = src.split('');
  const blank = (i) => { if (i < src.length && src[i] !== '\n') out[i] = ' '; };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];

    // MySQL requires whitespace after `--`; `#` needs nothing after it.
    if (c === '#' || (c === '-' && next === '-' && (i + 2 >= src.length || /\s/.test(src[i + 2])))) {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i += 1; }
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      // Unterminated block comment: mask to the end rather than letting the
      // rest of a half-typed script read as runnable code.
      const stop = end === -1 ? src.length : end + 2;
      while (i < stop) { blank(i); i += 1; }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      blank(i);
      i += 1;
      while (i < src.length) {
        if (quote !== '`' && src[i] === '\\') { blank(i); blank(i + 1); i += 2; continue; }
        if (src[i] === quote && src[i + 1] === quote) { blank(i); blank(i + 1); i += 2; continue; }
        if (src[i] === quote) { blank(i); i += 1; break; }
        blank(i);
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/**
 * Rewrite a script so a driver can run it: DELIMITER lines removed, custom
 * delimiters turned back into semicolons.
 *
 * @param {string} sql
 * @returns {{ sql: string, changed: boolean, delimiter: string, statements: string[] }}
 *   `changed` is false and `sql` is byte-for-byte the input when the script
 *   never touched the delimiter, so a caller can skip this entirely.
 *   `delimiter` is the one in EFFECT AT THE END of the script — usually ';',
 *   because a well-formed dump restores it; a script that does not restore it
 *   reports its custom delimiter, which is what a caller feeding further SQL
 *   into the same session needs to know.
 *   `statements` is the extra that makes the rewrite usable: the boundaries are
 *   known only here, and a caller who re-splits the returned `sql` on ';' would
 *   tear the procedure body apart again at its internal semicolons. Each entry
 *   is trimmed and carries no terminator.
 */
export function stripDelimiters(sql) {
  const src = String(sql ?? '');
  const masked = mask(src);

  let delimiter = DEFAULT_DELIMITER;
  let changed = false;
  let out = '';
  let current = '';
  const statements = [];

  const endStatement = () => {
    const text = current.trim();
    if (text) statements.push(text);
    current = '';
  };

  let i = 0;
  let atLineStart = true;
  while (i < src.length) {
    if (atLineStart) {
      const m = DELIMITER_CMD.exec(src.slice(i));
      // `mask` blanked the word if it sits in a string or a comment, so a
      // character that survived unchanged is live code.
      const wordAt = m ? i + m[1].length : -1;
      if (m && masked[wordAt] === src[wordAt]) {
        delimiter = unquote(m[2]);
        changed = true;
        i += m[0].length;            // the whole command line goes, newline included
        continue;                    // still at a line start
      }
    }

    // A delimiter only counts where `mask` left it intact — inside a literal
    // the characters are data, however much they look like a terminator.
    if (masked.startsWith(delimiter, i)) {
      endStatement();
      out += DEFAULT_DELIMITER;
      if (delimiter !== DEFAULT_DELIMITER) changed = true;
      i += delimiter.length;
      atLineStart = false;
      continue;
    }

    current += src[i];
    out += src[i];
    atLineStart = src[i] === '\n';
    i += 1;
  }
  endStatement();

  return { sql: out, changed, delimiter, statements };
}

/* ────────────────────────────────────────────────────────────────────────────
 * 2. MariaDB keywords
 *
 * MariaDB and MySQL share an ancestor and a wire protocol, so we route both
 * through the same code — but MariaDB has reserved words MySQL never did
 * (sequences, system-versioned tables, its own replication clauses). Treating a
 * MariaDB server as MySQL means an identifier like `returning` or `page_checksum`
 * is quoted on one engine and not the other, and the un-quoted one fails.
 * ──────────────────────────────────────────────────────────────────────────── */

// The SQL core both engines reserve. Short on purpose: ambiguous words that are
// also ordinary column names (name, status, value, type, …) stay out, because
// over-reporting here means quoting identifiers that never needed it.
const SHARED_KEYWORDS = new Set([
  'ADD', 'ALL', 'ALTER', 'AND', 'AS', 'ASC', 'BEFORE', 'BETWEEN', 'BY', 'CALL',
  'CASE', 'CHANGE', 'CHECK', 'COLLATE', 'COLUMN', 'CONSTRAINT', 'CREATE',
  'CROSS', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP', 'CURSOR',
  'DATABASE', 'DECLARE', 'DEFAULT', 'DELETE', 'DESC', 'DESCRIBE', 'DISTINCT',
  'DROP', 'EACH', 'ELSE', 'ELSEIF', 'ESCAPE', 'EXCEPT', 'EXISTS', 'EXPLAIN',
  'FALSE', 'FOR', 'FOREIGN', 'FROM', 'FULLTEXT', 'GRANT', 'GROUP', 'HAVING',
  'IF', 'IGNORE', 'IN', 'INDEX', 'INNER', 'INSERT', 'INTERSECT', 'INTERVAL',
  'INTO', 'IS', 'JOIN', 'KEY', 'LEAVE', 'LEFT', 'LIKE', 'LIMIT', 'LOCK',
  'LOOP', 'MATCH', 'NATURAL', 'NOT', 'NULL', 'ON', 'OPTIMIZE', 'OR', 'ORDER',
  'OUTER', 'OVER', 'PARTITION', 'PRIMARY', 'PROCEDURE', 'RANGE', 'REFERENCES',
  'RENAME', 'REPEAT', 'REPLACE', 'RESTRICT', 'RETURN', 'REVOKE', 'RIGHT',
  'ROWS', 'SELECT', 'SET', 'SHOW', 'SPATIAL', 'SQL', 'STARTING', 'TABLE',
  'THEN', 'TO', 'TRIGGER', 'TRUE', 'UNION', 'UNIQUE', 'UNLOCK', 'UPDATE',
  'USAGE', 'USE', 'USING', 'VALUES', 'VIEW', 'WHEN', 'WHERE', 'WHILE', 'WITH',
  'WINDOW', 'XOR', 'ZEROFILL',
]);

/**
 * The keywords MariaDB reserves on top of — or instead of — MySQL's.
 *
 * This is "what MariaDB reserves", not "what ONLY MariaDB reserves": a few
 * (ROWS, EXCEPT, INTERSECT) are reserved by MySQL 8 as well and appear in the
 * shared set too. A caller asking about MariaDB wants one list to read, and the
 * overlap costs nothing because `isKeyword` unions the two.
 */
export const MARIADB_KEYWORDS = [
  // Sequences (MariaDB 10.3) — MySQL has no sequence objects at all.
  'SEQUENCE', 'NEXTVAL', 'LASTVAL', 'SETVAL', 'PREVIOUS', 'MINVAL', 'MAXVAL',
  'CYCLE', 'INCREMENT', 'NOMAXVALUE', 'NOMINVALUE', 'RESTART',
  // System-versioned / application-time tables (MariaDB 10.3).
  'SYSTEM_TIME', 'VERSIONING', 'PERIOD', 'PORTION', 'WITHOUT', 'OVERLAPS',
  // Storage and column attributes MySQL never adopted.
  'PAGE_CHECKSUM', 'PERSISTENT', 'VIRTUAL', 'INVISIBLE', 'COMPRESSED',
  // Replication / binlog clauses specific to MariaDB's GTID model.
  'DELETE_DOMAIN_ID', 'DO_DOMAIN_IDS', 'IGNORE_DOMAIN_IDS', 'IGNORE_SERVER_IDS',
  'SLAVE_POS', 'CURRENT_POS', 'MASTER_GTID_POS',
  // Statement-level words MySQL leaves unreserved.
  'RETURNING', 'OFFSET', 'EXCEPT', 'INTERSECT', 'ROWS', 'SKIP', 'LOCKED',
  'NOWAIT', 'WAIT', 'IGNORED', 'STATEMENT', 'GENERAL', 'SLOW',
  // Window-frame words reserved from MariaDB 10.6.
  'EXCLUDE', 'FOLLOWING', 'PRECEDING', 'OTHERS', 'TIES',
  // Roles (MariaDB 10.0, ahead of MySQL).
  'ROLE', 'CURRENT_ROLE',
];

const MARIADB_SET = new Set(MARIADB_KEYWORDS);

/**
 * Is `word` a keyword on this engine?
 *
 * An unknown or omitted `engineKind` answers from the shared set only. The
 * conservative direction is arguable — claiming MariaDB's extras everywhere
 * would quote more identifiers than needed — but a false "this is reserved"
 * against MySQL would have us quote `offset` on a server where it is a
 * perfectly ordinary column name.
 */
export function isKeyword(word, engineKind) {
  const w = String(word ?? '').trim().toUpperCase();
  if (!w) return false;
  if (SHARED_KEYWORDS.has(w)) return true;
  return isMariaDb(engineKind) && MARIADB_SET.has(w);
}

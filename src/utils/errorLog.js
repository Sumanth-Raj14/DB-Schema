/**
 * errorLog.js — the session-wide console of statement errors.
 *
 * The SQL editor reports an error next to the statement that produced it and
 * then the next statement wipes it out. That is fine for one query and useless
 * for a 300-statement migration script: by the time it finishes you know it
 * failed somewhere, and nothing is left on screen to say where. Valentina keeps
 * an accumulating console instead, and this is the store half of it.
 *
 * No DOM, no React, no persistence: a plain in-memory buffer with a subscriber
 * list, so the panel can render it and the tests can drive it without either.
 * Deliberately not persisted — the errors describe statements from this
 * session's editor buffer, so restoring them into a later session would show
 * failures against SQL that is no longer on screen.
 */

/**
 * Stored text is capped because the log outlives the statements it describes.
 * One generated INSERT with 50k rows of literals, or a driver that echoes the
 * whole statement back inside its error, would otherwise pin megabytes in
 * memory for the rest of the session. The head of a statement is what makes it
 * recognisable in a list, so the head is what we keep.
 */
export const MAX_SQL_CHARS = 2000;
export const MAX_ERROR_CHARS = 1000;

function truncate(value, max) {
  const s = value == null ? '' : String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * Accept whatever the caller has: an Error, a driver error object, or a bare
 * string. The editor's catch sites are not consistent about this and forcing
 * them to be would push the normalising into every call site.
 */
function normalizeError(error) {
  if (error == null) return { message: '', code: null };
  if (typeof error === 'string') return { message: error, code: null };
  return {
    message: error.message ?? String(error),
    // Postgres uses `code`, several drivers surface the SQLSTATE separately.
    code: error.code ?? error.sqlState ?? null,
  };
}

/**
 * Create an error console.
 *
 * `limit` is a ring: the oldest entry is dropped once it is full. A script that
 * fails on every one of ten thousand statements must not be able to grow this
 * without bound, and the recent failures are the ones anyone reads.
 */
export function createErrorLog({ limit = 200 } = {}) {
  // A limit of zero would make `record` return an entry that is not in the log,
  // which is a worse surprise than silently keeping one.
  const cap = Math.max(1, Math.floor(limit) || 1);
  const items = [];               // oldest first; entries() reverses for display
  const subscribers = new Set();
  let seq = 0;

  const notify = () => { for (const fn of subscribers) fn(); };

  return {
    /**
     * Record one statement failure and return the entry it landed in.
     *
     * Consecutive failures of the same statement with the same error collapse
     * into a single entry carrying a count. A retry loop or a cursor that hits
     * the same constraint on every row is one problem, and 500 identical lines
     * would bury the four other things that went wrong in the same script.
     * Only *consecutive* duplicates collapse: once a different error appears
     * the next occurrence starts a new entry, because the interleaving is the
     * information — "it failed, then something else failed, then it failed
     * again" is a different story from "it failed twice".
     */
    record({ sql, error, connectionName = null, database = null, ms = null, at = Date.now() } = {}) {
      const { message, code } = normalizeError(error);
      const entry = {
        id: `err-${++seq}`,
        sql: truncate(sql, MAX_SQL_CHARS),
        error: truncate(message, MAX_ERROR_CHARS),
        code,
        connectionName,
        database,
        ms,
        at,
        count: 1,
      };

      const last = items[items.length - 1];
      if (last && last.sql === entry.sql && last.error === entry.error) {
        // Replaced rather than mutated: consumers hold these objects, and a
        // memoised row that only ever sees the same reference would never
        // re-render to show the growing count.
        const merged = { ...last, count: last.count + 1, at: entry.at, ms: entry.ms ?? last.ms };
        items[items.length - 1] = merged;
        notify();
        return merged;
      }

      items.push(entry);
      if (items.length > cap) items.shift();
      notify();
      return entry;
    },

    /** Newest first, which is the order the panel reads in. Always a fresh array. */
    entries() {
      return items.slice().reverse();
    },

    clear() {
      items.length = 0;
      notify();
    },

    /** @returns {() => void} unsubscribe. */
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}

/**
 * Header line for the panel: how bad was this session.
 *
 * `total` counts occurrences, not rows — a collapsed entry with count 500 means
 * 500 statements failed, and a header that said "4 errors" because four lines
 * are visible would understate it badly.
 */
export function summarize(entries = []) {
  const byCode = {};
  const statements = new Set();
  let total = 0;
  for (const e of entries) {
    const n = e.count || 1;
    total += n;
    const key = e.code ?? 'unknown';
    byCode[key] = (byCode[key] || 0) + n;
    statements.add(e.sql);
  }
  return { total, byCode, distinctStatements: statements.size };
}

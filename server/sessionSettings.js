/**
 * sessionSettings.js — per-connection session setup.
 *
 * Three things every competing tool has on the connection dialog and this had
 * nowhere:
 *
 *   init SQL       statements run once on each new session — `SET search_path`,
 *                  `SET statement_timeout`, `SET ROLE`, `ALTER SESSION SET ...`
 *   keep-alive     stop an idle session being reaped by a firewall or the server
 *   driver props   the vendor-specific knobs the config object exposes
 *
 * The one genuinely risky part is driver props. They are merged into the
 * driver's config object, and that object is also where the host, port,
 * credentials and TLS settings live — so an unfiltered merge lets a saved
 * connection quietly repoint itself at another server, or turn TLS off. The
 * merge is therefore allow-listed per engine, and that is what most of the
 * tests here are about.
 */

/**
 * Driver properties that are safe to set per engine.
 *
 * Everything about WHERE the connection goes and HOW it is secured is absent on
 * purpose: host, port, user, password, database, ssl, and pg's `options` (which
 * carries `-c` server settings and could re-enable writes on a read-only
 * session).
 */
const ALLOWED = {
  postgres: new Set([
    'application_name', 'statement_timeout', 'query_timeout', 'lock_timeout',
    'idle_in_transaction_session_timeout', 'keepAlive', 'keepAliveInitialDelayMillis',
    'connectionTimeoutMillis', 'max', 'idleTimeoutMillis',
  ]),
  mysql: new Set([
    'connectTimeout', 'charset', 'timezone', 'dateStrings', 'supportBigNumbers',
    'bigNumberStrings', 'multipleStatements', 'connectionLimit', 'idleTimeout', 'enableKeepAlive',
    'keepAliveInitialDelay',
  ]),
  mssql: new Set([
    'requestTimeout', 'connectionTimeout', 'appName', 'arrayRowMode',
    'enableArithAbort', 'packetSize',
  ]),
  oracle: new Set(['callTimeout', 'poolMin', 'poolMax', 'poolTimeout', 'stmtCacheSize']),
  sqlite: new Set(['timeout', 'readonly']),
  // Set by the Role and Schema fields of the connection form.
  snowflake: new Set(['role', 'schema']),
  databricks: new Set(['schema']),
};

/** Properties refused everywhere, listed so the message can say WHY. */
const NEVER = new Set([
  'host', 'port', 'user', 'username', 'password', 'database', 'ssl', 'options',
  'server', 'filepath', 'connectionString', 'socketPath', 'authPlugins', 'stream',
]);

/**
 * Parse the saved driver-props JSON and keep only what is allowed.
 *
 * @returns {{ props: object, rejected: Array<{key, reason}> }}
 *   Rejections are reported rather than dropped silently: a setting that looks
 *   applied but is not is worse than one that is visibly refused.
 */
export function parseDriverProps(raw, kind) {
  const out = { props: {}, rejected: [] };
  if (!raw) return out;

  let obj;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return out;
    try { obj = JSON.parse(text); } catch (e) {
      throw new Error(`Driver properties must be a JSON object: ${e.message}`);
    }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Driver properties must be a JSON object.');
  }

  const allowed = ALLOWED[kind] || new Set();
  for (const [k, v] of Object.entries(obj)) {
    if (NEVER.has(k)) {
      out.rejected.push({ key: k, reason: 'this decides where the connection goes or how it is secured, so it can only be set on the connection itself' });
      continue;
    }
    if (!allowed.has(k)) {
      out.rejected.push({ key: k, reason: `not a recognised ${kind} property` });
      continue;
    }
    // A nested object or function has no business in a driver config and is the
    // shape most likely to smuggle something past a key check.
    if (v !== null && typeof v === 'object') {
      out.rejected.push({ key: k, reason: 'must be a string, number or boolean' });
      continue;
    }
    out.props[k] = v;
  }
  return out;
}

/**
 * Split init SQL into statements.
 *
 * Deliberately simple: init SQL is a handful of SET statements, not a script.
 * Anything with a `;` inside a string literal is beyond what this is for, and
 * the caller runs each statement separately.
 */
export function initStatements(sql) {
  return String(sql || '')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))       // strip line comments
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Reject init SQL that does not belong in session setup.
 *
 * Init SQL runs automatically on every connection, including on connections
 * opened for a read-only query. Letting it contain a DELETE means a read-only
 * session performs a write, so it is restricted to statements that configure
 * the session and nothing else.
 */
const INIT_ALLOWED = /^(SET|ALTER\s+SESSION|USE|PRAGMA|SELECT\s+set_config|SET\s+ROLE)\b/i;

/**
 * Init SQL runs on the SAME session as the query that follows it, so a setting
 * that turns read-only off would apply to that query. These are refused
 * outright: there is no legitimate init-SQL reason to change them.
 */
const INIT_FORBIDDEN = [
  /\bdefault_transaction_read_only\b/i,
  /\btransaction_read_only\b/i,
  /\bREAD\s+WRITE\b/i,
  /\bread_only\s*=\s*(0|OFF|FALSE)\b/i,
  /\bquery_only\b/i,
];

export function validateInitSql(sql) {
  const statements = initStatements(sql);
  const unsafe = statements.find((s) => INIT_FORBIDDEN.some((re) => re.test(s)));
  if (unsafe) {
    return {
      ok: false,
      statements,
      error: `Init SQL may not change whether the session is read-only: ${unsafe.slice(0, 60)}`,
    };
  }
  const bad = statements.filter((s) => !INIT_ALLOWED.test(s));
  if (bad.length) {
    return {
      ok: false,
      statements,
      error: `Init SQL may only configure the session (SET, ALTER SESSION, USE, PRAGMA). `
        + `This is not allowed: ${bad[0].slice(0, 60)}`,
    };
  }
  return { ok: true, statements, error: '' };
}

/**
 * Keep-alive, expressed the way each driver wants it.
 *
 * `seconds` is what the user typed. 0 or blank means "leave the driver alone",
 * which is different from "keep alive every 0 seconds".
 */
export function keepAliveConfig(kind, seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return {};
  const ms = Math.round(s * 1000);
  switch (kind) {
    case 'postgres':
      return { keepAlive: true, keepAliveInitialDelayMillis: ms };
    case 'mysql':
      return { enableKeepAlive: true, keepAliveInitialDelay: ms };
    default:
      // The other drivers have no keep-alive knob; saying so beats pretending.
      return {};
  }
}

/**
 * Everything a connection's saved settings contribute to the driver config.
 *
 * Order matters: keep-alive is applied first so an explicit driver property of
 * the same name wins — the user typing it by hand is a deliberate override of
 * the checkbox.
 */
export function sessionConfig(conn, kind) {
  const { props, rejected } = parseDriverProps(conn?.driver_props ?? conn?.driverProps, kind);
  return {
    config: { ...keepAliveConfig(kind, conn?.keep_alive ?? conn?.keepAlive), ...props },
    rejected,
  };
}

/** Does this connection have anything to run at session start? */
export function hasInitSql(conn) {
  return initStatements(conn?.init_sql ?? conn?.initSql).length > 0;
}

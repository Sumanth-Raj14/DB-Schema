/**
 * connectionErrors.js — turn raw driver error text into actionable diagnostics.
 *
 * Every database driver fails with its own cryptic string ("ECONNREFUSED",
 * "password authentication failed", "ER_ACCESS_DENIED_ERROR"). This module maps
 * those to a stable `code`, a human title, and concrete recovery hints so the UI
 * can tell the user *what* went wrong and *what to do*, instead of echoing a
 * raw exception. Pure and dependency-free → unit-tested.
 *
 * @typedef {Object} Diagnostics
 * @property {string}   code     Stable machine code (AUTH_FAILED, TIMEOUT, …).
 * @property {string}   title    Short human summary.
 * @property {string}   detail   The underlying driver message (verbatim).
 * @property {string[]} hints    Ordered, concrete recovery suggestions.
 */

const TARGET = (conn) => {
  if (!conn) return 'the database';
  if (conn.type === 'sqlite') return conn.filepath || 'the SQLite file';
  return `${conn.host || 'host'}:${conn.port || '?'}`;
};

/**
 * @param {string|Error} error
 * @param {Object} [conn]
 * @returns {Diagnostics}
 */
export function classifyConnectionError(error, conn = {}) {
  const detail = (error && error.message) || String(error || 'Unknown error');
  const m = detail.toLowerCase();
  const where = TARGET(conn);
  const engine = conn.type || 'database';

  const D = (code, title, hints) => ({ code, title, detail, hints });

  // ── Missing native/driver module ──────────────────────────────────────────
  if (/cannot find module|cannot find package|err_module_not_found|module not found|is not a function|requires? .* to be installed/.test(m)) {
    // Name the actual missing package when the message includes it (e.g. ssh2).
    const pkg = (detail.match(/(?:package|module)\s+['"]([^'"]+)['"]/i) || [])[1];
    const what = pkg ? `The "${pkg}" package` : `The ${engine} driver`;
    return D('DRIVER_MISSING', `${what} isn't installed`, [
      pkg ? `Install ${pkg} on the server (npm install ${pkg}).` : `Install the driver package for ${engine} on the server.`,
      'Restart the API server after installing.',
    ]);
  }

  // ── SQLite file problems ────────────────────────────────────────────────────
  if (conn.type === 'sqlite' || /sqlite/.test(m)) {
    if (/no database file selected|unable to open database|cannot open|enoent|no such file|directory does not exist/.test(m)) {
      return D('FILE_NOT_FOUND', `Can't open the database file`, [
        `Check the path exists and is reachable: ${conn.filepath || '(no path set)'}`,
        'Use an absolute path; on Windows use forward slashes (C:/data/app.db).',
        'Verify the API server process has permission to read the file.',
      ]);
    }
    if (/encryption key|it is encrypted/.test(m)) {
      return D('ENCRYPTED', 'The database is encrypted, or is not a database', [
        'Edit the connection and enter the encryption key (SQLCipher).',
        'If it is not meant to be encrypted, check that the path points at a SQLite file.',
      ]);
    }
    if (/readonly|read-only|attempt to write/.test(m)) {
      return D('READ_ONLY', 'The database file is read-only', [
        'The file or its folder is not writable by the server process.',
      ]);
    }
  }

  // ── Network reachability ────────────────────────────────────────────────────
  if (/econnrefused|connection refused|could not connect|esocket|failed to connect|ora-12541|njs-50[013]|njs-511/.test(m)) {
    return D('CONN_REFUSED', `Connection refused by ${where}`, [
      `Is the ${engine} server running and listening on port ${conn.port}?`,
      'Check a firewall or container port mapping is not blocking it.',
      'Confirm the host/port are correct.',
    ]);
  }
  if (/enotfound|getaddrinfo|eai_again|could not translate host name|name or service not known|njs-512/.test(m)) {
    return D('DNS_FAILURE', `Can't resolve host "${conn.host}"`, [
      'Check the hostname for typos.',
      'Verify DNS / your VPN / /etc/hosts can resolve it.',
    ]);
  }
  if (/etimedout|timeout|timed out|connectiontimeout|njs-510/.test(m)) {
    return D('TIMEOUT', `Timed out connecting to ${where}`, [
      'The host may be unreachable or behind a firewall.',
      'Increase the connection timeout if the network is slow.',
      'Confirm the server accepts connections from this machine.',
    ]);
  }
  if (/ehostunreach|network is unreachable|enetunreach/.test(m)) {
    return D('HOST_UNREACHABLE', `Network can't reach ${where}`, [
      'Check VPN / routing / the host is on the network.',
    ]);
  }

  // ── Oracle connect-string / config (node-oracledb NJS-5xx) ─────────────────
  // Network-flavored NJS codes (500/501 broken, 503 unreachable, 510 timeout,
  // 511 refused, 512 unknown host) are matched above; anything else in the 5xx
  // family is a bad connect string or client configuration, e.g. NJS-515.
  if (/njs-5\d\d/.test(m)) {
    return D('CONFIG_INVALID', 'Invalid Oracle connection settings', [
      'The connect string must be host:port/service_name (Easy Connect) with no stray characters.',
      `Check the host, port, and service name for ${where}.`,
    ]);
  }

  // ── TLS / SSL ───────────────────────────────────────────────────────────────
  if (/no pg_hba|no encryption|sslmode|ssl connection|ssl is required|server does not support ssl|server requires ssl/.test(m)) {
    return D('SSL_REQUIRED', 'The server requires (or rejects) SSL', [
      'Toggle the SSL/TLS option on this connection to match the server policy.',
      'For self-signed certs, enable "trust server certificate".',
    ]);
  }
  if (/self.signed|certificate|tls|ssl3|wrong version number|depth zero|unable to verify/.test(m)) {
    return D('SSL_ERROR', 'SSL/TLS handshake failed', [
      'The server certificate could not be verified.',
      'Enable "trust server certificate" for self-signed/internal certs.',
    ]);
  }

  // ── Missing password ─────────────────────────────────────────────────────────
  // node-postgres quirk: an empty-string password is treated as "not supplied"
  // (its ConnectionParameters `val()` helper skips falsy values), so a
  // passwordless connection to a server that demands SCRAM auth fails deep
  // inside the SASL handshake with a cryptic "must be a string" TypeError
  // instead of a normal auth failure. Surface it as what it actually is.
  if (/client password must be a (non-empty )?string|password must be a string/.test(m)) {
    return D('PASSWORD_REQUIRED', 'This connection needs a password', [
      `The server requires password authentication for user "${conn.username || '(none set)'}" but no password is saved on this connection.`,
      'Open this connection in Manage, enter the password, and save it.',
    ]);
  }

  // ── Windows / Kerberos sign-in ──────────────────────────────────────────────
  if (/windows \(sspi\) or kerberos sign-in|as the windows account that runs the app/.test(m)) {
    return D('WINDOWS_SIGN_IN', 'Windows or Kerberos sign-in', ['See the message above for what this connection can do.']);
  }

  // ── Authentication ──────────────────────────────────────────────────────────
  if (/password authentication failed|access denied for user|login failed for user|authentication failed|er_access_denied|ora-01017|28p01|28000|18456/.test(m)) {
    return D('AUTH_FAILED', 'Authentication failed', [
      `Check the username and password for "${conn.username || '(none)'}".`,
      'Confirm the user is allowed to connect from this host.',
    ]);
  }

  // ── Database selection ──────────────────────────────────────────────────────
  if (/database .* does not exist|unknown database|er_bad_db_error|cannot open database "[^"]*" requested|3d000|catalog .* does not exist|no such catalog/.test(m)) {
    return D('DB_NOT_FOUND', `Database "${conn.database}" not found`, [
      'Check the database name spelling.',
      'Confirm it exists on this server and the user can see it.',
    ]);
  }

  // ── Authorization ───────────────────────────────────────────────────────────
  if (/permission denied|insufficient privilege|not authorized|42501/.test(m)) {
    return D('PERMISSION_DENIED', 'Permission denied', [
      'The account lacks privileges for this operation.',
      'Grant the user read access to the target schema/objects.',
    ]);
  }

  // ── Query / SQL errors (statement-level, not connection-level) ──────────────
  if (/no such table|no such column|relation .* does not exist|column .* does not exist|unknown column|undefined column|undefined table|syntax error|near .*: syntax|incorrect syntax|invalid object name|ambiguous column/.test(m)) {
    return D('SQL_ERROR', 'SQL error', [
      'Check table and column names against the schema.',
      'Verify the SQL syntax for this database dialect.',
    ]);
  }

  return D('UNKNOWN', 'Operation failed', [
    'See the detail below for the raw driver message.',
  ]);
}

/**
 * sslConfig.js — TLS the way libpq spells it.
 *
 * SSL was a checkbox and a "verify certificate" checkbox. That is two of the
 * six states people actually need, and the two that are missing are the ones
 * that matter:
 *
 *   disable      no TLS at all
 *   allow        plaintext, upgrading only if the server insists
 *   prefer       TLS if available, plaintext otherwise  ← encrypted but NOT authenticated
 *   require      TLS mandatory, certificate NOT checked ← encrypted but NOT authenticated
 *   verify-ca    TLS mandatory, chain checked, hostname NOT checked
 *   verify-full  TLS mandatory, chain AND hostname checked
 *
 * The distinction people get wrong — and the reason this is a module with tests
 * rather than two booleans — is that `require` provides **no protection against
 * a man in the middle**. It encrypts to whoever answers. Only `verify-ca` and
 * `verify-full` authenticate the server, and only `verify-full` checks that the
 * certificate was issued for the host actually being dialled. A workbench that
 * called `require` "secure" would be lying to its user.
 *
 * Client certificates are the other half: a server configured for mutual TLS
 * needs the client's cert and key, and there was nowhere to put them.
 */

import { checkServerIdentity } from 'node:tls';

// The mode list and the wordings live in src/utils/sslModes.js so the browser
// can show them without pulling node:tls into the bundle. Re-exported here so
// server-side callers have one import.
export {
  SSL_MODES, encrypts, requiresTls, authenticatesServer, describeMode, labelMode, modeStrength,
} from '../src/utils/sslModes.js';
import { SSL_MODES, authenticatesServer, requiresTls } from '../src/utils/sslModes.js';

/**
 * The connection's mode, tolerating the old boolean columns.
 *
 * Existing saved connections have `ssl` and `ssl_reject_unauthorized` and no
 * mode. Mapping them rather than defaulting everything to `disable` is what
 * stops the upgrade silently turning encryption off on every saved connection.
 */
export function modeOf(conn) {
  const explicit = String(conn?.ssl_mode ?? conn?.sslMode ?? '').trim().toLowerCase();
  if (SSL_MODES.includes(explicit)) return explicit;

  const on = conn?.ssl === 1 || conn?.ssl === true || conn?.ssl === '1';
  if (!on) return 'disable';
  const verify = conn?.ssl_reject_unauthorized ?? conn?.sslRejectUnauthorized;
  // The old "verify server certificate" checkbox checked the chain via
  // rejectUnauthorized, which in Node also checks the hostname — that is
  // verify-full, not verify-ca.
  return (verify === 1 || verify === true || verify === '1') ? 'verify-full' : 'prefer';
}

/**
 * Check the settings make sense before a connection is attempted.
 * @returns {{ok, error, warning}}
 */
export function checkSsl(conn, { exists } = {}) {
  const mode = modeOf(conn);
  if (!SSL_MODES.includes(mode)) return { ok: false, error: `Unknown SSL mode "${mode}".`, warning: '' };

  const ca = conn?.ssl_ca ?? conn?.sslCa;
  const cert = conn?.ssl_cert ?? conn?.sslCert;
  const key = conn?.ssl_key ?? conn?.sslKey;

  if (authenticatesServer(mode) && !ca) {
    return {
      ok: false,
      error: `"${mode}" checks the server's certificate against a CA, so a CA certificate file is required. `
        + 'Without one, use "require" — but note it does not verify the server.',
      warning: '',
    };
  }
  // A cert without its key (or the reverse) is a half-configured mutual TLS
  // setup, which fails inside the driver with a message about neither file.
  if (cert && !key) return { ok: false, error: 'A client certificate needs its private key.', warning: '' };
  if (key && !cert) return { ok: false, error: 'A client key needs its certificate.', warning: '' };

  if (exists) {
    for (const [label, path] of [['CA certificate', ca], ['client certificate', cert], ['client key', key]]) {
      if (path && !exists(path)) {
        return { ok: false, error: `The ${label} file was not found: ${path}`, warning: '' };
      }
    }
  }

  const warning = (mode === 'require')
    ? 'This encrypts the connection but does not check who is on the other end. Use verify-full where you can.'
    : (mode === 'prefer' ? 'This falls back to plaintext when the server has no TLS.' : '');
  return { ok: true, error: '', warning };
}

/**
 * Build the driver's TLS options.
 *
 * @param {string} kind      engine family
 * @param {object} conn      the connection record
 * @param {(p:string)=>Buffer} readFile  injected so this stays pure and testable
 * @returns {false|object}   false means "no TLS"; otherwise the driver's ssl object
 */
export function sslOptions(kind, conn, readFile) {
  const mode = modeOf(conn);
  if (mode === 'disable' || mode === 'allow') return false;

  const read = (p) => (p ? readFile(p) : undefined);
  const ca = read(conn?.ssl_ca ?? conn?.sslCa);
  const cert = read(conn?.ssl_cert ?? conn?.sslCert);
  const key = read(conn?.ssl_key ?? conn?.sslKey);
  const passphrase = conn?.ssl_key_password ?? conn?.sslKeyPassword;

  const opts = {};
  if (ca) opts.ca = ca;
  if (cert) opts.cert = cert;
  if (key) opts.key = key;
  if (key && passphrase) opts.passphrase = passphrase;

  // `rejectUnauthorized` is the chain check. In Node it ALSO performs the
  // hostname check, so verify-ca cannot simply set it and stop.
  opts.rejectUnauthorized = authenticatesServer(mode);

  if (mode === 'verify-ca') {
    // verify-ca means "signed by my CA", nothing about the name on it. Node has
    // no flag for that, so the hostname check is replaced with one that always
    // passes — the chain check above still runs.
    opts.checkServerIdentity = () => undefined;
  } else if (mode === 'verify-full') {
    // A server reached by IP, or through an SSH tunnel on 127.0.0.1, presents a
    // certificate for its REAL name — so verify-full could never succeed there
    // without saying which name to expect.
    //
    // Setting `servername` alone is not enough: node-postgres overwrites it
    // with the host it dialled whenever that host is not an IP literal, so the
    // override silently does nothing. Measured, not assumed — the live test
    // failed with "Host: localhost" while servername said otherwise. Supplying
    // the identity check directly cannot be clobbered.
    const expected = conn?.ssl_server_name ?? conn?.sslServerName;
    if (expected) {
      opts.servername = expected;                        // SNI, where it survives
      opts.checkServerIdentity = (_host, cert) => checkServerIdentity(expected, cert);
    }
  }

  if (kind === 'mssql') {
    // tedious nests TLS options and spells the trust flag inversely.
    return {
      encrypt: true,
      trustServerCertificate: !authenticatesServer(mode),
      cryptoCredentialsDetails: opts,
    };
  }
  return opts;
}

/**
 * May the driver fall back to plaintext when the server refuses TLS?
 *
 * This is the whole difference between prefer and require, and getting it
 * backwards turns a mandatory-TLS connection into an optional one.
 */
export function allowsPlaintextFallback(conn) {
  return !requiresTls(modeOf(conn));
}

/**
 * appPrefs.js — small application preferences that are not per-connection and
 * not per-table.
 *
 * The two existing preference stores are scoped: connectionPrefs.js is about
 * connections, gridPrefs.js is about one table. These are neither — they change
 * how the whole app behaves — so they live here rather than being wedged into
 * one of those and inheriting its scoping.
 *
 * Deliberately NOT part of a workspace (see utils/workspaces.js): switching
 * which piece of work you are on should not silently turn the bundled examples
 * back on.
 *
 * Storage is injected so every rule here is testable without a browser, and
 * every access is guarded — a private window or blocked site data makes
 * localStorage throw on read, not just return null.
 */

const KEY = 'bbf_app_prefs';

/** Defaults, and the shape. A key absent from storage falls back to these. */
export const DEFAULT_PREFS = Object.freeze({
  // Valentina's "Prefs: Enable | Disable Examples". The bundled snippets are
  // useful on day one and clutter once you have your own.
  showExampleSnippets: true,
  // Show the engine's conventional SSL file locations next to the SSL fields.
  showSslPathHints: true,
  // Font family for the exported ER diagram. An id from DIAGRAM_FONTS in
  // utils/diagramPrint.js; an unknown id falls back there, so a stale value
  // from an older build cannot produce a diagram with no font at all.
  diagramFont: 'default',
});

function read(storage) {
  try {
    const raw = JSON.parse(storage.getItem(KEY));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

/** Every preference, with defaults filled in. Never throws. */
export function loadPrefs(storage) {
  const saved = read(storage);
  const out = { ...DEFAULT_PREFS };
  for (const k of Object.keys(DEFAULT_PREFS)) {
    // Only accept a stored value of the same type as the default; a corrupted
    // or hand-edited file must not turn a boolean into a string that is then
    // truthy forever.
    if (typeof saved[k] === typeof DEFAULT_PREFS[k]) out[k] = saved[k];
  }
  return out;
}

/** Set one preference. Unknown keys are ignored rather than stored. */
export function setPref(storage, key, value) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key)) return loadPrefs(storage);
  const next = { ...loadPrefs(storage), [key]: value };
  try { storage.setItem(KEY, JSON.stringify(next)); } catch { /* quota / unavailable */ }
  return next;
}

/* ── SSL path hints ────────────────────────────────────────────────────────── */

/**
 * Where each engine looks for client certificates by default.
 *
 * Shown as a hint, never auto-filled: pointing a connection at a certificate
 * the user did not choose is the kind of surprise that is hard to debug, and on
 * a shared machine it could mean connecting as someone else.
 */
const SSL_DEFAULTS = {
  postgres: {
    note: 'PostgreSQL reads these automatically when the fields are left empty.',
    unix: { ca: '~/.postgresql/root.crt', cert: '~/.postgresql/postgresql.crt', key: '~/.postgresql/postgresql.key' },
    win: {
      ca: '%APPDATA%\\postgresql\\root.crt',
      cert: '%APPDATA%\\postgresql\\postgresql.crt',
      key: '%APPDATA%\\postgresql\\postgresql.key',
    },
  },
  mysql: {
    note: 'MySQL has no per-user default; these are the usual server locations.',
    unix: { ca: '/etc/mysql/ca.pem', cert: '/etc/mysql/client-cert.pem', key: '/etc/mysql/client-key.pem' },
    win: {
      ca: 'C:\\ProgramData\\MySQL\\ca.pem',
      cert: 'C:\\ProgramData\\MySQL\\client-cert.pem',
      key: 'C:\\ProgramData\\MySQL\\client-key.pem',
    },
  },
};

/**
 * Default certificate paths for an engine kind, or null when that engine has
 * no convention worth stating. `platform` is 'win' or anything else.
 */
export function sslPathHints(engineKind, platform = 'unix') {
  const spec = SSL_DEFAULTS[engineKind];
  if (!spec) return null;
  const paths = platform === 'win' ? spec.win : spec.unix;
  return { note: spec.note, ...paths };
}

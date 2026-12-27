/**
 * workspaces.js — save and restore "where I was working".
 *
 * Every piece of session state already persists on its own: open SQL tabs per
 * connection, the active perspective, dashboard panels, ERD notation, grid
 * filters and layouts. What was missing is a way to keep more than one SET of
 * them — so switching from the billing investigation to the migration work and
 * back means rebuilding every tab by hand.
 *
 * A workspace is therefore a named snapshot of exactly those keys, not a new
 * parallel state tree. That is the whole trick: nothing else has to know
 * workspaces exist, and a feature that persists itself tomorrow is included the
 * day it picks a `bbf_` key.
 *
 * Storage is injected so every rule here is testable without a browser.
 */

const LIST_KEY = 'bbf_workspaces';

/**
 * Keys a workspace owns. Prefix entries capture every key that starts with them
 * (SQL tabs and dashboards are per-connection, so their names are not fixed).
 *
 * Deliberately an allow-list. Snapshotting all of `bbf_*` would swallow the
 * workspace list itself, and restoring would then delete the other workspaces.
 */
export const WORKSPACE_KEYS = Object.freeze({
  exact: [
    'bbf_active_tab',       // which perspective was open
    'bbf_erd_notation',     // diagram notation choice
    'bbf_grid_filters',     // named grid filters, all tables
    'bbf_grid_layouts',     // named column layouts, all tables
    'bbf_cell_formats',     // per-column number/currency formatting
    'bbf_schema_versions',  // schema snapshots taken in this line of work
    'bbf_import_mappings',  // saved column mappings for the importer
    // A workspace is "where I was working", which includes which connections
    // were starred and which ones were open recently — returning to a line of
    // work with the wrong favourites is returning to the wrong desk.
    'bbf_conn_favorites',   // starred connections
    'bbf_conn_recent',      // recently opened connections
    'bbf_sql_snippets',     // saved SQL snippets
  ],
  prefixes: [
    'bbf_sql_tabs_',        // open SQL editor tabs, per connection
    'bbf_dash_',            // dashboard panels, per connection
  ],
});

/** True if a workspace is allowed to own this key. */
export function owns(key) {
  const k = String(key || '');
  if (k === LIST_KEY) return false;                       // never snapshot the list of snapshots
  return WORKSPACE_KEYS.exact.includes(k)
    || WORKSPACE_KEYS.prefixes.some((p) => k.startsWith(p));
}

/** Every key currently present that a workspace owns. */
export function ownedKeys(storage) {
  const out = [];
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (owns(k)) out.push(k);
  }
  return out.sort();
}

/**
 * Snapshot the current session.
 * `connectionId` is kept alongside so restoring can reopen the same database;
 * nothing secret is captured — connections themselves live in the server store.
 */
export function captureWorkspace(storage, { connectionId = null, savedAt = null } = {}) {
  const keys = {};
  for (const k of ownedKeys(storage)) keys[k] = storage.getItem(k);
  return { connectionId, savedAt, keys };
}

/**
 * Restore a snapshot.
 *
 * Owned keys absent from the snapshot are REMOVED, not left behind: a workspace
 * saved with three SQL tabs must not restore as three tabs plus whatever the
 * last session left open. Keys the workspace does not own are untouched.
 *
 * @returns { written, removed } key names, for the toast and for tests.
 */
export function applyWorkspace(workspace, storage) {
  const keys = workspace?.keys || {};
  const removed = [];
  for (const k of ownedKeys(storage)) {
    if (!Object.prototype.hasOwnProperty.call(keys, k)) { storage.removeItem(k); removed.push(k); }
  }
  const written = [];
  for (const [k, v] of Object.entries(keys)) {
    // A snapshot carrying a key it does not own would otherwise be a way to
    // write anywhere in storage, including the workspace list.
    if (!owns(k) || v == null) continue;
    storage.setItem(k, v);
    written.push(k);
  }
  return { written: written.sort(), removed };
}

/* ── The named list ────────────────────────────────────────────────────────── */

function readList(storage) {
  try {
    const raw = JSON.parse(storage.getItem(LIST_KEY));
    return Array.isArray(raw) ? raw.filter((w) => w && typeof w.name === 'string') : [];
  } catch { return []; }
}

function writeList(storage, list) {
  try { storage.setItem(LIST_KEY, JSON.stringify(list)); } catch { /* quota / unavailable */ }
  return list;
}

export function loadWorkspaces(storage) {
  return readList(storage);
}

/** Save the current session under `name`. Re-saving a name replaces it. */
export function saveWorkspace(storage, name, { connectionId = null, savedAt = null } = {}) {
  const clean = String(name || '').trim();
  if (!clean) return readList(storage);                   // a blank name can never be recalled
  const entry = { name: clean, ...captureWorkspace(storage, { connectionId, savedAt }) };
  const list = readList(storage);
  const i = list.findIndex((w) => w.name.toLowerCase() === clean.toLowerCase());
  const next = i < 0 ? [...list, entry] : list.map((w, j) => (j === i ? entry : w));
  return writeList(storage, next);
}

export function deleteWorkspace(storage, name) {
  return writeList(storage, readList(storage).filter((w) => w.name !== name));
}

/** Restore by name. Returns null if there is no such workspace. */
export function openWorkspace(storage, name) {
  const ws = readList(storage).find((w) => w.name === name);
  if (!ws) return null;
  return { ...applyWorkspace(ws, storage), workspace: ws };
}

/** One line for the picker: "3 SQL tabs · 2 dashboards · saved 5 Jan". */
export function describeWorkspace(ws) {
  const keys = Object.keys(ws?.keys || {});
  const bits = [];
  const tabs = keys.filter((k) => k.startsWith('bbf_sql_tabs_')).length;
  const dashes = keys.filter((k) => k.startsWith('bbf_dash_')).length;
  if (tabs) bits.push(`${tabs} connection${tabs === 1 ? '' : 's'} with SQL tabs`);
  if (dashes) bits.push(`${dashes} dashboard${dashes === 1 ? '' : 's'}`);
  if (!bits.length) bits.push('no open editors');
  if (ws?.savedAt) bits.push(`saved ${ws.savedAt}`);
  return bits.join(' · ');
}

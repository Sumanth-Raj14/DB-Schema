/**
 * cloudSync.js — keep snippets, bookmarks and the connection list the same on
 * several computers, through a folder Google Drive, Dropbox or OneDrive already
 * syncs. The app only reads and writes one file there, so it needs no account.
 *
 * Passwords and keys are never written to that file.
 */
import { loadSnippets, replaceSnippets } from './snippets.js';
import { bookmarkId, loadBookmarks, replaceBookmarks } from './objectFilter.js';

export const SYNC_FILE = 'database-workbench-sync.json';
const FORMAT = 'database-workbench-sync';
const BASE_KEY = 'bbf_sync_base';
const MAX_BYTES = 20 * 1024 * 1024;

// An allow-list: settings such as driver properties can carry credentials.
const CONNECTION_FIELDS = ['name', 'type', 'host', 'port', 'database', 'username', 'filepath', 'subsystem',
  'workspace', 'environment', 'ssl', 'ssl_mode', 'timeout', 'ssh_enabled', 'ssh_host', 'ssh_port', 'ssh_user', 'auth_mode', 'aws_region'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const nameKey = (name) => String(name).toLowerCase();

/**
 * Three-way merge of two Maps against what both held after the last sync.
 * An edit beats a deletion; when both sides edited one item, this side stays
 * and `keepBoth(theirs, taken)` may return the other as a second item.
 */
export function merge(base, local, remote, keepBoth) {
  const out = new Map();
  for (const id of new Set([...local.keys(), ...remote.keys()])) {
    const b = base.get(id); const l = local.get(id); const r = remote.get(id);
    if (l === undefined) { if (b === undefined || !same(b, r)) out.set(id, r); continue; }
    if (r === undefined) { if (b === undefined || !same(b, l)) out.set(id, l); continue; }
    if (same(l, r) || same(b, r)) out.set(id, l);
    else if (b !== undefined && same(b, l)) out.set(id, r);
    else { out.set(id, l); const extra = keepBoth?.(r, (k) => local.has(k) || remote.has(k) || out.has(k)); if (extra) out.set(extra.id, extra); }
  }
  return out;
}

const text = (v) => typeof v === 'string' && v.trim() !== '';

/** Read the sync file, refusing what is not one and dropping malformed items. */
export function parseSyncFile(raw) {
  const empty = { snippets: new Map(), bookmarks: new Map(), connections: new Map() };
  if (!raw.trim()) return empty;
  let doc;
  try { doc = JSON.parse(raw); } catch { throw new Error(`${SYNC_FILE} is damaged: it is not JSON. It was not changed. Restore it from your cloud folder's history, or delete it to start again.`); }
  if (doc?.format !== FORMAT) throw new Error(`${SYNC_FILE} in that folder belongs to something else, so it was not changed.`);
  if (Number(doc.version) > 1) throw new Error('That file was written by a newer version of this app. Update this one first.');
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  return {
    snippets: new Map(list(doc.snippets).filter((s) => text(s.id) && text(s.prefix) && text(s.body)).map((s) => [s.id, s])),
    bookmarks: new Map(list(doc.bookmarks).filter((b) => text(b.connection) && text(b.name)).map((b) => [portableId(b), b])),
    connections: new Map(list(doc.connections).filter((c) => text(c.name) && text(c.type)).map((c) => [nameKey(c.name), pick(c)])),
  };
}

/** Of the driver properties, only a warehouse's role and schema travel. */
function roleAndSchema({ type, driver_props: props }) {
  if (type !== 'snowflake' && type !== 'databricks') return {};
  try {
    const { role, schema } = JSON.parse(props);
    return role || schema ? { driver_props: JSON.stringify({ role, schema }) } : {};
  } catch { return {}; }
}

const pick = (c) => ({
  ...Object.fromEntries(CONNECTION_FIELDS.filter((k) => c[k] !== undefined && c[k] !== null && c[k] !== '' && c[k] !== 0).map((k) => [k, c[k]])),
  ...roleAndSchema(c),
});
// Connection ids differ between computers, so a shared bookmark names its connection.
const portableId = (b) => bookmarkId(nameKey(b.connection), b.schema, b.name);

function readBase() {
  const none = { snippets: new Map(), bookmarks: new Map(), connections: new Set() };
  try {
    const b = JSON.parse(localStorage.getItem(BASE_KEY));
    return b ? { snippets: new Map(b.snippets), bookmarks: new Map(b.bookmarks), connections: new Set(b.connections) } : none;
  } catch { return none; }
}

/** Forget the last sync, when another folder is chosen: its contents are new. */
export const forgetSync = () => { try { localStorage.removeItem(BASE_KEY); } catch { /* nothing stored */ } };

/**
 * One sync. `file` has `read(): Promise<string>` ('' when absent) and
 * `write(text)`; `api` is the app's client.
 */
export async function syncWith(file, api) {
  const raw = await file.read();
  if (raw.length > MAX_BYTES) throw new Error('The sync file is too large to be one this app wrote.');
  const remote = parseSyncFile(raw);
  const base = readBase();

  const mine = (await api.getConnections()).connections || [];
  const localConnections = new Map(mine.map((c) => [nameKey(c.name), pick(c)]));

  // Connections: only ever added here, never changed or removed. One deleted on
  // this computer leaves the file instead of coming back.
  const incoming = [...remote.connections].filter(([k]) => !localConnections.has(k) && !base.connections.has(k)).map(([, c]) => c);
  let connectionError = '';
  if (incoming.length) {
    const r = await api.importConnections({ format: 'bbf-workbench-connections', version: 1, containsSecrets: false, connections: incoming }, 'skip')
      .catch((e) => ({ success: false, error: e.message }));
    if (!r.success) connectionError = r.error || 'The connections were not added.';
  }
  const now = incoming.length ? (await api.getConnections()).connections || [] : mine;
  const nowByKey = new Map(now.map((c) => [nameKey(c.name), c]));
  const outConnections = new Map([...remote.connections].filter(([k]) => nowByKey.has(k) || !base.connections.has(k)));
  for (const [k, c] of nowByKey) outConnections.set(k, pick(c));

  const localSnippets = new Map(loadSnippets().map((s) => [s.id, s]));
  let conflicts = 0;
  const snippets = merge(base.snippets, localSnippets, remote.snippets, (theirs, taken) => {
    conflicts += 1;
    let n = 2;
    while (taken(`${theirs.id}_${n}`)) n += 1;
    return { ...theirs, id: `${theirs.id}_${n}`, prefix: `${theirs.prefix}_${n}`, label: `${theirs.label || theirs.prefix} (other computer)` };
  });

  const nameById = new Map(now.map((c) => [String(c.id), c.name]));
  const localBookmarks = new Map();
  const orphans = [];   // bookmarks of a connection that is gone: left alone, not shared
  for (const b of loadBookmarks()) {
    const connection = nameById.get(String(b.connectionId));
    if (!connection) { orphans.push(b); continue; }
    const p = { connection: nameKey(connection), schema: b.schema ?? null, name: b.name, type: b.type };
    localBookmarks.set(portableId(p), p);
  }
  // One for a connection this computer does not have cannot be shown here, so
  // its absence here is not a deletion.
  const elsewhere = new Map([...remote.bookmarks].filter(([, b]) => !nowByKey.has(nameKey(b.connection))));
  const bookmarks = merge(base.bookmarks, new Map([...localBookmarks, ...elsewhere]), remote.bookmarks);

  // The file first: if it cannot be written, nothing here has changed yet.
  const doc = { format: FORMAT, version: 1, snippets: [...snippets.values()], bookmarks: [...bookmarks.values()], connections: [...outConnections.values()] };
  await file.write(JSON.stringify(doc, null, 2));

  replaceSnippets([...snippets.values()]);
  replaceBookmarks([...orphans, ...[...bookmarks.values()].filter((b) => nowByKey.has(nameKey(b.connection))).map((b) => {
    const connectionId = nowByKey.get(nameKey(b.connection)).id;
    return { id: bookmarkId(connectionId, b.schema, b.name), connectionId, schema: b.schema, name: b.name, type: b.type };
  })]);
  localStorage.setItem(BASE_KEY, JSON.stringify({ snippets: [...snippets], bookmarks: [...bookmarks], connections: [...nowByKey.keys()] }));

  return {
    snippets: snippets.size, bookmarks: bookmarks.size, connections: outConnections.size,
    addedConnections: connectionError ? 0 : incoming.length, conflicts, connectionError,
  };
}

/* ── the folder: chosen once, remembered by the browser ────────────────── */

export const canSync = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function' && !!window.indexedDB;

const store = (mode, work) => new Promise((resolve, reject) => {
  const open = indexedDB.open('bbf-sync', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('folder');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const req = work(open.result.transaction('folder', mode).objectStore('folder'));
    req.onsuccess = () => { resolve(req.result); open.result.close(); };
    req.onerror = () => { reject(req.error); open.result.close(); };
  };
});
export const savedFolder = () => store('readonly', (s) => s.get('dir'));
export async function chooseFolder() {
  const dir = await window.showDirectoryPicker({ id: 'bbf-sync', mode: 'readwrite' });
  await store('readwrite', (s) => s.put(dir, 'dir'));
  forgetSync();
  return dir;
}

/** The sync file inside a chosen folder. Call from a click: it may ask for access. */
export async function folderFile(dir) {
  if (await dir.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('The browser was not given access to that folder.');
  return {
    async read() {
      try { return await (await (await dir.getFileHandle(SYNC_FILE)).getFile()).text(); }
      catch (e) { if (e.name === 'NotFoundError') return ''; throw e; }
    },
    async write(body) {
      const out = await (await dir.getFileHandle(SYNC_FILE, { create: true })).createWritable();
      await out.write(body);
      await out.close();   // the browser swaps the finished file in here
    },
  };
}

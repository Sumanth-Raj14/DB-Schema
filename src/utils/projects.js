/**
 * projects.js — named projects: the artefacts one piece of work owns.
 *
 * WHY THIS IS NOT A WORKSPACE (utils/workspaces.js), because a reader will ask:
 * a workspace is "the tabs I had open" — a snapshot of UI state keys, restored
 * by reloading, overwritten every time you save over the name. A project is
 * "the artefacts this piece of work owns" — which connections it uses, and the
 * queries, reports and scripts someone wrote for it. The line between them is:
 * if reopening the app would recreate the thing, it is workspace state; if
 * losing it would mean retyping work, it is a project item.
 *
 * That line has a hard consequence, which is the real reason the two cannot
 * share a store: applyWorkspace() REMOVES every owned key the snapshot does not
 * carry. So `bbf_projects` is deliberately absent from WORKSPACE_KEYS — were it
 * owned, switching to a workspace saved before a project existed would silently
 * delete that project. A test asserts that it stays unowned.
 *
 * Storage is injected and every access is guarded: in a private window
 * localStorage throws on read rather than returning null.
 */

const KEY = 'bbf_projects';

/** The marker an exported file must carry to be accepted back. */
export const PROJECT_FORMAT = 'bbf-project';

/** What a project can hold. An item of any other kind is not stored. */
export const PROJECT_KINDS = Object.freeze(['connection', 'query', 'report', 'script', 'form']);

/**
 * Payload keys that may hold a credential.
 *
 * A project is a thing people mail to a colleague, so it must describe WHICH
 * database, never how to log into it — a connection item keeps a reference and
 * a name and the server keeps the secret. Stripping happens where items enter
 * the store (addItem and importProject both route through sanitizeItem), so an
 * export cannot leak what storage never held.
 *
 * `dsn`/connection strings are in the list because they routinely embed a
 * password; plain `url` is not, because a report legitimately has one and
 * over-stripping would quietly break payloads.
 */
const SECRET_KEY = /^pass$|pass(word|phrase)|pwd|secret|token|credential|authoriz|api[-_]?key|access[-_]?key|private[-_]?key|ssl[-_]?key|^dsn$|connection[-_]?string/i;

/** Nesting a payload is plausible; nesting it 4 deep is not. Also bounds a crafted import. */
const MAX_DEPTH = 4;

/** Strip credential-shaped keys at any depth. Names of removed keys land in `found`. */
function stripSecrets(value, found, depth = 0) {
  if (Array.isArray(value)) return depth >= MAX_DEPTH ? [] : value.map((v) => stripSecrets(v, found, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return {};
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    // `out.__proto__ = {...}` would set the prototype rather than a property —
    // JSON.parse hands that key through as an own property, so a crafted file
    // could otherwise reshape the object it lands in.
    if (k === '__proto__') continue;
    if (SECRET_KEY.test(k)) { found.push(k); continue; }
    out[k] = stripSecrets(v, found, depth + 1);
  }
  return out;
}

function newId() {
  return `prj_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * One item, rebuilt from known fields rather than spread.
 *
 * Rebuilding is the point: an imported object cannot smuggle extra properties
 * into the store just because it was in the file. Returns null when the item is
 * not of a known kind with a name — the caller decides whether that is fatal.
 */
export function sanitizeItem(raw, found = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!PROJECT_KINDS.includes(raw.kind)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return null;
  const payload = stripSecrets(
    raw.payload && typeof raw.payload === 'object' ? raw.payload : {},
    found,
  );
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `itm_${Math.random().toString(36).slice(2, 10)}`,
    kind: raw.kind,
    name,
    payload,
  };
}

function isProject(p) {
  return !!p && typeof p === 'object' && !Array.isArray(p)
    && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.items);
}

function read(storage) {
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(KEY));
    return Array.isArray(raw) ? raw.filter(isProject) : [];
  } catch { return []; }
}

/** @returns true when it actually landed — quota and private windows both throw. */
function write(storage, list) {
  if (!storage) return false;
  try { storage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; }
}

/* ── Projects ──────────────────────────────────────────────────────────────── */

export function loadProjects(storage) {
  return read(storage);
}

export function getProject(storage, id) {
  return read(storage).find((p) => p.id === id) || null;
}

/** @returns the new project, or null if the name was blank or the save failed. */
export function createProject(storage, name) {
  const clean = String(name || '').trim();
  if (!clean) return null;                       // a nameless project cannot be told from another
  const project = { id: newId(), name: clean, createdAt: new Date().toISOString(), items: [] };
  return write(storage, [...read(storage), project]) ? project : null;
}

// Project-level calls return the whole list (that is what a picker re-renders);
// item-level calls below return the one project (that is what an item list
// re-renders). Returning both everywhere would just be noise at the call sites.

export function renameProject(storage, id, name) {
  const clean = String(name || '').trim();
  const list = read(storage);
  if (!clean) return list;
  const next = list.map((p) => (p.id === id ? { ...p, name: clean } : p));
  write(storage, next);
  return next;
}

export function deleteProject(storage, id) {
  const next = read(storage).filter((p) => p.id !== id);
  write(storage, next);
  return next;
}

/* ── Items ─────────────────────────────────────────────────────────────────── */

/** @returns the updated project, or null if there is no such project or the item is not valid. */
export function addItem(storage, id, item) {
  const list = read(storage);
  const target = list.find((p) => p.id === id);
  if (!target) return null;
  const clean = sanitizeItem(item);
  if (!clean) return null;
  const updated = { ...target, items: [...target.items, clean] };
  // A form that did not fit in browser storage must not be reported as saved.
  return write(storage, list.map((p) => (p.id === id ? updated : p))) ? updated : null;
}

/** Replace an item's name and payload, keeping its id and place. @returns the updated project or null. */
export function updateItem(storage, id, itemId, change) {
  const list = read(storage);
  const target = list.find((p) => p.id === id);
  const old = target?.items.find((i) => i.id === itemId);
  const clean = old && sanitizeItem({ ...old, ...change, id: old.id, kind: old.kind });
  if (!clean) return null;
  const updated = { ...target, items: target.items.map((i) => (i.id === itemId ? clean : i)) };
  return write(storage, list.map((p) => (p.id === id ? updated : p))) ? updated : null;
}

export function removeItem(storage, id, itemId) {
  const list = read(storage);
  const target = list.find((p) => p.id === id);
  if (!target) return null;
  const updated = { ...target, items: target.items.filter((i) => i.id !== itemId) };
  write(storage, list.map((p) => (p.id === id ? updated : p)));
  return updated;
}

export function listItems(storage, id) {
  return getProject(storage, id)?.items || [];
}

/* ── Export / import ───────────────────────────────────────────────────────── */

/** A project as a file. Items go through the same sanitiser as on the way in. */
export function exportProject(project) {
  const items = (Array.isArray(project?.items) ? project.items : [])
    .map((i) => sanitizeItem(i))
    .filter(Boolean);
  return JSON.stringify({
    format: PROJECT_FORMAT,
    version: 1,
    project: {
      id: typeof project?.id === 'string' ? project.id : '',
      name: String(project?.name || ''),
      createdAt: project?.createdAt || null,
      items,
    },
  }, null, 2);
}

/**
 * Read a project file from outside the app.
 *
 * This is the only function here that handles data nobody in this app wrote, so
 * it trusts none of it: the shape is checked before anything is stored, the
 * project is REBUILT from known fields, credentials are stripped, and an id
 * that already exists gets a new one rather than overwriting the project that
 * holds it — silently replacing someone's work because two files share an id is
 * the failure this guards.
 *
 * @returns { project, errors } — `project` is null when nothing was stored.
 *   `errors` can be non-empty alongside a project: an item was dropped, a
 *   credential was removed, or the id was changed. All three must be said out
 *   loud, never done quietly.
 */
export function importProject(storage, json) {
  const errors = [];
  let body;
  try { body = JSON.parse(String(json)); } catch { return { project: null, errors: ['That is not valid JSON.'] }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { project: null, errors: ['Expected a project file, got a bare value.'] };
  }
  if (body.format !== PROJECT_FORMAT) {
    return { project: null, errors: [`Not a ${PROJECT_FORMAT} file.`] };
  }
  const src = body.project;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    return { project: null, errors: ['The file carries no project.'] };
  }
  const name = typeof src.name === 'string' ? src.name.trim() : '';
  if (!name) return { project: null, errors: ['The project in the file has no name.'] };

  const secrets = [];
  const items = [];
  if (src.items != null && !Array.isArray(src.items)) errors.push('Items were not a list; imported with none.');
  for (const raw of Array.isArray(src.items) ? src.items : []) {
    const clean = sanitizeItem(raw, secrets);
    if (clean) items.push(clean);
    else errors.push(`Dropped an item that is not a named ${PROJECT_KINDS.join('/')}.`);
  }
  if (secrets.length) {
    errors.push(`Credentials are never imported; removed: ${[...new Set(secrets)].sort().join(', ')}.`);
  }

  const list = read(storage);
  let id = typeof src.id === 'string' && src.id ? src.id : newId();
  if (list.some((p) => p.id === id)) {
    id = newId();
    errors.push('A different project already uses that id, so this came in as a new project rather than replacing it.');
  }
  const project = { id, name, createdAt: new Date().toISOString(), items };
  if (!write(storage, [...list, project])) {
    return { project: null, errors: [...errors, 'Could not save the project — browser storage is full or unavailable.'] };
  }
  return { project, errors };
}

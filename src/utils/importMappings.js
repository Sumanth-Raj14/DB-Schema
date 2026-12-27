/**
 * importMappings.js — save a column mapping and use it again next month.
 *
 * The importer auto-matches columns by name and lets you correct it. That
 * correction was thrown away on close, so a monthly file whose headers do not
 * match the table was re-mapped by hand every time.
 *
 * The one decision that matters: a saved mapping stores the source column's
 * NAME, not its position. A supplier adding a column at the front would
 * otherwise silently shift every mapping by one and import the whole file into
 * the wrong columns — which looks like it worked.
 */

const KEY = 'bbf_import_mappings';

/** Scope: one table. The same file shape maps differently into a different table. */
export function mappingScope(connectionId, schema, table) {
  return [connectionId ?? '', schema || '', table || ''].join(String.fromCharCode(31));
}

/**
 * The editor's mapping ({target: sourceIndexAsString}) → a storable one
 * ({target: sourceColumnName}). Unmapped targets are kept as null so "leave
 * this column alone" survives the round trip rather than re-auto-matching.
 */
export function toNamedMapping(mapping, fileColumns) {
  const out = {};
  for (const [target, idx] of Object.entries(mapping || {})) {
    if (idx === '' || idx == null) { out[target] = null; continue; }
    const name = fileColumns?.[Number(idx)];
    out[target] = name == null ? null : String(name);
  }
  return out;
}

/**
 * A stored mapping → the editor's mapping, against whatever columns this file
 * actually has.
 *
 * @returns { mapping, missing } — `missing` names the source columns the saved
 * mapping expected and this file does not have, so the UI can say so instead of
 * quietly dropping them.
 */
export function fromNamedMapping(named, fileColumns, targetColumns) {
  const index = new Map();
  (fileColumns || []).forEach((name, i) => {
    const key = String(name).trim().toLowerCase();
    if (!index.has(key)) index.set(key, i);     // first wins, as the importer does
  });

  const mapping = {};
  const missing = [];
  for (const tc of targetColumns || []) {
    const want = Object.prototype.hasOwnProperty.call(named || {}, tc.name) ? named[tc.name] : undefined;
    if (want === undefined) { mapping[tc.name] = ''; continue; }   // not in the saved mapping at all
    if (want === null) { mapping[tc.name] = ''; continue; }        // deliberately unmapped
    const i = index.get(String(want).trim().toLowerCase());
    if (i == null) { mapping[tc.name] = ''; missing.push(want); continue; }
    mapping[tc.name] = String(i);
  }
  return { mapping, missing };
}

/* ── storage ───────────────────────────────────────────────────────────────── */

function read(storage) {
  try { return JSON.parse(storage.getItem(KEY)) || {}; } catch { return {}; }
}
function write(storage, all) {
  try { storage.setItem(KEY, JSON.stringify(all)); } catch { /* quota / unavailable */ }
}

export function loadMappings(storage, scope) {
  const list = read(storage)[scope];
  return Array.isArray(list) ? list.filter((m) => m && typeof m.name === 'string') : [];
}

/** Save under `name`, replacing a mapping of the same name. */
export function saveMapping(storage, scope, name, { mapping, fileColumns, mode = 'insert', keyCols = [] }) {
  const clean = String(name || '').trim();
  if (!clean) return loadMappings(storage, scope);
  const entry = {
    name: clean,
    columns: toNamedMapping(mapping, fileColumns),
    // The write mode and key columns are part of "how this file is imported";
    // recalling the columns but not upsert-on-order_id is half a mapping.
    mode,
    keyCols: [...keyCols],
  };
  const all = read(storage);
  const list = loadMappings(storage, scope);
  const i = list.findIndex((m) => m.name.toLowerCase() === clean.toLowerCase());
  const next = i < 0 ? [...list, entry] : list.map((m, j) => (j === i ? entry : m));
  all[scope] = next;
  write(storage, all);
  return next;
}

export function deleteMapping(storage, scope, name) {
  const all = read(storage);
  const next = loadMappings(storage, scope).filter((m) => m.name !== name);
  if (next.length) all[scope] = next; else delete all[scope];
  write(storage, all);
  return next;
}

/** One line for the picker. */
export function describeMapping(m) {
  const mapped = Object.values(m?.columns || {}).filter((v) => v != null).length;
  const bits = [`${mapped} column${mapped === 1 ? '' : 's'}`];
  if (m?.mode && m.mode !== 'insert') bits.push(m.mode);
  if (m?.keyCols?.length) bits.push(`key: ${m.keyCols.join(', ')}`);
  return bits.join(' · ');
}

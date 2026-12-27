/**
 * descriptions.js — local data-dictionary overlay (pure + localStorage).
 *
 * Overlay shape (shared contract):
 *   { tables: { [tableName]: { description?: string, columns: { [columnName]: string } } } }
 * Table/column keys are case-sensitive, exactly as displayed. Used for engines
 * that can't store comments (UNSUPPORTED) and as a never-lose-text fallback.
 */

const key = (connectionId) => `bbf_dict_${connectionId}`;

/** Load the overlay for a connection. Corrupt/missing → empty overlay. */
export function loadOverlay(connectionId) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key(connectionId)));
    if (parsed && typeof parsed === 'object' && parsed.tables && typeof parsed.tables === 'object') {
      return parsed;
    }
  } catch { /* corrupt or unavailable → empty */ }
  return { tables: {} };
}

/** Persist the overlay. Best-effort (quota/private mode failures ignored). */
export function saveOverlay(connectionId, overlay) {
  try { localStorage.setItem(key(connectionId), JSON.stringify(overlay)); } catch { /* ignore */ }
}

/** Immutable update: returns a NEW overlay with the table description set. */
export function setTableDescription(overlay, table, text) {
  const prev = overlay.tables[table] || { columns: {} };
  return { ...overlay, tables: { ...overlay.tables, [table]: { ...prev, description: text } } };
}

/** Immutable update: returns a NEW overlay with one column description set. */
export function setColumnDescription(overlay, table, column, text) {
  const prev = overlay.tables[table] || { columns: {} };
  return {
    ...overlay,
    tables: { ...overlay.tables, [table]: { ...prev, columns: { ...(prev.columns || {}), [column]: text } } },
  };
}

/**
 * Immutable delete: returns a NEW overlay without the table description
 * (no column) or without that column's entry. Prunes empty table records.
 * Returns the SAME overlay object when there is nothing to clear.
 */
export function clearDescription(overlay, table, column) {
  const prev = overlay.tables[table];
  if (!prev) return overlay;
  const next = { ...prev, columns: { ...(prev.columns || {}) } };
  if (column) {
    if (!(column in next.columns)) return overlay;
    delete next.columns[column];
  } else {
    if (!('description' in next)) return overlay;
    delete next.description;
  }
  const tables = { ...overlay.tables };
  if (!('description' in next) && Object.keys(next.columns).length === 0) delete tables[table];
  else tables[table] = next;
  return { ...overlay, tables };
}

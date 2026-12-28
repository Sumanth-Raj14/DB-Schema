/**
 * objectDrag.js — dragging schema objects into the editor (and the diagram).
 *
 * Dropping a table name into an editor is barely worth the gesture; what people
 * actually want is the statement they were going to type around it. So the drag
 * payload carries enough of the object (its columns, its foreign keys) for the
 * drop target to write real SQL, and this module is the part that decides what
 * that SQL is.
 *
 * Pure on purpose: every decision below — the join a multi-table drop produces,
 * the quoting — is testable without a DOM, a drag event or a server.
 *
 * The failure this exists to prevent: dropping two large tables and silently
 * getting a cross join. A comma-joined FROM looks like a normal query right up
 * until it returns a hundred million rows, so a drop NEVER emits one. Where a
 * foreign key is known it becomes the ON clause; where none is known the join is
 * still written out, with NO_RELATIONSHIP standing in for the condition. That
 * leaves the statement unrunnable until a human fills it in, which is the point:
 * a query that refuses to run is cheaper than one that runs for an hour.
 */

import { CATALOG_BY_TYPE } from './engineCatalog.js';

/**
 * dataTransfer type for a structured selection. A private MIME means a drop
 * from another application lands on text/plain instead and is handled as a
 * plain name, rather than being JSON.parsed into nonsense.
 */
export const DRAG_MIME = 'application/x-bbf-schema-objects';

/** Stands in for an ON clause we could not infer. Deliberately not valid SQL. */
export const NO_RELATIONSHIP = '/* no relationship found — add the join condition */';

// Identifier delimiters per wire protocol. Keyed on the catalogue's `kind`,
// never on an engine name: every Postgres-compatible engine (Supabase, Neon,
// CockroachDB, …) has to quote the same way, and matching names is what made
// them all fall through to the wrong branch elsewhere in this app.
const QUOTES = {
  mysql: ['`', '`'],
  bigquery: ['`', '`'],
  databricks: ['`', '`'],
  mssql: ['[', ']'],
};

/** The quoting kind for an engine type string, or null when it is unknown. */
export function quoteKindFor(engineType) {
  return CATALOG_BY_TYPE[String(engineType || '').toLowerCase()]?.kind || null;
}

/**
 * Quote one identifier for `kind`.
 *
 * The closing delimiter inside the name is doubled — the escape every one of
 * these dialects uses. Without it a column named `a"b` would close the quote and
 * the remainder would be parsed as SQL, which is how a dropped object name turns
 * into an injection.
 */
export function quoteIdent(name, kind) {
  const [open, close] = QUOTES[kind] || ['"', '"'];
  return open + String(name ?? '').split(close).join(close + close) + close;
}

function normalizeFk(fk) {
  if (!fk || !fk.refTable) return null;
  const columns = (fk.columns || []).map(String).filter(Boolean);
  const refColumns = (fk.refColumns || []).map(String).filter(Boolean);
  if (!columns.length || columns.length !== refColumns.length) return null;
  return {
    columns,
    refColumns,
    refTable: String(fk.refTable),
    ...(fk.refSchema ? { refSchema: String(fk.refSchema) } : {}),
  };
}

/**
 * Keep only the fields the payload needs. A tree node's `data` is the whole
 * introspected table — row counts, index definitions, a view's full SELECT text
 * — and none of that belongs on a dataTransfer.
 */
function normalize(item) {
  if (!item || typeof item !== 'object') return null;
  const name = String(item.name ?? '').trim();
  if (!name) return null;
  const type = item.type === 'column' ? 'column' : 'table';
  const out = { type, name };
  if (item.schema) out.schema = String(item.schema);
  if (type === 'column') {
    if (item.table) out.table = String(item.table);
    return out;
  }
  const columns = (item.columns || [])
    .map((c) => (typeof c === 'string' ? c : c?.name))
    .filter(Boolean)
    .map(String);
  if (columns.length) out.columns = columns;
  const fks = (item.foreignKeys || []).map(normalizeFk).filter(Boolean);
  if (fks.length) out.foreignKeys = fks;
  return out;
}

/** The drag payload: a JSON string for dataTransfer. */
export function serializeSelection(items) {
  return JSON.stringify((items || []).map(normalize).filter(Boolean));
}

/**
 * Back again.
 *
 * Anything that is not our JSON is treated as ONE object name — a drop from a
 * file tree, a terminal or a chat window is a name, and guessing at a separator
 * would turn `order, items` into two tables that do not exist.
 */
export function parseSelection(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(normalize).filter(Boolean);
    } catch { /* not ours — fall through to the plain-name reading */ }
  }
  return [{ type: 'table', name: raw }];
}

/** `"schema"."table"` for a table, `"table"."column"` for a column. */
function qualified(item, kind) {
  if (item.type === 'column') {
    return item.table
      ? `${quoteIdent(item.table, kind)}.${quoteIdent(item.name, kind)}`
      : quoteIdent(item.name, kind);
  }
  return item.schema
    ? `${quoteIdent(item.schema, kind)}.${quoteIdent(item.name, kind)}`
    : quoteIdent(item.name, kind);
}

const tableKey = (t) => `${String(t.schema || '').toLowerCase()}.${String(t.name).toLowerCase()}`;

function dedupeTables(tables) {
  const seen = new Map();
  // First wins: a real table item (with columns and foreign keys) is pushed
  // before the bare one implied by a dragged column, so the richer one survives.
  for (const t of tables) if (!seen.has(tableKey(t))) seen.set(tableKey(t), t);
  return [...seen.values()];
}

/** Does `fk` on `child` point at `parent`? Schemas compared only when both have one. */
function pointsAt(fk, parent) {
  if (String(fk.refTable).toLowerCase() !== String(parent.name).toLowerCase()) return false;
  if (fk.refSchema && parent.schema) {
    return String(fk.refSchema).toLowerCase() === String(parent.schema).toLowerCase();
  }
  return true;
}

/** `child.col = parent.refcol AND …`, fully qualified so no alias is required. */
function onClause(child, parent, fk, kind) {
  return fk.columns
    .map((c, i) => `${qualified(child, kind)}.${quoteIdent(c, kind)} = ${qualified(parent, kind)}.${quoteIdent(fk.refColumns[i], kind)}`)
    .join(' AND ');
}

/**
 * The ON clause relating `table` to anything already in the FROM, or null.
 * Checked in both directions: a child dropped before its parent is just as
 * common as the other way round.
 */
function relate(table, joined, kind) {
  for (const prev of joined) {
    const down = (table.foreignKeys || []).find((fk) => pointsAt(fk, prev));
    if (down) return onClause(table, prev, down, kind);
    const up = (prev.foreignKeys || []).find((fk) => pointsAt(fk, table));
    if (up) return onClause(prev, table, up, kind);
  }
  return null;
}

/**
 * The SELECT list when the user dragged tables rather than specific columns.
 *
 * One table gets its columns named — that is the whole reason to drag a table
 * instead of typing `SELECT *`. Several tables get `t.*` each, because the full
 * column list of a five-table join is unreadable and gets deleted immediately.
 */
function selectList(tables, kind) {
  if (tables.length === 1) {
    const t = tables[0];
    if (!t.columns?.length) return '*';
    return t.columns.map((c) => `${qualified(t, kind)}.${quoteIdent(c, kind)}`).join(', ');
  }
  return tables.map((t) => `${qualified(t, kind)}.*`).join(', ');
}

function selectStatement(items, kind) {
  const columns = items.filter((i) => i.type === 'column');
  // A dragged column implies its table even when the table itself was not
  // picked — otherwise the FROM would be missing and the statement useless.
  const implied = columns
    .filter((c) => c.table)
    .map((c) => ({ type: 'table', name: c.table, ...(c.schema ? { schema: c.schema } : {}) }));
  const tables = dedupeTables([...items.filter((i) => i.type === 'table'), ...implied]);

  if (!tables.length) return `SELECT ${columns.map((c) => qualified(c, kind)).join(', ')};`;

  const list = columns.length
    ? columns.map((c) => qualified(c, kind)).join(', ')
    : selectList(tables, kind);

  const [first, ...rest] = tables;
  const lines = [`SELECT ${list}`, `FROM ${qualified(first, kind)}`];
  const joined = [first];
  for (const t of rest) {
    const on = relate(t, joined, kind);
    // Known relationship → an inner join on it. Unknown → still a join, with the
    // marker where the condition goes. Never `FROM a, b`.
    lines.push(on
      ? `JOIN ${qualified(t, kind)} ON ${on}`
      : `LEFT JOIN ${qualified(t, kind)} ON ${NO_RELATIONSHIP}`);
    joined.push(t);
  }
  return `${lines.join('\n')};`;
}

/**
 * What a drop actually inserts.
 *
 * @param {Array} items  selection items ({ type:'table'|'column', name, … })
 * @param {object} opts  { kind } engine wire kind for quoting, { mode }:
 *   'names'  — a comma-separated quoted list, for dropping into a SELECT list
 *   'select' — a runnable statement (see selectStatement)
 */
export function sqlForDrop(items, { kind = null, mode = 'names' } = {}) {
  const list = (items || []).map(normalize).filter(Boolean);
  if (!list.length) return '';
  if (mode === 'select') return selectStatement(list, kind);
  return list.map((i) => qualified(i, kind)).join(', ');
}

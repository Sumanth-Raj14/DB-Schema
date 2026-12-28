/**
 * lazyModel.js — load a big schema in pieces.
 *
 * Introspection reads every schema, every table, every column, index and
 * constraint in one go. That is fine at fifty tables and untenable at two
 * thousand: the first click on a connection blocks for tens of seconds and the
 * payload runs to megabytes, most of which nobody will look at.
 *
 * The fix is two levels:
 *
 *   outline   schemas, object names, kinds and row estimates. One query, small.
 *   detail    columns, keys, indexes and constraints, for NAMED schemas only.
 *
 * The whole risk of doing this lives in one place: a partial model looks exactly
 * like a complete one that happens to have fewer tables. Hand a partial model to
 * the schema-diff and it reports every unloaded table as DELETED and offers to
 * drop them. So a partial model is **marked**, and the consumers that cannot
 * cope with one are given a way to refuse rather than a way to guess.
 */

/** Levels, cheapest first. */
export const LEVELS = ['outline', 'detail'];

/**
 * An empty model at outline level.
 * The shape matches a full introspection so existing consumers keep working.
 */
export function emptyModel(engine, database) {
  return {
    success: true,
    engine,
    database,
    schemas: [],
    tables: [],
    routines: [],
    sequences: [],
    level: 'outline',
    loadedSchemas: [],
    partial: true,
  };
}

/** Is every schema in this model fully loaded? */
export function isComplete(model) {
  if (!model) return false;
  if (model.level === 'full' || model.partial === false) return true;
  const all = model.schemas || [];
  const loaded = new Set(model.loadedSchemas || []);
  return all.length > 0 && all.every((s) => loaded.has(schemaName(s)));
}

/** Schemas may arrive as strings or as objects. */
export function schemaName(s) {
  return typeof s === 'string' ? s : (s?.name ?? '');
}

/** Which of the wanted schemas are not loaded yet. */
export function pendingSchemas(model, wanted) {
  const loaded = new Set(model?.loadedSchemas || []);
  const seen = new Set();
  const out = [];
  for (const w of wanted || []) {
    const n = schemaName(w);
    if (!n || loaded.has(n) || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/**
 * The schemas worth loading first.
 *
 * "First" is not alphabetical: on a database with three hundred schemas the one
 * the user means is almost always the default (`public`, `dbo`) or the one the
 * connection names, and making them scroll for it defeats the point.
 */
export function prioritySchemas(model, { defaultSchema, database } = {}) {
  const names = (model?.schemas || []).map(schemaName).filter(Boolean);
  const first = [];
  const rest = [];
  const preferred = new Set([defaultSchema, database, 'public', 'dbo', 'main'].filter(Boolean));
  for (const n of names) (preferred.has(n) ? first : rest).push(n);
  return [...first, ...rest.sort((a, b) => a.localeCompare(b))];
}

/**
 * Merge a detail load for one or more schemas into the model.
 *
 * Returns a NEW model: the caller usually holds the old one in React state, and
 * mutating it in place would not re-render.
 */
export function mergeDetail(model, detail, schemas) {
  const base = model || emptyModel(detail?.engine, detail?.database);
  const names = (schemas || []).map(schemaName).filter(Boolean);
  const touched = new Set(names);

  // Tables from the loaded schemas are REPLACED rather than appended: a second
  // load of the same schema must not double every table in it.
  const kept = (base.tables || []).filter((t) => !touched.has(t.schema));
  const merged = [...kept, ...(detail.tables || [])];

  const keptRoutines = (base.routines || []).filter((r) => !touched.has(r.schema));
  const keptSequences = (base.sequences || []).filter((s) => !touched.has(s.schema));

  const loadedSchemas = [...new Set([...(base.loadedSchemas || []), ...names])];

  const next = {
    ...base,
    ...pickMeta(detail),
    // The outline's schema list is authoritative: a detail load of one schema
    // must not shrink the list to that one schema.
    schemas: base.schemas?.length ? base.schemas : (detail.schemas || []),
    tables: merged,
    routines: [...keptRoutines, ...(detail.routines || [])],
    sequences: [...keptSequences, ...(detail.sequences || [])],
    loadedSchemas,
  };
  next.partial = !isComplete(next);
  next.level = next.partial ? 'detail' : 'full';
  return next;
}

/**
 * A fresh read of a big database, with the schemas opened since kept from
 * `current`: a refresh must not close what the reader has open.
 */
export function keepLoaded(fresh, current) {
  const there = new Set((fresh.schemas || []).map(schemaName));
  const names = pendingSchemas(fresh, current?.loadedSchemas).filter((n) => there.has(n));
  if (!names.length) return fresh;
  const only = (list) => (list || []).filter((x) => names.includes(x.schema));
  return mergeDetail(fresh, { tables: only(current.tables), routines: only(current.routines), sequences: only(current.sequences) }, names);
}

/** Engine-level fields worth carrying over from a detail load. */
function pickMeta(detail) {
  const out = {};
  for (const k of ['engine', 'database', 'defaultSchema', 'version', 'extensions']) {
    if (detail?.[k] !== undefined) out[k] = detail[k];
  }
  return out;
}

/**
 * Foreign keys that point at a schema which is not loaded.
 *
 * These matter to the diagram: the edge is real, but the table at the far end
 * has no columns yet, so drawing it as a normal relationship shows an empty box.
 * Naming them lets the UI offer "load that schema too" instead.
 */
export function danglingReferences(model) {
  const loaded = new Set(model?.loadedSchemas || []);
  const known = new Set((model?.tables || []).map((t) => `${t.schema ?? ''}.${t.name}`));
  const out = [];
  for (const t of model?.tables || []) {
    for (const fk of t.foreignKeys || []) {
      const refSchema = fk.refSchema ?? fk.referencedSchema ?? t.schema;
      const refTable = fk.refTable ?? fk.referencedTable;
      if (!refTable) continue;
      if (known.has(`${refSchema ?? ''}.${refTable}`)) continue;
      out.push({
        from: { schema: t.schema, table: t.name },
        to: { schema: refSchema, table: refTable },
        schemaLoaded: loaded.has(refSchema),
      });
    }
  }
  return out;
}

/**
 * Refuse to run an operation that would misread a partial model.
 *
 * This is the guard the whole design turns on. A schema diff against a partial
 * model reports every unloaded table as deleted and offers to drop them; an
 * export writes a schema missing most of itself. Both look like they worked.
 *
 * @returns {{ok, error, missing}}
 */
export function requireComplete(model, operation) {
  if (isComplete(model)) return { ok: true, error: '', missing: [] };
  const all = (model?.schemas || []).map(schemaName).filter(Boolean);
  const loaded = new Set(model?.loadedSchemas || []);
  const missing = all.filter((s) => !loaded.has(s));
  return {
    ok: false,
    missing,
    error: `${operation} needs the whole schema, and ${missing.length || 'some'} `
      + `schema${missing.length === 1 ? ' is' : 's are'} not loaded yet`
      + `${missing.length ? ` (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''})` : ''}. `
      + 'Load them first, or the result would silently be missing most of the database.',
  };
}

/** A count for the header: "1,842 objects across 12 schemas, 2 loaded". */
export function describeModel(model) {
  const schemas = (model?.schemas || []).length;
  const loaded = (model?.loadedSchemas || []).length;
  const objects = (model?.tables || []).length;
  const outlineCount = model?.outlineCounts?.total ?? null;
  const total = outlineCount ?? objects;

  if (!schemas) return 'Nothing loaded.';
  if (isComplete(model)) {
    return `${total.toLocaleString()} object${total === 1 ? '' : 's'} across ${schemas} schema${schemas === 1 ? '' : 's'}.`;
  }
  return `${total.toLocaleString()} object${total === 1 ? '' : 's'} across ${schemas} schema${schemas === 1 ? '' : 's'} — `
    + `${loaded} loaded in full, the rest listed by name only.`;
}

/**
 * Should this connection be loaded lazily at all?
 *
 * Below the threshold the whole thing is cheaper to fetch than to manage in
 * pieces, and a tool that makes you click twice for a ten-table database is
 * worse than one that just loads it.
 */
export const LAZY_THRESHOLD = 200;

export function shouldBeLazy(outlineCount, { threshold = LAZY_THRESHOLD, force = null } = {}) {
  if (force === true || force === false) return force;
  return Number(outlineCount) > threshold;
}

/**
 * fromJSONSchema.js — JSON Schema / OpenAPI import.
 *
 * fromJSONSchema(text) -> { measurements, rows }, the same model shape fromDBML
 * produces. Accepts three inputs:
 *   1. our toJSONSchema output: a doc with `$defs` of per-table object schemas
 *   2. a single top-level object schema (one table; name from `title`)
 *   3. OpenAPI style: `components.schemas` of per-table object schemas
 *
 * Plain JSON Schema carries no FK info, so `fk` is left unset.
 */

// ── Type mapping (JSON Schema type -> model dtype/itype) ──────
// Mirrors fromDBML's reverse mapping; deliberately lossy. The model is
// register-centric (no string/date type) so anything non-numeric is best-effort
// i32. Every row gets an explicit itype ('integer' unless 'float').
function modelType(t) {
  const s = String(t ?? '').toLowerCase().replace(/\(.*/, '').trim();
  if (s === 'integer' || s === 'int' || s === 'serial' || s === 'smallint') return { dtype: 'i32', itype: 'integer' };
  if (s === 'bigint') return { dtype: 'u32', itype: 'integer' }; // no i64 in model; u32 is closest
  if (s === 'number' || s === 'float' || s === 'double' || s === 'decimal' || s === 'numeric' || s === 'real') return { dtype: 'i32', itype: 'float' };
  if (s === 'boolean' || s === 'bool' || s.startsWith('bit')) return { dtype: 'bit', itype: 'integer' };
  return { dtype: 'i32', itype: 'integer' }; // string/text/varchar/char/datetime/date/uuid/json/other -> i32 (best-effort)
}

// A property's JSON Schema type may be a string or a ["type","null"] union
// (nullable). Pick the first non-null member; undefined falls through to i32.
function typeOf(prop) {
  let t = prop && prop.type;
  if (Array.isArray(t)) t = t.find((x) => x && x !== 'null') ?? t[0];
  return t;
}

// Locate the map of {tableName: objectSchema} across the accepted layouts.
function tableSchemasOf(doc) {
  if (doc.$defs && typeof doc.$defs === 'object') return doc.$defs;
  if (doc.components && doc.components.schemas && typeof doc.components.schemas === 'object') return doc.components.schemas;
  if (doc.properties && typeof doc.properties === 'object') return { [doc.title || 'table']: doc };
  return {};
}

/** JSON Schema / OpenAPI text -> { measurements, rows }. Invalid JSON -> empty model (never throws). */
export function fromJSONSchema(text) {
  let doc;
  try {
    doc = JSON.parse(String(text ?? ''));
  } catch {
    return { measurements: [], rows: [] };
  }
  if (!doc || typeof doc !== 'object') return { measurements: [], rows: [] };

  const measurements = [];
  const rows = [];

  for (const [name, schema] of Object.entries(tableSchemasOf(doc))) {
    const props = schema && schema.properties;
    if (!props || typeof props !== 'object') continue; // not a table-shaped schema
    const id = String(name).toLowerCase(); // measurements.id === rows.sub (see fromPrisma.js)
    measurements.push({ id, objType: 'table' });
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const [key, prop] of Object.entries(props)) {
      rows.push({
        sub: id,
        key,
        srcType: typeOf(prop),
        ...modelType(typeOf(prop)),
        nn: required.includes(key),
      });
    }
  }

  return { measurements, rows };
}

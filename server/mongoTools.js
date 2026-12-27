/**
 * mongoTools.js — the three things a Mongo workbench needs beyond find().
 *
 *   nested edits    change one field deep inside a document without rewriting
 *                   the whole thing. A dotted path → a { $set } / { $unset }.
 *   $jsonSchema     turn a field list into a validator the server enforces, so
 *                   a collection can actually have a shape.
 *   aggregation     assemble a pipeline from stages, safely.
 *
 * All pure: descriptions in, Mongo command documents out. The route runs them.
 * The care is in NOT letting a document editor turn into an injection: a field
 * path is not a place to interpolate, and a `$`-prefixed key from user input is
 * an operator, not data.
 */

/* ── nested document editing ───────────────────────────────────────────── */

/**
 * Parse a dotted path into segments, keeping array indices as numbers.
 *   "a.b.0.c" → ['a', 'b', 0, 'c']
 */
export function parsePath(path) {
  return String(path ?? '')
    .split('.')
    .filter((s) => s !== '')
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

/** Read the value at a dotted path, or undefined. */
export function getPath(doc, path) {
  let cur = doc;
  for (const seg of parsePath(path)) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/**
 * Validate a field path before it becomes part of an update.
 *
 * A path is an identifier list, never interpolated as a value — but Mongo does
 * treat a leading `$` as an operator and a path containing `\0` as corrupt, so
 * both are refused rather than passed through.
 */
export function validatePath(path) {
  const segs = parsePath(path);
  if (!segs.length) return { ok: false, error: 'The field path is empty.' };
  for (const s of segs) {
    if (typeof s === 'string') {
      if (s.startsWith('$')) return { ok: false, error: `A field name cannot start with "$" (${s}).` };
      if (s.includes('\0')) return { ok: false, error: 'A field name contains a null byte.' };
    }
  }
  return { ok: true, error: '' };
}

/**
 * Build the update for editing one field.
 *
 * A path with an array index uses the same dotted form Mongo does
 * (`items.0.qty`), and clearing a value is `$unset`, not `$set` to null —
 * the two mean different things (absent vs present-and-null) and a document
 * editor that conflated them would silently change the shape.
 *
 * @param {string} path
 * @param value             the new value; `undefined` means remove the field
 * @returns {{ update, op }}
 */
export function buildUpdate(path, value) {
  const check = validatePath(path);
  if (!check.ok) throw new Error(check.error);
  const key = parsePath(path).join('.');
  if (value === undefined) return { op: 'unset', update: { $unset: { [key]: '' } } };
  return { op: 'set', update: { $set: { [key]: value } } };
}

/** Combine several field edits into one update document. */
export function buildUpdates(edits) {
  const $set = {};
  const $unset = {};
  for (const e of edits || []) {
    const check = validatePath(e.path);
    if (!check.ok) throw new Error(check.error);
    const key = parsePath(e.path).join('.');
    if (e.value === undefined || e.remove) $unset[key] = '';
    else $set[key] = e.value;
  }
  const update = {};
  if (Object.keys($set).length) update.$set = $set;
  if (Object.keys($unset).length) update.$unset = $unset;
  return update;
}

/* ── $jsonSchema validators ────────────────────────────────────────────── */

export const BSON_TYPES = ['double', 'string', 'object', 'array', 'binData', 'objectId', 'bool', 'date', 'null', 'int', 'long', 'decimal', 'timestamp'];

/**
 * Build a `$jsonSchema` validator from a simple field spec.
 *
 * @param {Array} fields  each { name, type, required?, enum?, min?, max?, pattern? }
 * @returns {{ $jsonSchema }}
 */
export function buildJsonSchema(fields = [], { additionalProperties = true } = {}) {
  const properties = {};
  const required = [];
  for (const f of fields) {
    if (!f?.name) throw new Error('Every field needs a name.');
    if (String(f.name).startsWith('$')) throw new Error(`A field name cannot start with "$" (${f.name}).`);
    const prop = {};
    if (f.type) {
      if (!BSON_TYPES.includes(f.type)) throw new Error(`"${f.type}" is not a BSON type.`);
      prop.bsonType = f.type;
    }
    if (Array.isArray(f.enum) && f.enum.length) prop.enum = f.enum;
    if (f.pattern) {
      // Validate the regex compiles here, so a bad pattern is a clear error
      // now rather than a cryptic one when the server rejects the validator.
      try { new RegExp(f.pattern); } catch (e) { throw new Error(`Pattern for "${f.name}" is not a valid regex: ${e.message}`); }
      prop.pattern = f.pattern;
    }
    if (f.min !== undefined && f.min !== null && f.min !== '') prop.minimum = Number(f.min);
    if (f.max !== undefined && f.max !== null && f.max !== '') prop.maximum = Number(f.max);
    if (f.description) prop.description = String(f.description);
    properties[f.name] = prop;
    if (f.required) required.push(f.name);
  }

  const schema = { bsonType: 'object' };
  if (required.length) schema.required = required;
  if (Object.keys(properties).length) schema.properties = properties;
  // The default is permissive on purpose: locking a collection to exactly these
  // fields is a strong statement, so it is opt-in rather than the default.
  if (!additionalProperties) schema.additionalProperties = false;
  return { $jsonSchema: schema };
}

/** The command that puts a validator on an existing collection. */
export function collModValidator(collection, validator, { level = 'strict' } = {}) {
  return {
    collMod: collection,
    validator,
    // 'moderate' only validates inserts and updates to already-valid docs; a
    // new validator on a dirty collection would otherwise reject every future
    // update to a pre-existing bad document.
    validationLevel: level === 'moderate' ? 'moderate' : 'strict',
    validationAction: 'error',
  };
}

/* ── aggregation pipeline ──────────────────────────────────────────────── */

export const STAGE_OPS = ['$match', '$group', '$sort', '$project', '$limit', '$skip', '$unwind', '$count', '$lookup', '$addFields'];

/**
 * Assemble an aggregation pipeline from a list of stages, checking each one is
 * a real stage operator so a typo becomes a clear error rather than a server
 * exception halfway through.
 *
 * @param {Array} stages  each { op, spec } — op like '$match', spec the body
 */
export function buildPipeline(stages = []) {
  const pipeline = [];
  for (const s of stages) {
    if (!s || !s.op) continue;                       // a blank row in the builder
    if (!STAGE_OPS.includes(s.op)) throw new Error(`"${s.op}" is not a supported pipeline stage.`);
    if (s.op === '$limit' || s.op === '$skip') {
      const n = Math.floor(Number(s.spec));
      if (!Number.isFinite(n) || n < 0) throw new Error(`${s.op} needs a non-negative number.`);
      pipeline.push({ [s.op]: n });
      continue;
    }
    pipeline.push({ [s.op]: s.spec ?? {} });
  }
  return pipeline;
}

/**
 * A safety cap: an aggregation with no $limit can return the whole collection.
 * Append one unless the pipeline already ends by limiting or counting.
 */
export function cappedPipeline(stages, cap = 1000) {
  const pipeline = buildPipeline(stages);
  const last = pipeline[pipeline.length - 1];
  const alreadyBounded = last && ('$limit' in last || '$count' in last);
  return alreadyBounded ? pipeline : [...pipeline, { $limit: cap }];
}

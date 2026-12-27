/**
 * jsonSchema.js — structured-schema exports (JSON Schema 2020-12 + OpenAPI 3).
 *
 * Pure and dependency-free (unit-tested): turns the editor's (measurements, rows)
 * model into a per-table object schema, then wraps it as either a JSON Schema
 * document ($defs) or an OpenAPI components.schemas block.
 *
 * Base-type mapping mirrors exportUtils.js so every format stays consistent.
 * Views/routines carry no columns → skipped (only objType 'table'/undefined).
 * FK metadata is irrelevant to a flat property list, so it is ignored here.
 */

import { baseType } from './baseType.js';

// base → JSON Schema type. Unlisted bases fall through to 'string', which is
// the only JSON type that can safely hold an unknown rendering.
const JSON_T = {
  int: 'integer', bigint: 'integer', float: 'number', decimal: 'number',
  boolean: 'boolean', string: 'string', text: 'string', date: 'string',
  datetime: 'string', time: 'string', uuid: 'string', json: 'object', binary: 'string',
};

/** JSON type for a column, via the shared base-type ladder. */
function jsonType(r) {
  return JSON_T[baseType(r)] || 'string';
}

/** Tables = measurements whose objType is 'table' or unset. */
function tablesOf(measurements) {
  return (measurements || []).filter((m) => {
    const t = m.objType || 'table';
    return t === 'table';
  });
}

/** { [tableName]: {type:'object', properties, required?} } for every table. */
function buildTableSchemas(measurements, rows) {
  const out = {};
  for (const m of tablesOf(measurements)) {
    const cols = (rows || []).filter((r) => r.sub === m.id && r.key);
    const properties = {};
    const required = [];
    for (const r of cols) {
      properties[r.key] = { type: jsonType(r) };
      if (r.nn || r.pk) required.push(r.key); // PK is non-nullable, matching the SQL export
    }
    const schema = { type: 'object', properties };
    if (required.length) schema.required = required;
    out[m.id] = schema;
  }
  return out;
}

/** JSON Schema (draft 2020-12) document; one object schema per table in $defs. */
export function toJSONSchema(measurements, rows /* , config */) {
  const doc = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Database Schema',
    type: 'object',
    $defs: buildTableSchemas(measurements, rows),
  };
  return JSON.stringify(doc, null, 2);
}

/** OpenAPI 3 document exposing the same per-table object schemas under components.schemas. */
export function toOpenAPISchemas(measurements, rows /* , config */) {
  const doc = {
    openapi: '3.0.3',
    info: { title: 'Database Schema', version: '1.0.0' },
    components: { schemas: buildTableSchemas(measurements, rows) },
  };
  return JSON.stringify(doc, null, 2);
}

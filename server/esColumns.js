/**
 * esColumns.js — the columns of an Elasticsearch or OpenSearch mapping.
 *
 * Pure, with no node built-ins: the server reads a live mapping with it, and
 * the import window reads a pasted one in the browser.
 */
// Named as SQL names them, so a copy into another database gets columns that hold the values.
const ES_TYPE = {
  long: 'bigint', unsigned_long: 'numeric(20,0)', integer: 'integer', short: 'smallint', byte: 'smallint',
  double: 'double precision', float: 'real', half_float: 'real', scaled_float: 'double precision', boolean: 'boolean',
  date: 'timestamp with time zone', date_nanos: 'timestamp with time zone', object: 'json', nested: 'json', flattened: 'json',
};
export const DEEPEST = 4;

/** The columns of a mapping, with dots where `flatten` puts them in the rows. */
export function esColumns(properties, prefix = '', depth = 0) {
  return Object.entries(properties || {}).flatMap(([field, def]) => {
    const name = `${prefix}${field}`;
    if (def.type === 'alias') return [];   // a second name, which no document contains
    if (def.properties && def.type !== 'nested' && depth < DEEPEST) return esColumns(def.properties, `${name}.`, depth + 1);
    const type = def.type || 'object';
    // The grid offers "contains" for a type with "text" in its name.
    return [{ name, type: ES_TYPE[type] ?? 'text', rawType: /keyword$|^wildcard$/.test(type) ? `${type} text` : type }];
  });
}

/**
 * introspectMongo.js — infer a relational-ish schema from sampled MongoDB
 * documents (metadata only). Collections become "tables"; fields seen across
 * the sample become "columns": `rawType` is what MongoDB calls the types seen,
 * `type` the SQL type that holds them all when the collection is copied.
 *
 * Pure (sampling is done by the driver and passed in) → unit-tested.
 *
 * @param {{name:string,count:number|null,samples:object[]}[]} collections
 * @param {string} dbName
 */
const SQL_TYPE = {
  int: 'bigint', long: 'bigint', double: 'double precision', decimal128: 'numeric', boolean: 'boolean',
  date: 'timestamp with time zone', object: 'json', array: 'json',
};
const NUMBERS = new Set(['int', 'long', 'double', 'decimal128']);
const sqlType = (types) => (types.length === 1 ? SQL_TYPE[types[0]] ?? 'text' : types.every((t) => NUMBERS.has(t)) ? 'numeric' : 'text');

export function inferMongoSchema(collections, dbName = 'mongo') {
  const tables = (collections || []).map((c) => {
    const samples = c.samples || [];
    const fields = new Map(); // name → types
    for (const doc of samples) {
      for (const [k, v] of Object.entries(doc || {})) {
        if (!fields.has(k)) fields.set(k, new Set());
        if (v !== null && v !== undefined) fields.get(k).add(bsonType(v));
      }
    }
    const columns = [...fields.entries()].map(([name, types], i) => ({
      name,
      type: types.size ? sqlType([...types]) : 'text',
      rawType: [...types].join(' | ') || 'unknown',
      // Any field can be missing from a document that was not sampled.
      nullable: name !== '_id',
      isPk: name === '_id',
      isFk: false,
      isUnique: name === '_id',
      ordinal: i,
    }));
    // Indexes are the one piece of real, declared metadata a Mongo collection
    // has — everything else here is inferred from a sample. They were being
    // dropped, so a collection with a unique index looked exactly like one
    // without in the tree, the ERD and the column list.
    const indices = (c.indexes || []).map((ix) => ({
      name: ix.name,
      columns: Object.keys(ix.key || {}),
      unique: !!ix.unique,
      primary: ix.name === '_id_',
    }));
    const uniques = indices
      .filter((ix) => ix.unique && !ix.primary)
      .map((ix) => ({ name: ix.name, columns: ix.columns }));
    const uniqueCols = new Set(uniques.flatMap((u) => u.columns));
    for (const col of columns) {
      if (uniqueCols.has(col.name)) col.isUnique = true;
    }

    return {
      name: c.name, schema: dbName, kind: 'table',
      columns,
      primaryKey: columns.some((x) => x.name === '_id') ? ['_id'] : [],
      foreignKeys: [], indices, uniques,
      rowCount: c.count ?? null,
    };
  });
  return { engine: 'mongodb', database: dbName, schemas: [dbName], defaultSchema: dbName, tables, routines: [], sequences: [] };
}

function bsonType(v) {
  if (Array.isArray(v)) return 'array';
  if (v instanceof Date) return 'date';
  const t = typeof v;
  if (t === 'object') {
    if (v._bsontype) return String(v._bsontype).toLowerCase(); // ObjectId, Decimal128, …
    return 'object';
  }
  if (t === 'number') return Number.isInteger(v) ? 'int' : 'double';
  return t; // string | boolean
}

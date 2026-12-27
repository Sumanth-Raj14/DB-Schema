/**
 * introspectMongo.js — infer a relational-ish schema from sampled MongoDB
 * documents (metadata only). Collections become "tables"; fields seen across
 * the sample become "columns" with an inferred type and nullability.
 *
 * Pure (sampling is done by the driver and passed in) → unit-tested.
 *
 * @param {{name:string,count:number|null,samples:object[]}[]} collections
 * @param {string} dbName
 */
export function inferMongoSchema(collections, dbName = 'mongo') {
  const tables = (collections || []).map((c) => {
    const samples = c.samples || [];
    const n = samples.length || 1;
    const fields = new Map(); // name → { types:Set, present:number }
    for (const doc of samples) {
      for (const [k, v] of Object.entries(doc || {})) {
        if (!fields.has(k)) fields.set(k, { types: new Set(), present: 0 });
        const f = fields.get(k);
        f.present += 1;
        f.types.add(bsonType(v));
      }
    }
    const columns = [...fields.entries()].map(([name, f], i) => ({
      name,
      type: [...f.types].join(' | ') || 'unknown',
      rawType: [...f.types][0] || 'unknown',
      nullable: f.present < n,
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
  if (v === null || v === undefined) return 'null';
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

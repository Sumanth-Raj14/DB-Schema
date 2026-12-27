/**
 * logicalModel.js — the logical model, and the two conversions around it.
 *
 * Everything in this workbench so far describes a PHYSICAL model: tables,
 * columns with engine types, constraints as the engine declares them. That is
 * the right model for a client, and the wrong one for design work. A logical
 * model says "a Customer has many Orders" without deciding whether that is
 * `bigint` or `NUMBER(19)`, and it states a many-to-many directly instead of
 * making you read a junction table and infer it.
 *
 * Two conversions, and they are not symmetric:
 *
 *   toLogical(physical)   loses engine detail on purpose — that is abstraction
 *   toPhysical(logical, engine)  puts it back for one specific engine
 *
 * A round trip therefore returns something equivalent, not identical, and the
 * tests pin exactly which parts must survive it.
 */

/** Engine-independent types. Deliberately few: a logical model that has 40 types is a physical one. */
export const LOGICAL_TYPES = [
  'text', 'integer', 'decimal', 'boolean', 'date', 'datetime', 'time',
  'uuid', 'json', 'binary', 'enum',
];

/**
 * Physical type → logical type. Matched on substrings because every engine
 * spells these differently (`int4`, `INTEGER`, `NUMBER(10)`, `bigint unsigned`).
 * Order matters: the more specific patterns come first.
 */
const TO_LOGICAL = [
  [/uuid|uniqueidentifier/i, 'uuid'],
  [/json|jsonb/i, 'json'],
  [/bool/i, 'boolean'],
  // SQL Server spells boolean "bit". Anchored, because Postgres's "bit varying"
  // and "varbit" are bit STRINGS — binary data, not a true/false.
  [/^bit$/i, 'boolean'],
  [/varbit|bit varying/i, 'binary'],
  [/timestamp|datetime/i, 'datetime'],
  [/^date$|^date\b/i, 'date'],
  [/^time\b/i, 'time'],
  [/blob|binary|bytea|image|raw/i, 'binary'],
  [/enum/i, 'enum'],
  [/dec|numeric|money|real|float|double/i, 'decimal'],
  [/int|serial|number/i, 'integer'],
  [/char|text|clob|string|varying/i, 'text'],
];

export function logicalTypeOf(physicalType) {
  const t = String(physicalType ?? '');
  for (const [re, logical] of TO_LOGICAL) if (re.test(t)) return logical;
  return 'text'; // the safest landing place: everything has a text representation
}

/**
 * Logical type → physical type, per engine. Only the differences that matter
 * are listed; anything absent falls back to the standard-SQL spelling.
 */
const PHYSICAL = {
  postgresql: {
    text: 'text', integer: 'integer', decimal: 'numeric(12,2)', boolean: 'boolean',
    date: 'date', datetime: 'timestamptz', time: 'time', uuid: 'uuid',
    json: 'jsonb', binary: 'bytea', enum: 'text',
  },
  mysql: {
    text: 'varchar(255)', integer: 'int', decimal: 'decimal(12,2)', boolean: 'tinyint(1)',
    date: 'date', datetime: 'datetime', time: 'time', uuid: 'char(36)',
    json: 'json', binary: 'blob', enum: 'varchar(50)',
  },
  mssql: {
    text: 'nvarchar(255)', integer: 'int', decimal: 'decimal(12,2)', boolean: 'bit',
    date: 'date', datetime: 'datetime2', time: 'time', uuid: 'uniqueidentifier',
    json: 'nvarchar(max)', binary: 'varbinary(max)', enum: 'nvarchar(50)',
  },
  sqlite: {
    text: 'TEXT', integer: 'INTEGER', decimal: 'REAL', boolean: 'INTEGER',
    date: 'TEXT', datetime: 'TEXT', time: 'TEXT', uuid: 'TEXT',
    json: 'TEXT', binary: 'BLOB', enum: 'TEXT',
  },
  oracle: {
    text: 'VARCHAR2(255)', integer: 'NUMBER(10)', decimal: 'NUMBER(12,2)', boolean: 'NUMBER(1)',
    date: 'DATE', datetime: 'TIMESTAMP', time: 'TIMESTAMP', uuid: 'RAW(16)',
    json: 'CLOB', binary: 'BLOB', enum: 'VARCHAR2(50)',
  },
};

const STANDARD = PHYSICAL.postgresql;

export function physicalTypeOf(logicalType, engine = 'postgresql') {
  const map = PHYSICAL[String(engine).toLowerCase()] || STANDARD;
  return map[logicalType] || map.text;
}

/**
 * Is this table a junction (join) table for a many-to-many?
 *
 * The test is structural, not name-based: a junction table's primary key is
 * exactly two foreign keys, and it carries little or nothing else. Matching on
 * names like "%_map" would miss most real schemas and mis-fire on the rest.
 */
export function isJunctionTable(table) {
  const pk = table.primaryKey || [];
  const fks = table.foreignKeys || [];
  if (pk.length !== 2 || fks.length < 2) return false;

  const fkCols = new Set(fks.flatMap((f) => f.columns || []));
  if (!pk.every((c) => fkCols.has(c))) return false;

  // Payload columns beyond the two keys mean it is an entity in its own right
  // ("Enrolment" with a grade and a date is not just a link).
  const extra = (table.columns || []).filter((c) => !pk.includes(c.name));
  return extra.length === 0;
}

/**
 * Physical schema → logical model.
 *
 * @param {object} schema  a relational model: { tables: [...] } or { schemas: [...] }
 * @param {object} [opts]  { collapseJunctions = true }
 */
export function toLogical(schema, opts = {}) {
  const collapse = opts.collapseJunctions !== false;
  const tables = (schema?.tables
    || (schema?.schemas || []).flatMap((s) => [...(s.tables || []), ...(s.views || [])])
    || []).filter((t) => t && t.name && (t.kind ?? 'table') === 'table' && t.type !== 'VIEW');

  const junctions = collapse ? tables.filter(isJunctionTable) : [];
  const junctionNames = new Set(junctions.map((t) => t.name));

  const entities = tables
    .filter((t) => !junctionNames.has(t.name))
    .map((t) => ({
      name: t.name,
      // The logical model has no schema qualification: that is a physical
      // deployment decision, not a modelling one.
      attributes: (t.columns || []).map((c) => ({
        name: c.name,
        type: logicalTypeOf(c.type ?? c.rawType),
        required: c.nullable === false,
        identifier: (t.primaryKey || []).includes(c.name),
        unique: !!c.isUnique && !(t.primaryKey || []).includes(c.name),
      })),
      comment: t.comment || null,
    }));

  const relationships = [];
  for (const t of tables) {
    if (junctionNames.has(t.name)) continue;
    for (const fk of t.foreignKeys || []) {
      const cols = fk.columns || [];
      const target = fk.refTable || fk.referencedTable;
      if (!target) continue;
      // A unique FK is one-to-one; otherwise the child side is "many".
      const uniqueFk = cols.length > 0 && cols.every((name) => {
        const col = (t.columns || []).find((c) => c.name === name);
        return col?.isUnique;
      });
      const optional = cols.some((name) => {
        const col = (t.columns || []).find((c) => c.name === name);
        return col ? col.nullable !== false : false;
      });
      relationships.push({
        from: t.name,
        to: target,
        cardinality: uniqueFk ? 'one-to-one' : 'many-to-one',
        optional,
        via: cols,
      });
    }
  }

  // Each collapsed junction becomes one many-to-many between the two entities
  // it linked — which is what the modeller actually drew before someone
  // normalised it into a table.
  for (const j of junctions) {
    const [a, b] = j.foreignKeys.slice(0, 2);
    relationships.push({
      from: a.refTable || a.referencedTable,
      to: b.refTable || b.referencedTable,
      cardinality: 'many-to-many',
      optional: false,
      through: j.name,
    });
  }

  return { entities, relationships, source: 'physical' };
}

/**
 * Logical model → physical schema for one engine.
 *
 * Many-to-many relationships become junction tables again, and every entity
 * gets a surrogate key if it declared no identifier — a logical model is
 * allowed to be silent about keys; a physical one is not.
 */
export function toPhysical(logical, engine = 'postgresql', opts = {}) {
  const addSurrogate = opts.addSurrogateKeys !== false;
  const type = (t) => physicalTypeOf(t, engine);

  const tables = (logical?.entities || []).map((e) => {
    const identifiers = (e.attributes || []).filter((a) => a.identifier).map((a) => a.name);
    const columns = (e.attributes || []).map((a, i) => ({
      name: a.name,
      type: type(a.type),
      rawType: type(a.type),
      nullable: !a.required && !a.identifier,
      isPk: !!a.identifier,
      isUnique: !!a.unique,
      ordinal: i,
    }));

    if (!identifiers.length && addSurrogate) {
      // Prepended, so the key reads first the way a person would write it.
      columns.unshift({
        name: 'id',
        type: type('integer'),
        rawType: type('integer'),
        nullable: false,
        isPk: true,
        isUnique: true,
        isAutoIncrement: true,
        ordinal: -1,
      });
      columns.forEach((c, i) => { c.ordinal = i; });
      identifiers.push('id');
    }

    return {
      name: e.name,
      schema: opts.schema || 'public',
      kind: 'table',
      columns,
      primaryKey: identifiers,
      foreignKeys: [],
      indices: [],
      uniques: (e.attributes || []).filter((a) => a.unique && !a.identifier)
        .map((a) => ({ name: `uq_${e.name}_${a.name}`, columns: [a.name] })),
      checks: [],
      comment: e.comment || null,
    };
  });

  const byName = new Map(tables.map((t) => [t.name, t]));

  for (const rel of logical?.relationships || []) {
    if (rel.cardinality === 'many-to-many') {
      const a = byName.get(rel.from);
      const b = byName.get(rel.to);
      if (!a || !b) continue;
      const name = rel.through || `${rel.from}_${rel.to}`;
      const colA = `${singular(rel.from)}_id`;
      const colB = `${singular(rel.to)}_id`;
      const junction = {
        name,
        schema: opts.schema || 'public',
        kind: 'table',
        columns: [
          { name: colA, type: type('integer'), rawType: type('integer'), nullable: false, isPk: true, isFk: true, ordinal: 0 },
          { name: colB, type: type('integer'), rawType: type('integer'), nullable: false, isPk: true, isFk: true, ordinal: 1 },
        ],
        primaryKey: [colA, colB],
        foreignKeys: [
          { name: `fk_${name}_${colA}`, columns: [colA], refTable: a.name, refColumns: a.primaryKey.slice(0, 1) },
          { name: `fk_${name}_${colB}`, columns: [colB], refTable: b.name, refColumns: b.primaryKey.slice(0, 1) },
        ],
        indices: [], uniques: [], checks: [],
      };
      tables.push(junction);
      byName.set(name, junction);
      continue;
    }

    // one-to-many / one-to-one: the FK lives on the "from" (child) side.
    const child = byName.get(rel.from);
    const parent = byName.get(rel.to);
    if (!child || !parent) continue;

    const cols = rel.via?.length ? rel.via : [`${singular(rel.to)}_id`];
    for (const colName of cols) {
      if (!child.columns.some((c) => c.name === colName)) {
        child.columns.push({
          name: colName,
          type: type('integer'),
          rawType: type('integer'),
          nullable: !!rel.optional,
          isFk: true,
          isUnique: rel.cardinality === 'one-to-one',
          ordinal: child.columns.length,
        });
      } else {
        const existing = child.columns.find((c) => c.name === colName);
        existing.isFk = true;
      }
    }
    child.foreignKeys.push({
      name: `fk_${child.name}_${cols.join('_')}`,
      columns: cols,
      refTable: parent.name,
      refColumns: parent.primaryKey.length ? parent.primaryKey : ['id'],
    });
  }

  return { schemas: [{ name: opts.schema || 'public', tables, views: [] }], engine, source: 'logical' };
}

/** "orders" -> "order", so a generated FK reads `order_id` not `orders_id`. */
export function singular(name) {
  const n = String(name ?? '');
  if (/ies$/i.test(n)) return n.replace(/ies$/i, 'y');
  if (/(s|x|z|ch|sh)es$/i.test(n)) return n.replace(/es$/i, '');
  if (/ss$/i.test(n)) return n;          // "address" is already singular
  if (/s$/i.test(n)) return n.slice(0, -1);
  return n;
}

/** A compact summary for the UI. */
export function describeLogical(logical) {
  const e = (logical?.entities || []).length;
  const r = (logical?.relationships || []).length;
  const m = (logical?.relationships || []).filter((x) => x.cardinality === 'many-to-many').length;
  return `${e} entit${e === 1 ? 'y' : 'ies'}, ${r} relationship${r === 1 ? '' : 's'}`
    + (m ? ` (${m} many-to-many)` : '');
}

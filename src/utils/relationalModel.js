/**
 * relationalModel.js — the native relational schema model.
 *
 * This is the canonical shape the Database Explorer and live ER diagram render
 * from. It is deliberately framework-free and pure so it can be unit-tested and
 * reused on either side of the wire. It lives ALONGSIDE the PLC register model
 * (`{measurements, rows, config}`); it does not replace it. A live database is
 * introspected by the server, normalized here, and rendered directly — with no
 * lossy conversion into PLC register types.
 *
 * Shapes (JSDoc typedefs are documentation only; this is plain JS):
 *
 * @typedef {Object} RelationalSchema
 * @property {string}   engine        Engine key, e.g. 'sqlite' | 'postgresql'.
 * @property {string}   database      Database / file name.
 * @property {Schema[]} schemas       Namespaces (SQLite collapses to one).
 * @property {number|null} generatedAt Epoch ms; stamped by the caller.
 *
 * @typedef {Object} Schema
 * @property {string}    name
 * @property {Table[]}   tables        kind === 'table'
 * @property {Table[]}   views         kind === 'view' | 'materialized_view'
 * @property {Routine[]} routines      procedures / functions / triggers
 * @property {Sequence[]} sequences
 *
 * @typedef {Object} Table
 * @property {string}   name
 * @property {string}   schema
 * @property {'table'|'view'|'materialized_view'} kind
 * @property {Column[]} columns
 * @property {string[]} primaryKey
 * @property {ForeignKey[]} foreignKeys
 * @property {Index[]}  indexes
 * @property {Unique[]} uniques
 * @property {Check[]}  checks        CHECK constraints on the table.
 * @property {number|null} rowCount
 * @property {string|null} comment
 * @property {string|null} definition   For views: the SELECT text.
 *
 * @typedef {Object} Check
 * @property {string|null} name
 * @property {string}      definition   e.g. 'CHECK (qty > 0)'.
 *
 * @typedef {Object} Column
 * @property {string}  name
 * @property {string}  type        Display type, e.g. 'varchar(255)'.
 * @property {string}  rawType     Engine-reported base type.
 * @property {boolean} nullable
 * @property {*}       default
 * @property {boolean} isPk
 * @property {boolean} isFk
 * @property {boolean} isUnique
 * @property {boolean} isAutoIncrement
 * @property {boolean} isIdentity      GENERATED … AS IDENTITY / IDENTITY column.
 * @property {number|null} maxLength
 * @property {number|null} precision
 * @property {number|null} scale
 * @property {string|null} comment
 * @property {number}  ordinal
 *
 * @typedef {Object} ForeignKey
 * @property {string|null} name
 * @property {string[]}    columns
 * @property {string|null} refSchema
 * @property {string}      refTable
 * @property {string[]}    refColumns
 * @property {string|null} onDelete
 * @property {string|null} onUpdate
 *
 * @typedef {Object} Index
 * @property {string}   name
 * @property {string[]} columns
 * @property {boolean}  unique
 * @property {boolean}  primary
 *
 * @typedef {Object} Relationship  Graph edge for the ER diagram.
 * @property {string}   id
 * @property {string}   fromSchema
 * @property {string}   fromTable
 * @property {string[]} fromColumns
 * @property {string}   toSchema
 * @property {string}   toTable
 * @property {string[]} toColumns
 * @property {string|null} onDelete
 * @property {string|null} onUpdate
 * @property {'one-to-one'|'one-to-many'|'self'} kind
 * @property {boolean}  optional   true when all FK columns are nullable.
 */

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/**
 * System / extension schemas that clutter the explorer and ER diagram. These
 * hold catalog and extension internals (TimescaleDB, PostGIS topology, etc.),
 * not user data, so they are hidden by default — exactly like DBeaver/DataGrip.
 * A UI toggle can still reveal them.
 */
// Exact, curated set of known engine/extension internals. Deliberately NOT a
// broad `sys_\w+`-style pattern: a user schema named `sys_billing` or `topology`
// is real data and must not be hidden. pg temp/toast schemas are numbered
// (pg_temp_3, pg_toast_temp_5), so match those with an optional numeric suffix.
const SYSTEM_SCHEMA_RE = /^(pg_catalog|information_schema|pg_toast(_temp)?(_\d+)?|pg_temp(_\d+)?|_timescaledb_\w+|timescaledb_information|timescaledb_experimental|sys|guest|mysql|performance_schema|crdb_internal)$/i;

/** True when a schema name is an engine/extension internal, not user data. */
export function isSystemSchema(name) {
  return SYSTEM_SCHEMA_RE.test(String(name || ''));
}

// Postgres/cloud maintenance databases we skip when auto-choosing one to open.
const SYSTEM_DB_RE = /^(postgres|template[01]|rdsadmin|azure_maintenance|azure_sys|cloudsqladmin)$/i;
export const isSystemDatabase = (name) => SYSTEM_DB_RE.test(String(name || ''));

/** Build a human-readable type string from introspected column fields. */
export function formatType(col) {
  const base = col.type || col.rawType || 'unknown';
  if (col.maxLength) return `${base}(${col.maxLength})`;
  // Only these take a size: engines also report a precision for whole numbers, and `int4(32,0)` is not a type.
  if (col.precision != null && /^(numeric|decimal|dec|newdecimal|number)$/i.test(base)) {
    return col.scale != null ? `${base}(${col.precision},${col.scale})` : `${base}(${col.precision})`;
  }
  return base;
}

/**
 * Normalize one raw introspected table (server shape) into a model Table.
 * The server shape has historically been flat; we accept both the legacy
 * single-column FK shape (`{column, refTable, refColumn}`) and the richer
 * composite shape (`{columns, refTable, refColumns, onDelete, onUpdate}`).
 */
function normalizeTable(raw, schemaName) {
  const kind = /materialized/i.test(raw.type || '')
    ? 'materialized_view'
    : /view/i.test(raw.type || raw.kind || '')
      ? 'view'
      : 'table';

  const columns = (raw.columns || []).map((c, i) => {
    const rawType = c.rawType || c.type || 'unknown';
    return {
      name: c.name,
      rawType,
      type: c.type && /[()]/.test(c.type) ? c.type : formatType({ ...c, type: rawType }),
      nullable: c.nullable !== false,
      default: c.default ?? null,
      // The whole GENERATED ALWAYS AS (…) clause, where the engine reports it.
      ...(c.generated ? { generated: c.generated } : {}),
      isPk: !!c.isPk,
      isFk: !!c.isFk,
      isUnique: !!c.isUnique,
      isAutoIncrement: !!(c.isAutoIncrement || c.isIdentity || /auto_increment|identity|nextval|autoincrement/i.test(String(c.extra || c.default || ''))),
      isIdentity: !!c.isIdentity,
      maxLength: c.maxLength ?? null,
      precision: c.precision ?? null,
      scale: c.scale ?? null,
      comment: c.comment ?? null,
      ordinal: c.ordinal ?? i,
    };
  });

  const foreignKeys = (raw.foreignKeys || []).map((fk) => ({
    name: fk.name ?? null,
    columns: fk.columns ? arr(fk.columns) : arr(fk.column),
    refSchema: fk.refSchema ?? null,
    refTable: fk.refTable,
    refColumns: fk.refColumns ? arr(fk.refColumns) : arr(fk.refColumn),
    onDelete: fk.onDelete ?? null,
    onUpdate: fk.onUpdate ?? null,
  }));

  // Backfill isFk on columns from FK metadata (some engines don't flag it).
  const fkCols = new Set(foreignKeys.flatMap((fk) => fk.columns));
  columns.forEach((c) => { if (fkCols.has(c.name)) c.isFk = true; });

  const indexes = (raw.indices || raw.indexes || []).map((ix) => ({
    name: ix.name,
    columns: ix.columns ? arr(ix.columns) : arr(ix.column),
    unique: !!ix.unique,
    primary: !!ix.primary,
    // FULLTEXT / SPATIAL, and the column list as SQL when names alone cannot say it.
    ...(ix.type ? { type: ix.type } : {}),
    ...(ix.columnsSql ? { columnsSql: ix.columnsSql } : {}),
  }));

  const uniques = (raw.uniques || []).map((u) => ({
    name: u.name ?? null,
    columns: arr(u.columns || u.column),
  }));

  const checks = (raw.checks || []).map((ck) => ({
    name: ck.name ?? null,
    definition: ck.definition ?? '',
  }));

  return {
    name: raw.name,
    schema: schemaName,
    kind,
    columns,
    primaryKey: arr(raw.primaryKey),
    foreignKeys,
    indexes,
    uniques,
    checks,
    rowCount: raw.rowCount ?? null,
    comment: raw.comment ?? null,
    definition: raw.definition ?? null,
    timeSeries: raw.timeSeries ?? null,
  };
}

/**
 * Convert a server introspection result into a RelationalSchema.
 * @param {Object} raw  `{ tables, routines, sequences, database, engine, schemas }`
 * @param {Object} [opts] `{ engine }`
 * @returns {RelationalSchema}
 */
export function buildRelationalSchema(raw, opts = {}) {
  const engine = opts.engine || raw.engine || 'unknown';
  const database = raw.database || 'database';
  const rawTables = raw.tables || [];

  // Group objects by schema namespace. Engines that don't report a schema get
  // a single synthetic namespace so the explorer tree always has one root.
  const fallbackSchema = raw.defaultSchema || (engine === 'sqlite' ? 'main' : 'public');
  const byName = new Map();
  const ensure = (name) => {
    if (!byName.has(name)) byName.set(name, { name, tables: [], views: [], routines: [], sequences: [], enums: [] });
    return byName.get(name);
  };
  // Seed declared schemas so empty namespaces still appear.
  arr(raw.schemas).forEach((s) => ensure(typeof s === 'string' ? s : s.name));

  rawTables.forEach((t) => {
    const schemaName = t.schema || fallbackSchema;
    const table = normalizeTable(t, schemaName);
    const bucket = ensure(schemaName);
    if (table.kind === 'table') bucket.tables.push(table);
    else bucket.views.push(table);
  });

  (raw.routines || []).forEach((r) => {
    const schemaName = r.schema || fallbackSchema;
    ensure(schemaName).routines.push({
      name: r.name,
      schema: schemaName,
      type: (r.type || 'routine').toLowerCase(),
      definition: r.definition || '',
    });
  });

  (raw.sequences || []).forEach((s) => {
    const schemaName = s.schema || fallbackSchema;
    ensure(schemaName).sequences.push({ name: s.name, schema: schemaName, ...s });
  });

  (raw.enums || []).forEach((e) => {
    const schemaName = e.schema || fallbackSchema;
    ensure(schemaName).enums.push({ name: e.name, schema: schemaName, values: e.values || [] });
  });

  if (byName.size === 0) ensure(fallbackSchema);

  const schemas = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  schemas.forEach((s) => {
    s.system = isSystemSchema(s.name); // renderers hide these unless asked
    s.pending = !!raw.partial && !arr(raw.loadedSchemas).includes(s.name); // names only so far
    s.tables.sort((a, b) => a.name.localeCompare(b.name));
    s.views.sort((a, b) => a.name.localeCompare(b.name));
  });

  return { engine, database, defaultSchema: raw.defaultSchema, schemas, extensions: arr(raw.extensions), generatedAt: raw.generatedAt ?? null };
}

/** The schema to open first: the default one, unless there is nothing in it. */
export function firstSchema(model) {
  const names = [model.defaultSchema, 'public', 'dbo', 'main', ...model.schemas.map((s) => s.name)];
  const has = (n) => model.schemas.some((s) => s.name === n && s.tables.length + s.views.length > 0);
  return names.find(has) || model.schemas[0]?.name;
}

/** All tables+views across every schema, flat. */
export function allTables(schema) {
  return schema.schemas.flatMap((s) => [...s.tables, ...s.views]);
}

/** Total object counts for headers/badges. */
export function schemaStats(schema) {
  let tables = 0, views = 0, routines = 0, columns = 0, foreignKeys = 0;
  schema.schemas.forEach((s) => {
    tables += s.tables.length;
    views += s.views.length;
    routines += s.routines.length;
    [...s.tables, ...s.views].forEach((t) => {
      columns += t.columns.length;
      foreignKeys += t.foreignKeys.length;
    });
  });
  return { schemas: schema.schemas.length, tables, views, routines, columns, foreignKeys };
}

/**
 * Derive ER-diagram relationship edges from foreign keys.
 * Resolves FK targets across schemas; classifies cardinality from whether the
 * FK columns form (or are covered by) a unique/primary key (1:1) or not (1:N).
 */
export function computeRelationships(schema) {
  const tables = allTables(schema);
  const key = (s, t) => `${s}.${t}`;
  const index = new Map(tables.map((t) => [key(t.schema, t.name), t]));
  // Also index by bare name for engines that don't qualify FK targets.
  const byBare = new Map();
  tables.forEach((t) => { if (!byBare.has(t.name)) byBare.set(t.name, t); });

  const edges = [];
  tables.forEach((from) => {
    from.foreignKeys.forEach((fk, i) => {
      const target =
        index.get(key(fk.refSchema || from.schema, fk.refTable)) ||
        byBare.get(fk.refTable);
      if (!target) return; // dangling FK (target outside introspected set)

      // 1:1 when the FK columns are themselves unique/PK on the source side.
      const fkSet = new Set(fk.columns);
      const coversUnique = (cols) => cols.length === fkSet.size && cols.every((c) => fkSet.has(c));
      const isOneToOne =
        coversUnique(from.primaryKey) ||
        from.uniques.some((u) => coversUnique(u.columns)) ||
        from.indexes.some((ix) => ix.unique && coversUnique(ix.columns));

      const optional = fk.columns.every((cn) => {
        const col = from.columns.find((c) => c.name === cn);
        return col ? col.nullable : false;
      });

      edges.push({
        id: `${key(from.schema, from.name)}:${fk.name || i}:${fk.columns.join('+')}`,
        fromSchema: from.schema,
        fromTable: from.name,
        fromColumns: fk.columns,
        toSchema: target.schema,
        toTable: target.name,
        toColumns: fk.refColumns.length ? fk.refColumns : target.primaryKey,
        onDelete: fk.onDelete,
        onUpdate: fk.onUpdate,
        kind: from.name === target.name ? 'self' : isOneToOne ? 'one-to-one' : 'one-to-many',
        optional,
      });
    });
  });
  return edges;
}

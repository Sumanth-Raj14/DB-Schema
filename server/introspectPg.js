/**
 * introspectPg.js — Postgres catalog → relational-model mapping.
 *
 * The live query path (in drivers.js) runs a handful of set-based catalog
 * queries across ALL non-system schemas, then hands the raw row sets here.
 * Keeping the mapping pure means it's unit-testable with representative
 * `information_schema`/`pg_catalog` rows even where no live Postgres is
 * available — the transformation logic is verified, only the SQL execution
 * is environment-dependent.
 *
 * Expected row shapes (each a flat array of rows):
 *   tables:   { schema, name, kind: 'table'|'view'|'matview', rowcount }
 *   columns:  { schema, table, name, data_type, udt_name, is_nullable,
 *               column_default, char_max_length, numeric_precision,
 *               numeric_scale, ordinal }
 *   pks:      { schema, table, column }
 *   fks:      { constraint, schema, table, column, ref_schema, ref_table,
 *               ref_column, ordinal, on_delete, on_update }
 *   uniques:  { constraint, schema, table, column }
 *   indexes:  { schema, table, name, column, is_unique, is_primary, ordinal }
 *   sequences:{ schema, name }
 *   checks:   { schema, table, name, definition }        CHECK constraints
 *   columnComments: { schema, table, column, comment }   per-column descriptions
 *
 * Tables may additionally carry `definition` (view/matview SELECT text) and
 * `comment` (obj_description); columns may carry `is_identity`. All new inputs
 * are optional — the mapper degrades to the historical shape when they're absent.
 */
import { formatFunctionSignature } from '../src/utils/pgObjects.js';

const SEP = '\x00';
const tkey = (s, t) => `${s}${SEP}${t}`;
const ckey = (s, t, c) => `${s}${SEP}${t}${SEP}${c}`;
// Engines report identity/auto-increment flags as booleans, 0/1, or 'YES'/'NO'.
const truthyFlag = (v) => v === true || v === 1 || v === 'YES' || v === 'yes';

/** Postgres reports 'NO ACTION' as the default referential action; treat as none. */
export function normPgAction(action) {
  if (!action || /no action/i.test(action)) return null;
  return action.toUpperCase();
}

// The mapper is engine-agnostic given consistent row shapes; SQL Server feeds
// it the same shapes from sys.* catalog views.
export { mapPostgresCatalog as mapCatalog };

export function mapPostgresCatalog(sets = {}) {
  const { tables = [], columns = [], pks = [], fks = [], uniques = [], indexes = [], sequences = [], enums = [], checks = [], columnComments = [] } = sets;

  const schemaSet = new Set();
  const tmap = new Map();
  for (const t of tables) {
    schemaSet.add(t.schema);
    tmap.set(tkey(t.schema, t.name), {
      name: t.name,
      schema: t.schema,
      type: t.kind === 'matview' ? 'MATERIALIZED VIEW' : t.kind === 'view' ? 'VIEW' : 'BASE TABLE',
      rowCount: t.rowcount != null ? Number(t.rowcount) : null,
      comment: t.comment ?? null,
      definition: t.definition ?? null,
      columns: [],
      primaryKey: [],
      foreignKeys: [],
      indices: [],
      uniques: [],
      checks: [],
    });
  }

  // Per-column descriptions, keyed (schema, table, column). Some engines embed
  // the comment on the column row itself (SQL Server); Postgres feeds a set.
  const ccMap = new Map();
  for (const cc of columnComments) ccMap.set(ckey(cc.schema, cc.table, cc.column), cc.comment ?? null);

  // Primary keys (composite-aware).
  const pkset = new Map();
  for (const p of pks) {
    const k = tkey(p.schema, p.table);
    if (!pkset.has(k)) pkset.set(k, new Set());
    pkset.get(k).add(p.column);
  }
  for (const [k, set] of pkset) { const t = tmap.get(k); if (t) t.primaryKey = [...set]; }

  // Foreign keys grouped by constraint (composite columns ordered).
  const fkGroups = new Map();
  for (const f of fks) {
    const gk = `${f.schema}${SEP}${f.table}${SEP}${f.constraint}`;
    if (!fkGroups.has(gk)) fkGroups.set(gk, { schema: f.schema, table: f.table, name: f.constraint, refSchema: f.ref_schema, refTable: f.ref_table, onDelete: normPgAction(f.on_delete), onUpdate: normPgAction(f.on_update), cols: [] });
    fkGroups.get(gk).cols.push({ col: f.column, ref: f.ref_column, ord: f.ordinal ?? 0 });
  }
  for (const g of fkGroups.values()) {
    const t = tmap.get(tkey(g.schema, g.table));
    if (!t) continue;
    g.cols.sort((a, b) => a.ord - b.ord);
    t.foreignKeys.push({
      name: g.name,
      column: g.cols[0].col, refColumn: g.cols[0].ref, // legacy single-column fields
      columns: g.cols.map((c) => c.col),
      refSchema: g.refSchema, refTable: g.refTable,
      refColumns: g.cols.map((c) => c.ref),
      onDelete: g.onDelete, onUpdate: g.onUpdate,
    });
  }

  // Unique constraints grouped by constraint.
  const uGroups = new Map();
  for (const u of uniques) {
    const gk = `${u.schema}${SEP}${u.table}${SEP}${u.constraint}`;
    if (!uGroups.has(gk)) uGroups.set(gk, { schema: u.schema, table: u.table, name: u.constraint, cols: [] });
    uGroups.get(gk).cols.push(u.column);
  }
  for (const g of uGroups.values()) { const t = tmap.get(tkey(g.schema, g.table)); if (t) t.uniques.push({ name: g.name, columns: g.cols }); }

  // Indexes grouped by index name (ordered columns).
  const idxGroups = new Map();
  for (const i of indexes) {
    const gk = `${i.schema}${SEP}${i.table}${SEP}${i.name}`;
    if (!idxGroups.has(gk)) idxGroups.set(gk, { schema: i.schema, table: i.table, name: i.name, unique: !!i.is_unique, primary: !!i.is_primary, cols: [] });
    idxGroups.get(gk).cols.push({ col: i.column, ord: i.ordinal ?? 0 });
  }
  for (const g of idxGroups.values()) {
    const t = tmap.get(tkey(g.schema, g.table));
    if (!t) continue;
    g.cols.sort((a, b) => a.ord - b.ord);
    t.indices.push({ name: g.name, unique: g.unique, primary: g.primary, columns: g.cols.map((c) => c.col) });
  }

  // Columns (flagged from the already-assembled keys).
  for (const c of columns) {
    const t = tmap.get(tkey(c.schema, c.table));
    if (!t) continue;
    const fkCols = new Set(t.foreignKeys.flatMap((f) => f.columns));
    const uqCols = new Set([...t.uniques.flatMap((u) => u.columns), ...t.indices.filter((ix) => ix.unique).flatMap((ix) => ix.columns)]);
    const isPk = (pkset.get(tkey(c.schema, c.table)) || new Set()).has(c.name);
    const isIdentity = truthyFlag(c.is_identity);
    t.columns.push({
      name: c.name,
      type: c.data_type,
      rawType: c.udt_name || c.data_type,
      nullable: c.is_nullable === 'YES',
      default: c.column_default ?? null,
      ...(c.generated ? { generated: c.generated } : {}),
      // SQL Server only: what an ALTER COLUMN has to say again, or the column loses it.
      ...(c.alias_type ? { aliasType: c.alias_type } : {}),
      ...(c.own_collation ? { collation: c.own_collation } : {}),
      maxLength: c.char_max_length ?? null,
      precision: c.numeric_precision ?? null,
      scale: c.numeric_scale ?? null,
      ordinal: c.ordinal ?? 0,
      isPk,
      isFk: fkCols.has(c.name),
      isUnique: uqCols.has(c.name),
      // Serial (nextval default) or GENERATED … AS IDENTITY both count as auto-increment.
      isAutoIncrement: /nextval/i.test(String(c.column_default || '')) || isIdentity,
      isIdentity,
      comment: c.comment ?? ccMap.get(ckey(c.schema, c.table, c.name)) ?? null,
    });
  }

  // CHECK constraints, grouped onto their owning table.
  for (const ch of checks) {
    const t = tmap.get(tkey(ch.schema, ch.table));
    if (t) t.checks.push({ name: ch.name ?? null, definition: ch.definition ?? '' });
  }

  const tablesOut = [...tmap.values()];
  tablesOut.forEach((t) => t.columns.sort((a, b) => a.ordinal - b.ordinal));

  for (const s of sequences) schemaSet.add(s.schema);
  const sequencesOut = sequences.map((s) => ({ name: s.name, schema: s.schema }));

  // Enum types: group ordered labels per (schema, type name).
  const enumMap = new Map();
  for (const e of enums) {
    schemaSet.add(e.schema);
    const k = `${e.schema}${SEP}${e.name}`;
    if (!enumMap.has(k)) enumMap.set(k, { schema: e.schema, name: e.name, values: [] });
    enumMap.get(k).values.push({ label: e.label, ord: e.ord ?? 0 });
  }
  const enumsOut = [...enumMap.values()].map((en) => ({
    schema: en.schema, name: en.name,
    values: en.values.sort((a, b) => a.ord - b.ord).map((v) => v.label),
  }));

  return { tables: tablesOut, sequences: sequencesOut, enums: enumsOut, schemas: [...schemaSet].sort() };
}

/* ── schema objects beyond tables ──────────────────────────────────────────
 *
 * Tables, views and enums were the whole of the Postgres picture here. A real
 * database also carries domains, composite types, functions AND procedures
 * (two different things since PG 11), generated columns, and the LISTEN/NOTIFY
 * channels a session is subscribed to — and none of them showed up anywhere.
 *
 * The queries are exported CONSTANTS, not strings built inside the driver, for
 * one reason: this repo has no live Postgres in CI, so the only way to test
 * catalogue SQL is to assert the text — above all that it still passes
 * readOnlyStatement(). A query the write gate refuses is a feature that never
 * runs on a read-only server, which is the default the product ships.
 */

/**
 * The non-system-schema predicate, alias-qualified.
 *
 * Spelled out here rather than imported from drivers.js because that module
 * opens database connections; a test that only wants to read the SQL would then
 * have to load the whole driver stack.
 */
const notSys = (a) => `${a}.nspname NOT IN ('pg_catalog','information_schema')`
  + ` AND ${a}.nspname NOT LIKE 'pg\\_temp%' AND ${a}.nspname NOT LIKE 'pg\\_toast%'`;

/**
 * Domains: a base type plus the constraints that travel with it.
 *
 * LEFT JOIN, one row per CHECK — a domain with no CHECK still has to appear, or
 * the most common kind of domain would be invisible. mapPgObjects regroups.
 */
export const PG_DOMAINS_SQL = `SELECT n.nspname AS schema, t.typname AS name,
    pg_catalog.format_type(t.typbasetype, t.typtypmod) AS base_type,
    t.typnotnull AS not_null, t.typdefault AS default_expr,
    con.conname AS check_name, pg_catalog.pg_get_constraintdef(con.oid) AS check_definition
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  LEFT JOIN pg_catalog.pg_constraint con ON con.contypid = t.oid
  WHERE t.typtype = 'd' AND ${notSys('n')}
  ORDER BY n.nspname, t.typname, con.conname`;

/**
 * Composite and enum types, one row per member.
 *
 * The relkind = 'c' test is what keeps this from listing every table in the
 * database: PostgreSQL gives each table an implicit composite type with
 * typtype = 'c', and without the test a 400-table schema reports 400 "types".
 *
 * `ord` carries enumsortorder for labels and attnum for attributes, which is
 * why attnum is cast to real — a UNION needs both branches to agree on type,
 * and enumsortorder is real so a label can be added BETWEEN two existing ones.
 */
export const PG_TYPES_SQL = `SELECT n.nspname AS schema, t.typname AS name,
    CASE t.typtype WHEN 'e' THEN 'enum' ELSE 'composite' END AS kind,
    m.member, m.member_type, m.ord
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  LEFT JOIN LATERAL (
    SELECT e.enumlabel AS member, NULL::text AS member_type, e.enumsortorder AS ord
      FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid
    UNION ALL
    SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnum::real
      FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
  ) m ON true
  WHERE t.typtype IN ('e','c') AND ${notSys('n')}
    AND (t.typtype <> 'c' OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'))
  ORDER BY n.nspname, t.typname, m.ord`;

/**
 * LISTEN/NOTIFY channels.
 *
 * pg_listening_channels() reports what THIS session is listening on, so it is
 * only ever non-empty after the app has issued LISTEN on the same connection.
 * There is no catalogue of a database's channels to read instead — Postgres
 * does not keep one — so an empty result means "this connection subscribes to
 * nothing", never "this database has no channels".
 */
export const PG_CHANNELS_SQL = `SELECT c.channel
  FROM pg_catalog.pg_listening_channels() AS c(channel)
  ORDER BY 1`;

/**
 * Functions and procedures.
 *
 * prokind is what separates the two; before PG 11 a procedure could not exist
 * and the column is absent, so this query is version-guarded rather than
 * written twice. identity_args is the form a DROP needs (types only, OUT
 * parameters removed) and is taken from the server rather than derived from the
 * readable args, because the two differ and only one is safe to drop by.
 */
export const PG_ROUTINES_SQL = `SELECT n.nspname AS schema, p.proname AS name,
    CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate'
      WHEN 'w' THEN 'window' ELSE 'function' END AS kind,
    pg_catalog.pg_get_function_arguments(p.oid) AS args,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args,
    pg_catalog.pg_get_function_result(p.oid) AS returns,
    l.lanname AS language, p.provolatile AS volatility
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_catalog.pg_language l ON l.oid = p.prolang
  WHERE ${notSys('n')}
  ORDER BY n.nspname, p.proname, args`;

/**
 * Generated columns (PG 12+).
 *
 * attgenerated is '' for an ordinary column and 's' for STORED. Only STORED
 * exists today; the else branch is named 'virtual' because that is the value
 * PG 18 uses, and a generated column must not be reported as an ordinary one
 * on either. The expression lives in the attribute's default entry, which is
 * where a generated column keeps it.
 */
export const PG_GENERATED_COLUMNS_SQL = `SELECT n.nspname AS schema, c.relname AS "table",
    a.attname AS column, a.attnum AS ordinal,
    CASE a.attgenerated WHEN 's' THEN 'stored' ELSE 'virtual' END AS kind,
    pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS expression
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attgenerated <> '' AND NOT a.attisdropped AND ${notSys('n')}
  ORDER BY n.nspname, c.relname, a.attnum`;

/** server_version_num below which a query's catalogue columns do not exist. */
export const PG_OBJECT_MIN_VERSION = { routines: 110000, generatedColumns: 120000 };

/**
 * The object queries this server can answer, keyed by kind; null where the
 * server is too old.
 *
 * null rather than omitted, so the caller can say "generated columns need
 * PostgreSQL 12" instead of showing an empty list — which reads as "this
 * database has none", a different and wrong answer.
 *
 * An unknown version is treated as new enough on purpose. Every supported
 * PostgreSQL release has both columns, so hiding the features because a version
 * probe failed would disable them for nearly everyone; the driver already
 * tolerates a catalogue query failing.
 *
 * @param {number|string} serverVersionNum  e.g. 140007; 0 or absent = unknown
 */
export function pgObjectQueries(serverVersionNum) {
  const v = Number(serverVersionNum) || 0;
  const atLeast = (min, sql) => (v === 0 || v >= min ? sql : null);
  return {
    domains: PG_DOMAINS_SQL,
    types: PG_TYPES_SQL,
    channels: PG_CHANNELS_SQL,
    routines: atLeast(PG_OBJECT_MIN_VERSION.routines, PG_ROUTINES_SQL),
    generatedColumns: atLeast(PG_OBJECT_MIN_VERSION.generatedColumns, PG_GENERATED_COLUMNS_SQL),
  };
}

/**
 * Raw rows from the queries above → the shape the UI renders.
 *
 * Every set is optional: a server that could not answer one query (old version,
 * missing grants) still gets everything else.
 *
 * @returns {{ domains, types, channels, routines, generatedColumns }}
 */
export function mapPgObjects(sets = {}) {
  const { domains = [], types = [], channels = [], routines = [], generatedColumns = [] } = sets;

  // Domains: regroup the LEFT JOIN's one-row-per-CHECK back onto the domain.
  const dmap = new Map();
  for (const d of domains) {
    const k = `${d.schema}${SEP}${d.name}`;
    if (!dmap.has(k)) {
      dmap.set(k, {
        schema: d.schema, name: d.name,
        baseType: d.base_type ?? null,
        notNull: truthyFlag(d.not_null),
        default: d.default_expr ?? null,
        checks: [],
      });
    }
    if (d.check_name || d.check_definition) {
      dmap.get(k).checks.push({ name: d.check_name ?? null, definition: d.check_definition ?? '' });
    }
  }

  // Types: members in DECLARED order. Enum labels are not alphabetical and
  // sorting them would misreport the type — 'low','medium','high' is the point.
  const tymap = new Map();
  for (const t of types) {
    const k = `${t.schema}${SEP}${t.name}`;
    if (!tymap.has(k)) tymap.set(k, { schema: t.schema, name: t.name, kind: t.kind, members: [] });
    if (t.member != null) {
      tymap.get(k).members.push({ name: t.member, type: t.member_type ?? null, ord: Number(t.ord) || 0 });
    }
  }
  for (const t of tymap.values()) {
    t.members.sort((a, b) => a.ord - b.ord);
    t.members.forEach((m) => { delete m.ord; });
  }

  return {
    domains: [...dmap.values()],
    types: [...tymap.values()],
    channels: [...new Set(channels.map((c) => (typeof c === 'string' ? c : c.channel)).filter(Boolean))],
    routines: routines.map((r) => ({
      schema: r.schema, name: r.name, kind: r.kind ?? 'function',
      args: r.args ?? '', identityArgs: r.identity_args ?? '',
      returns: r.returns ?? null,
      language: r.language ?? null, volatility: r.volatility ?? null,
      // Precomputed, so a drop confirmation cannot forget to build it.
      signature: formatFunctionSignature({
        schema: r.schema, name: r.name, args: r.args, returns: r.returns, kind: r.kind,
      }),
    })),
    generatedColumns: generatedColumns.map((g) => ({
      schema: g.schema, table: g.table, column: g.column,
      kind: g.kind ?? 'stored', expression: g.expression ?? null,
      ordinal: g.ordinal ?? 0,
    })),
  };
}

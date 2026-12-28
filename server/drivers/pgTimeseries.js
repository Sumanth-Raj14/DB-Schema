/**
 * pgTimeseries.js — time-series databases reached over the PostgreSQL protocol.
 *
 *   QuestDB       has its own catalogue functions (tables(), table_columns()…)
 *   GreptimeDB…   any server with information_schema but no real pg_catalog
 *   TimescaleDB   is PostgreSQL; this adds what the extension knows
 *
 * `q(sql)` runs one statement on an open connection and returns its rows.
 *
 * A table may carry `timeSeries`: plain strings about how it is stored over
 * time (time column, partitioning, retention…). The live table view shows it.
 */

const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** Drop what the server did not say, so the UI shows only real facts. */
export const facts = (o) => Object.fromEntries(Object.entries(o)
  .filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

const emptyTable = (t) => ({
  comment: null, definition: null, rowCount: null, columns: [], primaryKey: [],
  foreignKeys: [], indices: [], uniques: [], checks: [], ...t,
});

/* ── QuestDB ─────────────────────────────────────────────────────────────── */

export async function introspectQuestdb(q, conn) {
  const tables = await q('SELECT * FROM tables()');
  // Views and materialized views came in later versions.
  const views = new Map((await q('SELECT * FROM views()').catch(() => [])).map((v) => [v.view_name, v]));
  const matviews = new Map((await q('SELECT * FROM materialized_views()').catch(() => [])).map((v) => [v.view_name, v]));

  const out = [];
  for (const t of tables) {
    const name = t.table_name ?? t.name;
    const columns = await q(`SELECT * FROM table_columns(${lit(name)})`).catch(() => []);
    const view = matviews.get(name) || views.get(name);
    const dedup = columns.filter((c) => c.upsertKey).map((c) => c.column);
    const partitioned = t.partitionBy && t.partitionBy !== 'NONE';
    out.push(emptyTable({
      name,
      schema: 'public',
      type: matviews.has(name) ? 'MATERIALIZED VIEW' : views.has(name) ? 'VIEW' : 'BASE TABLE',
      rowCount: t.table_row_count == null ? null : Number(t.table_row_count),
      definition: view?.view_sql ?? null,
      columns: columns.map((c, i) => ({
        name: c.column, type: c.type, rawType: c.type, nullable: !c.designated,
        isPk: false, isFk: false, isUnique: false, default: null, ordinal: i + 1,
      })),
      // No primaryKey: QuestDB has none. DEDUP keys only say which rows
      // replace each other on insert, and there is no DELETE at all.
      indices: columns.filter((c) => c.indexed).map((c) => ({ name: `${c.column} (symbol index)`, unique: false, primary: false, columns: [c.column] })),
      timeSeries: facts({
        timeColumn: t.designatedTimestamp,
        partition: partitioned ? t.partitionBy : null,
        retention: Number(t.ttlValue) > 0 ? `${t.ttlValue} ${t.ttlUnit}` : null,
        refresh: matviews.get(name)?.refresh_type,
        from: t.table_min_timestamp,
        to: t.table_max_timestamp,
        dedupKeys: dedup,
      }),
    }));
  }
  return {
    success: true, engine: 'questdb', database: conn.database || 'qdb',
    schemas: ['public'], defaultSchema: 'public',
    tables: out, routines: [], sequences: [], enums: [], extensions: [],
  };
}

/**
 * How to read one page of a QuestDB table: its time column, and a wrapper that
 * keeps nanoseconds. Over the PostgreSQL protocol QuestDB cuts TIMESTAMP_NS
 * down to microseconds, so those columns are read as text.
 */
export function questdbPage(columns) {
  const id = (n) => `"${String(n).replaceAll('"', '""')}"`;
  const nanos = columns.filter((c) => /^TIMESTAMP_NS$/i.test(c.type));
  return {
    timeColumn: columns.find((c) => c.designated)?.column ?? null,
    wrap: (sql) => (nanos.length
      ? `SELECT ${columns.map((c) => (nanos.includes(c) ? `cast(${id(c.column)} as varchar) AS ${id(c.column)}` : id(c.column))).join(', ')} FROM (${sql})`
      : sql),
  };
}

/* ── Servers with information_schema but no PostgreSQL catalogue ─────────── */

/**
 * Did the server refuse PostgreSQL's catalogue queries because it does not have
 * that catalogue? A permission error, a timeout or a lost connection is NOT
 * that: on a real PostgreSQL it must be reported, not answered with a poorer
 * reading of the schema.
 */
export function lacksPgCatalog(err) {
  if (/^(42501|08|53|57)/.test(err?.code || '') || /permission|timeout|terminated|ECONN|EPIPE/i.test(err?.message || '')) return false;
  return /^(42883|42P01|42601|42703|0A000)$/.test(err?.code || '')
    || /unknown|invalid function|not found|not supported|unsupported|not implemented|does not exist|failed to plan|mismatched input|no viable|unexpected/i.test(err?.message || '');
}

const OWN_SCHEMAS = "('pg_catalog','information_schema','sys','blob','greptime_private','mz_catalog','mz_internal','mz_introspection','mz_unsafe','rw_catalog')";

export async function introspectInformationSchema(q, conn) {
  const where = (col) => `WHERE ${col} NOT IN ${OWN_SCHEMAS}`;
  const tables = await q(`SELECT * FROM information_schema.tables ${where('table_schema')}`);
  const columns = await q(`SELECT * FROM information_schema.columns ${where('table_schema')}`);
  const views = await q(`SELECT table_schema, table_name, view_definition FROM information_schema.views ${where('table_schema')}`).catch(() => []);
  const keys = await q(`SELECT table_schema, table_name, constraint_name, column_name, ordinal_position FROM information_schema.key_column_usage ${where('table_schema')}`).catch(() => []);
  const constraints = await q(`SELECT table_schema, table_name, constraint_name, constraint_type FROM information_schema.table_constraints ${where('table_schema')}`).catch(() => []);

  const at = (r) => JSON.stringify([r.table_schema, r.table_name]);
  const group = (rows) => rows.reduce((m, r) => { (m[at(r)] ??= []).push(r); return m; }, Object.create(null));
  const [cols, keyCols, cons] = [group(columns), group(keys), group(constraints)];
  const defs = new Map(views.map((v) => [at(v), v.view_definition]));

  const out = tables.map((t) => {
    const mine = [...(cols[at(t)] || [])].sort((a, b) => Number(a.ordinal_position) - Number(b.ordinal_position));
    const keyOf = (type) => {
      const name = (cons[at(t)] || []).find((c) => c.constraint_type === type)?.constraint_name;
      return name === undefined ? [] : (keyCols[at(t)] || []).filter((k) => k.constraint_name === name)
        .sort((a, b) => Number(a.ordinal_position) - Number(b.ordinal_position)).map((k) => k.column_name);
    };
    const timeColumn = keyOf('TIME INDEX')[0];
    const pk = keyOf('PRIMARY KEY');
    // GreptimeDB calls its tags PRIMARY KEY. They name a series, not a row, so
    // editing "by primary key" would change every row of that series.
    const primaryKey = timeColumn ? [] : pk;
    return emptyTable({
      name: t.table_name,
      schema: t.table_schema,
      type: /material/i.test(t.table_type || '') ? 'MATERIALIZED VIEW' : /view/i.test(t.table_type || '') ? 'VIEW' : 'BASE TABLE',
      definition: defs.get(at(t)) ?? null,
      primaryKey,
      columns: mine.map((c, i) => ({
        name: c.column_name, type: c.data_type, rawType: c.data_type,
        nullable: String(c.is_nullable).toUpperCase() !== 'NO',
        isPk: primaryKey.includes(c.column_name), isFk: false, isUnique: false,
        default: c.column_default ?? null, ordinal: i + 1,
      })),
      ...(timeColumn ? { timeSeries: facts({ timeColumn, tags: pk }) } : {}),
    });
  });
  const schemas = [...new Set(out.map((t) => t.schema))];
  return {
    success: true, engine: 'postgresql', database: conn.database,
    schemas: schemas.length ? schemas : ['public'], defaultSchema: schemas.includes('public') ? 'public' : (schemas[0] || 'public'),
    tables: out, routines: [], sequences: [], enums: [], extensions: [],
  };
}

/* ── TimescaleDB ─────────────────────────────────────────────────────────── */

const POLICY = {
  policy_retention: ['retention', (c) => c.drop_after],
  policy_compression: ['compression', (c) => c.compress_after && `after ${c.compress_after}`],
  policy_refresh_continuous_aggregate: ['refresh', (c, every) => every && `every ${every}`],
};

/** Mark hypertables and continuous aggregates among already-read tables. */
export async function addTimescaleDetails(q, tables) {
  const byName = new Map(tables.map((t) => [JSON.stringify([t.schema, t.name]), t]));
  const find = (schema, name) => byName.get(JSON.stringify([schema, name]));

  const hypertables = await q(`
    SELECT h.hypertable_schema AS schema, h.hypertable_name AS name, h.num_chunks, h.compression_enabled,
           d.column_name AS time_column, coalesce(d.time_interval::text, d.integer_interval::text) AS every,
           approximate_row_count(format('%I.%I', h.hypertable_schema, h.hypertable_name)::regclass) AS row_count
      FROM timescaledb_information.hypertables h
      JOIN timescaledb_information.dimensions d
        ON d.hypertable_schema = h.hypertable_schema AND d.hypertable_name = h.hypertable_name AND d.dimension_number = 1`);
  for (const h of hypertables) {
    const t = find(h.schema, h.name);
    if (!t) continue;
    // The parent of a hypertable is empty, so PostgreSQL's own estimate is no
    // use. This one is 0 until the table has been analysed: unknown, not empty.
    t.rowCount = Number(h.row_count) || null;
    t.timeSeries = facts({ kind: 'hypertable', timeColumn: h.time_column, partition: h.every, chunks: Number(h.num_chunks), compression: h.compression_enabled ? 'on' : null });
  }

  const aggregates = await q('SELECT view_schema, view_name, hypertable_schema, hypertable_name, view_definition FROM timescaledb_information.continuous_aggregates');
  for (const a of aggregates) {
    const t = find(a.view_schema, a.view_name);
    if (!t) continue;
    t.definition = a.view_definition;
    t.timeSeries = facts({ kind: 'continuous aggregate', source: `${a.hypertable_schema}.${a.hypertable_name}` });
  }

  const jobs = await q(`SELECT hypertable_schema, hypertable_name, proc_name, config, schedule_interval::text AS every
      FROM timescaledb_information.jobs WHERE hypertable_name IS NOT NULL`);
  for (const j of jobs) {
    const t = find(j.hypertable_schema, j.hypertable_name);
    const [field, read] = POLICY[j.proc_name] || [];
    const value = field && read(j.config || {}, j.every);
    if (t?.timeSeries && value) t.timeSeries[field] = value;
  }
}

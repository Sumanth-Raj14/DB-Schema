// DuckDB — the analytical local-file engine (the OLAP counterpart to SQLite).
//
// Like SQLite it is a file (or :memory:), so there is no host/port; unlike
// SQLite it speaks a PostgreSQL-flavoured dialect and has a real catalog.
//
// One process may only hold ONE instance per database file, so queries that run
// at the same time share it — opening the same file twice fails with "Could not
// set lock on file". Connections are cheap and are opened and closed per call.

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

let api = null;
async function lazyLoadDuckdb() {
  if (!api) api = await import('@duckdb/node-api');
  return api;
}

/** A blank path means an in-memory database, which is a legitimate scratch target. */
export function duckdbFile(conn) {
  return String(conn.filepath || conn.database || '').trim() || ':memory:';
}

// Files in use, with how many connections each has. The library's own cache lets
// go of a file when its memory happens to be cleaned up; a query that opened it at
// that moment failed with "already attached".
const inUse = new Map();

async function open(conn) {
  const { DuckDBInstance } = await lazyLoadDuckdb();
  const file = duckdbFile(conn);
  if (file === ':memory:') return (await DuckDBInstance.create(file)).connect();
  const key = resolve(file);
  let held = inUse.get(key);
  if (!held) { held = { users: 0, instance: DuckDBInstance.create(file) }; inUse.set(key, held); }
  held.users++;
  try {
    held.db = await held.instance;
    const c = await held.db.connect();
    lets.set(c, () => release(key, held));
    return c;
  } catch (err) {
    release(key, held);
    throw err;
  }
}
/** What to do when a connection closes. */
const lets = new WeakMap();
function release(key, held) {
  if (--held.users) return;
  // Closed before anything else can run, so the next query finds the file free.
  inUse.delete(key);
  held.db?.closeSync();
}

async function close(c) {
  if (!c) return;
  try { c.closeSync(); } catch { /* already gone */ }
  lets.get(c)?.();
}

/**
 * DuckDB values are rich (BIGINT, HUGEINT, DECIMAL, INTERVAL, LIST, STRUCT).
 * getRowObjectsJson renders them JSON-safe — big integers become strings
 * rather than BigInt, which would throw on serialization.
 */
async function shape(result) {
  const rows = await result.getRowObjectsJson();
  const fields = result.columnNames();
  const changed = Number(result.rowsChanged || 0);
  return {
    success: true,
    rows,
    fields,
    rowCount: rows.length,
    affected: rows.length ? rows.length : changed,
  };
}

export async function testDuckdb(conn) {
  const file = duckdbFile(conn);
  // Opening a missing path would silently CREATE the database, which is not a
  // successful test of an existing one.
  if (file !== ':memory:' && !existsSync(file)) {
    return { success: false, error: `Database file not found: ${file}` };
  }
  let c;
  try {
    c = await open(conn);
    await c.run('SELECT 1');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    await close(c);
  }
}

export async function execDuckdb(conn, sql, readOnly = true, params = [], cancelToken, registerCancel) {
  let c;
  try {
    c = await open(conn);
    // The read-only guard runs upstream (a write statement never reaches here
    // in read-only mode), so this only has to run what it is given.
    void readOnly;
    // DuckDB can interrupt a running statement, unlike SQLite.
    if (cancelToken && registerCancel) {
      registerCancel(cancelToken, 'duckdb', async () => { c.interrupt(); });
    }
    // runUntilLast executes every statement but the last and hands the last
    // back prepared — which is what makes a multi-statement script and bind
    // values work together (the values belong to the final statement).
    const prepared = await c.runUntilLast(sql);
    try {
      const bind = Array.isArray(params) ? params : [];
      if (bind.length) prepared.bind(bind);
      return await shape(await prepared.run());
    } finally {
      try { prepared.destroySync(); } catch { /* already gone */ }
    }
  } catch (err) {
    // interrupt() surfaces as a plain error; report it as a cancellation so the
    // UI does not show a red failure for something the user asked for.
    if (/INTERRUPT|interrupted/i.test(err.message || '')) {
      return { success: false, cancelled: true, error: 'Query cancelled' };
    }
    return { success: false, error: err.message };
  } finally {
    await close(c);
  }
}

export async function introspectDuckdb(conn) {
  let c;
  try {
    c = await open(conn);
    const q = async (sql) => (await (await c.run(sql)).getRowObjectsJson());

    const [tableRows, viewRows, colRows, conRows, idxRows] = await Promise.all([
      q('SELECT schema_name, table_name, estimated_size, sql FROM duckdb_tables() WHERE NOT internal ORDER BY schema_name, table_name'),
      q('SELECT schema_name, view_name, sql FROM duckdb_views() WHERE NOT internal ORDER BY schema_name, view_name'),
      q('SELECT schema_name, table_name, column_name, data_type, is_nullable, column_default, column_index FROM duckdb_columns() WHERE NOT internal ORDER BY schema_name, table_name, column_index'),
      q('SELECT schema_name, table_name, constraint_type, constraint_name, constraint_text, constraint_column_names, referenced_table, referenced_column_names FROM duckdb_constraints()'),
      q('SELECT schema_name, table_name, index_name, is_unique, is_primary, expressions FROM duckdb_indexes()'),
    ]);

    const key = (schema, name) => `${schema}.${name}`;
    const group = (rows, name) => {
      const map = new Map();
      for (const r of rows) {
        const k = key(r.schema_name, r[name]);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(r);
      }
      return map;
    };
    const colsBy = group(colRows, 'table_name');
    const consBy = group(conRows, 'table_name');
    const idxBy = group(idxRows, 'table_name');

    const build = (schema, name, type, definition, rowCount) => {
      const k = key(schema, name);
      const cons = consBy.get(k) || [];
      const pk = cons.find((x) => x.constraint_type === 'PRIMARY KEY');
      const pkCols = new Set(pk ? pk.constraint_column_names : []);

      const foreignKeys = cons.filter((x) => x.constraint_type === 'FOREIGN KEY').map((x, i) => ({
        name: x.constraint_name || `fk_${name}_${i}`,
        column: (x.constraint_column_names || [])[0],
        refColumn: (x.referenced_column_names || [])[0],
        columns: x.constraint_column_names || [],
        refTable: x.referenced_table,
        refColumns: x.referenced_column_names || [],
        onDelete: null, onUpdate: null,   // DuckDB does not expose referential actions
      }));
      const fkCols = new Set(foreignKeys.flatMap((f) => f.columns));

      return {
        name,
        schema,
        type,
        definition,
        rowCount,
        columns: (colsBy.get(k) || []).map((col) => ({
          name: col.column_name,
          type: col.data_type,
          rawType: col.data_type,
          nullable: col.is_nullable !== false,
          default: col.column_default ?? null,
          isPk: pkCols.has(col.column_name),
          isFk: fkCols.has(col.column_name),
          // DuckDB has sequences rather than an auto-increment flag; a DEFAULT
          // that draws from one is the observable equivalent.
          isAutoIncrement: /nextval\(/i.test(String(col.column_default || '')),
          ordinal: Number(col.column_index) || 0,
        })),
        primaryKey: pk ? pk.constraint_column_names : [],
        foreignKeys,
        indices: (idxBy.get(k) || []).map((x) => ({
          name: x.index_name,
          unique: !!x.is_unique,
          primary: !!x.is_primary,
          // `expressions` arrives as the text "[col_a, col_b]".
          columns: String(x.expressions || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean),
        })),
        uniques: cons.filter((x) => x.constraint_type === 'UNIQUE')
          .map((x, i) => ({ name: x.constraint_name || `uq_${name}_${i}`, columns: x.constraint_column_names || [] })),
        checks: cons.filter((x) => x.constraint_type === 'CHECK')
          .map((x, i) => ({ name: x.constraint_name || `ck_${name}_${i}`, expression: x.constraint_text || '' })),
      };
    };

    // estimated_size is a planner estimate (0 on a freshly written table), so
    // count for real — in DuckDB that is a metadata read, not a scan. One
    // UNION ALL keeps it to a single round trip however many tables there are.
    // Double quotes are IDENTIFIERS in DuckDB, so the label needs quotedString.
    const { quotedIdentifier: qi, quotedString: qs } = await lazyLoadDuckdb();
    const counts = new Map();
    if (tableRows.length) {
      const union = tableRows
        .map((t) => `SELECT ${qs(key(t.schema_name, t.table_name))} AS k, COUNT(*) AS n FROM ${qi(t.schema_name)}.${qi(t.table_name)}`)
        .join(' UNION ALL ');
      try {
        for (const r of await q(union)) counts.set(r.k, Number(r.n) || 0);
      } catch { /* a table we cannot read leaves its count null */ }
    }

    const tables = [
      ...tableRows.map((t) => build(t.schema_name, t.table_name, 'TABLE', null, counts.has(key(t.schema_name, t.table_name)) ? counts.get(key(t.schema_name, t.table_name)) : null)),
      ...viewRows.map((v) => build(v.schema_name, v.view_name, 'VIEW', v.sql || null, null)),
    ];

    const routines = (await q(
      `SELECT schema_name, function_name, function_type FROM duckdb_functions()
       WHERE NOT internal AND schema_name NOT IN ('system', 'pg_catalog')`,
    )).map((f) => ({ name: f.function_name, schema: f.schema_name, type: String(f.function_type || 'FUNCTION').toUpperCase(), definition: '' }));

    const schemas = [...new Set(tables.map((t) => t.schema))].sort();
    return {
      success: true,
      engine: 'duckdb',
      tables,
      routines,
      schemas: schemas.length ? schemas : ['main'],
      defaultSchema: 'main',
      database: duckdbFile(conn).split(/[/\\]/).pop(),
    };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    await close(c);
  }
}

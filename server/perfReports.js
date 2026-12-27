/**
 * perfReports.js — the standing questions a DBA asks a database.
 *
 * "Something is slow" is answered by the same handful of catalogue queries every
 * time: what statements cost the most, which indexes are never read, which
 * tables have bloated, where the sequential scans are. None of them existed
 * here, so each one meant leaving for a terminal and remembering the query.
 *
 * Every statement below is a FIXED string. Nothing from the user is
 * interpolated — the report id only selects one of them — so there is no
 * injection surface even though these run with whatever rights the connection
 * has.
 *
 * Reports that need an extension declare it, so a missing one is reported as
 * "install pg_stat_statements" rather than as a bare "relation does not exist",
 * which reads like a bug in this app rather than a server that lacks a module.
 */

const PG = {
  slow_statements: {
    label: 'Slowest statements',
    needs: 'pg_stat_statements',
    hint: 'Run CREATE EXTENSION pg_stat_statements; and add it to shared_preload_libraries.',
    sql: `SELECT calls,
                 round(total_exec_time)::bigint AS total_ms,
                 round(mean_exec_time, 2) AS mean_ms,
                 round(max_exec_time)::bigint AS max_ms,
                 rows,
                 query
            FROM pg_stat_statements
           ORDER BY total_exec_time DESC
           LIMIT 50`,
  },
  unused_indexes: {
    label: 'Indexes never used',
    // An index nobody reads still costs a write on every INSERT and UPDATE, so
    // these are the cheapest wins available. Primary keys and unique
    // constraints are excluded: they are correctness, not performance.
    sql: `SELECT s.schemaname AS schema, s.relname AS table, s.indexrelname AS index,
                 s.idx_scan AS scans,
                 pg_size_pretty(pg_relation_size(s.indexrelid)) AS size
            FROM pg_stat_user_indexes s
            JOIN pg_index i ON i.indexrelid = s.indexrelid
           WHERE s.idx_scan = 0 AND NOT i.indisunique AND NOT i.indisprimary
           ORDER BY pg_relation_size(s.indexrelid) DESC
           LIMIT 50`,
  },
  seq_scans: {
    label: 'Tables read by sequential scan',
    // A large table scanned sequentially far more often than by index is the
    // classic missing-index signature.
    sql: `SELECT schemaname AS schema, relname AS table,
                 seq_scan, idx_scan, seq_tup_read,
                 n_live_tup AS live_rows,
                 pg_size_pretty(pg_total_relation_size(relid)) AS size
            FROM pg_stat_user_tables
           WHERE seq_scan > 0
           ORDER BY seq_tup_read DESC
           LIMIT 50`,
  },
  dead_tuples: {
    label: 'Dead tuples and vacuum age',
    sql: `SELECT schemaname AS schema, relname AS table,
                 n_live_tup AS live_rows, n_dead_tup AS dead_rows,
                 CASE WHEN n_live_tup > 0
                      THEN round(100.0 * n_dead_tup / n_live_tup, 1) ELSE NULL END AS dead_pct,
                 last_vacuum, last_autovacuum, last_analyze, last_autoanalyze
            FROM pg_stat_user_tables
           WHERE n_dead_tup > 0
           ORDER BY n_dead_tup DESC
           LIMIT 50`,
  },
  table_sizes: {
    label: 'Largest tables',
    sql: `SELECT n.nspname AS schema, c.relname AS table,
                 pg_size_pretty(pg_total_relation_size(c.oid)) AS total,
                 pg_size_pretty(pg_relation_size(c.oid)) AS heap,
                 pg_size_pretty(pg_indexes_size(c.oid)) AS indexes,
                 pg_total_relation_size(c.oid) AS total_bytes
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog','information_schema')
           ORDER BY pg_total_relation_size(c.oid) DESC
           LIMIT 50`,
  },
  cache_hit: {
    label: 'Cache hit ratio by table',
    // Below about 99% on a hot table usually means shared_buffers is too small
    // for the working set.
    sql: `SELECT schemaname AS schema, relname AS table,
                 heap_blks_read AS disk_reads, heap_blks_hit AS cache_hits,
                 CASE WHEN heap_blks_hit + heap_blks_read > 0
                      THEN round(100.0 * heap_blks_hit / (heap_blks_hit + heap_blks_read), 2)
                      ELSE NULL END AS hit_pct
            FROM pg_statio_user_tables
           WHERE heap_blks_hit + heap_blks_read > 0
           ORDER BY heap_blks_read DESC
           LIMIT 50`,
  },
  long_transactions: {
    label: 'Long-running transactions',
    // An old open transaction pins the vacuum horizon for the whole cluster, so
    // it causes bloat in tables it never touched.
    sql: `SELECT pid, usename AS username, datname AS database, state,
                 EXTRACT(EPOCH FROM (now() - xact_start))::int AS txn_seconds,
                 EXTRACT(EPOCH FROM (now() - state_change))::int AS state_seconds,
                 query
            FROM pg_stat_activity
           WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid()
           ORDER BY xact_start
           LIMIT 50`,
  },
  bloat_estimate: {
    label: 'Table bloat (estimate)',
    // Labelled an estimate on purpose: an exact figure needs pgstattuple, which
    // reads the whole table. This is the cheap statistics approximation, and
    // presenting it as exact would be a lie.
    sql: `SELECT schemaname AS schema, relname AS table,
                 n_live_tup AS live_rows, n_dead_tup AS dead_rows,
                 pg_size_pretty(pg_total_relation_size(relid)) AS size,
                 CASE WHEN n_live_tup + n_dead_tup > 0
                      THEN round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 1)
                      ELSE 0 END AS wasted_pct
            FROM pg_stat_user_tables
           WHERE n_dead_tup > 0
           ORDER BY n_dead_tup DESC
           LIMIT 50`,
  },
};

const MYSQL = {
  slow_statements: {
    label: 'Slowest statements',
    needs: 'performance_schema',
    hint: 'Enable performance_schema in my.cnf and restart the server.',
    sql: `SELECT COUNT_STAR AS calls,
                 ROUND(SUM_TIMER_WAIT/1000000000) AS total_ms,
                 ROUND(AVG_TIMER_WAIT/1000000000, 2) AS mean_ms,
                 ROUND(MAX_TIMER_WAIT/1000000000) AS max_ms,
                 SUM_ROWS_SENT AS rows_sent,
                 DIGEST_TEXT AS query
            FROM performance_schema.events_statements_summary_by_digest
           ORDER BY SUM_TIMER_WAIT DESC
           LIMIT 50`,
  },
  unused_indexes: {
    label: 'Indexes never used',
    needs: 'the sys schema',
    hint: 'sys ships with MySQL 5.7+; it may have been dropped on this server.',
    sql: 'SELECT object_schema AS `schema`, object_name AS `table`, index_name AS `index`'
      + ' FROM sys.schema_unused_indexes LIMIT 50',
  },
  table_sizes: {
    label: 'Largest tables',
    sql: 'SELECT table_schema AS `schema`, table_name AS `table`, table_rows AS live_rows,'
      + ' ROUND((data_length + index_length) / 1024 / 1024, 1) AS total_mb,'
      + ' ROUND(data_length / 1024 / 1024, 1) AS data_mb,'
      + ' ROUND(index_length / 1024 / 1024, 1) AS index_mb'
      + " FROM information_schema.tables"
      + " WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys')"
      + ' ORDER BY data_length + index_length DESC LIMIT 50',
  },
  long_transactions: {
    label: 'Long-running transactions',
    sql: `SELECT trx_mysql_thread_id AS pid, trx_state AS state,
                 TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS txn_seconds,
                 trx_rows_locked AS rows_locked, trx_query AS query
            FROM information_schema.innodb_trx
           ORDER BY trx_started
           LIMIT 50`,
  },
};

const REPORTS = { postgres: PG, mysql: MYSQL };

/** The reports available for an engine. */
export function reportsFor(kind) {
  const set = REPORTS[kind];
  if (!set) return [];
  return Object.entries(set).map(([id, r]) => ({ id, label: r.label, needs: r.needs || null }));
}

/** One report's definition, or null. */
export function reportSql(kind, id) {
  return REPORTS[kind]?.[id] || null;
}

/**
 * Turn a failure into an explanation.
 *
 * "relation pg_stat_statements does not exist" reads like a bug in this app.
 * Naming the missing extension, and how to add it, is the difference between a
 * dead end and a next step.
 */
export function explainFailure(report, error) {
  const msg = String(error || '');
  if (report?.needs && /does not exist|Unknown table|doesn't exist|not found|Unknown database/i.test(msg)) {
    return `This report needs ${report.needs}, which is not available on this server. ${report.hint || ''}`.trim();
  }
  if (/permission denied|access denied/i.test(msg)) {
    return `This report reads server-wide statistics, which this account may not be allowed to see. (${msg})`;
  }
  return msg;
}

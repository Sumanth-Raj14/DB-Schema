/**
 * tempTableSql.js — the two parts of the relational query builder that must be
 * provable without a DOM: generating a CREATE TEMPORARY TABLE statement, and
 * copying a saved query.
 *
 * They share a file because they share that constraint, not a topic. The
 * component keeps only the wiring.
 *
 * The dialect comes from CATALOG_BY_TYPE[type].kind — the WIRE PROTOCOL, never
 * the engine's name. Matching on names has already produced a real bug here:
 * the catalog has dozens of Postgres- and MySQL-wire forks (Neon, Supabase,
 * CockroachDB, TiDB…) plus Babelfish, which is T-SQL served by Postgres. Only
 * `kind` gets those right.
 */

import { CATALOG_BY_TYPE } from './engineCatalog.js';

/** DuckDB has its own kind but answers Postgres SQL, temp tables included. */
const KIND_ALIAS = { duckdb: 'postgres' };

/** Oracle refuses a private temporary table whose name lacks this prefix. */
const ORA_PREFIX = 'ORA$PTT_';

/**
 * Identifier quoting per dialect. Doubling the closing delimiter is what stops
 * a name like `x" (a int); DROP TABLE t --` from closing the quote and running
 * as SQL — the one injection route a generated DDL statement has.
 */
const dq = (n) => `"${n.replace(/"/g, '""')}"`;
const QUOTE = {
  postgres: dq,
  sqlite: dq,
  oracle: dq,
  mysql: (n) => `\`${n.replace(/`/g, '``')}\``,
  mssql: (n) => `[${n.replace(/]/g, ']]')}]`,
};

/**
 * A column type is SQL syntax, not a value, so it cannot be quoted — which
 * leaves it as the other way text reaches the statement. Allow only what a type
 * can actually look like (`INT`, `VARCHAR(50)`, `NUMERIC(10,2)`,
 * `TIMESTAMP WITH TIME ZONE`, `TEXT[]`) and refuse the rest rather than trying
 * to escape it: a refusal is visible, a half-escaped type is not.
 */
const TYPE_RE = /^[A-Za-z][A-Za-z0-9_ ]*(\(\s*\d+(\s*,\s*\d+)?\s*\))?(\s*\[\s*\])?$/;

/**
 * The dialect key for an engine type, or null when this builder has no
 * temporary-table syntax for it (MongoDB, Redis, JDBC-via-any-driver…).
 * The UI uses null to hide the feature instead of offering SQL that cannot run.
 */
export function tempTableKind(engineType) {
  const kind = CATALOG_BY_TYPE[String(engineType || '').toLowerCase()]?.kind;
  const k = KIND_ALIAS[kind] || kind;
  return Object.prototype.hasOwnProperty.call(QUOTE, k) ? k : null;
}

function columnDefs(columns, quote) {
  return columns.map((c) => {
    const name = String(c.name).trim();
    const type = String(c.type ?? '').trim();
    if (!TYPE_RE.test(type)) {
      throw new Error(`"${c.type}" is not a column type this builder will generate.`);
    }
    return `  ${quote(name)} ${type}`;
  }).join(',\n');
}

/**
 * Build a CREATE TEMPORARY TABLE statement.
 *
 *   { name, columns: [{ name, type }] }  → an empty table with those columns
 *   { name, fromSelect: 'SELECT …' }     → a table filled from that query
 *   { ..., ram: true }                   → the RAM-backed variant where the
 *                                          engine has a distinct one
 *
 * `fromSelect` wins when both are given: filling from a query already fixes the
 * column list, and generating both would need them to agree.
 *
 * No trailing semicolon, matching queryBuild.js — node-oracledb rejects one on
 * a non-PL/SQL statement, so adding it would break exactly one engine.
 */
export function createTempTableSql({ name, columns, fromSelect, ram = false } = {}, kind) {
  const k = KIND_ALIAS[kind] || kind;
  const quote = QUOTE[k];
  if (!quote) throw new Error(`${kind || 'This engine'} has no temporary table syntax this builder can generate.`);

  const raw = String(name ?? '').trim();
  if (!raw) throw new Error('Give the temporary table a name.');
  // Control characters cannot be escaped into safety and no real table needs
  // them; a newline inside a quoted name also wrecks the statement's layout.
  // Written as a code-point scan rather than a regex: eslint's no-control-regex
  // rejects the literal range, and this says the same thing without a suppression.
  if (Array.from(raw).some((ch) => ch.codePointAt(0) < 0x20)) {
    throw new Error('A table name cannot contain control characters.');
  }

  const select = String(fromSelect ?? '').trim().replace(/;+\s*$/, '');
  const cols = (Array.isArray(columns) ? columns : []).filter((c) => c && String(c.name ?? '').trim());
  if (!select && !cols.length) {
    throw new Error('Give the temporary table some columns, or a SELECT to fill it from.');
  }
  // Only validate the column types on the branch that emits them: a spec that
  // carries both a stale column list and a SELECT must not fail on the list.
  const body = select ? null : columnDefs(cols, quote);

  if (k === 'mysql') {
    // The only engine here with a genuine RAM table type.
    const engine = ram ? ' ENGINE=MEMORY' : '';
    const n = quote(raw);
    return select
      ? `CREATE TEMPORARY TABLE ${n}${engine} AS\n${select}`
      : `CREATE TEMPORARY TABLE ${n} (\n${body}\n)${engine}`;
  }

  if (k === 'mssql') {
    // "#" IS the local temporary table in T-SQL — tempdb holds a small one in
    // memory, and a durable memory-optimized table needs a filegroup the user
    // may not have, so `ram` generates the same statement.
    const n = quote(raw.startsWith('#') ? raw : `#${raw}`);
    // T-SQL has no CREATE TABLE AS SELECT; SELECT … INTO is its spelling, and
    // the derived table keeps the generated SELECT intact instead of splicing
    // INTO into the middle of it.
    return select
      ? `SELECT *\nINTO ${n}\nFROM (\n${select}\n) AS src`
      : `CREATE TABLE ${n} (\n${body}\n)`;
  }

  if (k === 'oracle') {
    // Without the prefix Oracle rejects the statement outright (ORA-00903).
    // A private temporary table lives in session memory, so it is already the
    // RAM variant and `ram` changes nothing.
    const n = quote(raw.startsWith(ORA_PREFIX) ? raw : ORA_PREFIX + raw);
    // The default is ON COMMIT DROP DEFINITION: with autocommit on, the table
    // would be gone before anything could query it.
    const life = 'ON COMMIT PRESERVE DEFINITION';
    return select
      ? `CREATE PRIVATE TEMPORARY TABLE ${n} ${life} AS\n${select}`
      : `CREATE PRIVATE TEMPORARY TABLE ${n} (\n${body}\n) ${life}`;
  }

  // postgres (and duckdb) and sqlite share the spelling. Neither has a separate
  // RAM form worth generating: a Postgres temp table already lives in
  // temp_buffers until it spills, and where SQLite keeps one is `temp_store`,
  // a session PRAGMA rather than part of this statement.
  const n = quote(raw);
  return select
    ? `CREATE TEMP TABLE ${n} AS\n${select}`
    : `CREATE TEMP TABLE ${n} (\n${body}\n)`;
}

/**
 * Copy a saved query under a new id and name.
 *
 * structuredClone, not a spread. A saved query is nested — spec.tables[],
 * spec.joins[], spec.filters[], each an array of objects — so `{ ...q }` or
 * even `{ ...q, spec: { ...q.spec } }` hands the duplicate the SAME arrays.
 * Editing the copy would then silently edit the original, and the user finds
 * out only after the query they meant to keep is gone.
 */
export function duplicateQuery(query, newId) {
  if (!query || typeof query !== 'object') throw new Error('There is no query to duplicate.');
  const copy = structuredClone(query);
  copy.id = newId;
  const base = String(query.name ?? '').trim();
  copy.name = `${base || 'Query'} (copy)`;
  return copy;
}

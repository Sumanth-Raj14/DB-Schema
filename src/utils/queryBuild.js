/**
 * queryBuild.js — visual query builder → dialect-correct, read-only SELECT.
 *
 * Pure. Two exports:
 *   buildQuerySQL(spec, dialect) → formatted SELECT string (throws on invalid spec)
 *   suggestJoins(tables, modelTables) → FK-based join suggestions
 *
 * Output is deliberately human-readable (this app is also a teaching tool):
 * SELECT items one per line indented, FROM/JOIN/WHERE/GROUP BY/ORDER BY/LIMIT
 * each on their own line.
 *
 * Quoting mirrors sqlDumpExport.js: "x" (pg/sqlite/oracle), `x` (mysql family),
 * [x] (mssql). String values double single-quotes everywhere and ALSO double
 * backslashes on the mysql family (backslash is an escape char there unless
 * NO_BACKSLASH_ESCAPES — same lesson as DataCompareModal.sqlLiteral).
 */

import { nPrefix } from './rowSql.js';

// ── Dialect normalization ────────────────────────────────────────────────────

/** Collapse any engine/dialect label to a canonical family key. */
function dialectKey(d) {
  const s = String(d || 'postgresql').toLowerCase();
  if (/maria|mysql/.test(s)) return 'mysql';
  if (/mssql|sqlserver|sql[_ ]?server|synapse|azure-sql/.test(s)) return 'mssql';
  if (/sqlite/.test(s)) return 'sqlite';
  if (/oracle/.test(s)) return 'oracle';
  return 'postgresql'; // pg-wire family: redshift, cockroach, yugabyte, timescale, aurora-pg
}

/** Dialect-aware identifier quoting. */
function quoteIdent(name, d) {
  const n = String(name);
  if (d === 'mysql') return '`' + n.replace(/`/g, '``') + '`';
  if (d === 'mssql') return '[' + n.replace(/]/g, ']]') + ']';
  return '"' + n.replace(/"/g, '""') + '"';
}

/** Escape + wrap a string as a SQL literal for the dialect. */
function quoteStr(str, d) {
  let v = String(str);
  if (d === 'mysql') v = v.replace(/\\/g, '\\\\');
  return nPrefix(d, v) + "'" + v.replace(/'/g, "''") + "'";
}

// Strict SQL numeric literal (JS Number() also accepts 0x/0b/0o, which SQL doesn't).
const NUM_RE = /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * One WHERE value → SQL literal. Finite numbers (and numeric-looking strings)
 * pass through unquoted; everything else is escaped + quoted. LIKE values are
 * always quoted (LIKE against a bare number is a type error on pg).
 */
function literal(value, d, forceString = false) {
  if (!forceString) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'string' && NUM_RE.test(value.trim())) return value.trim();
  }
  return quoteStr(String(value ?? ''), d);
}

/** Comma-separated input → parenthesizable IN list body, each item escaped. */
function inList(value, d) {
  const items = String(value ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (!items.length) throw new Error('IN needs at least one comma-separated value.');
  return items.map((s) => (NUM_RE.test(s) ? s : quoteStr(s, d))).join(', ');
}

const OPS = new Set(['=', '!=', '>', '>=', '<', '<=', 'LIKE', 'NOT LIKE', 'IN', 'NOT IN', 'IS NULL', 'IS NOT NULL']);
const AGGS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COUNT DISTINCT']);
const JOIN_TYPES = new Set(['INNER', 'LEFT', 'RIGHT', 'FULL']);

// ── SQL builder ──────────────────────────────────────────────────────────────

/**
 * WHERE clause lines, shared by SELECT and by the write builders. `colRef`
 * decides how a condition names its column — alias-qualified for SELECT, bare
 * for UPDATE/DELETE (an alias there is not portable across dialects).
 */
function whereLines(where, d, colRef) {
  const out = [];
  (where || []).forEach((w, i) => {
    const op = String(w.op || '').toUpperCase();
    if (!OPS.has(op)) throw new Error(`Unsupported operator "${w.op}".`);
    const base = colRef(w);
    let cond;
    if (op === 'IS NULL' || op === 'IS NOT NULL') cond = `${base} ${op}`;
    else if (op === 'IN' || op === 'NOT IN') cond = `${base} ${op} (${inList(w.value, d)})`;
    else cond = `${base} ${op} ${literal(w.value, d, op.includes('LIKE'))}`;
    const conj = String(w.conj).toUpperCase() === 'OR' ? 'OR' : 'AND';
    out.push(i === 0 ? `WHERE ${cond}` : `  ${conj} ${cond}`);
  });
  return out;
}

/** The single table a write statement targets. Writes never span joins. */
function writeTarget(spec) {
  const t = (spec?.tables || [])[0];
  if (!t || !t.name) throw new Error('Pick a table to write to.');
  if ((spec.tables || []).length > 1 || (spec.joins || []).length) {
    throw new Error('A write statement targets one table — remove the extra tables and joins.');
  }
  return t;
}

/**
 * A write with no WHERE hits every row. That is occasionally what someone
 * means, so it is allowed — but only when they say so explicitly.
 */
function requireWhere(spec, verb) {
  if ((spec.where || []).length === 0 && !spec.allowNoWhere) {
    throw new Error(`This ${verb} has no WHERE clause and would affect every row. Add a condition, or tick "affect all rows" if that is what you mean.`);
  }
}

/**
 * Build a single read-only SELECT from a builder spec (see module contract).
 * Throws Error with a human message on any structural problem — the builder UI
 * is the first line of defense, but the engine still validates everything.
 */
export function buildQuerySQL(spec, dialect) {
  const mode = String(spec?.mode || 'select').toLowerCase();
  if (mode !== 'select') return buildWriteSQL(spec, dialect, mode);

  const d = dialectKey(dialect);
  const qi = (n) => quoteIdent(n, d);

  const tables = spec?.tables || [];
  if (!tables.length) throw new Error('Add at least one table to build a query.');
  const byAlias = new Map();
  for (const t of tables) {
    if (!t.alias) throw new Error(`Table "${t.name}" has no alias.`);
    if (byAlias.has(t.alias)) throw new Error(`Duplicate table alias "${t.alias}".`);
    byAlias.set(t.alias, t);
  }
  const ref = (alias, column) => {
    if (!byAlias.has(alias)) throw new Error(`Unknown table alias "${alias}".`);
    return `${qi(alias)}.${qi(column)}`;
  };

  let limit = null;
  if (spec.limit !== null && spec.limit !== undefined && spec.limit !== '') {
    const n = Math.floor(Number(spec.limit));
    if (Number.isFinite(n) && n > 0) limit = n;
  }

  // SELECT list
  const columns = spec.columns || [];
  const hasAgg = columns.some((c) => c.agg);
  const items = columns.map((c) => {
    const base = ref(c.alias, c.column);
    let expr = base;
    if (c.agg) {
      const agg = String(c.agg).toUpperCase();
      if (!AGGS.has(agg)) throw new Error(`Unsupported aggregate "${c.agg}".`);
      expr = agg === 'COUNT DISTINCT' ? `COUNT(DISTINCT ${base})` : `${agg}(${base})`;
    }
    if (c.as) expr += ` AS ${qi(c.as)}`;
    return expr;
  });

  const lines = [];
  let head = 'SELECT';
  if (spec.distinct) head += ' DISTINCT';
  if (d === 'mssql' && limit !== null) head += ` TOP ${limit}`;
  lines.push(head);
  const list = items.length ? items : ['*'];
  list.forEach((it, i) => lines.push(`  ${it}${i < list.length - 1 ? ',' : ''}`));

  // FROM + JOINs. Each join must attach a new table to an already-joined alias.
  // Multiple conditions on the same (type, left, right) pair — e.g. a composite
  // FK — merge into one JOIN ... ON a AND b clause.
  const first = tables[0];
  lines.push(`FROM ${qi(first.name)} ${qi(first.alias)}`);
  const joinedAliases = new Set([first.alias]);
  const joinClauses = []; // { type, table, pairKey, conds: [] }
  for (const j of spec.joins || []) {
    const type = String(j.type || 'INNER').toUpperCase();
    if (!JOIN_TYPES.has(type)) throw new Error(`Unsupported join type "${j.type}".`);
    if (d === 'sqlite' && (type === 'RIGHT' || type === 'FULL')) {
      throw new Error('SQLite does not support RIGHT/FULL JOIN — flip the join direction instead.');
    }
    const left = byAlias.get(j.leftAlias);
    const right = byAlias.get(j.rightAlias);
    if (!left) throw new Error(`Join references unknown alias "${j.leftAlias}".`);
    if (!right) throw new Error(`Join references unknown alias "${j.rightAlias}".`);

    const cond = `${ref(j.leftAlias, j.leftColumn)} = ${ref(j.rightAlias, j.rightColumn)}`;
    const pairKey = `${type}|${j.leftAlias}|${j.rightAlias}`;
    const existing = joinClauses.find((c) => c.pairKey === pairKey);
    if (existing) { existing.conds.push(cond); continue; }

    const leftIn = joinedAliases.has(j.leftAlias);
    const rightIn = joinedAliases.has(j.rightAlias);
    if (!leftIn && !rightIn) {
      throw new Error(`Join between "${j.leftAlias}" and "${j.rightAlias}" does not connect to the query yet — join one of them to an already-added table first.`);
    }
    if (leftIn && rightIn) {
      throw new Error(`"${j.leftAlias}" and "${j.rightAlias}" are already joined — remove the duplicate join.`);
    }
    const added = leftIn ? right : left;
    joinedAliases.add(added.alias);
    joinClauses.push({ type, table: added, pairKey, conds: [cond] });
  }
  for (const c of joinClauses) {
    lines.push(`${c.type} JOIN ${qi(c.table.name)} ${qi(c.table.alias)} ON ${c.conds.join(' AND ')}`);
  }
  for (const t of tables) {
    if (!joinedAliases.has(t.alias)) {
      throw new Error(`Table "${t.name}" ("${t.alias}") is not joined to the query — add a join for it.`);
    }
  }

  // WHERE
  lines.push(...whereLines(spec.where, d, (w) => ref(w.alias, w.column)));

  // GROUP BY: auto — any aggregate present groups by every non-aggregated column.
  if (hasAgg) {
    const groupCols = columns.filter((c) => !c.agg).map((c) => ref(c.alias, c.column));
    if (groupCols.length) lines.push(`GROUP BY ${groupCols.join(', ')}`);
  }

  // ORDER BY
  const orderBy = spec.orderBy || [];
  if (orderBy.length) {
    const parts = orderBy.map((o) => `${ref(o.alias, o.column)} ${String(o.dir).toUpperCase() === 'DESC' ? 'DESC' : 'ASC'}`);
    lines.push(`ORDER BY ${parts.join(', ')}`);
  }

  // LIMIT (mssql already emitted TOP in the SELECT head)
  if (limit !== null) {
    if (d === 'oracle') lines.push(`FETCH FIRST ${limit} ROWS ONLY`);
    else if (d !== 'mssql') lines.push(`LIMIT ${limit}`);
  }

  return lines.join('\n');
}

// ── Write statements (INSERT / UPDATE / DELETE) ──────────────────────────────

/**
 * Build a single INSERT, UPDATE or DELETE from the same builder spec.
 *
 *   insert → spec.values = [{ column, value, raw? }]
 *   update → spec.set    = [{ column, value, raw? }]  + spec.where
 *   delete →                                            spec.where
 *
 * `raw: true` passes the text through unquoted, which is how a caller reaches
 * NULL, DEFAULT, CURRENT_TIMESTAMP or a sequence call. Everything else is
 * escaped as a literal. The generated SQL is shown to the user before it runs.
 */
export function buildWriteSQL(spec, dialect, mode) {
  const d = dialectKey(dialect);
  const qi = (n) => quoteIdent(n, d);
  const table = writeTarget(spec);
  const name = qi(table.name);
  const val = (a) => (a.raw ? String(a.value ?? '') : literal(a.value, d));
  const assignments = (list, what) => {
    const items = (list || []).filter((a) => a && a.column);
    if (!items.length) throw new Error(`Pick at least one column to ${what}.`);
    const seen = new Set();
    for (const a of items) {
      if (seen.has(a.column)) throw new Error(`Column "${a.column}" is set twice.`);
      seen.add(a.column);
    }
    return items;
  };

  if (mode === 'insert') {
    const items = assignments(spec.values, 'insert');
    return [
      `INSERT INTO ${name} (${items.map((a) => qi(a.column)).join(', ')})`,
      `VALUES (${items.map(val).join(', ')})`,
    ].join('\n');
  }

  if (mode === 'update') {
    const items = assignments(spec.set, 'update');
    requireWhere(spec, 'UPDATE');
    const lines = [`UPDATE ${name}`, 'SET'];
    items.forEach((a, i) => lines.push(`  ${qi(a.column)} = ${val(a)}${i < items.length - 1 ? ',' : ''}`));
    lines.push(...whereLines(spec.where, d, (w) => qi(w.column)));
    return lines.join('\n');
  }

  if (mode === 'delete') {
    requireWhere(spec, 'DELETE');
    return [`DELETE FROM ${name}`, ...whereLines(spec.where, d, (w) => qi(w.column))].join('\n');
  }

  throw new Error(`Unsupported statement type "${mode}".`);
}

// ── Join suggestions ─────────────────────────────────────────────────────────

/**
 * FK-based join suggestions between every pair of ADDED tables, in both
 * directions of ownership. Composite FKs yield one suggestion per column pair.
 * Deduping against joins the user already added is the caller's job.
 *
 * @param {Array<{name:string, alias:string}>} tables      spec.tables (aliases assigned)
 * @param {Array<{name:string, foreignKeys?:Array}>} modelTables normalized model tables
 */
export function suggestJoins(tables, modelTables) {
  const byName = new Map((modelTables || []).map((t) => [t.name, t]));
  const out = [];
  for (const a of tables || []) {
    const model = byName.get(a.name);
    for (const fk of model?.foreignKeys || []) {
      for (const b of tables) {
        if (b.alias === a.alias || b.name !== fk.refTable) continue;
        const cols = fk.columns || [];
        const refs = fk.refColumns || [];
        for (let k = 0; k < cols.length && k < refs.length; k++) {
          out.push({
            type: 'INNER',
            leftAlias: a.alias,
            leftColumn: cols[k],
            rightAlias: b.alias,
            rightColumn: refs[k],
            label: `${a.name}.${cols[k]} → ${fk.refTable}.${refs[k]}`,
          });
        }
      }
    }
  }
  return out;
}

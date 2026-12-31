/**
 * objectDdl.js — create, alter and drop views, routines, triggers and sequences.
 *
 * Tables already had a live editor. Every OTHER kind of object was read-only:
 * introspection listed views and routines and showed their source, and there
 * the trail ended. Editing one meant copying the definition into the SQL
 * console and hand-writing the right statement for that engine.
 *
 * "The right statement for that engine" is the whole problem, and it is not a
 * detail:
 *
 *   CREATE OR REPLACE VIEW        Postgres, MySQL, Oracle
 *   CREATE OR ALTER VIEW          SQL Server 2016+
 *   (neither)                     SQLite — must DROP then CREATE
 *
 *   CREATE OR REPLACE PROCEDURE   Postgres 11+, Oracle
 *   CREATE OR ALTER PROCEDURE     SQL Server
 *   (neither)                     MySQL — must DROP then CREATE
 *
 *   CREATE OR REPLACE TRIGGER     Oracle only (Postgres only since 14)
 *
 * Emitting `CREATE OR REPLACE` on an engine that lacks it is a syntax error,
 * and falling back to DROP+CREATE is NOT the same operation: dropping a view
 * drops the privileges granted on it and can cascade to dependent views. So the
 * fallback is used only where it must be, and it is declared, not silent.
 *
 * Pure: description in, SQL out. No connection, no I/O.
 */

/* ── identifiers ───────────────────────────────────────────────────────── */

/** Quote an identifier for one engine. Same rules as the roles module. */
import { ENGINE_BY_TYPE } from './engines.js';

export function quote(kind, name) {
  const raw = String(name ?? '');
  if (!raw.trim()) throw new Error('An empty name cannot be used as an identifier.');
  if (raw.includes('\0')) throw new Error('That name contains a null byte.');
  if (kind === 'mysql') return `\`${raw.replace(/`/g, '``')}\``;
  if (kind === 'mssql') return `[${raw.replace(/]/g, ']]')}]`;
  return `"${raw.replace(/"/g, '""')}"`;
}

/** schema.name, or just name when there is no schema. */
export function qualify(kind, schema, name) {
  return schema ? `${quote(kind, schema)}.${quote(kind, name)}` : quote(kind, name);
}

/* ── what each engine can do ───────────────────────────────────────────── */

export const OBJECT_TYPES = ['view', 'function', 'procedure', 'trigger', 'sequence'];

/**
 * How an engine replaces an existing object of this type.
 * 'replace'  → CREATE OR REPLACE
 * 'alter'    → CREATE OR ALTER
 * 'recreate' → DROP then CREATE (destructive: grants are lost)
 * false      → the engine has no such object
 */
export function replaceMode(kind, type) {
  const t = String(type || '').toLowerCase();
  switch (kind) {
    case 'postgres':
      if (t === 'view' || t === 'function' || t === 'procedure') return 'replace';
      // CREATE OR REPLACE TRIGGER only arrived in Postgres 14; recreating works
      // on every version, so it is the safe default rather than a version guess.
      if (t === 'trigger') return 'recreate';
      if (t === 'sequence') return 'recreate';
      return false;
    case 'mysql':
      if (t === 'view') return 'replace';
      // MySQL has never supported CREATE OR REPLACE for a routine or trigger.
      if (t === 'function' || t === 'procedure' || t === 'trigger') return 'recreate';
      return false;   // no sequences in MySQL
    case 'mssql':
      if (['view', 'function', 'procedure', 'trigger'].includes(t)) return 'alter';
      if (t === 'sequence') return 'recreate';
      return false;
    case 'oracle':
      if (['view', 'function', 'procedure', 'trigger'].includes(t)) return 'replace';
      if (t === 'sequence') return 'recreate';
      return false;
    case 'sqlite':
      // SQLite has views and triggers only, and replaces neither.
      if (t === 'view' || t === 'trigger') return 'recreate';
      return false;
    default:
      return false;
  }
}

/** The object kinds this engine has at all. */
export function supportedTypes(kind) {
  return OBJECT_TYPES.filter((t) => replaceMode(kind, t) !== false);
}

/** The keyword used in DROP for this object type. */
function dropKeyword(kind, type) {
  const t = String(type || '').toLowerCase();
  if (t === 'procedure' && kind === 'mssql') return 'PROCEDURE';
  return t.toUpperCase();
}

/* ── statements ────────────────────────────────────────────────────────── */

/**
 * DROP an object.
 *
 * `ifExists` matters for the recreate path: without it, recreating an object
 * that does not exist yet fails on the DROP and never reaches the CREATE.
 * Oracle has no IF EXISTS, so the caller is told to tolerate the DROP failing.
 */
export function dropSql(kind, { type, schema, name, table, cascade = false }) {
  const mode = replaceMode(kind, type);
  if (mode === false) throw new Error(`${kind} has no ${type} objects.`);
  const kw = dropKeyword(kind, type);

  // Postgres is the odd one out for triggers: a trigger name is scoped to its
  // table, not to the schema, so the statement is `DROP TRIGGER name ON table`
  // and qualifying the trigger name itself is a syntax error. Measured against
  // a live server, which rejected the qualified form outright.
  if (kind === 'postgres' && String(type).toLowerCase() === 'trigger') {
    if (!table) throw new Error('Dropping a Postgres trigger needs the table it is on.');
    return `DROP TRIGGER IF EXISTS ${quote(kind, name)} ON ${qualify(kind, schema, table)}${cascade ? ' CASCADE' : ''}`;
  }

  const target = qualify(kind, schema, name);

  // A MySQL trigger is not schema-qualified the same way and takes no CASCADE.
  if (kind === 'oracle') {
    // Oracle: no IF EXISTS; DROP raises ORA-04043 when the object is absent.
    return `DROP ${kw} ${target}${cascade && kw === 'VIEW' ? ' CASCADE CONSTRAINTS' : ''}`;
  }
  const exists = 'IF EXISTS ';
  const tail = cascade && kind === 'postgres' ? ' CASCADE' : '';
  return `DROP ${kw} ${exists}${target}${tail}`;
}

/**
 * Build the statements that put `definition` in place, replacing any existing
 * object of that name.
 *
 * @returns {{ statements: string[], mode: string, destructive: boolean, warning: string }}
 *   `statements` run in order. `destructive` is true when the only way to do it
 *   on this engine drops the object first, which loses its privileges.
 */
export function replaceSql(kind, { type, schema, name, table, definition, cascade = false }) {
  const mode = replaceMode(kind, type);
  if (mode === false) throw new Error(`${kind} has no ${type} objects.`);

  const body = String(definition || '').trim().replace(/;\s*$/, '');
  if (!body) throw new Error('The definition is empty.');

  if (mode === 'replace' || mode === 'alter') {
    const want = mode === 'replace' ? 'CREATE OR REPLACE' : 'CREATE OR ALTER';
    return {
      statements: [rewriteCreate(body, want, type)],
      mode,
      destructive: false,
      warning: '',
    };
  }

  // recreate
  return {
    statements: [dropSql(kind, { type, schema, name, table, cascade }), rewriteCreate(body, 'CREATE', type)],
    mode: 'recreate',
    destructive: true,
    warning: `${kind} cannot replace a ${type} in place, so it is dropped and created again. `
      + `Any privileges granted on it are lost${kind === 'postgres' || kind === 'oracle'
        ? ', and dependent objects may be dropped too' : ''}. `
      + 'Both statements run together, so a failure leaves the original in place where the engine supports transactional DDL.',
  };
}

// What MySQL's SHOW CREATE puts between CREATE and the type:
// ALGORITHM=UNDEFINED DEFINER=`root`@`localhost` SQL SECURITY DEFINER
const NAME = '(?:`(?:[^`]|``)*`|\'[^\']*\'|[\\w.%]+)';
const ATTRIBUTES = `((?:(?:ALGORITHM\\s*=\\s*\\w+|DEFINER\\s*=\\s*${NAME}(?:\\(\\))?(?:\\s*@\\s*${NAME})?|SQL\\s+SECURITY\\s+\\w+)\\s+)*)`;
/** An existing CREATE [OR REPLACE|OR ALTER] [attributes] <TYPE> clause. */
const createClause = (type) => new RegExp(`^CREATE\\s+(?:OR\\s+(?:REPLACE|ALTER)\\s+)?${ATTRIBUTES}${type}\\b`, 'i');

/**
 * Normalise the leading CREATE clause of a definition to the form we want.
 *
 * Introspection hands back definitions in every shape: Postgres gives a view's
 * body with no CREATE at all, MySQL gives the whole statement, and a user
 * editing the box may have typed either. Prefixing blindly produces
 * `CREATE OR REPLACE VIEW x AS CREATE VIEW x AS ...`, so the existing clause is
 * replaced rather than added to.
 */
export function rewriteCreate(definition, want, type) {
  const body = String(definition).trim();
  const t = String(type).toUpperCase();

  const re = createClause(t);
  if (re.test(body)) return body.replace(re, (_, attributes) => `${want} ${attributes}${t}`);

  // Postgres hands back a view's SELECT with no CREATE clause at all. There is
  // nothing to rewrite and no name here, so the caller's wrapper is required.
  return body;
}

/**
 * Build a full CREATE for a definition that arrived without one — the Postgres
 * view case, where information_schema stores only the SELECT.
 */
export function wrapView(kind, { schema, name, body, orReplace = true }) {
  const mode = replaceMode(kind, 'view');
  if (mode === false) throw new Error(`${kind} has no views.`);
  const head = orReplace && mode === 'replace' ? 'CREATE OR REPLACE VIEW'
    : orReplace && mode === 'alter' ? 'CREATE OR ALTER VIEW'
      : 'CREATE VIEW';
  const select = String(body || '').trim().replace(/;\s*$/, '');
  if (!select) throw new Error('The definition is empty.');
  // Already a complete statement? Then it needs rewriting, not wrapping.
  if (createClause('VIEW').test(select)) {
    return rewriteCreate(select, head.replace(/\s+VIEW$/, ''), 'view');
  }
  return `${head} ${qualify(kind, schema, name)} AS\n${select}`;
}

/** CREATE SEQUENCE with the options the engines share. */
export function createSequenceSql(kind, {
  schema, name, start = 1, increment = 1, minValue, maxValue, cycle = false,
}) {
  if (replaceMode(kind, 'sequence') === false) throw new Error(`${kind} has no sequences.`);
  const bits = [`CREATE SEQUENCE ${qualify(kind, schema, name)}`];

  // Every engine spells the step differently: Postgres/Oracle take INCREMENT BY,
  // SQL Server takes INCREMENT BY too, but Postgres also accepts bare INCREMENT.
  bits.push(`START WITH ${num(start)}`);
  bits.push(`INCREMENT BY ${num(increment)}`);
  if (minValue !== undefined && minValue !== null && minValue !== '') bits.push(`MINVALUE ${num(minValue)}`);
  if (maxValue !== undefined && maxValue !== null && maxValue !== '') bits.push(`MAXVALUE ${num(maxValue)}`);
  bits.push(cycle ? 'CYCLE' : kind === 'oracle' ? 'NOCYCLE' : 'NO CYCLE');
  return bits.join(' ');
}

/** ALTER SEQUENCE — the one sequence change every engine supports in place. */
export function alterSequenceSql(kind, { schema, name, restartWith, increment }) {
  if (replaceMode(kind, 'sequence') === false) throw new Error(`${kind} has no sequences.`);
  const target = qualify(kind, schema, name);
  const bits = [];
  if (restartWith !== undefined && restartWith !== null && restartWith !== '') {
    // SQL Server and Postgres spell it RESTART WITH; Oracle (18c on) wants START in the middle.
    bits.push(`RESTART ${kind === 'oracle' ? 'START ' : ''}WITH ${num(restartWith)}`);
  }
  if (increment !== undefined && increment !== null && increment !== '') {
    bits.push(`INCREMENT BY ${num(increment)}`);
  }
  if (!bits.length) throw new Error('Nothing to change.');
  return `ALTER SEQUENCE ${target} ${bits.join(' ')}`;
}

/** A number that is definitely a number — never interpolate free text. */
function num(v) {
  // Digits stay as typed: a 64-bit start value must not be rounded on the way.
  if (/^-?\d+$/.test(String(v).trim())) return String(v).trim();
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`"${v}" is not a whole number.`);
  return String(n);
}

/**
 * Where an object's source comes from, per engine.
 *
 * Introspection already returns routine definitions for most engines, but they
 * arrive truncated or empty often enough (MySQL returns null for
 * routine_definition unless you are the definer) that a direct fetch is worth
 * having. Returns null when the engine offers no better source than what
 * introspection already gave.
 */
export function sourceSql(kind, { type, schema, name }) {
  const t = String(type || '').toLowerCase();
  switch (kind) {
    case 'postgres':
      if (t === 'view') return `SELECT pg_get_viewdef('${lit(schema, name)}'::regclass, true) AS src`;
      if (t === 'function' || t === 'procedure') return `SELECT pg_get_functiondef('${lit(schema, name)}'::regproc) AS src`;
      if (t === 'trigger') return `SELECT pg_get_triggerdef(oid, true) AS src FROM pg_trigger WHERE tgname = ${str(name)} AND NOT tgisinternal`;
      return null;
    case 'mysql':
      if (t === 'view') return `SHOW CREATE VIEW ${qualify('mysql', schema, name)}`;
      if (t === 'procedure') return `SHOW CREATE PROCEDURE ${qualify('mysql', schema, name)}`;
      if (t === 'function') return `SHOW CREATE FUNCTION ${qualify('mysql', schema, name)}`;
      if (t === 'trigger') return `SHOW CREATE TRIGGER ${qualify('mysql', schema, name)}`;
      return null;
    case 'mssql':
      // OBJECT_DEFINITION covers views, procedures, functions and triggers.
      return `SELECT OBJECT_DEFINITION(OBJECT_ID(${str(`${schema ? `${schema}.` : ''}${name}`)})) AS src`;
    case 'oracle':
      if (t === 'view') return `SELECT text AS src FROM all_views WHERE view_name = ${str(String(name).toUpperCase())}`;
      return `SELECT text AS src FROM all_source WHERE name = ${str(String(name).toUpperCase())} ORDER BY line`;
    case 'sqlite':
      return `SELECT sql AS src FROM sqlite_master WHERE name = ${str(name)}`;
    default:
      return null;
  }
}

/**
 * A schema-qualified name for a ::regclass / ::regproc cast.
 *
 * Two levels of quoting stack here and getting either wrong is a real bug: the
 * identifier parser inside the string reads the doubled DOUBLE-quote, and the
 * SQL parser around it reads the doubled SINGLE-quote. A view called
 * `it's "fine"` needs both, applied in that order.
 */
function lit(schema, name) {
  const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const path = schema ? `${ident(schema)}.${ident(name)}` : ident(name);
  return path.replace(/'/g, "''");
}

/** A plain string literal. */
function str(v) {
  const raw = String(v ?? '');
  if (raw.includes('\0')) throw new Error('That name contains a null byte.');
  return `'${raw.replace(/'/g, "''")}'`;
}

/* ── mapping a live connection and its introspection onto the above ────── */

/** The SQL family behind each wire protocol in the engine table. */
const WIRE_KIND = { postgres: 'postgres', mysql: 'mysql', tds: 'mssql', oracle: 'oracle' };

/**
 * The engine family the DDL module speaks, from a connection's type.
 *
 * The engine table's `wire` is consulted first: it is the one place that
 * already knows CockroachDB, YugabyteDB and TimescaleDB speak PostgreSQL. The
 * name heuristics below only ever saw `cockroach`, never the real type
 * `cockroachdb`, so those three fell through as unknown kinds — the object
 * editor offered them nothing and the driver-property allow-list was wrong.
 */
export function ddlKind(type) {
  const t = String(type || '').toLowerCase();
  const wire = WIRE_KIND[ENGINE_BY_TYPE[t]?.wire];
  if (wire) return wire;
  if (t.includes('postgres') || t === 'redshift' || t === 'greenplum' || t === 'cockroach') return 'postgres';
  if (t.includes('mysql') || t.includes('maria')) return 'mysql';
  if (t.includes('mssql') || t.includes('sqlserver') || t.includes('synapse')) return 'mssql';
  if (t.includes('oracle')) return 'oracle';
  if (t.includes('sqlite')) return 'sqlite';
  return t;
}

/** Flatten an introspection result into one editable-object list. */
export function objectsFromSchema(schema) {
  const out = [];
  for (const t of schema?.tables || []) {
    if (/view/i.test(String(t.kind || t.type || ''))) {
      out.push({ type: 'view', name: t.name, schema: t.schema || null, definition: t.definition || '' });
    }
  }
  for (const r of schema?.routines || []) {
    const ty = /trig/i.test(r.type) ? 'trigger'
      : /func/i.test(r.type) ? 'function'
        : /view/i.test(r.type) ? 'view' : 'procedure';
    out.push({ type: ty, name: r.name, schema: r.schema || null, definition: r.definition || '', table: r.table || null });
  }
  for (const s of schema?.sequences || []) {
    out.push({ type: 'sequence', name: s.name, schema: s.schema || null, definition: '' });
  }
  // Stable order so the list does not reshuffle between reloads.
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type.localeCompare(b.type)));
}

/**
 * Pull the definition out of a source row.
 *
 * MySQL's `SHOW CREATE PROCEDURE` names the column after the object type
 * ("Create Procedure", "Create View", "SQL Original Statement"). The longest
 * string is only the fallback: beside a short body, sql_mode is longer.
 */
export function pickSource(row) {
  if (!row) return '';
  if (row.src !== undefined && row.src !== null) return row.src;
  let best = '';
  const named = Object.keys(row).find((k) => /^(create |sql original statement$)/i.test(k));
  if (named) return row[named] ?? '';
  for (const v of Object.values(row)) {
    if (typeof v === 'string' && v.length > best.length) best = v;
  }
  return best;
}

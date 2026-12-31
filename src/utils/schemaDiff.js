// ─────────────────────────────────────────────────────────────
//  Schema Diff + Migration Generator
//  Compares two schema snapshots ({ measurements, rows }) and
//  emits forward + rollback migration SQL per dialect.
// ─────────────────────────────────────────────────────────────

import { mysqlColumnDef } from './ddlGenerate.js';

const safe = (s) => String(s || '').replace(/[^a-zA-Z0-9_]/g, '_');

// Render a DEFAULT value as a SQL literal. Numeric literals (no leading zeros,
// so codes like '01234' stay quoted) and a small set of SQL keywords/functions
// are emitted bare; everything else is single-quoted with embedded quotes
// escaped. Using a strict regex avoids isNaN's pitfalls (isNaN(' ') === false).
const NUMERIC_LITERAL = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const BARE_KEYWORDS = /^(NULL|TRUE|FALSE|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NOW\(\))$/i;
export function sqlDefault(def) {
  const v = String(def).trim();
  if (NUMERIC_LITERAL.test(v) || BARE_KEYWORDS.test(v)) return v;
  return `'${v.replace(/'/g, "''")}'`;
}

// Definition objects carry a SQL definition body (in `viewSql`) instead of columns:
// views, materialized views, procedures, functions, triggers.
const DEFINITION_TYPES = ['view', 'matview', 'procedure', 'function', 'trigger'];
function isDefinitionObject(m) {
  return m && DEFINITION_TYPES.includes(m.objType);
}
function isView(m) {
  return m && (m.objType === 'view' || m.objType === 'matview');
}
// The DROP keyword for an object's type (also the human label).
function objKeyword(m, dialect) {
  switch (m.objType) {
    case 'matview': return (dialect === 'postgresql' || dialect === 'clickhouse') ? 'MATERIALIZED VIEW' : 'VIEW';
    case 'view': return 'VIEW';
    case 'procedure': return 'PROCEDURE';
    case 'function': return 'FUNCTION';
    case 'trigger': return 'TRIGGER';
    default: return 'TABLE';
  }
}
// Emit CREATE DDL. Views get `CREATE [OR REPLACE] [MAT] VIEW name AS <body>`;
// procedures/functions/triggers are emitted as the user-authored body verbatim
// (cross-dialect routine syntax is too varied to templatize), labeled with a comment.
function createObjectDDL(m, dialect, orReplace = false) {
  const body = String(m.viewSql || '').trim().replace(/;+\s*$/, '');
  if (isView(m)) {
    const kw = objKeyword(m, dialect);
    if (orReplace && kw === 'MATERIALIZED VIEW') {
      return `DROP MATERIALIZED VIEW IF EXISTS ${safe(m.id)};\nCREATE MATERIALIZED VIEW ${safe(m.id)} AS\n${body};`;
    }
    return `CREATE ${orReplace ? 'OR REPLACE ' : ''}${kw} ${safe(m.id)} AS\n${body};`;
  }
  // routine: body is the full CREATE statement authored by the user
  return `-- ${m.objType}: ${safe(m.id)}\n${body};`;
}
const dropObjectDDL = (m, dialect) => `DROP ${objKeyword(m, dialect)} IF EXISTS ${safe(m.id)};`;

// Attributes that, when changed on an existing field, count as a "modification".
// Note: `w` (PLC register width) is intentionally excluded — it has no SQL
// representation (sqlType() derives only from dtype/itype), so a width change must
// not generate a column ALTER.
const TRACKED_ATTRS = ['dtype', 'itype', 'pk', 'fk', 'nn', 'uq', 'def', 'tag', 'ai', 'chk'];

// Map a schema row to a dialect SQL column type (mirrors exportUtils dialect logic).
export function sqlType(row, dialect) {
  let t = 'INT';
  if (row.itype === 'float') t = dialect === 'clickhouse' ? 'Float64' : 'FLOAT';
  else if (String(row.dtype).toLowerCase().startsWith('bit'))
    t = dialect === 'postgresql' ? 'BOOLEAN' : (dialect === 'mssql' ? 'BIT' : 'TINYINT(1)');
  else if (row.dtype === 'i32' || row.dtype === 'u32')
    t = dialect === 'clickhouse' ? 'Int64' : 'BIGINT';
  return t;
}

// A column read from a server goes by the server's own type and default, whatever the dialect of
// the script: the model's few types would turn text into a number. The script says where they came
// from (see generateMigration). Only the same engine's collation, comment and auto-increment carry over.
const SEQUENCE_DEFAULT = /^nextval\(/i;
const SERIAL_TYPE = { integer: 'serial', bigint: 'bigserial', smallint: 'smallserial' };

function columnClause(row, dialect) {
  const live = row.live || null;
  const same = live && live.dialect === dialect ? live : {};
  let type = live?.type || sqlType(row, dialect);
  // A PostgreSQL serial names its sequence; a new table gets its own from a serial type.
  const serial = live && dialect === 'postgresql' && SEQUENCE_DEFAULT.test(row.def || '') && SERIAL_TYPE[type.toLowerCase()];
  if (serial) type = serial;
  // PostgreSQL: a generated column keeps its expression, an identity column its identity; neither takes a DEFAULT.
  const pgOwn = dialect === 'postgresql' && live && live.dialect === dialect ? live : {};
  const computed = pgOwn.generated ? ` ${pgOwn.generated}` : pgOwn.identity ? ' GENERATED ALWAYS AS IDENTITY' : '';
  const dflt = row.def && !serial && !computed ? (live ? row.def : sqlDefault(row.def)) : null;
  if (dialect === 'mysql' && live) {
    let s = `${safe(row.key)} ${mysqlColumnDef(type, same, row.nn && !row.pk, dflt)}`;
    if (row.pk) s += ' PRIMARY KEY';
    if (row.uq && !row.pk) s += ' UNIQUE';
    return s;
  }
  let s = `${safe(row.key)} ${type}`;
  if (row.pk) s += ' PRIMARY KEY';
  if (row.nn && !row.pk) s += ' NOT NULL';
  if (row.uq && !row.pk) s += ' UNIQUE';
  if (dflt) s += ` DEFAULT ${dflt}`;
  return s + computed;
}

/**
 * Diff two snapshots. Each snapshot = { measurements: [{id,label,...}], rows: [{sub,key,...}] }.
 * Returns a structured diff describing table and field-level changes.
 */
export function diffSchemas(base, target) {
  const baseTables = new Map((base.measurements || []).map(m => [m.id, m]));
  const targetTables = new Map((target.measurements || []).map(m => [m.id, m]));

  const warnings = [];
  const rowsByTable = (rows, label) => {
    const map = new Map();
    (rows || []).forEach(r => {
      if (!r.key) return;
      if (!map.has(r.sub)) map.set(r.sub, new Map());
      const tbl = map.get(r.sub);
      // Keying by name silently collapses duplicates; flag them instead of
      // letting a field vanish from the diff/migration without notice.
      if (tbl.has(r.key)) warnings.push(`Duplicate field "${r.key}" in table "${r.sub}" (${label}); only the last definition is used.`);
      tbl.set(r.key, r);
    });
    return map;
  };
  const baseRows = rowsByTable(base.rows, 'base');
  const targetRows = rowsByTable(target.rows, 'target');

  const addedTables = [];
  const removedTables = [];
  const changedTables = [];

  // Tables present in target but not base => added; vice versa => removed.
  for (const [id, m] of targetTables) {
    if (!baseTables.has(id)) {
      addedTables.push({ table: m, fields: [...(targetRows.get(id)?.values() || [])] });
    }
  }
  for (const [id, m] of baseTables) {
    if (!targetTables.has(id)) {
      removedTables.push({ table: m, fields: [...(baseRows.get(id)?.values() || [])] });
    }
  }

  // Tables in both => field-level diff.
  for (const [id, m] of targetTables) {
    if (!baseTables.has(id)) continue;
    const baseM = baseTables.get(id);
    const bFields = baseRows.get(id) || new Map();
    const tFields = targetRows.get(id) || new Map();
    const addedFields = [];
    const removedFields = [];
    const modifiedFields = [];

    // Definition-object change (view/matview/procedure/function/trigger): when objType
    // or the SQL definition differs, the object is recreated rather than altered
    // column-by-column.
    const baseIsDef = isDefinitionObject(baseM);
    const targetIsDef = isDefinitionObject(m);
    const viewChanged =
      (baseIsDef || targetIsDef) &&
      ((baseM.objType || 'table') !== (m.objType || 'table') ||
       (baseM.viewSql || '') !== (m.viewSql || ''));

    for (const [key, row] of tFields) {
      if (!bFields.has(key)) addedFields.push(row);
      else {
        const before = bFields.get(key);
        // Treat "off"/absent equivalently: a flag set to false, undefined, null, or ''
        // must not register as a change versus the same flag omitted. Without this,
        // an explicitly-false attr (e.g. from live-DB normalization) spuriously diffs
        // against a model row that simply omits it.
        const norm = (v) => (v === undefined || v === null || v === false || v === '') ? '' : String(v);
        const changed = TRACKED_ATTRS.filter(a => norm(before[a]) !== norm(row[a]));
        if (changed.length) modifiedFields.push({ before, after: row, changed });
      }
    }
    for (const [key, row] of bFields) {
      if (!tFields.has(key)) removedFields.push(row);
    }

    // For definition objects, field-level changes are subsumed by recreating the object.
    if (viewChanged) {
      changedTables.push({ table: m, beforeTable: baseM, addedFields: [], removedFields: [], modifiedFields: [], viewChanged: true });
    } else if (!targetIsDef && (addedFields.length || removedFields.length || modifiedFields.length)) {
      changedTables.push({ table: m, addedFields, removedFields, modifiedFields });
    }
  }

  const totalChanges =
    addedTables.length + removedTables.length +
    changedTables.reduce((n, t) => n + (t.viewChanged ? 1 : t.addedFields.length + t.removedFields.length + t.modifiedFields.length), 0);

  return { addedTables, removedTables, changedTables, totalChanges, warnings, identical: totalChanges === 0 };
}

// Emit the statement(s) needed to modify a column. The TYPE-only ALTER misses
// constraint changes (NN/UQ/DEFAULT), so when those attributes change we emit
// the matching constraint statements too. `changed` is the list of attrs that
// actually differ (from diffSchemas); when omitted we emit everything for `row`.
function alterModify(table, row, dialect, changed = null, other = null) {
  const col = safe(row.key);
  const touches = (a) => !changed || changed.includes(a);
  // A column read from a server goes by its real type: the model's few would turn text into a
  // number. A model row whose type did not change keeps the server's.
  const type = row.live?.type || (!touches('dtype') && !touches('itype') && other?.live?.type) || sqlType(row, dialect);
  // A default read from a server is already SQL.
  const dflt = row.def ? (row.live ? row.def : sqlDefault(row.def)) : null;
  const out = [];

  if (dialect === 'sqlite') {
    return [`-- SQLite cannot ALTER COLUMN directly; recreate ${table} to modify ${col} -> ${type}`];
  }

  if (dialect === 'mysql') {
    // MySQL MODIFY rewrites the whole column definition. What the model has no field for comes
    // from whichever of the two was read from a server.
    out.push(`ALTER TABLE ${table} MODIFY COLUMN ${col} ${mysqlColumnDef(type, row.live || other?.live || {}, row.nn && !row.pk, dflt)};`);
  } else {
    // postgresql / mssql: separate statements per concern.
    if (touches('dtype') || touches('itype') || touches('w')) {
      out.push(dialect === 'postgresql'
        ? `ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${type};`
        : `ALTER TABLE ${table} ALTER COLUMN ${col} ${type};`);
    }
    if (touches('nn')) {
      if (dialect === 'postgresql') {
        out.push(`ALTER TABLE ${table} ALTER COLUMN ${col} ${row.nn ? 'SET' : 'DROP'} NOT NULL;`);
      } else {
        // MSSQL encodes nullability in the column-type ALTER.
        out.push(`ALTER TABLE ${table} ALTER COLUMN ${col} ${type} ${row.nn ? 'NOT NULL' : 'NULL'};`);
      }
    }
    if (touches('def')) {
      if (dialect === 'postgresql') {
        out.push(row.def
          ? `ALTER TABLE ${table} ALTER COLUMN ${col} SET DEFAULT ${dflt};`
          : `ALTER TABLE ${table} ALTER COLUMN ${col} DROP DEFAULT;`);
      } else if (row.def) {
        out.push(`ALTER TABLE ${table} ADD DEFAULT ${dflt} FOR ${col};`);
      }
    }
  }

  if (touches('uq')) {
    out.push(row.uq
      ? `ALTER TABLE ${table} ADD CONSTRAINT uq_${table}_${col} UNIQUE (${col});`
      : `ALTER TABLE ${table} DROP CONSTRAINT uq_${table}_${col};`);
  }

  return out.length ? out : [`-- No emittable change for ${table}.${col}`];
}

/**
 * Generate forward migration SQL from a diff.
 */
export function generateMigration(diff, dialect = 'postgresql', { rollback = false } = {}) {
  const lines = [`-- ${rollback ? 'ROLLBACK' : 'FORWARD'} migration (${dialect}) — generated by BBF Database Workbench`];

  (diff.warnings || []).forEach(w => lines.push(`-- WARNING: ${w}`));

  if (diff.identical) {
    lines.push('-- No changes.');
    return lines.join('\n');
  }

  // Types and defaults read from another engine go in as they are: a type that does not fit the
  // server fails the script loudly. The header says which engine they came from.
  const readFrom = new Set();
  const note = (r) => { const d = r?.live?.dialect; if (d && d !== dialect) readFrom.add(d); };
  diff.addedTables.concat(diff.removedTables).forEach((e) => e.fields.forEach(note));
  diff.changedTables.forEach((t) => {
    t.addedFields.forEach(note);
    t.removedFields.forEach(note);
    t.modifiedFields.forEach((m) => { note(m.before); note(m.after); });
  });
  if (readFrom.size) lines.push(`-- WARNING: column types and defaults were read from ${[...readFrom].join(', ')}; check them for ${dialect} before running`);

  const createTable = (entry) => {
    // Definition objects (views/routines) are created from their SQL body, not columns.
    if (isDefinitionObject(entry.table)) return createObjectDDL(entry.table, dialect);
    const t = safe(entry.table.id);
    const fields = entry.fields.filter(f => f.key);
    const cols = fields.map(f => '    ' + columnClause(f, dialect));
    if (!cols.length) cols.push('    id INT PRIMARY KEY');
    let stmt = `CREATE TABLE ${t} (\n${cols.join(',\n')}\n)`;
    if (dialect === 'clickhouse') {
      // ClickHouse requires an engine; mirror exportUtils (MergeTree ordered by PK or first col).
      const orderCols = fields.filter(f => f.pk).map(f => safe(f.key));
      const order = orderCols.length ? orderCols.join(', ') : (fields[0] ? safe(fields[0].key) : 'tuple()');
      stmt += `\nENGINE = MergeTree()\nORDER BY (${order})`;
    }
    return stmt + ';';
  };
  const dropTable = (entry) =>
    isDefinitionObject(entry.table) ? dropObjectDDL(entry.table, dialect) : `DROP TABLE ${safe(entry.table.id)};`;

  if (!rollback) {
    diff.removedTables.forEach(e => lines.push(dropTable(e)));
    diff.addedTables.forEach(e => lines.push(createTable(e)));
    diff.changedTables.forEach(({ table, addedFields, removedFields, modifiedFields, viewChanged }) => {
      if (viewChanged) { lines.push(createObjectDDL(table, dialect, true)); return; }
      const t = safe(table.id);
      removedFields.forEach(f => lines.push(`ALTER TABLE ${t} DROP COLUMN ${safe(f.key)};`));
      addedFields.forEach(f => lines.push(`ALTER TABLE ${t} ADD COLUMN ${columnClause(f, dialect)};`));
      modifiedFields.forEach(({ before, after, changed }) => lines.push(...alterModify(t, after, dialect, changed, before)));
    });
  } else {
    // Rollback = inverse operations.
    diff.addedTables.forEach(e => lines.push(dropTable(e)));
    diff.removedTables.forEach(e => lines.push(createTable(e)));
    diff.changedTables.forEach(({ table, beforeTable, addedFields, removedFields, modifiedFields, viewChanged }) => {
      if (viewChanged) {
        // Restore the prior definition; if it wasn't a definition object before, drop it.
        lines.push(isDefinitionObject(beforeTable) ? createObjectDDL(beforeTable, dialect, true) : dropObjectDDL(table, dialect));
        return;
      }
      const t = safe(table.id);
      addedFields.forEach(f => lines.push(`ALTER TABLE ${t} DROP COLUMN ${safe(f.key)};`));
      removedFields.forEach(f => lines.push(`ALTER TABLE ${t} ADD COLUMN ${columnClause(f, dialect)};`));
      modifiedFields.forEach(({ before, after, changed }) => lines.push(...alterModify(t, before, dialect, changed, after)));
    });
  }

  return lines.join('\n');
}

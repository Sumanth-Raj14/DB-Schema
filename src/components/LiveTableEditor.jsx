import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Database, Table2, Eye, Plus, X, Search, RefreshCw, Copy, Play,
  Loader2, Undo2, KeyRound, CircleCheck, TriangleAlert, Ban, TableProperties,
} from 'lucide-react';
import { api } from '../utils/api';
import { confirmProduction } from '../utils/environment';
import { useSchema } from '../contexts/SchemaContext';
import { buildRelationalSchema, isSystemDatabase, isSystemSchema, allTables } from '../utils/relationalModel';
import { diffTableToDDL, createTableDDL, splitStatements, canAlter, keyDefaultChanges } from '../utils/ddlGenerate';
import { ENGINE_BY_TYPE, ENGINE_LABELS, CATALOG_BY_TYPE, NOT_SQL } from '../utils/engines';
import { isUpdatable } from '../utils/updatableView.js';
import Diagnostics from './Diagnostics';
import { LiveInfoView, LiveCommandsView } from './LiveDbTabs';
import UserGuide from './UserGuide';
import LiveColumnGrid from './LiveColumnGrid';
import DataModal from './DataModal';
import LiveProperties from './LiveProperties';
import { incomingReferences } from '../utils/references';
import tabStyles from './TableEditorTabs.module.css';
import styles from './LiveTableEditor.module.css';

/**
 * LiveTableEditor — edit the REAL tables of a live database.
 *
 * The PLC "Table Editor" squashes SQL types into register dtypes; this is the
 * other half of that tab: pick any saved connection + database, see the real
 * columns and types, edit them, review the generated DDL, apply it.
 *
 * Reuses the shared pieces rather than re-deriving them:
 *   buildRelationalSchema/isSystemSchema (model), diffTableToDDL/createTableDDL/
 *   splitStatements (DDL), Diagnostics (classified errors).
 *
 * All async results are guarded by a seq ref; all view state is key-tagged by
 * derivation (the eslint config forbids synchronous setState in an effect body).
 * Async loads are tagged with `loadKey` (which embeds the refresh nonce) so a
 * stale introspection can never paint; the user's own drafts are tagged with
 * `connKey` instead, so re-introspecting keeps them — only actually switching
 * connection/database discards, and that asks first.
 */

const EMPTY = {};

// Common types offered in the per-engine <datalist>. Free text either way — the
// datalist is a shortcut, never a whitelist.
const TYPES_BY_WIRE = {
  postgres: ['text', 'varchar(255)', 'integer', 'bigint', 'smallint', 'numeric(12,2)', 'boolean',
    'date', 'timestamp', 'timestamptz', 'uuid', 'jsonb', 'real', 'double precision', 'bytea'],
  mysql: ['varchar(255)', 'text', 'int', 'bigint', 'smallint', 'tinyint(1)', 'decimal(12,2)',
    'date', 'datetime', 'timestamp', 'json', 'float', 'double', 'blob', 'char(36)'],
  tds: ['nvarchar(255)', 'nvarchar(max)', 'int', 'bigint', 'smallint', 'bit', 'decimal(12,2)',
    'date', 'datetime2', 'uniqueidentifier', 'float', 'varbinary(max)'],
  file: ['TEXT', 'INTEGER', 'REAL', 'BLOB', 'NUMERIC'],
  questdb: ['TIMESTAMP', 'TIMESTAMP_NS', 'SYMBOL', 'VARCHAR', 'DOUBLE', 'FLOAT', 'LONG', 'INT', 'SHORT', 'BYTE',
    'BOOLEAN', 'DATE', 'CHAR', 'UUID', 'IPv4', 'LONG256', 'DECIMAL(18,3)', 'BINARY', 'DOUBLE[]'],
  oracle: ['VARCHAR2(255)', 'NUMBER', 'NUMBER(12,2)', 'DATE', 'TIMESTAMP', 'CLOB', 'BLOB', 'CHAR(1)'],
};

/** What a time-series table says about itself, in the order it is read. */
const TIME_LABELS = {
  kind: 'Kind', timeColumn: 'Time column', tags: 'Tags', partition: 'One partition per', chunks: 'Chunks',
  dedupKeys: 'Duplicates replaced by', compression: 'Compressed', retention: 'Kept for', refresh: 'Refreshed', source: 'Computed from',
};

/** DROP COLUMN / DROP TABLE / DROP CONSTRAINT — flagged red and named in the confirm. */
const isDestructive = (sql) => /\bDROP\s+(COLUMN|TABLE|CONSTRAINT|FOREIGN\s+KEY)\b/i.test(sql);

/** The type string shown in the grid; must match what we feed diffTableToDDL as
 *  `before`, otherwise every column would read as retyped on load. */
const colType = (c) => c.type || c.rawType || 'text';

/** Introspected table → editable draft (mirrors EditTableModal's column shape). */
function toDraft(t) {
  return {
    name: t.name,
    columns: t.columns.map((c) => ({
      name: c.name,
      type: colType(c),
      nullable: c.nullable !== false,
      default: c.default == null ? '' : String(c.default),
      isPk: !!c.isPk,
      originalName: c.name,
      dropped: false,
    })),
  };
}

/** The table as it is now, in the shape the DDL generator compares against. */
const asBefore = (t) => ({
  schema: t.schema,
  name: t.name,
  primaryKey: t.primaryKey || [],
  indexes: t.indexes,
  columns: t.columns.map((c) => ({ ...c, type: colType(c), nullable: c.nullable !== false })),
});

/** Pending-change count for the badge. Deliberately mirrors what
 *  diffTableToDDL actually emits, so the badge never promises DDL we don't
 *  generate. */
function countChanges(orig, draft) {
  if (!orig) return 1; // whole new table
  let n = draft.name !== orig.name ? 1 : 0;
  const byName = new Map(orig.columns.map((c) => [c.name, c]));
  const kept = new Set();
  for (const c of draft.columns) {
    if (c.dropped) continue;
    if (!c.originalName) { n += 1; continue; }
    kept.add(c.originalName);
    const o = byName.get(c.originalName);
    if (!o) { n += 1; continue; }
    if (c.name !== o.name || c.type !== colType(o) || (c.nullable === false) !== (o.nullable === false)
      || String(c.default ?? '') !== String(o.default ?? '') || !!c.isPk !== !!o.isPk) n += 1;
  }
  orig.columns.forEach((c) => { if (!kept.has(c.name)) n += 1; });
  return n;
}

export default function LiveTableEditor() {
  const { activeConnection, toast, setActiveTab } = useSchema();

  const [connections, setConnections] = useState(null); // null = still loading
  const [pickedConn, setPickedConn] = useState(null);   // explicit user choice
  const [pickedDb, setPickedDb] = useState(null);       // { key: connId, db }
  const [dbList, setDbList] = useState(null);           // { key: connId, list }
  const [nonce, setNonce] = useState(0);                // bump → re-introspect
  const [load, setLoad] = useState(null);               // { key, model | error, diagnostics }
  const [editState, setEditState] = useState(null);     // { key, map: id → draft }
  const [selState, setSelState] = useState(null);       // { key, id }
  const [applyState, setApplyState] = useState(null);   // { key, busy, results }
  const [query, setQuery] = useState('');
  const [subTab, setSubTab] = useState('schema'); // schema | info | commands | guide
  const [schemaView, setSchemaView] = useState('table'); // table | columns
  const [dataTable, setDataTable] = useState(null); // rows of this table are open
  const [dataFilter, setDataFilter] = useState(null); // the row a followed key points at
  const [selCol, setSelCol] = useState(null); // { tableId, index } — properties rail

  const loadSeq = useRef(0);
  const applySeq = useRef(0);

  // ── source picker ─────────────────────────────────────────────────────────
  // The user's own pick wins, then the app-wide active connection, then the first
  // saved one — but only if it still exists, so a stale id never blanks the panel.
  // The Databases tab is never a prerequisite: any saved connection is pickable here.
  const known = (id) => (id != null && connections?.some((c) => c.id === id) ? id : null);
  const connId = known(pickedConn) ?? known(activeConnection?.id) ?? connections?.[0]?.id ?? null;
  const conn = connections?.find((c) => c.id === connId) || null;
  const connType = conn?.type || '';
  const fileBased = ENGINE_BY_TYPE[connType]?.fileBased || connType === 'sqlite';

  const dbs = dbList?.key === connId ? dbList.list : null;
  const db = pickedDb?.key === connId
    ? pickedDb.db
    : (conn?.database || dbs?.find((d) => !isSystemDatabase(d)) || dbs?.[0] || '');

  // Multi-database engines must know which database to open first; we only wait
  // while the list is still in flight, so a failed enumeration is never a dead end.
  const awaitingDb = !!conn && !fileBased && !db && dbs === null;
  const loadKey = conn && !awaitingDb ? `${connId}|${db}|${nonce}` : null;
  const connKey = `${connId}|${db}`;

  useEffect(() => {
    let off = false;
    api.getConnections()
      .then((r) => { if (!off) setConnections(r.connections || []); })
      .catch(() => { if (!off) setConnections([]); });
    return () => { off = true; };
  }, []);

  useEffect(() => {
    if (!connId || fileBased) return undefined;
    let off = false;
    api.listDatabases(connId)
      .then((r) => { if (!off) setDbList({ key: connId, list: (r.success && r.databases) || [] }); })
      .catch(() => { if (!off) setDbList({ key: connId, list: [] }); });
    return () => { off = true; };
  }, [connId, fileBased]);

  useEffect(() => {
    if (!loadKey) return undefined;
    const seq = ++loadSeq.current;
    let off = false;
    (async () => {
      let r;
      try {
        r = await api.introspectSchema(connId, db || undefined);
      } catch (err) {
        r = { success: false, error: err.message };
      }
      if (off || seq !== loadSeq.current) return; // a newer switch superseded us
      if (r.success) setLoad({ key: loadKey, model: buildRelationalSchema(r, { engine: connType }) });
      else setLoad({ key: loadKey, error: r.error || 'Introspection failed', diagnostics: r.diagnostics || null });
    })();
    return () => { off = true; };
  }, [loadKey, connId, db, connType]);

  // ── derived, key-tagged view state ────────────────────────────────────────
  const live = load?.key === loadKey ? load : null;
  const loading = !!conn && !live; // covers awaitingDb (loadKey still null) too
  // Drafts are tagged with connKey, NOT loadKey: a Refresh / post-apply nonce bump
  // re-introspects without throwing away unsaved work (surviving drafts simply
  // rebase against the fresh originals).
  const edits = editState?.key === connKey ? editState.map : EMPTY;

  const originals = useMemo(() => {
    const m = live?.model;
    if (!m) return [];
    const visible = m.schemas.filter((s) => !isSystemSchema(s.name));
    const use = visible.length ? visible : m.schemas;
    const multi = use.length > 1;
    return use
      .flatMap((s) => [...s.tables, ...s.views])
      .map((t) => ({ id: `${t.schema}.${t.name}`, label: multi ? `${t.schema}.${t.name}` : t.name, table: t }));
  }, [live]);

  const origById = useMemo(() => new Map(originals.map((e) => [e.id, e.table])), [originals]);

  /** Schema a brand-new table is created in (first non-system one). */
  const defaultSchema = useMemo(() => {
    const m = live?.model;
    if (!m) return null;
    const visible = m.schemas.filter((s) => !isSystemSchema(s.name));
    return (visible[0] || m.schemas[0])?.name || null;
  }, [live]);

  const entries = useMemo(() => {
    const drafts = Object.entries(edits)
      .filter(([, d]) => d.isNew)
      .map(([id, d]) => ({ id, label: d.name || '(unnamed)', table: null, isNew: true }));
    return [...drafts, ...originals];
  }, [edits, originals]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? entries.filter((e) => e.label.toLowerCase().includes(q)) : entries;
  }, [entries, query]);

  const pending = useMemo(() => {
    const out = {};
    Object.entries(edits).forEach(([id, d]) => {
      const n = countChanges(origById.get(id) || null, d);
      if (n > 0) out[id] = n;
    });
    return out;
  }, [edits, origById]);
  const totalPending = Object.values(pending).reduce((a, b) => a + b, 0);

  const selectedId = (selState?.key === connKey && entries.some((e) => e.id === selState.id))
    ? selState.id
    : (entries[0]?.id ?? null);
  const entry = entries.find((e) => e.id === selectedId) || null;
  const originalTable = entry?.table || null;
  const isNewDraft = !!entry?.isNew;
  const isView = !!originalTable && originalTable.kind !== 'table';

  // `kind` is the wire protocol, never the engine's name: every Postgres fork
  // in the catalogue has its own name and the same kind, and matching names
  // here has already caused a real bug.
  const engineKind = CATALOG_BY_TYPE[connType]?.kind || '';
  // Its columns come from the data, or change in a language this tab does not write.
  const noDdl = NOT_SQL.has(engineKind);
  const locked = isView || noDdl;

  // Every table in the model, system schemas included: a view's base table can
  // sit outside the schemas the picker shows, and failing to find it would read
  // to the user as "no primary key" rather than as the truth.
  const modelTables = useMemo(() => (live?.model ? allTables(live.model) : []), [live]);

  // A view carries no primary key of its own, so the data grid has always been
  // silently read-only over one — which reads as a bug when the engine would
  // happily write through it. Decide from the model, and say why when it won't.
  const viewEdit = useMemo(
    () => (isView ? isUpdatable(originalTable, engineKind, modelTables) : null),
    [isView, originalTable, engineKind, modelTables]
  );

  // DataModal keys its UPDATE/DELETE on `table.primaryKey`. Handing it the base
  // table's key columns is what makes the view's rows editable: the WHERE then
  // pins exactly one base row and the engine resolves it through the view.
  // Decided here, at the one place that opens the grid, so every entry point
  // (sidebar icon, Browse data, following a foreign key) gets the same answer.
  const dataGridTable = useMemo(() => {
    if (!dataTable || dataTable.kind === 'table' || dataTable.primaryKey?.length) return dataTable;
    const v = isUpdatable(dataTable, engineKind, modelTables);
    return v.updatable ? { ...dataTable, primaryKey: v.keyColumns } : dataTable;
  }, [dataTable, engineKind, modelTables]);

  // Results belong to the table they ran against, so they can never appear under
  // a different table's DDL preview (selection or re-introspection notwithstanding).
  const applied = applyState?.key === `${connKey}|${selectedId}` ? applyState : null;

  const draft = useMemo(
    () => edits[selectedId] || (originalTable ? toDraft(originalTable) : null),
    [edits, selectedId, originalTable]
  );

  const select = useCallback((id) => setSelState({ key: connKey, id }), [connKey]);

  // What the properties rail shows: the selected column if one is still valid,
  // otherwise the selected table. Resolved during render so a re-introspection
  // can never leave the rail describing a column that has gone.
  const propsFor = useMemo(() => {
    if (selCol) {
      const d = edits[selCol.tableId] || (origById.get(selCol.tableId) ? toDraft(origById.get(selCol.tableId)) : null);
      const c = d?.columns?.[selCol.index];
      if (c) return { table: origById.get(selCol.tableId) || null, column: c };
    }
    return { table: originalTable, column: null };
  }, [selCol, edits, origById, originalTable]);

  /** What the sidebar footer reports: the same shape as the PLC lane's totals. */
  const totals = useMemo(() => {
    const tables = originals.map((e) => e.table).filter(Boolean);
    const known = tables.filter((t) => typeof t.rowCount === 'number');
    return {
      columns: tables.reduce((n, t) => n + (t.columns || []).length, 0),
      tables: tables.filter((t) => t.kind === 'table').length,
      views: tables.filter((t) => t.kind && t.kind !== 'table').length,
      rows: known.reduce((n, t) => n + t.rowCount, 0),
      rowsKnown: known.length,
      schemas: [...new Set(tables.map((t) => t.schema).filter(Boolean))],
    };
  }, [originals]);

  // Every table as an editable draft — what the all-columns grid flattens. A
  // table with no draft yet is materialised from the introspected original, so
  // editing there behaves exactly like opening the table first.
  const allDrafts = useMemo(() => entries.map((e) => ({
    id: e.id,
    label: e.label,
    schema: e.table?.schema || defaultSchema,
    isNew: !!e.isNew,
    isView: noDdl || (!!e.table && e.table.kind !== 'table'),
    draft: edits[e.id] || (e.table ? toDraft(e.table) : null),
    original: e.table || null,
  })).filter((t) => t.draft), [entries, edits, defaultSchema, noDdl]);

  const patchEdits = useCallback((fn) => setEditState((prev) => {
    const base = prev?.key === connKey ? prev.map : {};
    return { key: connKey, map: fn(base) };
  }), [connKey]);

  // Patch one column of ANY table (the all-columns grid edits across tables).
  const setColIn = useCallback((tableId, index, key, value) => {
    patchEdits((m) => {
      const base = m[tableId] || (origById.get(tableId) ? toDraft(origById.get(tableId)) : null);
      if (!base) return m;
      return {
        ...m,
        [tableId]: { ...base, columns: base.columns.map((c, i) => (i === index ? { ...c, [key]: value } : c)) },
      };
    });
  }, [patchEdits, origById]);

  const setDraft = useCallback((fn) => {
    if (!selectedId || !draft) return;
    patchEdits((m) => ({ ...m, [selectedId]: fn(m[selectedId] || draft) }));
  }, [patchEdits, selectedId, draft]);

  // Dialect + type suggestions are needed by the row handlers below, so they are
  // declared before them (a `const` referenced earlier would sit in the TDZ).
  const dialect = connType || 'postgresql';

  const typeOptions = useMemo(() => {
    const wire = ENGINE_BY_TYPE[connType]?.wire || 'postgres';
    const base = TYPES_BY_WIRE[wire] || TYPES_BY_WIRE.postgres;
    // Fold in the types this table already uses, so a domain/enum type is one click away.
    const seen = (originalTable?.columns || []).map(colType);
    return [...new Set([...base, ...seen])];
  }, [connType, originalTable]);

  const setCol = (i, field, value) => setDraft((d) => ({
    ...d, columns: d.columns.map((c, j) => (j === i ? { ...c, [field]: value } : c)),
  }));

  // A key column cannot be empty, so ticking it also clears Nullable, where it can be seen.
  const tickKey = (i, on) => setDraft((d) => ({
    ...d, columns: d.columns.map((c, j) => (j === i ? { ...c, isPk: on, ...(on ? { nullable: false } : {}) } : c)),
  }));

  const toggleDrop = (i) => setDraft((d) => {
    const c = d.columns[i];
    // A column the user just added has nothing to drop — remove it outright.
    if (!c.originalName) return { ...d, columns: d.columns.filter((_, j) => j !== i) };
    return { ...d, columns: d.columns.map((x, j) => (j === i ? { ...x, dropped: !x.dropped } : x)) };
  });

  const addColumn = () => setDraft((d) => ({
    ...d,
    columns: [...d.columns, { name: `column_${d.columns.length + 1}`, type: typeOptions[0] || 'text', nullable: true, default: '', isPk: false, dropped: false }],
  }));

  const newTable = () => {
    const id = `new:${Date.now()}`;
    patchEdits((m) => ({
      ...m,
      [id]: {
        isNew: true,
        name: 'new_table',
        schema: defaultSchema,
        // A QuestDB table starts with its time; a key of the time alone would let one row replace another.
        columns: [{ name: engineKind === 'questdb' ? 'timestamp' : 'id', type: typeOptions[0] || 'integer', nullable: false, default: '', isPk: engineKind !== 'questdb', dropped: false }],
      },
    }));
    setSelState({ key: connKey, id });
  };

  const discardTable = () => {
    if (!selectedId) return;
    patchEdits((m) => { const next = { ...m }; delete next[selectedId]; return next; });
  };
  const discardAll = () => setEditState(null);

  // ── DDL ───────────────────────────────────────────────────────────────────
  const can = canAlter(dialect);

  // SQLite can ALTER neither a default nor a key: the server writes the table
  // rebuild from the file as it is, and it is shown here before it runs.
  const rebuild = useMemo(() => {
    if (dialect !== 'sqlite' || isNewDraft || locked || !draft || !originalTable) return null;
    const before = asBefore(originalTable);
    const cols = draft.columns.filter((c) => !c.dropped);
    const { defaults, primaryKey } = keyDefaultChanges(before, { columns: cols });
    if (!defaults.length && !primaryKey) return null;
    const was = new Map(before.columns.map((c) => [c.name, c]));
    const nulls = cols.filter((c) => was.has(c.originalName) && (c.nullable !== false) !== was.get(c.originalName).nullable);
    // Anything else goes through ALTER first: the rebuild does this change alone.
    const others = diffTableToDDL(before, { name: draft.name, columns: cols.map((c) => ({ ...c, nullable: was.get(c.originalName)?.nullable ?? c.nullable })) }, dialect);
    return {
      mixed: others.length > 0,
      change: {
        table: originalTable.name,
        defaults: Object.fromEntries(defaults.map((c) => [c.originalName, String(c.default ?? '').trim()])),
        primaryKey,
        notNull: Object.fromEntries(nulls.map((c) => [c.originalName, c.nullable === false])),
      },
    };
  }, [dialect, isNewDraft, locked, draft, originalTable]);

  const rebuildKey = rebuild && !rebuild.mixed ? JSON.stringify([connKey, nonce, rebuild.change]) : null;
  const [plan, setPlan] = useState(null); // { key, statements | error }
  useEffect(() => {
    if (!rebuildKey) return undefined;
    let off = false;
    const change = JSON.parse(rebuildKey)[2];
    api.sqliteRebuild({ connectionId: connId, ...change })
      .then((r) => { if (!off) setPlan({ key: rebuildKey, statements: r.success ? r.statements : null, error: r.error }); })
      .catch((err) => { if (!off) setPlan({ key: rebuildKey, error: err.message }); });
    return () => { off = true; };
  }, [rebuildKey, connId]);
  const planned = plan?.key === rebuildKey ? plan : null;

  const altered = useMemo(() => {
    if (!draft || locked) return [];
    const cols = draft.columns.filter((c) => !c.dropped);
    // Every statement is schema-qualified when we know the schema: the picker
    // lists tables from every schema, and an unqualified ALTER/DROP would be
    // resolved through search_path onto a same-named table somewhere else.
    if (isNewDraft) {
      if (!draft.name.trim() || !cols.length) return [];
      const schema = draft.schema || defaultSchema;
      return [createTableDDL({
        schema,
        name: draft.name,
        columns: cols.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, default: c.default })),
        primaryKey: cols.filter((c) => c.isPk && c.name.trim()).map((c) => c.name),
      }, dialect, { multi: !!schema })];
    }
    if (!originalTable) return [];
    return diffTableToDDL(asBefore(originalTable), { name: draft.name, columns: cols }, dialect);
  }, [draft, originalTable, dialect, isNewDraft, locked, defaultSchema]);

  const ddl = useMemo(() => {
    if (!rebuild) return altered;
    if (rebuild.mixed) return ['-- On SQLite a default or primary key change rebuilds the table by itself. Apply the other changes first, or undo them.'];
    if (planned?.statements) return planned.statements.map((s) => `${s};`);
    return [planned?.error ? `-- ${planned.error}` : '-- Reading the table…'];
  }, [rebuild, altered, planned]);
  // The rebuild runs as one request, never split: a trigger holds semicolons of its own.
  const statements = useMemo(() => (rebuild ? planned?.statements || [] : splitStatements(ddl.join('\n'))), [rebuild, planned, ddl]);
  // Its DROP TABLE comes after every row is copied, so it is not listed as destructive.
  const destructive = useMemo(() => (rebuild ? [] : statements.filter(isDestructive)), [rebuild, statements]);

  const copyDdl = () => {
    navigator.clipboard?.writeText(ddl.join('\n')).then(
      () => toast?.('DDL copied', 'success'),
      () => toast?.('Clipboard unavailable', 'error')
    );
  };

  const doApply = async () => {
    if (!statements.length || !conn) return;
    const target = entry?.label || draft?.name || '';
    const where = `"${conn.name || connType}"${db ? ` / ${db}` : ''}`;
    const warn = destructive.length
      ? `\n\nDESTRUCTIVE — this permanently removes data:\n${destructive.join('\n')}`
      : '';
    // Which other tables' foreign keys point at a column that goes, or at a key that moves.
    const warnings = [];
    const before = isNewDraft ? null : asBefore(originalTable);
    const gone = before ? draft.columns.filter((c) => c.dropped).map((c) => c.originalName) : [];
    const keyMoves = !!before && can.key && !!keyDefaultChanges(before, { columns: draft.columns.filter((c) => !c.dropped) }).primaryKey;
    if (gone.length || keyMoves) {
      let r = null;
      try {
        r = await api.objectDependencies(connId, { database: db || undefined, schema: originalTable.schema, name: originalTable.name });
      } catch { /* said below as not checked */ }
      // A key that names no column points at the primary key (SQLite allows that).
      const pk = originalTable.columns.find((c) => c.isPk)?.name;
      const found = (list) => list.map((k) => `${k.table} (${k.columns.join(', ')})`).join(', ');
      const dropped = found((r?.referencedBy || []).filter((k) => k.refColumns.some((c) => gone.includes(c ?? pk))));
      const moved = keyMoves ? found(r?.referencedBy || []) : '';
      if (!r?.success || r.unchecked) warnings.push('What depends on this could not be checked.');
      if (dropped) warnings.push(`Foreign keys point at a column being dropped: ${dropped}`);
      if (moved) warnings.push(`Foreign keys point at this table: ${moved}`);
    }
    const pointing = warnings.map((w) => `\n\n${w}`).join('');
    if (rebuild) {
      if (!window.confirm(`Rebuild ${target} in ${where}? Every row is copied into a new table, which takes the old one's place. It happens all at once: if anything fails, nothing changes.${pointing}`)) return;
    } else if (!window.confirm(`Apply ${statements.length} statement${statements.length !== 1 ? 's' : ''} to ${target} in ${where}?${warn + pointing}`)) return;
    // Second, deliberate gate when the target is marked production.
    if (!await confirmProduction(conn, `apply ${statements.length} DDL statement${statements.length !== 1 ? 's' : ''} to ${target}`)) return;

    const epoch = ++applySeq.current;
    const key = `${connKey}|${selectedId}`;
    const tableId = selectedId;
    setApplyState({ key, busy: true, results: [], notRun: 0 });
    const results = [];
    const send = async (sql, request) => {
      let r;
      try {
        r = await request();
      } catch (err) {
        r = { success: false, error: err.message };
      }
      results.push({ sql, ok: !!r.success, error: r.error || null, code: r.code || r.diagnostics?.code || null });
      return r.success;
    };
    if (rebuild) {
      await send(statements.find((s) => s.startsWith('CREATE')), () => api.sqliteRebuild({ connectionId: connId, ...rebuild.change, apply: true, expected: statements }));
    } else {
      for (const sql of statements) {
        const ok = await send(sql, () => api.executeQuery(connId, sql, { allowWrite: true, ...(db ? { database: db } : {}) }));
        if (!ok) break; // stop on the first failure
      }
    }
    if (applySeq.current !== epoch) return;
    setApplyState({ key, busy: false, results, notRun: rebuild ? 0 : statements.length - results.length });

    // Anything that landed is already the truth on disk — re-introspect even on a
    // partial failure, or the grid keeps describing a schema that no longer exists
    // and Apply would replay the committed statements.
    if (results.some((r) => r.ok)) setNonce((n) => n + 1);

    const failed = results.find((r) => !r.ok);
    if (failed) {
      // READ_ONLY is the expected state in the server's default mode — the
      // inline strip says so calmly; no error toast, no red crash.
      if (failed.code !== 'READ_ONLY') toast?.(failed.error || 'Apply failed', 'error');
      return;
    }
    toast?.(`Applied ${results.length} statement${results.length !== 1 ? 's' : ''}`, 'success');
    // Only THIS table is on disk now — other tables' drafts are untouched.
    setEditState((prev) => {
      const map = { ...(prev?.key === connKey ? prev.map : {}) };
      delete map[tableId];
      return { key: connKey, map };
    });
  };

  const readOnlyBlocked = applied && !applied.busy && applied.results.some((r) => r.code === 'READ_ONLY');

  // Switching connection/database really does drop the drafts (they are tagged
  // with connKey) — unlike Refresh, which now keeps them. So ask first.
  const confirmSwitch = () => !totalPending
    || window.confirm(`Discard ${totalPending} pending change${totalPending !== 1 ? 's' : ''}?`);

  // ── render ────────────────────────────────────────────────────────────────
  if (connections === null) {
    return <div className={styles.center}><Loader2 size={18} className={styles.spin} /> Loading connections…</div>;
  }

  if (connections.length === 0) {
    return (
      <div className={styles.center}>
        <Database size={26} className={styles.emptyIcon} />
        <div className={styles.emptyTitle}>No database connections yet</div>
        <div className={styles.emptyText}>Add one in the Databases tab, then come back to edit its real tables here.</div>
        <button type="button" className="btn btn-primary" onClick={() => setActiveTab('database')}>Open Databases</button>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <label className={styles.pick}>
          <span className={styles.pickLabel}>Connection</span>
          <select
            className={styles.select}
            value={connId ?? ''}
            onChange={(e) => {
              if (!confirmSwitch()) return;
              setPickedConn(Number(e.target.value));
              setPickedDb(null);
            }}
          >
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || `#${c.id}`} · {ENGINE_LABELS[c.type] || c.type}
              </option>
            ))}
          </select>
        </label>

        {!fileBased && (
          <label className={styles.pick}>
            <span className={styles.pickLabel}>Database</span>
            <select
              className={styles.select}
              value={db}
              disabled={!dbs?.length}
              onChange={(e) => { if (confirmSwitch()) setPickedDb({ key: connId, db: e.target.value }); }}
            >
              {/* Union, not just `dbs`: a connection's own database can be absent from
                  the enumeration (permission-filtered), and an off-list `value` would
                  make the select display one database while we introspect another. */}
              {[...new Set([...(dbs || []), ...(db ? [db] : [])])].map((d) => <option key={d} value={d}>{d}</option>)}
              {!dbs?.length && !db && <option value="">(connection default)</option>}
            </select>
          </label>
        )}

        <div className={styles.spacer} />

        {totalPending > 0 && (
          <>
            <span className={styles.badge}>{totalPending} pending</span>
            <button type="button" className="btn btn-ghost" onClick={discardAll}><Undo2 size={13} /> Discard all</button>
          </>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => setNonce((n) => n + 1)} disabled={loading} title="Re-introspect">
          <RefreshCw size={13} className={loading ? styles.spin : undefined} /> Refresh
        </button>
      </div>

      {loading && <div className={styles.center}><Loader2 size={18} className={styles.spin} /> Reading schema…</div>}

      {dataTable && (
        <DataModal
          table={dataGridTable}
          engine={connType}
          connectionId={conn?.id}
          database={db || undefined}
          multi={(live?.model?.schemas || []).length > 1}
          connections={connections}
          initialFilter={dataFilter}
          references={incomingReferences(live?.model, dataTable.name, dataTable.schema)}
          onOpenTable={(name, filter) => {
            // Follow a foreign key without leaving the grid, exactly as the
            // Databases tab does — the same modal must not behave differently
            // depending on which tab you opened it from.
            const target = (live?.model?.schemas || [])
              .flatMap((sc) => [...sc.tables, ...sc.views])
              .find((t) => t.name === name && (!filter?.schema || t.schema === filter.schema));
            if (target) { setDataFilter(filter || null); setDataTable(target); }
          }}
          onClose={() => { setDataTable(null); setDataFilter(null); }}
          toast={toast}
        />
      )}

      {!loading && live?.error && (
        <div className={styles.errorWrap}><Diagnostics diagnostics={live.diagnostics} message={live.error} /></div>
      )}

      {/* Not gated on live.model: the Guide is static help and must stay
          reachable when introspection fails, which is when it is needed most. */}
      {!loading && (
        <div className={tabStyles.subTabBar}>
          {[['schema', 'Schema'], ['info', 'Info'], ['commands', 'Commands'], ['guide', 'Guide']].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`${tabStyles.subTab} ${subTab === id ? tabStyles.subTabActive : ''}`}
              onClick={() => setSubTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {!loading && live?.model && subTab === 'info' && (
        <div className={styles.tabScroll}>
          <LiveInfoView model={live.model} connection={{ ...conn, database: db }} />
        </div>
      )}

      {/* The guide is the whole tool's guide, not the PLC lane's — it belongs here too. */}
      {!loading && subTab === 'guide' && (
        <div className={styles.tabScroll}>
          <UserGuide />
        </div>
      )}

      {!loading && live?.model && subTab === 'commands' && (
        <div className={styles.tabScroll}>
          <LiveCommandsView model={live.model} connection={{ ...conn, database: db }} toast={toast} />
        </div>
      )}

      {!loading && live?.model && subTab === 'schema' && (
        <div className={styles.schemaViewBar}>
          {[['table', 'By table'], ['columns', 'All columns']].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`${styles.viewBtn} ${schemaView === id ? styles.viewBtnOn : ''}`}
              aria-pressed={schemaView === id}
              onClick={() => setSchemaView(id)}
              title={id === 'table' ? 'Edit one table at a time' : 'Every column in the database, in one searchable grid'}
            >
              {label}
            </button>
          ))}
          <span className={styles.viewBarNote}>
            {schemaView === 'columns'
              ? 'Edits here belong to their own table — open it to review the DDL and apply.'
              : ''}
          </span>
        </div>
      )}

      {!loading && live?.model && subTab === 'schema' && schemaView === 'columns' && (
        <LiveColumnGrid
          onSelect={(tableId, index) => setSelCol({ tableId, index })}
          selected={selCol}
          properties={(
            <LiveProperties
              table={propsFor.table}
              column={propsFor.column}
              onOpenTable={(name) => {
                const hit = entries.find((e) => e.table?.name === name);
                if (hit) { select(hit.id); setSchemaView('table'); setSelCol(null); }
              }}
            />
          )}
          tables={allDrafts}
          pending={pending}
          typeOptions={typeOptions}
          fkLabel={fkLabel}
          onSetCol={setColIn}
          onDropCol={(tableId, index, dropped) => setColIn(tableId, index, 'dropped', dropped)}
          onOpenTable={(id) => { select(id); setSchemaView('table'); }}
        />
      )}

      {!loading && live?.model && subTab === 'schema' && schemaView === 'table' && (
        <div className={styles.body}>
          {/* Same structure as the PLC measurement rail: a section title, a
              filter, an "everything" row, colour-dotted entries with a sub-line
              and a count, then a totals footer and the add button. */}
          <aside className={styles.side}>
            <div className={styles.sectionTitle}>Tables</div>

            <div className={styles.searchRow}>
              <Search size={13} className={styles.searchIcon} />
              <input
                className={styles.search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter tables…"
              />
            </div>

            <div className={styles.list} role="listbox" aria-label="Tables">
              <button
                type="button"
                className={`${styles.item} ${schemaView === 'columns' ? styles.itemActive : ''}`}
                onClick={() => setSchemaView('columns')}
                title="Every column in the database, in one grid"
              >
                <span className={styles.colorDot} style={{ background: 'var(--text-muted)' }} />
                <span className={styles.itemName}>All tables</span>
                <span className={styles.itemCount}>{totals.columns}</span>
              </button>

              {shown.length === 0 && <div className={styles.listEmpty}>No tables match.</div>}
              {shown.map((e) => {
                const t = e.table;
                const d = edits[e.id];
                const cols = d ? d.columns.filter((c) => !c.dropped).length : (t?.columns.length ?? 0);
                const isView = !!t && t.kind !== 'table';
                const active = schemaView === 'table' && e.id === selectedId;
                return (
                  <button
                    type="button"
                    key={e.id}
                    className={`${styles.item} ${active ? styles.itemActive : ''}`}
                    onClick={() => { select(e.id); setSchemaView('table'); }}
                    role="option"
                    aria-selected={active}
                    title={t ? `${t.schema}.${t.name}` : e.label}
                  >
                    <span className={styles.colorDot} style={{ background: 'var(--text-dim)' }} />
                    <span className={styles.itemName}>
                      <span className={styles.itemLabel}>
                        {d?.isNew ? (d.name || '(unnamed)') : e.label}
                        {isView && <small className={styles.badge}>VIEW</small>}
                        {d?.isNew && <small className={styles.badge}>NEW</small>}
                      </span>
                      <small className={styles.itemSub}>
                        {t?.schema || defaultSchema || ''}
                        {t?.rowCount != null ? ` · ${t.rowCount.toLocaleString()} row${t.rowCount === 1 ? '' : 's'}` : ''}
                      </small>
                    </span>
                    {pending[e.id] > 0 && <span className={styles.dot} title={`${pending[e.id]} pending change(s)`} />}
                    <span className={styles.itemCount}>{cols}</span>
                    {t && (
                      <span
                        className={styles.rowData}
                        role="button"
                        tabIndex={0}
                        title={`Browse ${t.name} rows — filters, form view, exports, reports`}
                        onClick={(ev) => { ev.stopPropagation(); setDataTable(t); }}
                        onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.stopPropagation(); setDataTable(t); } }}
                      >
                        <TableProperties size={13} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className={styles.sideFooter}>
              <div className={styles.footLine}>
                Total: <b>{totals.columns}</b> columns
                {totals.rowsKnown > 0 && <> · <b>{totals.rows.toLocaleString()}</b> rows</>}
              </div>
              <div className={styles.footLine}>
                {ENGINE_BY_TYPE[connType]?.label || connType || 'database'}
                {conn?.database ? <> · <b>{conn.database}</b></> : null}
              </div>
              {totals.schemas.length > 0 && (
                <div className={styles.footLine}>
                  Schemas: {totals.schemas.slice(0, 4).map((n) => (
                    <span key={n} className={styles.schemaPill}>{n}</span>
                  ))}
                  {totals.schemas.length > 4 && <span className={styles.footMore}>+{totals.schemas.length - 4}</span>}
                </div>
              )}
              {!noDdl && (
                <button type="button" className={styles.newBtn} onClick={newTable}>
                  <Plus size={13} /> New table
                </button>
              )}
            </div>
          </aside>

          <section className={styles.main}>
            {!draft && <div className={styles.center}>Select a table on the left.</div>}

            {draft && (
              <>
                <div className={styles.tableBar}>
                  <input
                    className={styles.tableName}
                    value={draft.name}
                    disabled={locked}
                    onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  />
                  {isView && (
                    <span className={styles.viewTag} title={viewEdit?.reason}>
                      <Eye size={11} /> view · {viewEdit?.updatable ? 'rows editable' : 'read-only'}
                    </span>
                  )}
                  {isNewDraft && <span className={styles.newTag}>new table</span>}
                  {originalTable && (
                    <button type="button" className="btn" onClick={() => setDataTable(originalTable)}>
                      <TableProperties size={13} /> Browse data
                    </button>
                  )}
                  {!locked && <button type="button" className="btn btn-ghost" onClick={addColumn}><Plus size={13} /> Add column</button>}
                  {pending[selectedId] > 0 && (
                    <button type="button" className="btn btn-ghost" onClick={discardTable}><Undo2 size={13} /> Discard changes</button>
                  )}
                </div>

                {/* The reason is on the page, not only in the tag's tooltip: a
                    grid that refuses an edit without saying why is the bug this
                    replaces, and a tooltip is just a quieter silence. */}
                {viewEdit && (
                  <div className={`${styles.notice} ${styles.noticeInset}`}>
                    {viewEdit.updatable ? <CircleCheck size={12} /> : <Ban size={12} />}
                    {viewEdit.updatable
                      ? `Browse data can edit this view's rows. ${viewEdit.reason}`
                      : viewEdit.reason}
                  </div>
                )}

                {originalTable?.timeSeries && (
                  <dl className={styles.timeFacts}>
                    {Object.keys(TIME_LABELS).filter((k) => originalTable.timeSeries[k]?.toString()).map((k) => (
                      <div key={k}><dt>{TIME_LABELS[k]}</dt><dd>{[originalTable.timeSeries[k]].flat().join(', ')}</dd></div>
                    ))}
                  </dl>
                )}
                {noDdl && <div className={`${styles.notice} ${styles.noticeInset}`}><Ban size={12} /> The columns come from the data. They cannot be changed here.</div>}

                <datalist id="lte-types">
                  {typeOptions.map((t) => <option key={t} value={t} />)}
                </datalist>

                <div className={styles.gridWrap}>
                  <table className={styles.grid}>
                    <thead>
                      <tr>
                        <th className={styles.thName}>Column</th>
                        <th className={styles.thType}>Type</th>
                        <th className={styles.thFlag}>Null</th>
                        <th className={styles.thDefault}>Default</th>
                        <th className={styles.thFlag}>PK</th>
                        <th className={styles.thFk}>References</th>
                        <th className={styles.thAct} />
                      </tr>
                    </thead>
                    <tbody>
                      {draft.columns.map((c, i) => {
                        const fk = fkLabel(originalTable, c.originalName || c.name);
                        const existing = !!c.originalName;
                        return (
                          <tr
                            key={c.originalName || `new-${i}`}
                            className={`${c.dropped ? styles.rowDropped : ''} ${selCol?.tableId === selectedId && selCol?.index === i ? styles.rowSelected : ''}`}
                            onClick={() => setSelCol({ tableId: selectedId, index: i })}
                          >
                            <td>
                              <input
                                className={styles.cell}
                                value={c.name}
                                disabled={locked || c.dropped}
                                onChange={(e) => setCol(i, 'name', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                className={`${styles.cell} ${styles.mono}`}
                                list="lte-types"
                                value={c.type}
                                disabled={locked || c.dropped}
                                onChange={(e) => setCol(i, 'type', e.target.value)}
                              />
                            </td>
                            <td className={styles.tdFlag}>
                              <input
                                type="checkbox"
                                className={styles.check}
                                checked={c.nullable !== false}
                                disabled={locked || c.dropped}
                                title="Nullable"
                                onChange={(e) => setCol(i, 'nullable', e.target.checked)}
                              />
                            </td>
                            <td>
                              <input
                                className={`${styles.cell} ${styles.mono}`}
                                value={c.default || ''}
                                readOnly={locked || (existing && !can.default)}
                                disabled={c.dropped}
                                aria-label={`DEFAULT of ${c.name}`}
                                title={!existing ? 'DEFAULT for the new column' : can.default ? 'DEFAULT, written as SQL. Empty removes it.' : 'Change a DEFAULT with a dedicated migration'}
                                onChange={(e) => setCol(i, 'default', e.target.value)}
                              />
                            </td>
                            <td className={styles.tdFlag}>
                              <input
                                type="checkbox"
                                className={styles.check}
                                checked={!!c.isPk}
                                disabled={locked || c.dropped || (existing && !can.key)}
                                aria-label={`Primary key ${c.name}`}
                                title={existing && !can.key ? 'Primary key — change it with a dedicated migration' : 'Primary key'}
                                onChange={(e) => tickKey(i, e.target.checked)}
                              />
                            </td>
                            <td className={styles.tdFk}>
                              {fk ? <span className={styles.fk}><KeyRound size={11} /> {fk}</span> : <span className={styles.dash}>—</span>}
                            </td>
                            <td className={styles.tdAct}>
                              {!locked && (
                                <button
                                  type="button"
                                  className={styles.dropBtn}
                                  onClick={() => toggleDrop(i)}
                                  title={c.dropped ? 'Keep this column' : 'Mark column dropped'}
                                >
                                  {c.dropped ? <Undo2 size={13} /> : <X size={13} />}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {!noDdl && <div className={styles.ddlPane}>
                  <div className={styles.ddlHead}>
                    <span className={styles.ddlTitle}>DDL preview <span className={styles.dim}>({dialect})</span></span>
                    <button type="button" className="btn btn-ghost" onClick={copyDdl} disabled={!ddl.length}>
                      <Copy size={13} /> Copy DDL
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={doApply}
                      disabled={!statements.length || applied?.busy}
                    >
                      {applied?.busy ? <Loader2 size={13} className={styles.spin} /> : <Play size={13} />}
                      {applied?.busy ? 'Applying…' : 'Apply to database'}
                    </button>
                  </div>

                  <pre className={styles.ddl}>
                    {ddl.length
                      ? ddl.map((line, i) => (
                        <span
                          key={i}
                          className={line.trim().startsWith('--') ? styles.ddlNote : isDestructive(line) ? styles.ddlDanger : undefined}
                        >
                          {line}{'\n'}
                        </span>
                      ))
                      : isView
                        ? "-- A view's COLUMNS are read-only here; edit its definition in the SQL editor.\n-- Its rows are a separate question — see the note above the grid."
                        : '-- No changes yet. Edit a column above to generate DDL.'}
                  </pre>

                  {destructive.length > 0 && (
                    <div className={styles.dangerNote}>
                      <TriangleAlert size={12} /> {destructive.length} destructive statement{destructive.length !== 1 ? 's' : ''} — data is removed permanently.
                    </div>
                  )}

                  {rebuild && !rebuild.mixed && (
                    <div className={styles.notice}>
                      <TriangleAlert size={12} /> SQLite cannot alter this in place: the table is copied into a new one, checked, and swapped in, all in one transaction.
                    </div>
                  )}

                  {readOnlyBlocked && (
                    <div className={styles.notice}>
                      <Ban size={12} /> The server is in read-only mode, so nothing was changed. Copy the DDL and run it yourself, or restart the server with writes enabled.
                    </div>
                  )}

                  {applied && applied.results.length > 0 && (
                    <div className={styles.results}>
                      {applied.results.map((r, i) => (
                        <div key={i} className={r.ok ? styles.resOk : r.code === 'READ_ONLY' ? styles.resNotice : styles.resErr}>
                          {r.ok ? <CircleCheck size={12} /> : <TriangleAlert size={12} />}
                          <code className={styles.resSql}>{r.sql}</code>
                          {!r.ok && <span className={styles.resMsg}>{r.error || 'Failed'}</span>}
                        </div>
                      ))}
                      {applied.notRun > 0 && (
                        <div className={styles.resNotice}>
                          <Ban size={12} />
                          <span className={styles.resSql}>
                            Stopped after the failure — {applied.notRun === 1 ? '1 statement was not attempted.' : `${applied.notRun} statements were not attempted.`}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>}
              </>
            )}
          </section>

          <LiveProperties
            table={propsFor.table}
            column={propsFor.column}
            onOpenTable={(name) => {
              const hit = entries.find((e) => e.table?.name === name);
              if (hit) { select(hit.id); setSelCol(null); }
            }}
          />
        </div>
      )}
    </div>
  );
}

/** "customers(id)" for a column that is the left side of a foreign key. */
function fkLabel(table, columnName) {
  const fk = (table?.foreignKeys || []).find((f) => f.columns.includes(columnName));
  if (!fk) return null;
  const cols = fk.refColumns?.length ? fk.refColumns.join(', ') : '';
  return `${fk.refTable}(${cols})`;
}

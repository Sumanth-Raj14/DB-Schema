import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api } from '../utils/api';
import { useSchema } from '../contexts/SchemaContext';
import { diffSchemas, generateMigration } from '../utils/schemaDiff';
import { computeDrift, compareIntrospections } from '../utils/introspectNormalize';
import { CATALOG_BY_TYPE } from '../utils/engineCatalog';
import { buildRelationalSchema, isSystemDatabase, isSystemSchema } from '../utils/relationalModel';
import { ENGINE_LABELS } from '../utils/engines';
import ConnectionManager from './ConnectionManager';
import LiveDiagram from './LiveDiagram';
import SchemaTree from './SchemaTree';
import TableOpsModal from './TableOpsModal';
import SchemaSeedPanel from './SchemaSeedPanel';
import RedisKeyModal from './RedisKeyModal';
import ConsoleModal from './ConsoleModal';
import { confirmProduction } from '../utils/environment';
import SchemaTransferModal from './SchemaTransferModal';
import MongoToolsModal from './MongoToolsModal';
import Diagnostics from './Diagnostics';
import AskAiPanel from './AskAiPanel';
import AdvisorPanel from './AdvisorPanel';
import DataModal from './DataModal';
import SqlPreviewModal from './SqlPreviewModal';
import { pushRecent } from '../utils/connectionPrefs';
import { schemas, places, forget } from '../utils/schemaCache';
import { schemaToSQL } from '../utils/ddlGenerate';
import styles from './DatabaseBrowser.module.css';
import { Database, Table, KeyRound, Link2, ArrowRight, Loader, AlertTriangle, RefreshCw, Import, Layers, GitCompare, CheckCircle2, Copy, X, Network, List, Bot, ShieldCheck, Code, MoreHorizontal, FileText, Activity, UserCog, Search, BookOpen, Upload, Eye, Sprout, SquareTerminal } from 'lucide-react';
import SessionMonitor from './SessionMonitor';
import UserAdminModal from './UserAdminModal';
import DbRolesModal from './DbRolesModal';
import RestoreModal from './RestoreModal';
import EncryptionModal from './EncryptionModal';
import ObjectEditorModal from './ObjectEditorModal';
import RoutineDebugger from './RoutineDebugger';
import { canDebugRoutines } from '../utils/routineDebug';
import DbHealthModal from './DbHealthModal';
import {
  shouldBeLazy, mergeDetail, isComplete, requireComplete, prioritySchemas,
  pendingSchemas, describeModel, keepLoaded,
} from '../utils/lazySchema';
import ServerInfoModal from './ServerInfoModal';
import SearchAllModal from './SearchAllModal';
import SchemaCompareModal from './SchemaCompareModal';
import LogicalModelModal from './LogicalModelModal';
import { incomingReferences } from '../utils/references';
import { normalizeVfks, mergeWithReal } from '../utils/virtualLinks';
import DataDictionaryModal from './DataDictionaryModal';
import DashboardView from './DashboardView';
import { askConfirm } from '../utils/dialogs';
import { loadOverlay } from '../utils/descriptions';
import { downloadDbDocs } from '../utils/dbDocsGenerate';
import { downloadSqlDump, dumpMessage } from '../utils/sqlDumpExport';
import { handoff } from './handoff';

// Module-scoped so the connection-list renderers can reference it before the
// component's early returns (a function-scoped `const` here lands in the TDZ and
// crashed the Databases tab whenever saved connections existed).
const DB_LABELS = ENGINE_LABELS;

// The dropdown's dialects, and an engine's own dialect: the server's column types are valid only in it.
const DRIFT_DIALECTS = ['postgresql', 'mysql', 'sqlite', 'mssql', 'clickhouse'];
const dialectOf = (type) => CATALOG_BY_TYPE[type]?.dialect || null;

export default function DatabaseBrowser() {
  const { activeConnection, toast, setActiveModal, setActiveConnection, measurements, rows } = useSchema();
  const [, setReads] = useState(0); // redraw after a read: what was read is in `schemas`
  const [drift, setDrift] = useState(null);
  const [driftDialect, setDriftDialect] = useState('postgresql');
  const [driftTitle, setDriftTitle] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [errorDiag, setErrorDiag] = useState(null);
  const [expandedTable, setExpandedTable] = useState(null);
  const [showManager, setShowManager] = useState(false);
  const [connections, setConnections] = useState([]);
  const [view, setView] = useState(() => places.get('view') || 'list'); // 'list' | 'diagram' | 'dashboard'
  useEffect(() => { places.set('view', view); }, [view]);
  const [rightPane, setRightPane] = useState(null); // null | 'ai' | 'advisor'
  const [focusRequest, setFocusRequest] = useState(null);
  const focusNonce = useRef(0);
  const [openTabs, setOpenTabs] = useState(() => places.get('tabs') || []); // connections kept open as tabs
  useEffect(() => { places.set('tabs', openTabs); }, [openTabs]);
  const [dataView, setDataView] = useState(null); // table being browsed (data grid)
  // Schema-compare result painted onto the ERD: { tints: {table: colour}, summary }.
  const [compareOverlay, setCompareOverlay] = useState(null);
  const [dataFilter, setDataFilter] = useState(null); // initial filter for FK click-through
  const [sqlExport, setSqlExport] = useState(false); // schema SQL export modal
  const [dbList, setDbList] = useState(null);     // all databases on this server
  const [activeDb, setActiveDb] = useState(null); // null → the connection's own database
  const [dbConn, setDbConn] = useState(null);     // the connection dbList/activeDb belong to
  const loadSeq = useRef(0);                       // guards against out-of-order introspections
  const [showSystem, setShowSystem] = useState(false); // reveal catalog/extension schemas
  const [moreOpen, setMoreOpen] = useState(false);      // overflow menu for secondary actions
  const moreRef = useRef(null);
  const [showSessions, setShowSessions] = useState(false); // session/process monitor
  const [userAdminOpen, setUserAdminOpen] = useState(false); // user/role administration
  const [dbRolesOpen, setDbRolesOpen] = useState(false); // roles INSIDE the database, not this app's own accounts
  const [encryptionOpen, setEncryptionOpen] = useState(false); // SQLCipher encrypt / change key / decrypt
  const [restoreOpen, setRestoreOpen] = useState(false); // load a .sql dump back — the other half of Backup
  const [objEditOpen, setObjEditOpen] = useState(false); // views/routines/triggers/sequences
  const [debugRoutine, setDebugRoutine] = useState(null); // the function being stepped through
  const [healthOpen, setHealthOpen] = useState(false); // blocking chain + perf reports
  const [serverInfoOpen, setServerInfoOpen] = useState(false); // server catalog views
  const [searchOpen, setSearchOpen] = useState(false); // search across all tables
  const [schemaCompareOpen, setSchemaCompareOpen] = useState(false); // schema compare + sync DDL
  const [logicalOpen, setLogicalOpen] = useState(false); // logical model + physical DDL for any engine
  const [dictOpen, setDictOpen] = useState(false); // data dictionary (descriptions editor)
  const [seedOpen, setSeedOpen] = useState(false); // whole-schema test data
  const [redisOpen, setRedisOpen] = useState(false); // Redis per-type key editor
  const [consoleOpen, setConsoleOpen] = useState(false); // psql / mysql / sqlcmd
  const [tools, setTools] = useState(null); // what the server offers for the active connection
  const [mongoOpen, setMongoOpen] = useState(false); // aggregation builder / $jsonSchema / nested edits
  const [transferOpen, setTransferOpen] = useState(false); // copy tables (creating them) to another connection
  const [tableOp, setTableOp] = useState(null); // { schema, table, op, nonce } — truncate/duplicate/rename/drop

  // Tools launched from the global toolbar. Each request carries a timestamp so
  // the same tool can be asked for twice; the request is cleared once honoured.
  const { browserAction, setBrowserAction } = useSchema();
  // Track the active connection as an open tab.
  useEffect(() => {
    if (!activeConnection) return;
    setOpenTabs((tabs) => (tabs.some((t) => t.id === activeConnection.id) ? tabs : [...tabs, activeConnection]));
  }, [activeConnection]);

  const closeTab = useCallback((id, e) => {
    e?.stopPropagation();
    forget(id);
    setOpenTabs((tabs) => {
      const next = tabs.filter((t) => t.id !== id);
      if (activeConnection?.id === id) setActiveConnection(next.length ? next[next.length - 1] : null);
      return next;
    });
  }, [activeConnection, setActiveConnection]);

  const showInDiagram = useCallback((node) => {
    setView('diagram');
    setFocusRequest({ schema: node.data?.schema, name: node.label, nonce: ++focusNonce.current });
  }, []);

  // Reset the per-connection database state DURING RENDER when the active
  // connection changes. Doing this here (React's sanctioned "adjust state on
  // prop change" pattern) rather than in an effect guarantees activeDb belongs
  // to the current connection in the very same commit — otherwise the introspect
  // effect below would fire once with the *previous* connection's database name.
  if (activeConnection && activeConnection !== dbConn) {
    const was = places.get(`${activeConnection.id}:`);
    setDbConn(activeConnection);
    setActiveDb(was?.activeDb || activeConnection.database || null);
    setDbList(was?.dbList ?? null);
  }
  useEffect(() => {
    if (activeConnection) places.set(`${activeConnection.id}:`, { activeDb, dbList });
  }, [activeConnection, activeDb, dbList]);

  // What was read of THIS database. Looked up by its key rather than held in
  // state, so one database's tables can never show under another's name.
  const schemaKey = activeConnection ? `${activeConnection.id}:${activeDb || ''}` : null;
  const schema = schemas.get(schemaKey) ?? null;
  const keepSchema = useCallback((read) => { schemas.set(schemaKey, read); setReads((n) => n + 1); }, [schemaKey]);

  // Native relational model — what the live ER diagram renders from (no PLC conversion).
  const fullModel = useMemo(
    () => (schema?.tables?.length ? buildRelationalSchema(schema, { engine: activeConnection?.type }) : null),
    [schema, activeConnection]
  );

  // FK click-through: open the referenced table's data grid, filtered to the
  // referenced row. Resolves the table by name across all visible schemas.
  // (Declared AFTER fullModel — referencing it in the dep array before its
  // declaration is a temporal-dead-zone crash.)
  const openTableData = useCallback((tableName, filter, schema) => {
    const all = (fullModel?.schemas || []).flatMap((s) => [...s.tables, ...s.views]);
    const t = all.find((x) => x.name === tableName && (!schema || x.schema === schema));
    if (!t) { toast?.(`Table "${tableName}" not found`, 'warn'); return; }
    setDataFilter(filter || null);
    setDataView(t);
  }, [fullModel, toast]);

  // How many system/extension schemas exist, so the UI can offer to reveal them.
  const systemSchemaCount = useMemo(
    () => (fullModel?.schemas || []).filter((s) => s.system).length,
    [fullModel]
  );

  // Hide catalog/extension schemas by default (TimescaleDB internals, pg_catalog,
  // …) so a 136-table database shows the handful of user schemas, like DBeaver.
  const model = useMemo(() => {
    if (!fullModel) return null;
    if (showSystem) return fullModel;
    const schemas = fullModel.schemas.filter((s) => !s.system);
    return { ...fullModel, schemas: schemas.length ? schemas : fullModel.schemas };
  }, [fullModel, showSystem]);

  // Virtual links for the open database. The data grid gets its OUTGOING links
  // from DataModal itself; this is the other direction — the "referenced by"
  // menu reads the nested model, so without merging here an incoming virtual
  // link is invisible exactly where someone goes looking for it.
  // Declared after activeDb and fullModel: a dependency array is read during
  // render, so naming either before its declaration crashed the whole view.
  const [vfkRows, setVfkRows] = useState([]);
  useEffect(() => {
    const id = activeConnection?.id;
    if (!id) { setVfkRows([]); return undefined; }
    let off = false;
    Promise.resolve(api.listVirtualFks?.(id, activeDb || ''))
      .then((r) => { if (!off) setVfkRows(r?.success ? (r.vfks || []) : []); })
      .catch(() => { if (!off) setVfkRows([]); });
    return () => { off = true; };
  }, [activeConnection, activeDb]);

  // The nested model with virtual links folded into each schema's tables.
  // dropDangling stays false: a link whose target lives in another schema of
  // this same model would otherwise be discarded per-schema.
  const modelWithVirtual = useMemo(() => {
    if (!fullModel?.schemas || !vfkRows.length) return fullModel;
    const links = normalizeVfks(vfkRows);
    return {
      ...fullModel,
      schemas: fullModel.schemas.map((sc) => ({
        ...sc,
        tables: mergeWithReal(sc.tables, links, { dropDangling: false }),
      })),
    };
  }, [fullModel, vfkRows]);

  // Raw introspected tables filtered to the same visible schemas, so the list
  // view and the table count agree with the diagram.
  const visibleTables = useMemo(() => {
    const all = schema?.tables || [];
    if (showSystem) return all;
    const filtered = all.filter((t) => !isSystemSchema(t.schema));
    return filtered.length ? filtered : all;
  }, [schema, showSystem]);
  const hiddenTableCount = (schema?.tables?.length || 0) - visibleTables.length;
  const listSchema = useMemo(() => (schema ? { ...schema, tables: visibleTables } : schema), [schema, visibleTables]);

  const loadConnections = useCallback(async () => {
    try {
      const data = await api.getConnections();
      setConnections(data.connections || []);
    } catch {
      setConnections([]);
    }
  }, []);

  useEffect(() => {
    loadConnections(); // always load so the "Compare DB" picker has options
  }, [activeConnection, loadConnections]);

  useEffect(() => {
    const id = activeConnection?.id;
    if (id) api.connectionTools?.(id)?.then((r) => setTools({ ...r, id }), () => {});
  }, [activeConnection?.id]);

  // Enumerate sibling databases on the server so the user can switch between
  // them without editing the connection (DBeaver-style navigator). When the
  // connection names no database (or an invalid one), auto-pick the first real
  // user database so we never land on the empty `postgres` maintenance DB.
  useEffect(() => {
    if (!activeConnection || activeConnection.type === 'sqlite') return;
    const connId = activeConnection.id;
    let cancelled = false;
    api.listDatabases(connId)
      .then((r) => {
        if (cancelled) return;
        const list = (r.success && r.databases) || [];
        setDbList(list);
        setActiveDb((cur) => {
          if (cur && list.includes(cur)) return cur;                 // keep a valid choice
          // Prefer a real user database; fall back to the first listed one.
          return list.find((d) => !isSystemDatabase(d)) || list[0] || cur || null;
        });
      })
      .catch(() => { if (!cancelled) setDbList([]); });
    return () => { cancelled = true; };
  }, [activeConnection]);

  // Multi-database engines must know which database to open before introspecting;
  // we hold off only while the database list is still loading (dbList === null).
  // Once it resolves — even to an empty list — we proceed (introspecting the
  // connection default) so an empty/failed enumeration is never a dead end.
  const awaitingDb = !!activeConnection && activeConnection.type !== 'sqlite' && !activeDb && dbList === null;

  // Close the overflow menu on outside click / Escape.
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [moreOpen]);

  const loadSchema = useCallback(async () => {
    if (!activeConnection) return;
    // Sequence guard: a newer switch (connection or database) supersedes this
    // request, so a slow introspection can't clobber the current schema when it
    // resolves out of order.
    const seq = ++loadSeq.current;
    const stale = () => seq !== loadSeq.current;
    setLoading(true);
    setError(null);
    setErrorDiag(null);
    setDrift(null); // stale once the live schema reloads
    try {
      // Look first, then decide. The outline is one cheap query; on anything
      // small it is followed immediately by the full read, so a ten-table
      // database still arrives complete in one go and nobody has to click.
      const outline = await api.introspectOutline(activeConnection.id, activeDb || undefined);
      if (stale()) return;

      let result;
      if (outline.success && shouldBeLazy(outline.outlineCounts?.total)) {
        // Too big to load whole. Keep the outline and fill in what was open
        // before, or the schema the user is most likely to want; the rest load
        // when they are opened.
        const order = prioritySchemas(outline, { defaultSchema: outline.defaultSchema });
        const open = order.filter((n) => schemas.get(schemaKey)?.loadedSchemas?.includes(n));
        const wanted = open.length ? open : order.slice(0, 1);
        result = outline;
        if (wanted.length) {
          const detail = await api.introspectSchema(activeConnection.id, activeDb || undefined, { schemas: wanted });
          if (stale()) return;
          if (detail.success) result = mergeDetail(outline, detail, wanted);
        }
        result = keepLoaded(result, schemas.get(schemaKey));
      } else {
        // Small enough, or the outline is unsupported on this engine: load it
        // all, exactly as before.
        result = await api.introspectSchema(activeConnection.id, activeDb || undefined);
      }
      if (stale()) return;
      if (result.success) {
        keepSchema(result);
        pushRecent(activeConnection.id);
      } else {
        setError(result.error || 'Introspection failed');
        setErrorDiag(result.diagnostics || null);
      }
    } catch (err) {
      if (!stale()) setError(err.message);
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [activeConnection, activeDb, schemaKey, keepSchema]);

  /** Fill in more schemas on demand. Resolves to the schema as it is after that. */
  const loadSchemaDetail = useCallback(async (names) => {
    const pending = pendingSchemas(schemas.get(schemaKey), names);
    if (!pending.length) return schemas.get(schemaKey);
    try {
      const detail = await api.introspectSchema(activeConnection.id, activeDb || undefined, { schemas: pending });
      if (detail.success) keepSchema(mergeDetail(schemas.get(schemaKey), detail, pending));
      else toast?.(detail.error || 'Could not load that schema', 'error');
    } catch (err) {
      toast?.(err.message, 'error');
    }
    return schemas.get(schemaKey);
  }, [activeConnection, activeDb, schemaKey, keepSchema, toast]);

  /**
   * Make sure the whole schema is loaded before an operation that would
   * misread a partial one.
   *
   * A schema comparison against a partial model reports every unloaded table
   * as deleted and offers to drop them; an export writes a file missing most
   * of the database. Both look like they worked, which is why this asks rather
   * than letting either run.
   */
  const ensureComplete = useCallback(async (operation) => {
    const check = requireComplete(schema, operation);
    if (check.ok) return schema;
    const n = check.missing.length;
    if (!await askConfirm({
      title: `Load ${n} more schema${n === 1 ? '' : 's'}?`,
      message: check.error,
      confirmLabel: 'Load',
    })) return null;
    const next = await loadSchemaDetail(check.missing);
    if (!isComplete(next)) { toast?.('Some schemas could not be loaded.', 'error'); return null; }
    return next;
  }, [schema, loadSchemaDetail, toast]);

  // Below ensureComplete, which the dependency list names: higher up it would not exist yet.
  useEffect(() => {
    if (!browserAction) return;
    // These two read the whole schema. Coming from another tab, it is still on its way:
    // keep the request until it arrives, or drop it if it cannot be read.
    if ((browserAction.name === 'compare' || browserAction.name === 'exportSql') && !schema) {
      if (error || !activeConnection) setBrowserAction(null);
      return;
    }
    const open = {
      compare: async () => { if (await ensureComplete('A schema comparison')) setSchemaCompareOpen(true); },
      logical: () => setLogicalOpen(true),
      dictionary: () => setDictOpen(true),
      search: () => setSearchOpen(true),
      serverInfo: () => setServerInfoOpen(true),
      sessions: () => setShowSessions(true),
      users: () => setUserAdminOpen(true),
      exportSql: async () => { if (await ensureComplete('Exporting the schema')) setSqlExport(true); },
      connections: () => setShowManager(true),
      diagram: () => setView('diagram'),
      list: () => setView('list'),
    }[browserAction.name];
    if (open) open();
    setBrowserAction(null);
  }, [browserAction, setBrowserAction, schema, error, activeConnection, ensureComplete]);

  // A backup needs every schema, not the ones a big database has loaded so far.
  const backupModel = async () => {
    const whole = await ensureComplete('A backup');
    return whole && buildRelationalSchema(whole, { engine: activeConnection?.type });
  };

  useEffect(() => {
    if (!activeConnection) { setError(null); return; }
    if (!awaitingDb) loadSchema(); // otherwise wait for a database to be chosen
  }, [activeConnection, awaitingDb, loadSchema]);

  const handleImportToEditor = () => {
    if (!visibleTables.length) return;
    const measurements = visibleTables.map((t, i) => ({
      id: t.name,
      label: t.name.charAt(0).toUpperCase() + t.name.slice(1),
      regStart: '?', regEnd: '?',
      color: ['#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#64748b'][i % 8],
      objType: /view/i.test(t.type || '') ? 'view' : 'table',
    }));
    const rows = [];
    visibleTables.forEach(t => {
      t.columns.forEach(col => {
        let dtype = 'u16', itype = 'integer', w = '1W';
        const tlower = col.type.toLowerCase();
        if (tlower.includes('float') || tlower.includes('double') || tlower.includes('real') || tlower.includes('decimal')) {
          dtype = 'f32'; itype = 'float'; w = '2W';
        } else if (tlower.includes('int') || tlower.includes('integer') || tlower.includes('bigint') || tlower.includes('smallint')) {
          // bigint is 64-bit, so it maps to the wide i32 path; only smallint is 16-bit.
          dtype = tlower.includes('smallint') ? 'i16' : 'i32';
          itype = 'integer';
        } else if (tlower.includes('bool') || tlower.includes('bit')) {
          dtype = 'bit0'; itype = 'integer';
        } else if (tlower.includes('char') || tlower.includes('text') || tlower.includes('varchar')) {
          dtype = 'u16'; itype = 'integer';
        }
        rows.push({
          sub: t.name, reg: '?', off: '', key: col.name, dtype, itype, w,
          pk: col.isPk, nn: !col.nullable, uq: false, tag: false, ai: false,
          chk: '', def: col.default || '', fk: col.isFk && col.fkRef ? `${col.fkRef.table}.${col.fkRef.column}` : '',
          desc: `${col.type}${col.maxLength ? `(${col.maxLength})` : ''}`,
        });
      });
    });

    // Bring reverse-engineered routines (procedures/functions/triggers) in as
    // definition objects so they round-trip through export/diff/diagram.
    (schema.routines || []).forEach((r, i) => {
      const objType = /trig/i.test(r.type) ? 'trigger' : /func/i.test(r.type) ? 'function' : 'procedure';
      measurements.push({
        id: r.name,
        label: r.name.charAt(0).toUpperCase() + r.name.slice(1),
        regStart: '?', regEnd: '?',
        color: ['#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#ec4899','#64748b'][(schema.tables.length + i) % 8],
        objType, viewSql: r.definition || '',
      });
    });

    if (rows.length === 0 && measurements.length === 0) {
      toast('No tables or routines found to import', 'error');
      return;
    }

    handoff.importedSchema = { measurements, rows };
    setActiveModal('importSchema');
    toast(`Ready to import ${rows.length} fields + ${(schema.routines || []).length} routines from ${schema.database}`, 'info');
  };

  // Drift detection: compare the live DB (already introspected into `schema`)
  // against the working model and generate a reconciliation migration.
  const handleDetectDrift = () => {
    if (!schema?.tables) return;
    if (!measurements?.length) {
      toast('Your model is empty — nothing to compare against', 'error');
      return;
    }
    const dialect = dialectOf(activeConnection?.type);
    const result = computeDrift(diffSchemas, { measurements, rows }, schema, dialect);
    if (DRIFT_DIALECTS.includes(dialect)) setDriftDialect(dialect);
    setDriftTitle('Drift: live DB vs model');
    setDrift(result);
    toast(result.inSync ? 'Live DB is in sync with your model' : `Drift detected: ${result.diff.totalChanges} change(s)`, result.inSync ? 'success' : 'warn');
  };

  // Compare the active DB (A) against another connection (B).
  const handleCompareDb = async (otherId) => {
    if (!otherId || !schema?.tables) return;
    try {
      const other = await api.introspectSchema(Number(otherId));
      if (!other.success) { toast(`Could not read target DB: ${other.error}`, 'error'); return; }
      const dialect = dialectOf(activeConnection?.type);
      const otherType = connections.find(c => String(c.id) === String(otherId))?.type;
      const result = compareIntrospections(diffSchemas, schema, other, dialect, dialectOf(otherType));
      if (DRIFT_DIALECTS.includes(dialect)) setDriftDialect(dialect);
      const otherName = connections.find(c => String(c.id) === String(otherId))?.name || 'target';
      setDriftTitle(`Compare: ${activeConnection.name} → ${otherName}`);
      setDrift({ inSync: result.identical, diff: result.diff });
      toast(result.identical ? 'Databases are identical' : `${result.diff.totalChanges} difference(s)`, result.identical ? 'success' : 'warn');
    } catch (e) {
      toast(`Compare failed: ${e.message}`, 'error');
    }
  };

  const copyMigration = () => {
    if (!drift) return;
    const sql = generateMigration(drift.diff, driftDialect, { rollback: false });
    navigator.clipboard.writeText(sql).then(
      () => toast('Reconciliation migration copied', 'success'),
      () => toast('Could not copy to clipboard', 'error')
    );
  };

  if (!activeConnection) {
    // The redesigned ConnectionManager IS the landing page (it carries its own
    // header, "New connection" CTA, refresh, grouping, and empty state).
    return (
      <div className={styles.container}>
        <div className={[styles.managerPanel, 'u-flex-1 u-overflow-y-auto u-border-bottom-none'].filter(Boolean).join(' ')}>
          <ConnectionManager />
        </div>
      </div>
    );
  }

  const activeConn = activeConnection;
  const consoleInfo = tools?.id === activeConn?.id ? tools?.console : null;

  return (
    <div className={styles.container}>
      {openTabs.length > 1 && (
        <div className={styles.tabBar}>
          {openTabs.map((t) => (
            <div
              key={t.id}
              className={`${styles.tab} ${activeConn.id === t.id ? styles.tabActive : ''}`}
              onClick={() => setActiveConnection(t)}
              title={t.name}
            >
              <span className={`${styles.tabType} ${styles[`type_${t.type}`]}`}>{(DB_LABELS[t.type] || t.type).slice(0, 2)}</span>
              <span className={styles.tabName}>{t.name}</span>
              <button className={styles.tabClose} onClick={(e) => closeTab(t.id, e)} title="Close tab"><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      <div className={styles.topBar}>
        <div className={styles.topBarInfo}>
          <span className={`${styles.connType} ${styles[`type_${activeConn.type}`]}`}>
            {activeConn.type.replace(/^plugin:/, '').toUpperCase()}
          </span>
          <span className={styles.connName}>{activeConn.name}</span>
          <span className={styles.connDetail}>
            {activeConn.filepath || `${activeConn.host}:${activeConn.port}/${activeDb || activeConn.database}`}
          </span>
          {/* A partially loaded schema must never look like a small one. This
              says how much is really there, and offers to fetch the rest. */}
          {schema && !isComplete(schema) && (
            <button
              className={styles.partialBadge}
              title="Only some schemas are loaded. Click to load the rest."
              onClick={() => ensureComplete('Loading everything')}
            >
              {describeModel(schema)}
            </button>
          )}
          {dbList && dbList.length > 0 && activeConn.type !== 'sqlite' && (
            <select
              className={styles.dbSelect}
              value={activeDb || activeConn.database || ''}
              onChange={(e) => setActiveDb(e.target.value)}
              title="Switch to another database on this server"
            >
              {(activeConn.database && !dbList.includes(activeConn.database)
                ? [activeConn.database, ...dbList]
                : dbList
              ).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          {schema && (
            <span className={styles.tableCount}>
              {visibleTables.length} table{visibleTables.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div className={styles.topBarActions}>
          <button className={`${styles.actionBtn} ${showManager ? styles.actionBtnActive : ''}`} onClick={() => setShowManager(!showManager)} title="Manage connections">
            <Database size={14} /> Manage
          </button>
          <button className={styles.actionBtn} onClick={() => loadSchema()} disabled={loading}>
            <RefreshCw size={14} className={loading ? styles.spin : ''} /> Refresh
          </button>
          {systemSchemaCount > 0 && (
            <button
              className={`${styles.actionBtn} ${showSystem ? styles.actionBtnActive : ''}`}
              onClick={() => setShowSystem((v) => !v)}
              title={showSystem ? 'Hide catalog/extension schemas' : `Show ${systemSchemaCount} system schema${systemSchemaCount !== 1 ? 's' : ''} (catalog/extension internals)`}
            >
              <Layers size={14} /> {showSystem ? 'Hide system' : 'System schemas'}
            </button>
          )}
          {schema?.tables?.length > 0 && (
            <div className={styles.viewToggle}>
              <button
                className={`${styles.actionBtn} ${view === 'diagram' ? styles.actionBtnActive : ''}`}
                onClick={() => setView('diagram')}
                title="ER diagram of the live database"
              >
                <Network size={14} /> Diagram
              </button>
              <button
                className={`${styles.actionBtn} ${view === 'list' ? styles.actionBtnActive : ''}`}
                onClick={() => setView('list')}
                title="List of tables"
              >
                <List size={14} /> List
              </button>
              <button
                className={`${styles.actionBtn} ${view === 'dashboard' ? styles.actionBtnActive : ''}`}
                onClick={() => setView('dashboard')}
                title="Live server health + pinned query panels"
              >
                <Activity size={14} /> Dashboard
              </button>
            </div>
          )}
          {/* The console needs no tables: an empty database is where one is often wanted. */}
          {(schema?.tables?.length > 0 || model || consoleInfo) && (
            <div className={styles.moreWrap} ref={moreRef}>
              <button
                className={`${styles.actionBtn} ${moreOpen ? styles.actionBtnActive : ''}`}
                onClick={() => setMoreOpen((o) => !o)}
                title="More actions"
              >
                <MoreHorizontal size={14} /> More
              </button>
              {moreOpen && (
                <div className={styles.moreMenu}>
                  {schema?.tables?.length > 0 && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setRightPane(p => p === 'ai' ? null : 'ai'); }}>
                      <Bot size={14} /> Ask AI to write SQL
                    </button>
                  )}
                  {schema?.tables?.length > 0 && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setRightPane(p => p === 'advisor' ? null : 'advisor'); }}>
                      <ShieldCheck size={14} /> Schema advisor
                    </button>
                  )}
                  {schema?.tables?.length > 0 && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); handleDetectDrift(); }}>
                      <GitCompare size={14} /> Detect drift vs model
                    </button>
                  )}
                  {model && (
                    <button className={styles.moreItem} onClick={async () => { setMoreOpen(false); if (await ensureComplete('Exporting the schema')) setSqlExport(true); }}>
                      <Code size={14} /> Export schema SQL
                    </button>
                  )}
                  {model && (
                    <button className={styles.moreItem} onClick={async () => { setMoreOpen(false); if (!await ensureComplete('Exporting the documentation')) return; downloadDbDocs(model, { name: activeConn.name, database: activeDb || activeConn.database, engine: activeConn.type, overlay: loadOverlay(activeConn.id) }); toast?.('Schema docs downloaded', 'success'); }}>
                      <FileText size={14} /> Export docs (HTML)
                    </button>
                  )}
                  {model && connections.some((c) => c.id !== activeConn.id) && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setTransferOpen(true); }}>
                      <ArrowRight size={14} /> Copy tables to another connection
                    </button>
                  )}
                  {model && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setSeedOpen(true); }}>
                      <Sprout size={14} /> Generate test data (whole schema)
                    </button>
                  )}
                  {model && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setDictOpen(true); }}>
                      <BookOpen size={14} /> Data dictionary
                    </button>
                  )}
                  {model && (
                    <button className={styles.moreItem} onClick={async () => { setMoreOpen(false); toast?.('Building SQL backup…', 'info'); try { const whole = await backupModel(); if (!whole) return; const r = await downloadSqlDump(activeConn.id, whole, { engine: activeConn.type, database: activeDb || activeConn.database }); toast?.(...dumpMessage(r, 'SQL backup downloaded')); } catch (e) { toast?.(`Backup failed: ${e.message}`, 'error'); } }}>
                      <Database size={14} /> Backup (SQL dump)
                    </button>
                  )}
                  {activeConn.type === 'mongodb' && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setMongoOpen(true); }}>
                      <Code size={14} /> MongoDB tools (aggregate, validate, edit)
                    </button>
                  )}
                  {activeConn.type === 'sqlite' && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setEncryptionOpen(true); }}>
                      <KeyRound size={14} /> Database encryption
                    </button>
                  )}
                  {activeConn.type === 'redis' && (
                    <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setRedisOpen(true); }}>
                      <KeyRound size={14} /> Redis keys &amp; slow log
                    </button>
                  )}
                  {consoleInfo && (
                    <button className={styles.moreItem} onClick={async () => { setMoreOpen(false); if (await confirmProduction(activeConn, 'open a command-line console, which can change data')) setConsoleOpen(true); }}>
                      <SquareTerminal size={14} /> Command-line console ({consoleInfo.program})
                    </button>
                  )}
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setRestoreOpen(true); }}>
                    <Upload size={14} /> Stored dumps and restore
                  </button>
                  {/* A niche conversion, not what this workbench is for. It sat
                      in the main toolbar, which made a general database tool
                      read as a PLC tool. */}
                  {schema?.tables?.length > 0 && (
                    <button
                      className={styles.moreItem}
                      onClick={() => { setMoreOpen(false); handleImportToEditor(); }}
                      title="Copy this schema into the PLC register model (types are mapped to PLC registers — for editing real SQL types, use the Table Editor)"
                    >
                      <Import size={14} /> Copy as PLC model
                    </button>
                  )}
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setShowSessions(true); }}>
                    <Activity size={14} /> Session monitor
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setHealthOpen(true); }}>
                    <Activity size={14} /> Blocking &amp; performance
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setUserAdminOpen(true); }}>
                    <UserCog size={14} /> User administration
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setDbRolesOpen(true); }}>
                    <ShieldCheck size={14} /> Database users &amp; privileges
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setServerInfoOpen(true); }}>
                    <Database size={14} /> Server info
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setObjEditOpen(true); }}>
                    <Eye size={14} /> Views, routines &amp; sequences
                  </button>
                  <button className={styles.moreItem} onClick={() => { setMoreOpen(false); setSearchOpen(true); }}>
                    <Search size={14} /> Search in tables
                  </button>
                  <button className={styles.moreItem} onClick={async () => { setMoreOpen(false); if (await ensureComplete('A schema comparison')) setSchemaCompareOpen(true); }}>
                    <GitCompare size={14} /> Compare schemas
                  </button>
                  {schema?.tables?.length > 0 && connections.filter(c => c.id !== activeConn.id).length > 0 && (
                    <>
                      <div className={styles.moreSep} />
                      <div className={styles.moreLabel}>Compare with</div>
                      {connections.filter(c => c.id !== activeConn.id).map(c => (
                        <button key={c.id} className={styles.moreItem} onClick={() => { setMoreOpen(false); handleCompareDb(String(c.id)); }}>
                          <GitCompare size={14} /> {c.name}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {drift && (
        <div className={[styles.error, 'u-display-block u-background-var-bg-elevated-x161b22 u-border-color-border-color'].filter(Boolean).join(' ')}>
          <div className="u-display-flex u-align-items-center u-justify-content-space-between u-margin-bottom-8px">
            <span className="u-display-flex u-align-items-center u-gap-8px u-font-weight-600">
              {drift.inSync
                ? <><CheckCircle2 size={16} color="var(--tint-green-text)" /> {driftTitle ?? 'Drift vs model'}: in sync</>
                : <><GitCompare size={16} color="var(--tint-orange-text)" /> {driftTitle ?? 'Drift vs model'} — {drift.diff.totalChanges} change(s)</>}
            </span>
            <button className={styles.actionBtn} onClick={() => setDrift(null)} title="Dismiss"><X size={14} /></button>
          </div>
          {!drift.inSync && (
            <>
              <div className="u-font-size-12px u-color-text-dim u-margin-bottom-8px">
                {drift.diff.addedTables.length > 0 && <div>Tables to add: {drift.diff.addedTables.map(t => t.table.id).join(', ')}</div>}
                {drift.diff.removedTables.length > 0 && <div>Tables only in live DB: {drift.diff.removedTables.map(t => t.table.id).join(', ')}</div>}
                {drift.diff.changedTables.length > 0 && <div>Tables with column changes: {drift.diff.changedTables.map(t => t.table.id).join(', ')}</div>}
              </div>
              <div className="u-display-flex u-align-items-center u-gap-8px u-margin-bottom-8px">
                <span className="u-font-size-12px">Reconciliation migration (live → model):</span>
                <select value={driftDialect} onChange={e => setDriftDialect(e.target.value)} className="u-font-size-12px">
                  <option value="postgresql">PostgreSQL</option>
                  <option value="mysql">MySQL</option>
                  <option value="sqlite">SQLite</option>
                  <option value="mssql">SQL Server</option>
                  <option value="clickhouse">ClickHouse</option>
                </select>
                <button className={styles.actionBtn} onClick={copyMigration}><Copy size={14} /> Copy</button>
              </div>
              <pre className="u-max-height-240px u-overflow-auto u-font-size-12px u-background-bg-main u-padding-8px u-border-radius-4px u-margin-0 u-white-space-pre-wrap">
                {generateMigration(drift.diff, driftDialect, { rollback: false })}
              </pre>
            </>
          )}
        </div>
      )}

      {showManager && (
        <div className={styles.managerPanel}>
          <ConnectionManager />
        </div>
      )}

      {/* A refresh leaves what is on the screen where it is. */}
      {loading && !schema && (
        <div className={styles.loading}>
          <Loader size={20} className={styles.spin} />
          Introspecting schema from {schema?.database || activeConn.database}...
        </div>
      )}

      {error && (
        <div className="u-padding-0-12px">
          <Diagnostics diagnostics={errorDiag} message={error} />
        </div>
      )}

      {awaitingDb && !loading && !error && (
        <div className={styles.empty}>
          {dbList === null ? 'Loading databases…' : 'Select a database above to browse its schema.'}
        </div>
      )}

      {/* The key: nothing of one database may stay on the screen under another. */}
      {schema && model && (
        <div key={schemaKey} className={styles.splitPane}>
          <div className={styles.treePane}>
            <SchemaTree model={model} onNeedSchema={loadSchemaDetail} connectionName={activeConn.name} connectionId={activeConn.id} toast={toast} onShowInDiagram={showInDiagram} onDebugRoutine={canDebugRoutines(activeConn.type) ? setDebugRoutine : undefined} onViewData={(node) => setDataView(node.data)} onTableOp={(node, op) => setTableOp({ schema: node.data?.schema ?? null, table: node.label, op, nonce: Date.now() })} />
          </div>
          <div className={styles.mainPane}>
            <div className={styles.mainContent}>
              {view === 'diagram' && <LiveDiagram onNeedSchema={loadSchemaDetail} onOpenData={openTableData} compareOverlay={compareOverlay} onClearCompare={() => setCompareOverlay(null)} model={model} focusRequest={focusRequest} toast={toast} connectionId={activeConn.id} />}
              {view === 'list' && <ListView onNeedSchema={loadSchemaDetail} schema={listSchema} expandedTable={expandedTable} setExpandedTable={setExpandedTable} styles={styles} />}
              {view === 'dashboard' && <DashboardView connection={{ ...activeConn, database: activeDb || activeConn.database }} toast={toast} />}
            </div>
            {rightPane === 'ai' && (
              <div className={styles.aiPane}>
                <AskAiPanel
                  model={model}
                  connection={activeConn}
                  toast={toast}
                  onConfigureAi={() => setActiveModal('aiAssistant')}
                />
              </div>
            )}
            {rightPane === 'advisor' && (
              <div className={styles.aiPane}>
                <AdvisorPanel model={model} connectionId={activeConn.id} toast={toast} />
              </div>
            )}
          </div>
        </div>
      )}

      {schema && !model && (
        <div className={styles.empty}>
          No tables in the visible schemas of <strong>{activeDb || activeConn.database}</strong>.
          {hiddenTableCount > 0 && !showSystem && (
            <> <button className={styles.linkBtn} onClick={() => setShowSystem(true)}>Show {hiddenTableCount} system table{hiddenTableCount !== 1 ? 's' : ''}</button>.</>
          )}
        </div>
      )}

      {showSessions && (
        <SessionMonitor connectionId={activeConn.id} engine={activeConn.type} onClose={() => setShowSessions(false)} toast={toast} />
      )}
      <UserAdminModal open={userAdminOpen} onClose={() => setUserAdminOpen(false)} />
      <DbHealthModal
        open={healthOpen}
        onClose={() => setHealthOpen(false)}
        connection={activeConn}
        database={activeDb || activeConn?.database}
        toast={toast}
      />
      {debugRoutine && activeConn && (
        <RoutineDebugger
          connection={activeConn}
          database={activeDb || activeConn.database}
          routine={debugRoutine}
          onClose={() => setDebugRoutine(null)}
        />
      )}
      <ObjectEditorModal
        open={objEditOpen}
        onClose={() => setObjEditOpen(false)}
        connection={activeConn}
        database={activeDb || activeConn?.database}
        schema={schema}
        toast={toast}
        onApplied={() => loadSchema()}
      />
      {transferOpen && model && (
        <SchemaTransferModal
          source={activeConn}
          sourceDatabase={activeDb || activeConn?.database}
          connections={connections}
          model={model}
          onClose={() => setTransferOpen(false)}
          toast={toast}
        />
      )}
      {mongoOpen && activeConn && (
        <MongoToolsModal
          connection={activeConn}
          database={activeDb || activeConn?.database}
          collections={(schema?.tables || []).map((t) => t.name)}
          onClose={() => setMongoOpen(false)}
          toast={toast}
        />
      )}
      {redisOpen && activeConn && (
        <RedisKeyModal connection={activeConn} onClose={() => setRedisOpen(false)} toast={toast} />
      )}
      {consoleOpen && consoleInfo && (
        <ConsoleModal key={activeConn.id} connection={activeConn} info={consoleInfo} onClose={() => setConsoleOpen(false)}
          onAllowed={(allowed) => setTools((t) => ({ ...t, console: { ...t.console, allowed } }))} />
      )}
      {seedOpen && model && (
        <SchemaSeedPanel
          connection={activeConn}
          database={activeDb || activeConn?.database}
          model={model}
          onClose={() => setSeedOpen(false)}
          onDone={() => loadSchema()}
          toast={toast}
        />
      )}
      {tableOp && (
        <TableOpsModal
          key={tableOp.nonce}
          request={tableOp}
          connection={activeConn}
          database={activeDb || activeConn?.database}
          onClose={() => setTableOp(null)}
          onDone={() => loadSchema()}
          toast={toast}
        />
      )}
      {encryptionOpen && activeConn && (
        <EncryptionModal connection={activeConn} onClose={() => setEncryptionOpen(false)} onDone={() => loadSchema()} toast={toast} />
      )}
      <RestoreModal
        open={restoreOpen}
        onClose={() => setRestoreOpen(false)}
        connection={activeConn}
        database={activeDb || activeConn?.database}
        getModel={backupModel}
        toast={toast}
        onDone={() => loadSchema()}
      />
      <DbRolesModal
        open={dbRolesOpen}
        onClose={() => setDbRolesOpen(false)}
        connection={activeConn}
        toast={toast}
      />
      {serverInfoOpen && activeConn && (
        <ServerInfoModal key={`info:${activeConn.id}:${activeDb}`} connectionId={activeConn.id} database={activeDb || undefined} onClose={() => setServerInfoOpen(false)} />
      )}
      {searchOpen && activeConn && (
        <SearchAllModal
          connectionId={activeConn.id}
          database={activeDb || activeConn.database}
          onOpenTable={openTableData}
          onClose={() => setSearchOpen(false)}
          toast={toast}
        />
      )}
      <LogicalModelModal
        open={logicalOpen}
        onClose={() => setLogicalOpen(false)}
        model={model}
        toast={toast}
      />
      <SchemaCompareModal
        open={schemaCompareOpen}
        onClose={() => setSchemaCompareOpen(false)}
        connections={connections}
        activeConnection={{ ...activeConn, database: activeDb || activeConn.database }}
        toast={toast}
        onShowOnDiagram={(tints, summary, schema) => { setCompareOverlay({ tints, summary, schema }); setView('diagram'); }}
      />
      <DataDictionaryModal
        open={dictOpen}
        onClose={() => setDictOpen(false)}
        connection={{ ...activeConn, database: activeDb || activeConn.database }}
        tables={(model?.schemas || []).flatMap((s) => s.tables)}
        toast={toast}
      />
      {dataView && (
        <DataModal
          table={dataView} engine={activeConn.type} connectionId={activeConn.id} database={activeDb || undefined}
          references={incomingReferences(modelWithVirtual, dataView.name, dataView.schema)}
          multi={model && model.schemas.length > 1}
          initialFilter={dataFilter}
          connections={connections}
          onOpenTable={openTableData}
          onClose={() => { setDataView(null); setDataFilter(null); }} toast={toast}
        />
      )}
      {sqlExport && model && (
        <SqlPreviewModal
          title={`Schema SQL — ${model.database}`}
          subtitle={`CREATE TABLE statements (${activeConn.type})`}
          sql={schemaToSQL(model, activeConn.type)}
          onClose={() => setSqlExport(false)} toast={toast}
        />
      )}
    </div>
  );
}

/** Compact table-card list (the non-diagram view of a connected database). */
function ListView({ schema, expandedTable, setExpandedTable, styles, onNeedSchema }) {
  // Table names are only unique within a schema — a database like kipp_data_a
  // has `audit_log` in several schemas — so identify rows by schema.name.
  const multiSchema = new Set((schema.tables || []).map((t) => t.schema)).size > 1;
  return (
    <div className={styles.schemaList}>
      {schema.tables.length === 0 && (
        <div className={styles.empty}>No tables found in this database.</div>
      )}
      {schema.tables.map(table => {
        const tid = table.schema ? `${table.schema}.${table.name}` : table.name;
        return (
        <div key={tid} className={styles.tableCard}>
          <div
            className={styles.tableHeader}
            onClick={() => {
              setExpandedTable(expandedTable === tid ? null : tid);
              // A big database is read by name first; opening a table reads its schema.
              if (!table.columns) onNeedSchema?.([table.schema]);
            }}
          >
            <div className={styles.tableInfo}>
              <Table size={16} color="var(--tint-orange-text)" />
              <span className={styles.tableName}>
                {multiSchema && table.schema && <span className={styles.schemaPrefix}>{table.schema}.</span>}
                {table.name}
              </span>
              <span className={styles.tableType}>{table.type === 'VIEW' ? 'VIEW' : 'TABLE'}</span>
              {table.columns && <span className={styles.colCount}>{table.columns.length} columns</span>}
            </div>
            <div className={styles.tableBadges}>
              {table.primaryKey?.length > 0 && (
                <span className={styles.badge}><KeyRound size={11} /> PK</span>
              )}
              {table.foreignKeys?.length > 0 && (
                <span className={styles.badge}><Link2 size={11} /> {table.foreignKeys.length} FK</span>
              )}
              {table.indices?.length > 0 && (
                <span className={styles.badge}>{table.indices.length} idx</span>
              )}
            </div>
          </div>

          {expandedTable === tid && (
            <div className={table.columns?.length > 15 ? styles.columnsCompact : styles.columnsGrid}>
              {table.columns?.map(col => (
                <div key={col.name} className={styles.columnRow}>
                  <span className={styles.colName}>
                    {col.isPk && <KeyRound size={10} color="var(--tint-orange-text)" className={styles.colIcon} />}
                    {col.isFk && <Link2 size={10} color="var(--tint-red-text)" className={styles.colIcon} />}
                    {col.name}
                  </span>
                  <span className={styles.colType}>{col.type}{col.maxLength ? `(${col.maxLength})` : ''}</span>
                  <span className={styles.colNullable}>{col.nullable ? 'NULL' : 'NN'}</span>
                  {col.default && <span className={styles.colDefault}>= {col.default}</span>}
                </div>
              ))}
            </div>
          )}

          {table.foreignKeys?.length > 0 && expandedTable === tid && (
            <div className={styles.fkSection}>
              <div className={styles.fkTitle}><Link2 size={12} /> Foreign Keys</div>
              {table.foreignKeys.map((fk, i) => (
                <div key={i} className={styles.fkRow}>
                  <code>{fk.column}</code>
                  <ArrowRight size={12} color="var(--text-dim)" />
                  <code>{fk.refTable}.{fk.refColumn}</code>
                </div>
              ))}
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
}

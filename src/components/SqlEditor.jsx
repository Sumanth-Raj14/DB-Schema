import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import CodeMirror, { keymap, EditorView, Prec, ExternalChange } from '@uiw/react-codemirror';
import { sql, PostgreSQL, MySQL, SQLite, MSSQL, StandardSQL } from '@codemirror/lang-sql';
import { ENGINE_LABELS } from '../utils/engines';
import { oneDark } from '@codemirror/theme-one-dark';
import { useSchema } from '../contexts/SchemaContext';
import { api } from '../utils/api';
import { inspectSql, summarize, applyFix, destructiveRisks, describeRisks } from '../utils/sqlInspect';
import { usageLines, renameIdentifier, extractCte } from '../utils/sqlRefactor';
import { findParams, bindParams, coerceValue, reconcile } from '../utils/sqlParams';
import { resultEditability, pkFor, editableColumns } from '../utils/resultEdit';
import { formatSql } from '../utils/sqlFormat';
import { exportRowsToExcel } from '../utils/exportUtils';
import { rowsToCsv } from '../utils/delimitedText';
import { loadCsvOptions } from '../utils/csvOptions';
import CsvOptions from './CsvOptions';
import { rowsToXml, rowsToParquet } from '../utils/rowExport';
import { saveResponseToFile, canStreamToDisk, humanBytes } from '../utils/downloadStream';
import { expand, editorSnippet, snippetsFor, allSnippets } from '../utils/snippets';
import { snippet, ifNotIn } from '@codemirror/autocomplete';
import SnippetPicker from './SnippetPicker';
import { dialectOf, functionsFor, groupFunctions, snippetFor } from '../utils/sqlFunctions';
import { lookupError } from '../utils/errorLookup';
import { createErrorLog, summarize as summarizeErrors } from '../utils/errorLog';
import { stripDelimiters } from '../utils/dialectQuirks';
import { aliasContext } from '../utils/sqlAliases';
// Separate line, not merged above: a wiring test asserts the exact shape of
// that import to prove alias completion is still registered the right way.
import { parseAliases } from '../utils/sqlAliases';
import { normalizeVfks, mergeWithReal, linksFor, joinCondition } from '../utils/virtualLinks';
import {
  textToRun, moveLine, moveStatement, replaceInRange, lineStart,
  unquoteCode, isDdl, rankCompletions, insertSetTable, defaultSchemaOptions,
} from '../utils/editorCommands';
import { CATALOG_BY_TYPE, NOT_SQL } from '../utils/engineCatalog';
import { peekQuery } from '../utils/peekQuery';
import { splitScript } from '../utils/splitScript';
import { DRAG_MIME, serializeSelection, parseSelection, sqlForDrop } from '../utils/objectDrag';
import HistorySearchModal from './HistorySearchModal';
import GitHistoryPanel from './GitHistoryPanel';
import ResultChart from './ResultChart';
import ReportModal from './ReportModal';
import AiExplainModal from './AiExplainModal';
import TranslateModal from './TranslateModal';
import styles from './SqlEditor.module.css';
import { useKeymap } from '../hooks/useKeymap';
import { useScriptPresence } from '../hooks/useScriptPresence';
import { useSharedScript } from '../hooks/useSharedScript';
import { chordFor, toCodeMirrorKey } from '../utils/keymap';
import { askText, askConfirm } from '../utils/dialogs';
import { confirmProduction } from '../utils/environment';
import {
  Play, Zap, Copy, Trash2, Download, FileJson, FileText, Database, RefreshCw, Code2,
  ChevronRight, ChevronDown, Loader, AlertTriangle, Clock, Search,
  ListTree, History as HistoryIcon, Save, FolderOpen, X, PlaySquare, BarChart3, Sparkles, Plug, Plus, ShieldAlert, Pencil, Scissors, GitCommitVertical, Bug, FunctionSquare,
  Replace, Quote, ArrowUp, ArrowDown, Languages, Users } from 'lucide-react';

/* ─────────────────────────── helpers ─────────────────────────── */

// Pick the CodeMirror SQL dialect for the connection's engine so the editor
// highlights + autocompletes with the right quoting / keyword set.
// Keyed on the catalogue's wire protocol, not on the engine NAME. Matching
// names meant Supabase, Neon, TimescaleDB, CrateDB and every other
// Postgres-wire engine fell through to StandardSQL and lost dollar-quoted
// string highlighting and the Postgres keyword set — the drift the single
// catalogue exists to prevent.
const DIALECT_BY_KIND = {
  postgres: PostgreSQL,
  mysql: MySQL,
  sqlite: SQLite,
  duckdb: PostgreSQL,   // DuckDB's SQL is Postgres-flavoured
  mssql: MSSQL,
  questdb: PostgreSQL,
};

function dialectFor(type) {
  const kind = CATALOG_BY_TYPE[String(type || '').toLowerCase()]?.kind;
  return DIALECT_BY_KIND[kind] || StandardSQL;
}

// Turn introspected tables into the { table: [col, ...] } schema map that
// @codemirror/lang-sql uses to complete real tables + columns.
function buildSchemaMap(tables) {
  const map = {};
  for (const t of tables || []) {
    if (!t || !t.name) continue;
    map[t.name] = (t.columns || []).map((c) => c.name).filter(Boolean);
  }
  return map;
}

// Normalise the result envelope's column list to an array of name strings.
function fieldNames(result) {
  if (Array.isArray(result?.fields) && result.fields.length) {
    return result.fields.map((f) => (typeof f === 'string' ? f : f?.name || f?.field || String(f)));
  }
  if (Array.isArray(result?.rows) && result.rows.length) return Object.keys(result.rows[0]);
  return [];
}

// Flatten an EXPLAIN envelope (string plan, array plan, or rows) into plan text.
function explainText(result) {
  if (typeof result?.plan === 'string') return result.plan;
  const rows = Array.isArray(result?.plan) ? result.plan
    : Array.isArray(result?.rows) ? result.rows : [];
  if (!rows.length) return '(no plan returned)';
  return rows
    .map((row) => {
      if (row == null) return '';
      if (typeof row === 'string') return row;
      return Object.values(row).map((v) => (v == null ? '' : String(v))).join('  ');
    })
    .join('\n');
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function relTime(ts) {
  if (!ts) return '';
  const t = new Date(String(ts).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? '' : 'Z'));
  if (Number.isNaN(t.getTime())) return ts;
  const diff = (Date.now() - t.getTime()) / 1000;
  if (diff < 60) return `${Math.max(0, Math.round(diff))}s ago`;
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  return t.toLocaleDateString();
}

// `content` is text for CSV/JSON/XML and an ArrayBuffer for Parquet; Blob takes both.
function downloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function cellText(v) {
  if (v == null) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Largest node cost across a normalized plan tree (for hot-node highlighting).
function planMaxCost(nodes) {
  let max = 0;
  const walk = (n) => {
    if (n && typeof n.cost === 'number' && n.cost > max) max = n.cost;
    (n?.children || []).forEach(walk);
  };
  (nodes || []).forEach(walk);
  return max;
}

/**
 * Where a drop landed in the document, falling back to the caret.
 *
 * posAtCoords answers null outside the text (the gutter, the padding below the
 * last line) and throws when the coordinates are not real numbers at all, which
 * is what a host that reports no coordinates gives us. Dropping at the caret is
 * always better than dropping nothing.
 */
function dropOffset(view, e) {
  if (!view) return null;
  try {
    const at = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (at != null) return at;
  } catch { /* coordinates outside the document */ }
  return view.state.selection.main.from;
}

/* Inline rather than CSS-module classes: SqlEditor.module.css belongs to
   another agent's working set this session, so the drag affordances live here. */
const PICKED_STYLE = { background: 'var(--bg-selected, var(--bg-hover))', outline: '1px solid var(--accent-primary)' };
const SEL_BTN = { fontSize: 11, padding: '2px 6px' };
const DROP_ACTIVE_STYLE = { position: 'relative', outline: '2px dashed var(--accent-primary)', outlineOffset: '-3px' };
const DROP_HINT_STYLE = {
  position: 'absolute', zIndex: 5, top: 6, right: 8, pointerEvents: 'none',
  background: 'var(--accent-primary)', color: '#fff', fontSize: 11, padding: '2px 8px', borderRadius: 4,
};

/* ─────────────────────────── query tabs ─────────────────────────── */

const MAX_TABS = 12;
const TABS_KEY = 'bbf_sql_tabs_'; // + connectionId → JSON array of tab SQL text

// One tab = one editor document plus everything that belongs to its own run.
// `baseSql` is the text as last loaded/saved: sql !== baseSql means dirty.
function blankTab(id, text = '') {
  return {
    id,
    sql: text,
    baseSql: text,
    result: null,          // { rows, fields, rowCount, ms }
    error: null,
    cancelNote: null,
    explainResult: null,   // { text, tree }
    explainView: 'tree',   // 'tree' | 'text'
    outputTab: 'results',  // 'results' | 'explain' | 'chart'
    running: false,
    explaining: false,
    cancelToken: null,     // token of THIS tab's in-flight query
    stmtResults: null,     // "Run all" → one entry per statement
    activeStmt: 0,
    sortCol: null,
    sortDir: 'asc',
    // Which saved script this tab is, when it came from one. Needed so local
    // history and git commits know what they are versioning.
    scriptId: null,
    name: null,
  };
}

// Said once per page load: the editor is mounted again on every visit to its tab.
let toldTabsNotSaved = false;

// Restore this connection's tab documents (the text, and which saved script it is —
// results never persist). A tab that is no saved script is stored as plain text.
function loadTabs(connId) {
  let docs = [];
  try {
    const raw = connId == null ? null : localStorage.getItem(TABS_KEY + connId);
    const arr = raw ? JSON.parse(raw) : null;
    if (Array.isArray(arr)) docs = arr.map((d) => (typeof d === 'string' ? { sql: d } : d)).filter((d) => typeof d?.sql === 'string').slice(0, MAX_TABS);
  } catch {
    docs = [];
  }
  if (!docs.length) docs = [{ sql: '' }];
  const tabs = docs.map((d, i) => ({ ...blankTab(i + 1, d.sql), scriptId: d.scriptId ?? null, name: d.name ?? null }));
  return { tabs, activeId: tabs[0].id, nextId: tabs.length + 1 };
}

// Short, quiet tab label: the first table the statement names, else its verb.
function tabLabel(text, i) {
  const s = String(text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').trim();
  if (!s) return `Query ${i + 1}`;
  const m = /\b(?:from|join|into|update|table|view)\s+([A-Za-z0-9_."`[\]$]+)/i.exec(s);
  const named = m ? m[1].replace(/["`[\]]/g, '').split('.').filter(Boolean).pop() : '';
  const label = named || (/^[A-Za-z_]+/.exec(s) || [''])[0].toUpperCase();
  if (!label) return `Query ${i + 1}`;
  return label.length > 16 ? `${label.slice(0, 15)}…` : label;
}

// Recursive visual EXPLAIN node: label + cost/rows badge + detail lines + children.
function PlanNode({ node, depth, maxCost }) {
  const hot = maxCost > 0 && typeof node.cost === 'number' && node.cost >= maxCost * 0.999;
  return (
    <div className={styles.planNode} style={{ marginLeft: depth ? 18 : 0 }}>
      <div className={styles.planNodeRow}>
        <span className={`${styles.planNodeLabel} ${hot ? styles.planNodeHot : ''}`}>{node.label}</span>
        {typeof node.cost === 'number' && (
          <span className={styles.planNodeMeta}>cost {node.cost}{node.rows != null ? ` · ${node.rows} rows` : ''}</span>
        )}
      </div>
      {(node.detail || []).map((d, i) => <div key={i} className={styles.planNodeDetail}>{d}</div>)}
      {(node.children || []).map((c, i) => <PlanNode key={i} node={c} depth={depth + 1} maxCost={maxCost} />)}
    </div>
  );
}

// The editor while typing together. Its text is given once, when it appears; after that only
// changes are sent into it, as a `value` that trails behind would undo other people's.
function SharedCodeMirror({ read, ...props }) {
  const [value] = useState(read);
  return <CodeMirror {...props} value={value} />;
}

/* ─────────────────────────── component ─────────────────────────── */

export default function SqlEditor() {
  const { activeConnection, toast, theme, setActiveTab, setQueryResults } = useSchema();

  const connId = activeConnection?.id ?? null;
  const connKey = String(connId ?? 'none');

  /* ── query tabs, one bank per connection ──
     Key-tagged derivation (same idiom as DashboardView): until a connection's
     bank is touched, it comes from localStorage. A late write from a query
     started on another connection lands in that connection's own bank, so it
     can never clobber what is on screen. */
  const stored = useMemo(() => loadTabs(connId), [connId]);
  // ponytail: banks are never evicted, so result sets from connections visited
  // earlier stay in memory for the session — evict oldest if that ever bites.
  const [banks, setBanks] = useState({}); // connKey → { tabs, activeId, nextId }
  const bank = banks[connKey] || stored;
  const tabs = bank.tabs;
  const activeId = bank.activeId;
  const active = tabs.find((t) => t.id === activeId) || tabs[0] || blankTab(1);
  const alsoOpen = useScriptPresence(active.scriptId);

  const setBank = useCallback((fn) => {
    setBanks((all) => {
      const cur = all[connKey] || stored;
      return { ...all, [connKey]: { ...cur, ...fn(cur) } };
    });
  }, [connKey, stored]);

  const updateTab = useCallback((id, patch) => {
    setBank((cur) => ({ tabs: cur.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  }, [setBank]);

  // Defined here, right after updateTab, because several handlers below list it
  // in their useCallback dependency arrays — and a dep array is evaluated the
  // moment the hook runs, so declaring it further down threw
  // "Cannot access 'onChange' before initialization" and killed the whole tab.
  const onChange = useCallback((v) => { updateTab(activeId, { sql: v }); }, [updateTab, activeId]);

  // Per-tab view of everything the rest of the component already spoke.
  const {
    sql: sqlText, result, error, cancelNote, explainResult, explainView,
    outputTab, running, explaining, stmtResults, activeStmt, sortCol, sortDir,
  } = active;

  const [showReport, setShowReport] = useState(false); // printable report of results
  const [aiExplainOpen, setAiExplainOpen] = useState(false); // AI plain-English query explainer
  const [translateOpen, setTranslateOpen] = useState(false); // the same query for another engine

  // Live schema (from real introspection, not the PLC model)
  const [schemaTables, setSchemaTables] = useState([]);
  const [schemaLoading, setSchemaLoading] = useState(false);
  // User-declared ("virtual") links. They are not part of introspection — the
  // database does not enforce them — so they arrive on their own request below.
  const [vfkRows, setVfkRows] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set());
  const [filter, setFilter] = useState('');

  // Explorer multi-select → drag payload. An array, not a Set, because the
  // ORDER is meaningful: the first object picked becomes the FROM table and the
  // rest are joined onto it. Declared up here, above the memo that reads it —
  // a dep array runs the moment the hook does, so a useMemo naming state that
  // is declared below it throws on every render (see fnQuery further down).
  const [picked, setPicked] = useState([]);           // [{ key, item }]
  const lastPickRef = useRef(null);                   // index, for shift-extend
  const [dragOver, setDragOver] = useState(false);    // editor is an active drop target

  // Database selector (server-side databases for the active connection)
  const [databases, setDatabases] = useState([]);
  const [selectedDb, setSelectedDb] = useState(null);
  const [dbsFor, setDbsFor] = useState(null);   // the connection whose list of databases has been answered

  // Query history
  const [history, setHistory] = useState([]);
  const [historySearchOpen, setHistorySearchOpen] = useState(false); // search every connection's history
  const [gitOpen, setGitOpen] = useState(false); // git log / show / diff for this script

  // Saved SQL scripts (named, reusable — persisted in the app DB)
  const [scripts, setScripts] = useState([]);
  const [scriptsOpen, setScriptsOpen] = useState(false);

  const viewRef = useRef(null);      // EditorView, for insert-at-cursor + doc swaps
  // A text about to be replaced by the shared one goes to a tab of its own; false if there is no room.
  const keepText = (text) => {
    if (tabs.length >= MAX_TABS) return false;
    setBank((cur) => ({ tabs: [...cur.tabs, { ...blankTab(cur.nextId, text), baseSql: '' }], nextId: cur.nextId + 1 }));
    return true;
  };
  const together = useSharedScript({ connKey, activeId, tabs, viewRef, updateTab, keepText, toast });
  const runRef = useRef(() => {});
  const explainRef = useRef(() => {});
  const formatRef = useRef(() => {});
  // Move line / move statement are bound to fixed chords below. Held in refs so
  // the CodeMirror extension is built once instead of on every keystroke.
  const moveLineRef = useRef(() => {});
  const moveStmtRef = useRef(() => {});
  // Editor shortcuts come from the live, remappable keymap. Only the chords are
  // memo inputs, so the CodeMirror extension is rebuilt when a remap changes
  // one — and not on every render.
  const keymapLive = useKeymap();
  const editorKeys = useMemo(() => [
    ['query.run', runRef], ['query.explain', explainRef], ['query.format', formatRef],
  ].map(([command, ref]) => ({ key: toCodeMirrorKey(chordFor(keymapLive, command)), ref }))
    .filter((b) => b.key), [keymapLive]);
  const scriptsRef = useRef(null);    // scripts dropdown, for outside-click close

  const isSqlite = String(activeConnection?.type || '').toLowerCase().startsWith('sqlite');

  // Effective database to send to the API (undefined for file-based engines).
  const dbArg = useMemo(() => {
    if (!activeConnection) return undefined;
    if (isSqlite) return undefined;
    return selectedDb || activeConnection.database || undefined;
  }, [activeConnection, isSqlite, selectedDb]);

  /* ── persist the open documents (text only, per connection) ──
     sqlBlob is a string, so this only fires when the text actually changed.
     ponytail: writes on every edit — debounce only if huge scripts make
     typing janky (a timer here would drop the last keystrokes on unmount). */
  const sqlBlob = useMemo(
    () => JSON.stringify(tabs.map((t) => (t.scriptId || t.name ? { sql: t.sql, scriptId: t.scriptId, name: t.name } : t.sql))),
    [tabs],
  );
  useEffect(() => {
    if (connId == null) return;
    try { localStorage.setItem(TABS_KEY + connId, sqlBlob); } catch {
      if (toldTabsNotSaved) return;
      toldTabsNotSaved = true;
      toast?.('Editor tabs are not being saved: browser storage is full or blocked', 'error');
    }
  }, [connId, sqlBlob, toast]);

  /* ── load the server-side database list (non-sqlite) ── */
  useEffect(() => {
    if (!activeConnection || isSqlite) { setDatabases([]); setSelectedDb(null); return; }
    let cancelled = false;
    api.listDatabases(activeConnection.id)
      .then((r) => {
        if (cancelled) return;
        const list = (r.success && r.databases) || [];
        setDatabases(list);
        setDbsFor(activeConnection.id);
        // Prefer the connection's own database, else the first real database.
        setSelectedDb(activeConnection.database || list[0] || null);
      })
      .catch(() => { if (!cancelled) { setDatabases([]); setSelectedDb(activeConnection.database || null); setDbsFor(activeConnection.id); } });
    return () => { cancelled = true; };
  }, [activeConnection, isSqlite]);

  /* ── live-schema introspection → autocomplete + explorer ── */
  // Wait until a database has been resolved, but not for ever: Prometheus,
  // Redis and others have no list of databases to choose from.
  const dbKnown = isSqlite || !!dbArg || (dbsFor != null && dbsFor === connId);
  const loadSchema = useCallback(async () => {
    if (!activeConnection) { setSchemaTables([]); return; }
    if (!dbKnown) { setSchemaTables([]); return; }
    setSchemaLoading(true);
    try {
      const r = await api.introspectSchema(activeConnection.id, dbArg);
      setSchemaTables(r.success ? (r.tables || []) : []);
    } catch {
      setSchemaTables([]);
    } finally {
      setSchemaLoading(false);
    }
  }, [activeConnection, dbKnown, dbArg]);

  useEffect(() => { loadSchema(); }, [loadSchema]);

  /* ── virtual links, scoped to (connection, database) like the schema ── */
  useEffect(() => {
    if (!connId) { setVfkRows([]); return undefined; }
    let cancelled = false;
    // Optional call + catch: an older server has no /vfk route, and several
    // tests stub the api module with only the methods they care about. A
    // missing enhancement must never stop the editor mounting.
    Promise.resolve(api.listVirtualFks?.(connId, dbArg || ''))
      .then((r) => { if (!cancelled && r?.success) setVfkRows(r.vfks || []); })
      .catch(() => { /* no virtual links — real foreign keys still complete */ });
    return () => { cancelled = true; };
  }, [connId, dbArg]);

  /* ── query history ── */
  const loadHistory = useCallback(async () => {
    if (!activeConnection) { setHistory([]); return; }
    try {
      const r = await api.listHistory(activeConnection.id);
      setHistory(r.success ? (r.history || []) : []);
    } catch {
      setHistory([]);
    }
  }, [activeConnection]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  /* ── saved SQL scripts ── */
  const loadScripts = useCallback(async () => {
    try {
      const r = await api.listScripts(activeConnection?.id);
      setScripts(r.success ? (r.scripts || []) : []);
    } catch {
      setScripts([]);
    }
  }, [activeConnection]);

  useEffect(() => { loadScripts(); }, [loadScripts]);

  // Close the scripts dropdown on outside click (mirrors the app's menu pattern).
  useEffect(() => {
    if (!scriptsOpen) return undefined;
    const onDown = (e) => { if (scriptsRef.current && !scriptsRef.current.contains(e.target)) setScriptsOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [scriptsOpen]);

  /* ── CodeMirror configuration ── */
  const dialect = useMemo(() => dialectFor(activeConnection?.type), [activeConnection]);
  // Placeholder style differs per engine ($1 / ? / @p1 / :name).
  // From the catalogue, not from the engine's name: Supabase and Neon bind
  // values exactly as PostgreSQL does, and so does QuestDB.
  const wireKind = CATALOG_BY_TYPE[String(activeConnection?.type || '').toLowerCase()]?.kind || null;
  const engineKind = wireKind === 'questdb' ? 'postgres'
    : ['postgres', 'mysql', 'mssql', 'oracle', 'sqlite', 'duckdb'].includes(wireKind) ? wireKind : 'standard';
  // PromQL, Flux, Cypher, …: a colon is no parameter there, and a semicolon ends nothing.
  const notSql = NOT_SQL.has(wireKind);
  const schemaMap = useMemo(() => buildSchemaMap(schemaTables), [schemaTables]);

  // Real + virtual relationships in one model, in the shape virtualLinks.js
  // expects. The FK column lists are forced to arrays first: introspection
  // returns `column`/`refColumn` singular on some engines, and mergeWithReal
  // would read no column pairs at all and drop the relationship silently.
  const linkModel = useMemo(() => {
    const flat = (schemaTables || []).filter((t) => t && t.name).map((t) => ({
      name: t.name,
      schema: t.schema ?? null,
      foreignKeys: (t.foreignKeys || []).map((fk) => ({
        ...fk,
        columns: [].concat(fk.columns ?? fk.column ?? []),
        refColumns: [].concat(fk.refColumns ?? fk.refColumn ?? []),
      })),
    }));
    return mergeWithReal(flat, normalizeVfks(vfkRows));
  }, [schemaTables, vfkRows]);

  // Inspections. Derived during render rather than pushed into state on every
  // keystroke — this is a pure function of the text and the schema, and a
  // setState-in-effect here would re-render on its own output.
  const findings = useMemo(
    () => (notSql ? [] : inspectSql(active.sql, { model: schemaTables.length ? { tables: schemaTables } : null })),
    [active.sql, schemaTables, notSql],
  );
  const findingCounts = useMemo(() => summarize(findings), [findings]);
  const fnDialect = useMemo(() => dialectOf(engineKind), [engineKind]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  // Autocomplete offers function names once you know enough to start typing
  // one. This answers the other question: what is THIS engine's version of it.
  const [functionsOpen, setFunctionsOpen] = useState(false);
  const [fnQuery, setFnQuery] = useState('');
  // Below the state it reads, not above it: a useMemo dependency array is
  // evaluated the moment the hook runs, so naming fnQuery first threw
  // "Cannot access 'fnQuery' before initialization" and the whole tab was blank.
  // The same trap is documented on onChange further up — it is easy to re-make
  // when a memo is added next to its neighbours instead of after its inputs.
  const fnList = useMemo(() => functionsFor(fnDialect, fnQuery), [fnDialect, fnQuery]);

  // Find / replace, scoped to the selection when there is one.
  const [findOpen, setFindOpen] = useState(false);
  const [find, setFind] = useState({ what: '', replaceWith: '', regex: false, caseSensitive: false });
  // Only whether something is selected, not where: the Run button's label is
  // all this drives, and storing the offsets would re-render the whole editor
  // on every arrow key. React bails out when the boolean does not change.
  const [hasSelection, setHasSelection] = useState(false);

  /* ── default schema (MySQL / SQL Server) ──
     Keyed on the catalogue's wire protocol. Matching engine NAMES is what once
     made every Postgres-compatible engine fall through to the wrong branch. */
  const [defaultSchema, setDefaultSchema] = useState('');
  const schemaChoices = useMemo(
    () => defaultSchemaOptions(wireKind, { databases, tables: schemaTables }),
    [wireKind, databases, schemaTables],
  );

  // One accumulating console of every statement error this session. Per-tab
  // results already show the latest failure and then lose it; during a long
  // script the earlier failures are the ones you want to look back at.
  // The log itself is a ring buffer (utils/errorLog.js) so it cannot grow
  // without bound; this state only mirrors it for rendering.
  const errorLogRef = useRef(null);
  if (!errorLogRef.current) errorLogRef.current = createErrorLog({ limit: 200 });
  const [errorEntries, setErrorEntries] = useState([]);
  const [errorsOpen, setErrorsOpen] = useState(false);

  useEffect(() => errorLogRef.current.subscribe(() => {
    setErrorEntries(errorLogRef.current.entries());
  }), []);

  /** Record a failed statement, and explain the vendor code if we know it. */
  const noteError = useCallback((sqlText, error) => {
    errorLogRef.current.record({
      sql: sqlText,
      error,
      connectionName: activeConnection?.name,
      database: dbArg || activeConnection?.database,
    });
  }, [activeConnection, dbArg]);

  // Named parameters (:name). Derived from the text during render; the entered
  // VALUES are state, reconciled so editing the SQL does not lose what you typed.
  const params = useMemo(() => (notSql ? [] : findParams(active.sql)), [active.sql, notSql]);
  const [paramValues, setParamValues] = useState({});

  // Can these results be edited in place? Only when the rows map back to one
  // keyed table — see src/utils/resultEdit.js for every case this refuses.
  const editability = useMemo(
    () => resultEditability(active.sql, active.result?.fields || [], schemaTables),
    [active.sql, active.result, schemaTables],
  );
  const [cellEdit, setCellEdit] = useState(null);   // { row, col, value }
  const [savingCell, setSavingCell] = useState(false);
  // For a production connection: the table whose name was already given, and whether it is being asked.
  const editsOk = useRef(null);
  const askingEdit = useRef(false);
  const paramsKey = params.map((p) => p.name).join(',');
  useEffect(() => {
    setParamValues((prev) => reconcile(findParams(active.sql), prev));
    // Keyed on the NAMES, not the text: re-running on every keystroke would
    // fight the input the user is typing into.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey]);

  // Refactoring. Renaming by find-and-replace either misses the quoted
  // occurrences or corrupts a literal containing the word; this does neither.
  const [refactor, setRefactor] = useState(null); // { name, to, usages }

  // Version control: local history for the saved script, and git commits.
  const [verHistory, setVerHistory] = useState(null); // { versions, scriptId } | null

  // Script debugger. Runs inside a transaction that rolls back unless committed,
  // so stepping through a destructive script is safe to do out of curiosity.
  const [dbg, setDbg] = useState(null);   // the session view from the server
  const [watchText, setWatchText] = useState('');

  const dbgStart = useCallback(async () => {
    if (!activeConnection?.id) { toast?.('Connect to a database first', 'error'); return; }
    if (!active.sql.trim()) { toast?.('Nothing to debug — the editor is empty', 'error'); return; }
    try {
      const r = await api.debugStart({ connectionId: activeConnection.id, sql: active.sql, database: selectedDb || undefined });
      if (r.success) setDbg({ ...r, conn: activeConnection });
      else toast?.(r.error || 'Could not start the debugger', 'error');
    } catch (e) { toast?.(e.message, 'error'); }
  }, [activeConnection, active.sql, selectedDb, toast]);

  const dbgAct = useCallback(async (fn, ...args) => {
    if (!dbg?.id) return;
    try {
      const r = await fn(dbg.id, ...args);
      if (r.success === false) { toast?.(r.error, 'error'); return; }
      setDbg((prev) => ({ ...prev, ...r }));
      if (r.lastStep && !r.lastStep.success) toast?.(r.lastStep.error, 'error');
    } catch (e) { toast?.(e.message, 'error'); }
  }, [dbg, toast]);

  const dbgEnd = useCallback(async (action) => {
    if (!dbg?.id) return;
    // The connection the session was started on, which may not be the one selected now.
    if (action === 'commit' && !(await confirmProduction(dbg.conn, 'commit the changes of this debug session'))) return;
    try {
      const r = await api.debugEnd(dbg.id, action);
      toast?.(`Debug session ${r.action}${r.statementsRun ? ` after ${r.statementsRun} statement(s)` : ''}`,
        action === 'commit' ? 'success' : 'info');
    } catch (e) { toast?.(e.message, 'error'); }
    setDbg(null);
  }, [dbg, toast]);
  const openHistory = useCallback(async () => {
    if (!active.scriptId) { toast?.('Save this script first — history starts at the first save', 'error'); return; }
    try {
      const r = await api.scriptHistory(active.scriptId);
      if (r.success) setVerHistory({ scriptId: active.scriptId, versions: r.versions || [] });
      else toast?.(r.error || 'Could not read the history', 'error');
    } catch (e) { toast?.(e.message, 'error'); }
  }, [active.scriptId, toast]);

  const restoreVersion = useCallback(async (versionId) => {
    try {
      const r = await api.scriptVersion(versionId);
      if (!r.success) { toast?.(r.error, 'error'); return; }
      // Restoring is itself an edit, so the CURRENT text becomes a version on
      // the next save — nothing is lost by looking backwards.
      onChange(r.version.sql);
      setVerHistory(null);
      toast?.('Restored — save to keep it', 'success');
    } catch (e) { toast?.(e.message, 'error'); }
  }, [onChange, toast]);

  const commitToGit = useCallback(async () => {
    const name = active.name || 'untitled';
    try {
      const st = await api.gitStatus();
      if (!st.available) { toast?.(`git is not available: ${st.reason}`, 'error'); return; }
      const r = await api.gitCommit({ name, sql: active.sql, message: `Update ${name}` });
      if (!r.success) { toast?.(r.error, 'error'); return; }
      toast?.(r.committed ? `Committed ${r.file} (${String(r.hash).slice(0, 8)})` : r.reason, r.committed ? 'success' : 'info');
    } catch (e) { toast?.(e.message, 'error'); }
  }, [active.name, active.sql, toast]);

  const wordAtCursor = useCallback(() => {
    const view = viewRef.current;
    if (!view) return '';
    const { from, to } = view.state.selection.main;
    if (from !== to) return view.state.sliceDoc(from, to).trim();
    const line = view.state.doc.lineAt(from);
    const col = from - line.from;
    const text = line.text;
    let a2 = col;
    let b2 = col;
    while (a2 > 0 && /[\w$]/.test(text[a2 - 1])) a2--;
    while (b2 < text.length && /[\w$]/.test(text[b2])) b2++;
    return text.slice(a2, b2);
  }, []);

  const openRefactor = useCallback(() => {
    const name = wordAtCursor();
    if (!name) { toast?.('Put the cursor on a table or column name first', 'error'); return; }
    setRefactor({ name, to: name, usages: usageLines(active.sql, name) });
  }, [wordAtCursor, active.sql, toast]);

  const doRename = useCallback(() => {
    if (!refactor?.to?.trim() || refactor.to === refactor.name) { setRefactor(null); return; }
    const r = renameIdentifier(active.sql, refactor.name, refactor.to);
    onChange(r.sql);
    toast?.(`Renamed ${r.count} occurrence${r.count === 1 ? '' : 's'} of ${refactor.name}`, 'success');
    setRefactor(null);
  }, [refactor, active.sql, onChange, toast]);

  const doExtractCte = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const r = extractCte(active.sql, from, to, 'extracted');
    if (!r.ok) { toast?.(r.reason, 'error'); return; }
    onChange(r.sql);
    toast?.('Extracted into a CTE named "extracted"', 'success');
  }, [active.sql, onChange, toast]);

  /**
   * Complete "o." as the columns of whatever table the alias o refers to.
   *
   * @codemirror/lang-sql completes `table.` only when the text before the dot
   * is the real table name, so in `SELECT o.| FROM orders o` it offers nothing
   * — which is exactly the moment you want it. This resolves the alias
   * against the statement as typed (utils/sqlAliases.js) and offers that
   * table's columns.
   *
   * Registered through the language's data facet, NOT through autocompletion's
   * `override`: override REPLACES every source, which would silently kill table
   * and keyword completion. This runs alongside them and returns null whenever
   * the caret is not after a known alias, leaving the built-in behaviour alone.
   */
  const aliasCompletion = useCallback((ctx) => {
    const before = ctx.matchBefore(/[\w$]*/);
    if (!ctx.explicit && before && before.from === before.to) return null;

    const typedFrom = before ? before.from : ctx.pos;
    const hit = aliasContext(ctx.state.doc.toString(), typedFrom);
    if (!hit) return null;

    // schemaMap is keyed as buildSchemaMap built it; try the plain name, the
    // qualified name and a lower-cased fallback before giving up.
    const cols = schemaMap[hit.table]
      || schemaMap[`${hit.schema || ''}.${hit.table}`]
      || schemaMap[String(hit.table).toLowerCase()];
    if (!cols || !cols.length) return null;

    return {
      from: typedFrom,
      options: cols.map((c) => ({
        label: typeof c === 'string' ? c : c.label,
        type: 'property',
        detail: hit.table,
      })),
    };
  }, [schemaMap]);

  /**
   * Identifier completion: tables and columns, ranked.
   *
   * This replaces @codemirror/lang-sql's own schema source (the `schema` option
   * is deliberately not passed below), because three things it does not do were
   * all wanted at once:
   *
   *   · "sfu" has to find select_from_users — the acronym match people expect
   *     from an IDE, scored by utils/editorCommands.js so it is testable.
   *   · `INSERT INTO t SET …` has no FROM clause, so nothing else can tell you
   *     which table's columns belong there.
   *   · a table literally named "order" must sit above the ORDER keyword.
   *     lang-sql gives keywords boost -1, so every identifier here is given a
   *     positive boost and lands above all of them.
   *
   * Registered through the language data facet, alongside the keyword source
   * and aliasCompletion. NOT through autocompletion's `override`, which
   * replaces every source at once.
   *
   * (Declared below the candidate list it reads.)
   */

  // Built once per schema, not once per keystroke: on a 1000-table database
  // this list is tens of thousands of entries, and rebuilding it inside the
  // completion source made every typed character allocate the lot.
  const allCandidates = useMemo(
    () => Object.entries(schemaMap).flatMap(([table, cols]) => [
      { label: table, type: 'type' },
      ...cols.map((c) => ({ label: c, type: 'property', detail: table })),
    ]),
    [schemaMap],
  );

  const identifierCompletion = useCallback((ctx) => {
    const before = ctx.matchBefore(/[\w$]*/);
    if (!ctx.explicit && before && before.from === before.to) return null;
    const typed = before ? ctx.state.sliceDoc(before.from, before.to) : '';
    const from = before ? before.from : ctx.pos;
    const doc = ctx.state.doc.toString();

    // `table.` — the alias case belongs to aliasCompletion, so defer to it
    // rather than answering twice and listing every column twice.
    // Only the last stretch before the caret: an end-anchored regex over the
    // whole document would be re-scanned on every keystroke of a long script.
    const dotted = /([\w$]+)\s*\.\s*[\w$]*$/.exec(ctx.state.sliceDoc(Math.max(0, ctx.pos - 128), ctx.pos));
    let candidates;
    if (dotted) {
      if (aliasContext(doc, from)) return null;
      const cols = schemaMap[dotted[1]] || schemaMap[String(dotted[1]).toLowerCase()];
      if (!cols) return null;
      candidates = cols.map((c) => ({ label: c, type: 'property', detail: dotted[1] }));
    } else {
      const setTable = insertSetTable(doc, from);
      const cols = setTable && (schemaMap[setTable] || schemaMap[String(setTable).toLowerCase()]);
      candidates = cols
        ? cols.map((c) => ({ label: c, type: 'property', detail: setTable }))
        : allCandidates;
    }
    if (!candidates.length) return null;

    const idQuote = dialect?.spec?.identifierQuotes?.[0] || '"';
    const ranked = rankCompletions(typed, candidates).slice(0, 80);
    // Nothing matched: return null rather than an empty list, so the keyword
    // source still gets to answer.
    if (!ranked.length) return null;
    return {
      from,
      options: ranked.map((o, i) => ({
        label: o.label,
        type: o.type,
        detail: o.detail,
        // Above every keyword (-1) and in the order fuzzyScore put them. Capped
        // so the 80th suggestion is still boosted, never pushed below a keyword.
        boost: Math.max(1, 80 - i),
        ...(/^[A-Za-z_][\w$]*$/.test(o.label)
          ? {}
          : { apply: idQuote + o.label + (idQuote === '[' ? ']' : idQuote) }),
      })),
      // Already scored and ordered here; CodeMirror's own filter would re-rank
      // them and throw the "order" fix away.
      filter: false,
    };
  }, [schemaMap, allCandidates, dialect]);

  /**
   * After `JOIN `, offer the tables actually RELATED to the ones already in the
   * statement, each with its ON clause attached.
   *
   * Virtual links count as relationships here, exactly as real foreign keys do
   * (that is the whole gate): a schema whose relations live in the ORM rather
   * than in the database otherwise forced the user to retype every join from
   * memory. They are LABELLED virtual in the detail line, because the database
   * will not stop a query that joins on one wrongly — that difference is worth
   * seeing at the moment the join is written, not when the numbers look odd.
   *
   * Registered through the language data facet like the two sources above, so
   * the plain table list still answers alongside it.
   */
  const joinCompletion = useCallback((ctx) => {
    const before = ctx.matchBefore(/[\w$]*/);
    const from = before ? before.from : ctx.pos;
    // Only the short stretch before the word being typed — an end-anchored scan
    // of the whole document on every keystroke is what the other sources avoid.
    if (!/\bjoin\s+$/i.test(ctx.state.sliceDoc(Math.max(0, from - 24), from))) return null;

    // Scope to the statement being typed. A previous statement's tables are not
    // in this join's scope, and offering one produces an ON clause that names a
    // table the query never mentions.
    const head = ctx.state.sliceDoc(0, from);
    const present = parseAliases(head.slice(head.lastIndexOf(';') + 1));
    if (!present.length) return null;
    const have = new Set(present.map((p) => p.table.toLowerCase()));

    // SQL is case-insensitive about identifiers; linksFor matches names exactly,
    // so "FROM Orders" has to be resolved back to the model's own spelling.
    const spelling = new Map(linkModel.map((t) => [t.name.toLowerCase(), t.name]));

    // ponytail: linksFor walks the whole model per table in the FROM, so this is
    // O(tables × FKs) per keystroke — fine for the handful of tables a statement
    // names, but index the links by table if a 1000-table schema makes it drag.
    const seen = new Set();
    const options = [];
    for (const p of present) {
      const real = spelling.get(p.table.toLowerCase());
      if (!real) continue;
      const { outgoing, incoming } = linksFor(real, linkModel);
      const reachable = [
        ...outgoing.map((link) => ({ link, target: link.toTable })),
        ...incoming.map((link) => ({ link, target: link.fromTable })),
      ];
      for (const { link, target } of reachable) {
        if (have.has(String(target).toLowerCase())) continue; // already in the FROM
        const on = joinCondition(link, activeConnection?.type);
        const key = `${target}\u0000${on}`;
        if (seen.has(key)) continue; // the same pair reached from both ends
        seen.add(key);
        options.push({
          label: target,
          type: 'type',
          apply: `${target} ON ${on}`,
          detail: `${link.virtual ? 'virtual link' : 'foreign key'} · ${link.fromTable}.${link.fromColumn} → ${link.toTable}.${link.toColumn}`,
          // Above every plain table identifierCompletion offers (max boost 80):
          // a related table is a better guess than an alphabetical neighbour.
          boost: 90,
        });
      }
    }
    return options.length ? { from, options } : null;
  }, [linkModel, activeConnection]);

  // Snippets by their shortcut: the word their form calls "Type this".
  const engine = activeConnection?.type || null;
  const snippetCompletion = useMemo(() => ifNotIn(['String', 'QuotedIdentifier', 'LineComment', 'BlockComment'], (ctx) => {
    const word = ctx.matchBefore(/[\w$]+/);
    if (!word || ctx.state.sliceDoc(word.from - 1, word.from) === '.') return null;
    return {
      from: word.from,
      validFor: /^[\w$]*$/,
      options: snippetsFor(engine, allSnippets()).map((s) => ({
        label: s.prefix, detail: s.label, type: 'text', apply: snippet(editorSnippet(s.body)),
      })),
    };
  }), [engine]);

  const extensions = useMemo(() => {
    const sqlLang = sql({ dialect, upperCaseKeywords: true });
    return [
    sqlLang,
    sqlLang.language.data.of({ autocomplete: aliasCompletion }),
    sqlLang.language.data.of({ autocomplete: identifierCompletion }),
    sqlLang.language.data.of({ autocomplete: joinCompletion }),
    sqlLang.language.data.of({ autocomplete: snippetCompletion }),
    EditorView.lineWrapping,
    EditorView.updateListener.of((u) => {
      if (!u.selectionSet && !u.docChanged) return;
      const { from, to } = u.state.selection.main;
      setHasSelection(from !== to);
    }),
    Prec.highest(keymap.of([
      ...editorKeys.map(({ key, ref }) => ({
        key, preventDefault: true, run: () => { ref.current(); return true; },
      })),
      // Fixed chords, not remappable ones: these match every other editor, and
      // the remappable keymap (utils/keymap.js) is another agent's file.
      { key: 'Alt-ArrowUp', preventDefault: true, run: () => { moveLineRef.current(-1); return true; } },
      { key: 'Alt-ArrowDown', preventDefault: true, run: () => { moveLineRef.current(1); return true; } },
      { key: 'Shift-Alt-ArrowUp', preventDefault: true, run: () => { moveStmtRef.current(-1); return true; } },
      { key: 'Shift-Alt-ArrowDown', preventDefault: true, run: () => { moveStmtRef.current(1); return true; } },
    ])),
    together.extension,
    ];
  }, [dialect, editorKeys, aliasCompletion, identifierCompletion, joinCompletion, snippetCompletion, together.extension]);

  // The editor is the single source of truth for the ACTIVE tab's text.
  const readDoc = useCallback(() => viewRef.current?.state.doc.toString() ?? '', []);

  // Swap the mounted editor's document without remounting it. Annotated as an
  // external change so CodeMirror does not echo it back through onChange —
  // that echo would otherwise land in whichever tab we just switched away from.
  const setDoc = useCallback((text, edited) => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: edited ? [] : [ExternalChange.of(true)],
      });
    }
  }, []);

  const onCreateEditor = useCallback((view) => { viewRef.current = view; }, []);

  /**
   * Save one edited result cell.
   *
   * Updates the row through the same api.updateRow the data grid uses, then
   * patches the local buffer rather than re-running the query — re-running
   * would reorder or drop the row under the user mid-edit.
   */
  // Given the row itself: its place on screen is not its place in the result once the result is sorted.
  const saveCell = useCallback(async (row, col, raw) => {
    const tabId = activeId;
    // The grid only renders for the ACTIVE tab, so its result is the right one.
    const tab = active;
    const rows = tab?.result?.rows;
    if (!row || !rows?.includes(row) || !editability.editable) { setCellEdit(null); return; }

    const pk = pkFor(row, editability.pkCols);
    if (!pk) { toast('That row has no usable primary key value', 'error'); setCellEdit(null); return; }

    const value = coerceValue(raw);
    if (String(row[col] ?? '') === String(value ?? '')) { setCellEdit(null); return; }

    // The question takes the focus from the cell, which would save a second time.
    if (askingEdit.current) return;
    const key = `${activeConnection.id}.${dbArg}.${editability.schema}.${editability.table}`;
    if (editsOk.current !== key) {
      askingEdit.current = true;
      const ok = await confirmProduction(activeConnection, `edit rows in ${editability.table}`);
      askingEdit.current = false;
      if (!ok) { setCellEdit(null); return; }
      editsOk.current = key;
    }
    setSavingCell(true);
    try {
      const r = await api.updateRow(activeConnection.id, {
        database: dbArg || undefined,
        schema: editability.schema,
        table: editability.table,
        pk,
        changes: { [col]: value },
      });
      if (r?.success) {
        const next = rows.slice();
        next[rows.indexOf(row)] = { ...row, [col]: value };
        updateTab(tabId, { result: { ...tab.result, rows: next } });
        toast('Row updated', 'success');
      } else {
        toast(`Update failed: ${r?.error || 'error'}`, 'error');
      }
    } catch (e) {
      toast(`Update failed: ${e.message}`, 'error');
    } finally {
      setSavingCell(false);
      setCellEdit(null);
    }
  }, [activeId, active, editability, activeConnection, dbArg, updateTab, toast]);

  // Insert text at the current cursor (schema explorer → editor). Not annotated:
  // onChange writes it into the active tab like any other edit.
  const insertAtCursor = useCallback((text) => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length } });
    view.focus();
  }, []);

  // Insert at an arbitrary offset — the position a drop landed on, which is not
  // where the caret was. Clamped, because posAtCoords can answer past the end.
  const insertAt = useCallback((pos, text) => {
    const view = viewRef.current;
    if (!view) return;
    const at = Math.max(0, Math.min(pos ?? view.state.selection.main.from, view.state.doc.length));
    view.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      scrollIntoView: true,
    });
    view.focus();
  }, []);

  // Replace the active tab's document. `clean` marks the text as loaded from
  // somewhere else (script, history, file, table peek): no dirty dot, and the tab
  // is no longer the saved script it was — only `meta` can say which it is now,
  // or Save would write this text over that script.
  const setEditor = useCallback((text, clean, meta) => {
    if (!clean && together.viewOnly) return; // someone else's shared text, to look at
    setDoc(text, !clean);
    updateTab(activeId, { ...(clean ? { sql: text, baseSql: text, scriptId: null, name: null } : { sql: text }), ...(meta || {}) });
  }, [setDoc, updateTab, activeId, together.viewOnly]);

  /* ── editor commands (src/utils/editorCommands.js does the deciding) ── */

  // Replace the whole document in one transaction and put the caret back.
  // Not annotated as an external change: this IS the user's edit, so it should
  // flow through onChange and land in the tab like any other.
  const applyDoc = useCallback((text, caret) => {
    const view = viewRef.current;
    if (!view) { setEditor(text); return; }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      ...(caret == null ? {} : { selection: { anchor: Math.max(0, Math.min(caret, text.length)) } }),
      scrollIntoView: true,
    });
    view.focus();
  }, [setEditor]);

  const doMoveLine = useCallback((dir) => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const pos = view.state.selection.main.head;
    const line = view.state.doc.lineAt(pos);
    const r = moveLine(doc, line.number - 1, dir);
    if (r.doc === doc) return;
    // The caret follows the text, keeping its column — otherwise holding the
    // chord down moves the line once and then moves whatever is under it.
    applyDoc(r.doc, lineStart(r.doc, r.newLineIndex) + (pos - line.from));
  }, [applyDoc]);

  const doMoveStatement = useCallback((dir) => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const r = moveStatement(doc, view.state.selection.main.head, dir);
    if (r.doc === doc) return;
    applyDoc(r.doc, r.newOffset);
  }, [applyDoc]);

  useEffect(() => { moveLineRef.current = doMoveLine; moveStmtRef.current = doMoveStatement; });

  /**
   * Replace inside the selection, or across the script when nothing is selected.
   *
   * The scope is whatever is selected RIGHT NOW, read from the view rather than
   * from state, because clicking into the Find box does not change the editor's
   * selection but a stale copy of it would.
   */
  const doReplace = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const sel = view.state.selection.main;
    const scoped = sel.from !== sel.to;
    const range = scoped ? { from: sel.from, to: sel.to } : { from: 0, to: doc.length };
    const r = replaceInRange(doc, range, find.what, find.replaceWith, find);
    if (r.error) { toast(`Not a valid regular expression: ${r.error}`, 'error'); return; }
    if (!r.count) { toast('Nothing matched', 'info'); return; }
    applyDoc(r.doc, range.from);
    toast(`Replaced ${r.count} ${r.count === 1 ? 'match' : 'matches'} ${scoped ? 'in the selection' : 'in the script'}`, 'success');
  }, [find, applyDoc, toast]);

  /**
   * Turn a string literal pasted out of Java/C#/Python back into plain SQL.
   *
   * Scoped to the selection when there is one, so a single pasted line inside a
   * longer script can be cleaned without touching the rest.
   */
  const doUnquote = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const { from, to } = view.state.selection.main;
    const target = from === to ? doc : doc.slice(from, to);
    const cleaned = unquoteCode(target);
    if (cleaned === target) {
      toast('That is not a string literal pasted from code — nothing to clean up', 'info');
      return;
    }
    if (from === to) applyDoc(cleaned, cleaned.length);
    else {
      view.dispatch({ changes: { from, to, insert: cleaned }, selection: { anchor: from + cleaned.length } });
      view.focus();
    }
    toast('Turned the pasted literal back into SQL', 'success');
  }, [applyDoc, toast]);

  /**
   * Insert a snippet at the cursor.
   *
   * Inserted at the cursor rather than replacing the document: a snippet is
   * something you add to what you are writing, and replacing the tab would
   * throw away the statement above it.
   */
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const insertSnippet = useCallback((chosen, values) => {
    const view = viewRef.current;
    // No editor view yet (a tab that has not mounted): append rather than lose
    // the snippet entirely.
    if (!view) {
      const { text } = expand(chosen.body, values);
      setEditor(readDoc() ? `${readDoc()}\n\n${text}` : text);
      return;
    }
    const at = view.state.selection.main;
    // The first blank is selected and Tab moves to the next.
    snippet(editorSnippet(chosen.body, values))(view, null, at.from, at.to);
    view.focus();
    setSnippetsOpen(false);
  }, [readDoc, setEditor]);

  /* ── tab strip actions ── */
  const selectTab = (id) => {
    if (id === activeId) return;
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    setDoc(t.sql);
    setBank(() => ({ activeId: id }));
  };

  const addTab = (text = '', meta) => {
    if (tabs.length >= MAX_TABS) { toast(`Tab limit reached (${MAX_TABS})`, 'error'); return; }
    setDoc(text);
    setBank((cur) => {
      // Seed the identity at creation: the new id is only known inside this
      // updater, so patching the tab afterwards would target the previous one.
      const t = { ...blankTab(cur.nextId, text), ...(meta || {}) };
      return { tabs: [...cur.tabs, t], activeId: t.id, nextId: cur.nextId + 1 };
    });
  };

  const closeTab = (id) => {
    const doomed = tabs.find((t) => t.id === id);
    // Don't leave a query running for a tab nobody can see any more.
    if (doomed?.cancelToken) api.cancelQuery(doomed.cancelToken).catch(() => {});
    const idx = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    if (!rest.length) { // closing the last tab leaves one empty tab, never zero
      setDoc('');
      setBank((cur) => ({ tabs: [blankTab(cur.nextId)], activeId: cur.nextId, nextId: cur.nextId + 1 }));
      return;
    }
    const nextActive = id === activeId ? rest[Math.min(idx, rest.length - 1)] : active;
    if (nextActive.id !== activeId) setDoc(nextActive.sql);
    setBank(() => ({ tabs: rest, activeId: nextActive.id }));
  };

  // Loading saved SQL: reuse the active tab unless it holds unsaved edits.
  const openSql = (text, meta) => {
    const dirty = active.sql !== active.baseSql && active.sql.trim() !== '';
    if (dirty && tabs.length < MAX_TABS) addTab(text, meta);
    else setEditor(text, true, meta);
  };

  /* ── execute ── */
  const runQuery = useCallback(async (override) => {
    const tabId = activeId; // the tab that STARTED this run owns every write below
    // Root guard: cancelToken is per-tab, so a second run would overwrite the
    // first one's token (orphaning it) and clear `running` early. Every entry
    // point routes through here — Run, Mod-Enter, the explorer ▶, runAll.
    if (active.running) { toast('A query is already running in this tab', 'error'); return; }
    // With a selection, ONLY the selection runs. The failure this closes: you
    // highlight one statement of a migration to check it, press Run, and the
    // nineteen below it go too.
    const q = typeof override === 'string'
      ? override.trim()
      : textToRun(readDoc(), viewRef.current?.state.selection.main);
    if (!activeConnection) { toast('Connect to a database first (Databases tab)', 'error'); return; }
    if (!q) { toast('Enter SQL to execute', 'error'); return; }

    // The inspector already found these; until now it only coloured them while
    // the statement ran anyway. A DELETE with no WHERE is the one case where a
    // warning after the fact is worth nothing, so it stops here instead.
    // Narrow on purpose — see DESTRUCTIVE_IDS — because a confirmation shown
    // on every run is a confirmation nobody reads.
    // DELIMITER is a client command, not SQL: a driver rejects it with a syntax
    // error. Any dump or stored-procedure script pasted in will contain it, so
    // it is removed here and the body re-split on plain semicolons.
    const delim = stripDelimiters(q);
    if (delim.changed) {
      toast(`Removed DELIMITER (client command, not SQL) \u2014 ran the body as ${delim.delimiter ? 'one statement' : 'written'}`, 'info');
    }
    const sqlToRun = delim.changed ? delim.sql : q;

    const risks = destructiveRisks(sqlToRun);
    if (risks.length) {
      const ok = await askConfirm({
        title: risks.length === 1 ? 'This statement is destructive' : `${risks.length} destructive statements`,
        message: `${describeRisks(risks)}

Run against "${activeConnection.name}" anyway?`,
        confirmLabel: 'Run anyway',
        danger: true,
      });
      if (!ok) { toast('Cancelled', 'info'); return; }
    }

    const cancelToken = crypto.randomUUID();
    updateTab(tabId, {
      running: true, cancelToken, error: null, cancelNote: null, result: null,
      explainResult: null, stmtResults: null, outputTab: 'results', sortCol: null, sortDir: 'asc',
    });

    const t0 = performance.now();
    try {
      // Rewrite :name into the engine's placeholder and send the values
      // separately, so a value containing a quote is data rather than syntax.
      const bound = notSql ? { sql: sqlToRun, params: [], missing: [] } : bindParams(sqlToRun, Object.fromEntries(
        Object.entries(paramValues).map(([k, v]) => [k, coerceValue(v)]),
      ), engineKind);
      if (bound.missing.length) {
        toast(`Fill in the parameter${bound.missing.length === 1 ? '' : 's'}: ${bound.missing.join(', ')}`, 'error');
        updateTab(tabId, { running: false, cancelToken: null });
        return;
      }
      const r = await api.executeQuery(activeConnection.id, bound.sql, {
        ...(dbArg ? { database: dbArg } : {}), cancelToken, params: bound.params,
      });
      const clientMs = Math.round(performance.now() - t0);
      if (r.success) {
        const rows = r.rows || [];
        const rowCount = r.rowCount != null ? r.rowCount : rows.length;
        const ms = typeof r.ms === 'number' ? r.ms : clientMs;
        updateTab(tabId, { result: { rows, fields: fieldNames(r), rowCount, ms } });
        toast(`${rowCount} row(s) · ${ms} ms`, 'success');
        // A CREATE/DROP/ALTER just invalidated the object list: the explorer and
        // autocomplete would otherwise keep offering a table that no longer
        // exists until someone noticed the refresh button.
        if (isDdl(sqlToRun)) loadSchema();
        api.recordHistory({ connectionId: activeConnection.id, sql: q, database: dbArg || null, ms, rowCount, success: true })
          .then(loadHistory).catch(() => {});
      } else if (r.cancelled) {
        updateTab(tabId, { cancelNote: 'Query cancelled' });
        api.recordHistory({ connectionId: activeConnection.id, sql: q, database: dbArg || null, ms: clientMs, rowCount: 0, success: false })
          .then(loadHistory).catch(() => {});
        toast('Query cancelled', 'info');
      } else {
        updateTab(tabId, { error: r.error || 'Query failed' });
        noteError(q, r.error || 'Query failed');
        api.recordHistory({ connectionId: activeConnection.id, sql: q, database: dbArg || null, ms: clientMs, rowCount: 0, success: false })
          .then(loadHistory).catch(() => {});
        toast('Query failed', 'error');
      }
    } catch (err) {
      updateTab(tabId, { error: err.message });
      // A thrown error (a dropped connection, a driver exception) is still a
      // failed statement. Without this it set the tab error and never reached
      // the console, so the panel was missing exactly the failures that are
      // hardest to reproduce.
      noteError(q, err.message);
      toast(`Error: ${err.message}`, 'error');
    } finally {
      updateTab(tabId, { running: false, cancelToken: null });
    }
  }, [activeConnection, activeId, active.running, toast, dbArg, loadHistory, loadSchema, readDoc, updateTab, engineKind, notSql, paramValues, noteError]);

  /* ── EXPLAIN ── */
  const runExplain = useCallback(async (analyze = false) => {
    const tabId = activeId;
    if (active.explaining) { toast('An EXPLAIN is already running in this tab', 'error'); return; }
    const q = readDoc().trim();
    if (!activeConnection) { toast('Connect to a database first (Databases tab)', 'error'); return; }
    if (!q) { toast('Enter SQL to explain', 'error'); return; }

    updateTab(tabId, { explaining: true, error: null, explainResult: null });
    try {
      const r = await api.explainQuery(activeConnection.id, q, { analyze, ...(dbArg ? { database: dbArg } : {}) });
      if (r.success) {
        const tree = Array.isArray(r.planTree) && r.planTree.length ? r.planTree : null;
        updateTab(tabId, {
          // `actual` distinguishes measured numbers from the planner's guesses.
          explainResult: { text: explainText(r), tree, actual: !!r.actual },
          explainView: tree ? 'tree' : 'text',
          outputTab: 'explain',
        });
      } else {
        updateTab(tabId, { error: r.error || 'EXPLAIN failed', outputTab: 'results' });
        toast('EXPLAIN failed', 'error');
      }
    } catch (err) {
      updateTab(tabId, { error: err.message, outputTab: 'results' });
      toast(`Error: ${err.message}`, 'error');
    } finally {
      updateTab(tabId, { explaining: false });
    }
  }, [activeConnection, activeId, active.explaining, toast, dbArg, readDoc, updateTab]);

  /* ── run every statement in the editor, one result tab each ── */
  const selectStmt = (i) => {
    const s = stmtResults?.[i];
    if (!s) return;
    updateTab(activeId, {
      activeStmt: i, result: s.result, error: s.error,
      explainResult: null, outputTab: 'results', sortCol: null, sortDir: 'asc',
    });
  };

  const runAll = useCallback(async () => {
    const tabId = activeId;
    const full = readDoc().trim();
    if (!activeConnection) { toast('Connect to a database first (Databases tab)', 'error'); return; }
    if (!full) { toast('Enter SQL to execute', 'error'); return; }
    const stmts = notSql ? [full] : splitScript(full, wireKind);
    // One (or zero) statements → behave exactly like Run.
    if (stmts.length <= 1) { runQuery(); return; }

    updateTab(tabId, {
      running: true, error: null, cancelNote: null, result: null,
      explainResult: null, stmtResults: null, outputTab: 'results', sortCol: null, sortDir: 'asc',
    });

    const collected = [];
    let wasCancelled = false;
    for (const stmt of stmts) {
      const t0 = performance.now();
      try {
        const cancelToken = crypto.randomUUID();
        updateTab(tabId, { cancelToken });
        const r = await api.executeQuery(activeConnection.id, stmt, { ...(dbArg ? { database: dbArg } : {}), cancelToken });
        const clientMs = Math.round(performance.now() - t0);
        if (r.success) {
          const rows = r.rows || [];
          const rowCount = r.rowCount != null ? r.rowCount : rows.length;
          const ms = typeof r.ms === 'number' ? r.ms : clientMs;
          collected.push({ sql: stmt, result: { rows, fields: fieldNames(r), rowCount, ms }, error: null });
        } else if (r.cancelled) {
          collected.push({ sql: stmt, result: null, error: null });
          wasCancelled = true;
          break; // remaining statements skipped
        } else {
          collected.push({ sql: stmt, result: null, error: r.error || 'Query failed' });
          noteError(stmt, r.error || 'Query failed');
        }
      } catch (err) {
        collected.push({ sql: stmt, result: null, error: err.message });
        noteError(stmt, err.message);
      }
    }
    // Point the grid at the first statement's outcome.
    updateTab(tabId, {
      running: false, cancelToken: null, stmtResults: collected, activeStmt: 0,
      result: collected[0].result, error: collected[0].error,
      cancelNote: wasCancelled ? 'Query cancelled (remaining statements skipped)' : null,
    });

    const okCount = collected.filter((c) => c.result).length;
    // Same reason as the single-statement path: a script is where DDL usually
    // lives, so this is the case that most needs the object list refreshed.
    if (isDdl(full)) loadSchema();
    api.recordHistory({ connectionId: activeConnection.id, sql: full, database: dbArg || null, ms: null, rowCount: null, success: !wasCancelled && okCount === collected.length })
      .then(loadHistory).catch(() => {});
    if (wasCancelled) toast('Query cancelled (remaining statements skipped)', 'info');
    else toast(`${okCount}/${collected.length} statement(s) succeeded`, okCount === collected.length ? 'success' : 'error');
  }, [activeConnection, activeId, toast, dbArg, runQuery, loadHistory, loadSchema, readDoc, updateTab, noteError, notSql, wireKind]);

  // Fire-and-forget: the running /api/query request resolves on its own with
  // cancelled:true. The token comes from the tab on screen, so a cancel can
  // never reach a query another tab started.
  const cancelRun = () => {
    if (active.cancelToken) api.cancelQuery(active.cancelToken).catch(() => {});
  };

  /* ── saved-script actions ── */
  /**
   * Open a .sql file from disk into a tab.
   *
   * "Saved scripts" stores scripts in the app database, which is a different
   * thing from the .sql files that live in a repo next to the code they belong
   * to. The CLI could already read one; the editor could not.
   */
  const openSqlFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      openSql(text, { name: file.name.replace(/\.sql$/i, '') });
      toast?.(`Opened ${file.name}`, 'success');
    };
    reader.onerror = () => toast?.(`Could not read ${file.name}`, 'error');
    reader.readAsText(file);
  };

  /** Write the active tab to a .sql file. */
  const saveSqlFile = () => {
    const text = active.sql;
    if (!text.trim()) { toast?.('Nothing to save — the editor is empty', 'error'); return; }
    const blob = new Blob([text], { type: 'application/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a2 = document.createElement('a');
    a2.href = url;
    a2.download = `${(active.name || 'query').replace(/[^\w.-]+/g, '_')}.sql`;
    document.body.appendChild(a2);
    a2.click();
    a2.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  // A tab that came from a saved script is saved back into it (the server keeps the
  // old text as a version); `asCopy` asks for a name and leaves that script alone.
  const saveCurrentScript = async (asCopy) => {
    const sqlNow = readDoc();
    if (!sqlNow.trim()) { toast('Nothing to save — editor is empty', 'error'); return; }
    const done = (r, patch) => {
      if (!r.success) { toast(r.error || 'Save failed', 'error'); return; }
      toast('Script saved', 'success');
      setScriptsOpen(false);
      updateTab(activeId, { baseSql: sqlNow, ...patch });
      loadScripts();
    };
    try {
      if (!asCopy && active.scriptId) {
        // Looked up now, and by name too: it may have been deleted, or the number may be
        // another server's (tabs travel with a workspace). Then it is not this tab's to change.
        const list = await api.listScripts(activeConnection?.id);
        if (!list.success) { done(list); return; }
        if (list.scripts.some((s) => s.id === active.scriptId && s.name === active.name)) {
          done(await api.updateScript(active.scriptId, { sql: sqlNow }));
          return;
        }
      }
      const name = await askText({ title: 'Save script as', placeholder: 'e.g. Monthly revenue', confirmLabel: 'Save' });
      if (!name || !name.trim()) return;
      const r = await api.saveScript({ name: name.trim(), sql: sqlNow, connectionId: activeConnection?.id });
      done(r, { scriptId: r.id ?? null, name: name.trim() });
    } catch (e) { toast(e.message, 'error'); }
  };

  const loadScript = (s) => {
    setScriptsOpen(false);
    // Carry the script's identity so History and Commit know what this tab is.
    openSql(s.sql || '', { scriptId: s.id, name: s.name });
    viewRef.current?.focus();
  };

  // Files in the git folder, read each time the menu opens: a pull can add some
  // while the app is running.
  const [gitFiles, setGitFiles] = useState([]);
  useEffect(() => {
    if (!scriptsOpen) return undefined;
    let live = true;
    (async () => {
      try {
        const r = await api.gitFiles();
        if (live) setGitFiles(r.files || []);
      } catch { if (live) setGitFiles([]); }
    })();
    return () => { live = false; };
  }, [scriptsOpen]);

  const openGitScript = async (name) => {
    setScriptsOpen(false);
    try {
      const r = await api.gitFile(name);
      if (!r.success) { toast(r.error || 'Could not read that file', 'error'); return; }
      // Named after the file, so Git history and Commit mean that file.
      openSql(r.content, { scriptId: null, name });
      viewRef.current?.focus();
    } catch (e) { toast(e.message, 'error'); }
  };

  const removeScript = async (e, s) => {
    e.stopPropagation();
    const r = await api.deleteScript(s.id);
    if (r.success) { toast('Script deleted', 'info'); loadScripts(); }
    else toast(r.error || 'Delete failed', 'error');
  };

  // Keep the keymap handlers pointed at the latest closures.
  useEffect(() => { runRef.current = runQuery; explainRef.current = runExplain; });

  /* ── toolbar actions ── */
  const handleCopy = () => {
    if (!sqlText.trim()) return;
    navigator.clipboard?.writeText(sqlText);
    toast('SQL copied', 'info');
  };

  const handleClear = () => {
    setDoc('');
    updateTab(activeId, {
      sql: '', baseSql: '', result: null, explainResult: null,
      error: null, cancelNote: null, stmtResults: null, outputTab: 'results',
      scriptId: null, name: null,
    });
  };

  // Pretty-print via the shared, literal-safe formatter (src/utils/sqlFormat.js).
  const formatSQL = () => {
    const src = readDoc();
    if (!src.trim()) return;
    setEditor(formatSql(src));
  };
  useEffect(() => { formatRef.current = formatSQL; });

  const exportCSV = () => {
    if (!result) return;
    downloadBlob(`query-results-${stamp()}.csv`, rowsToCsv(result.fields, sortedRows, loadCsvOptions()), 'text/csv;charset=utf-8');
    toast('Exported CSV', 'success');
  };
  const exportJSON = () => {
    if (!result) return;
    downloadBlob(`query-results-${stamp()}.json`, JSON.stringify(sortedRows, null, 2), 'application/json');
    toast('Exported JSON', 'success');
  };
  const exportExcel = () => {
    if (!result) return;
    exportRowsToExcel(result.fields, sortedRows, `query-results-${stamp()}.xls`);
    toast('Exported Excel', 'success');
  };

  const exportXML = () => {
    if (!result) return;
    downloadBlob(`query-results-${stamp()}.xml`, rowsToXml(result.fields, sortedRows), 'application/xml');
    toast('Exported XML', 'success');
  };
  /**
   * Export EVERY row the query returns, not just the ones loaded here.
   *
   * The exporters above serialise `sortedRows` — the result already in memory,
   * which the row limit has capped. This re-runs the query on the server and
   * streams it to disk a page at a time, so the size of the export stops being
   * bounded by what the tab can hold.
   */
  const [exporting, setExporting] = useState(null);   // bytes written so far
  const exportAll = async (format) => {
    const sqlNow = readDoc().trim();
    if (!sqlNow || !activeConnection) return;
    const dbArg = selectedDb || undefined;

    // Ask first: "this is 4.2 million rows" is the difference between a
    // deliberate export and an accidental one.
    const est = await api.exportEstimate(activeConnection.id, { sql: sqlNow, database: dbArg });
    if (est?.success && est.rows > 100000) {
      const memoryNote = canStreamToDisk()
        ? 'It will be written straight to the file you pick.'
        : 'This browser cannot stream to disk, so it will be held in memory first — it may be slow.';
      if (!window.confirm(`Export ${est.rows.toLocaleString()} rows as ${format.toUpperCase()}?

${memoryNote}`)) return;
    }

    setExporting(0);
    try {
      const res = await api.exportStream(activeConnection.id, {
        sql: sqlNow, database: dbArg, format, filename: `query-results-${stamp()}`, csv: loadCsvOptions(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast(err.error || `Export failed (${res.status})`, 'error');
        return;
      }
      // Tracked locally as well as in state: the state value inside this
      // closure is the one captured at render, so it would report 0.
      let bytes = 0;
      const out = await saveResponseToFile(res, {
        onProgress: (n) => { bytes = n; setExporting(n); },
      });
      if (out.cancelled) return;
      // Whether it streamed is worth saying: the fallback path really did hold
      // the file in memory, and the user should know which one they got.
      toast(out.streamed
        ? `Exported ${humanBytes(bytes)} straight to disk`
        : `Exported ${format.toUpperCase()} (held in memory — this browser cannot stream to disk)`,
      'success');
    } catch (err) {
      toast(`Export failed: ${err.message}`, 'error');
    } finally {
      setExporting(null);
    }
  };

  const exportParquet = () => {
    if (!result) return;
    try {
      downloadBlob(`query-results-${stamp()}.parquet`, rowsToParquet(result.fields, sortedRows), 'application/octet-stream');
      toast('Exported Parquet', 'success');
    } catch (err) {
      toast(`Parquet export failed: ${err.message}`, 'error');
    }
  };

  /* ── sortable grid ── */
  const toggleSort = (col) => {
    if (sortCol === col) updateTab(activeId, { sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
    else updateTab(activeId, { sortCol: col, sortDir: 'asc' });
  };

  const sortedRows = useMemo(() => {
    if (!result) return [];
    if (!sortCol) return result.rows;
    const rows = [...result.rows];
    rows.sort((a, b) => {
      const av = a[sortCol]; const bv = b[sortCol];
      if (av == null && bv == null) return 0;
      if (av == null) return sortDir === 'asc' ? -1 : 1;
      if (bv == null) return sortDir === 'asc' ? 1 : -1;
      const an = Number(av); const bn = Number(bv);
      let cmp;
      if (!Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== '') cmp = an - bn;
      else cmp = String(av).localeCompare(String(bv));
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return rows;
  }, [result, sortCol, sortDir]);

  // The script editor works on the last result, also after this tab is left.
  useEffect(() => { if (result) setQueryResults(sortedRows); }, [result, sortedRows, setQueryResults]);

  const planMax = useMemo(() => planMaxCost(explainResult?.tree || []), [explainResult]);

  /* ── schema explorer ── */
  const toggleTable = (name) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  const peekTable = (t) => {
    const q = peekQuery(wireKind, t, defaultSchema);
    setEditor(q, true);
    runQuery(q);
  };

  const filteredTables = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return schemaTables;
    return schemaTables.filter((t) => t.name.toLowerCase().includes(f));
  }, [schemaTables, filter]);

  /* ── explorer selection → drag payload (utils/objectDrag.js decides the SQL) ── */

  // The rows exactly as the panel paints them, so a shift-click can extend over
  // a range the user can actually see.
  const explRows = useMemo(() => {
    const out = [];
    for (const t of filteredTables) {
      out.push({
        key: `t:${t.schema || ''}.${t.name}`,
        item: { type: 'table', schema: t.schema, name: t.name, columns: t.columns, foreignKeys: t.foreignKeys },
      });
      if (expanded.has(t.name)) {
        for (const c of t.columns || []) {
          out.push({
            key: `c:${t.schema || ''}.${t.name}.${c.name}`,
            item: { type: 'column', schema: t.schema, table: t.name, name: c.name },
          });
        }
      }
    }
    return out;
  }, [filteredTables, expanded]);

  const pickedKeys = useMemo(() => new Set(picked.map((p) => p.key)), [picked]);
  const explIndex = useMemo(() => new Map(explRows.map((r, i) => [r.key, i])), [explRows]);

  /** Ctrl/Cmd-click toggles one row; Shift-click adds everything back to the last. */
  const pickRow = useCallback((index, e) => {
    const row = explRows[index];
    if (!row) return;
    setPicked((prev) => {
      if (e.shiftKey && lastPickRef.current != null) {
        const from = Math.min(lastPickRef.current, index);
        const to = Math.max(lastPickRef.current, index);
        const have = new Set(prev.map((p) => p.key));
        return [...prev, ...explRows.slice(from, to + 1).filter((r) => !have.has(r.key))];
      }
      return prev.some((p) => p.key === row.key)
        ? prev.filter((p) => p.key !== row.key)
        : [...prev, row];
    });
    lastPickRef.current = index;
  }, [explRows]);

  /**
   * Start a drag. Dragging a row that is part of the selection drags the whole
   * selection; dragging anything else drags just that row and leaves the
   * selection alone — the behaviour every file manager has.
   *
   * text/plain is set too, so dropping into another application (or a target
   * that has never heard of this app) still yields something sensible.
   */
  const startObjectDrag = useCallback((row) => (e) => {
    const items = (pickedKeys.has(row.key) ? picked.map((p) => p.item) : [row.item]);
    e.dataTransfer.setData(DRAG_MIME, serializeSelection(items));
    e.dataTransfer.setData('text/plain', sqlForDrop(items, { kind: wireKind, mode: 'names' }));
    e.dataTransfer.effectAllowed = 'copy';
  }, [picked, pickedKeys, wireKind]);

  /** The keyboard-reachable half of the gesture: drag-only is unusable for some. */
  const addPicked = useCallback((mode) => {
    const text = sqlForDrop(picked.map((p) => p.item), { kind: wireKind, mode });
    if (!text) return;
    insertAtCursor(text);
    toast(`Added ${picked.length} object${picked.length === 1 ? '' : 's'} to the editor`, 'success');
  }, [picked, wireKind, insertAtCursor, toast]);

  // Only our own payload is intercepted. CodeMirror already moves a dragged text
  // selection within the document, and hijacking that would turn dragging a word
  // across a line into a quoted identifier.
  const isObjectDrag = (e) => Array.from(e.dataTransfer?.types || []).includes(DRAG_MIME);

  const onEditorDragOver = useCallback((e) => {
    if (!isObjectDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  }, []);

  const onEditorDrop = useCallback((e) => {
    if (!isObjectDrag(e)) return;
    e.preventDefault();
    setDragOver(false);
    // The custom type first; text/plain is the fallback for the hosts that drop
    // unknown MIME types on the way across a window boundary, and parseSelection
    // reads a bare name out of it.
    const items = parseSelection(e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain'));
    if (!items.length) return;
    const view = viewRef.current;
    // An empty tab gets a statement you can run; an occupied one gets names,
    // because then you are dropping into a SELECT list you already started.
    const mode = (view ? view.state.doc.toString() : readDoc()).trim() ? 'names' : 'select';
    const text = sqlForDrop(items, { kind: wireKind, mode });
    if (!text) return;
    insertAt(dropOffset(view, e), text);
    toast(`Inserted ${items.length} object${items.length === 1 ? '' : 's'}`, 'success');
  }, [wireKind, readDoc, insertAt, toast]);

  const loadHistoryEntry = (entry) => {
    openSql(entry.sql || '');
    viewRef.current?.focus();
  };

  const clearHistory = async () => {
    if (!activeConnection) return;
    try {
      await api.clearHistory(activeConnection.id);
      setHistory([]);
      toast('History cleared', 'info');
    } catch (err) {
      toast(`Error: ${err.message}`, 'error');
    }
  };

  const cmTheme = theme === 'dark' ? oneDark : 'light';
  const dialectLabel = String(activeConnection?.type || 'sql').toLowerCase();

  /* ─────────────────────────── render ─────────────────────────── */
  return (
    <div className={styles.workspaceWrapper}>
      {/* ── Left: live schema explorer ── */}
      <div className={styles.leftSidebar}>
        <div className={styles.sidebarHeader}>
          <ListTree size={13} /> Schema Explorer
          <button
            className={`btn btn-ghost ${styles.iconBtn}`}
            onClick={loadSchema}
            title="Refresh schema"
            disabled={!activeConnection || schemaLoading}
            style={{ marginLeft: 'auto' }}
          >
            {schemaLoading ? <Loader size={13} className={styles.spin} /> : <RefreshCw size={13} />}
          </button>
        </div>

        {activeConnection && schemaTables.length > 0 && (
          <div className={styles.filterRow}>
            <Search size={12} className={styles.filterIcon} />
            <input
              className={styles.filterInput}
              placeholder={`Filter ${schemaTables.length} tables...`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              spellCheck="false"
            />
          </div>
        )}

        <div className={styles.sidebarContent}>
          {!activeConnection && (
            <div className={styles.sideQuiet}>No connection.</div>
          )}
          {activeConnection && schemaLoading && schemaTables.length === 0 && (
            <div className={styles.emptyState}><Loader size={18} className={styles.spin} /><span>Loading schema…</span></div>
          )}
          {activeConnection && !schemaLoading && schemaTables.length === 0 && (
            <div className={styles.emptyState}><Database size={18} /><span>No tables found.</span></div>
          )}
          {filteredTables.map((t) => {
            const open = expanded.has(t.name);
            const tKey = `t:${t.schema || ''}.${t.name}`;
            const tRow = explRows[explIndex.get(tKey)];
            return (
              <div key={`${t.schema}.${t.name}`} className={styles.explTable}>
                <div
                  className={styles.explTableHeader}
                  draggable
                  onDragStart={tRow ? startObjectDrag(tRow) : undefined}
                  style={pickedKeys.has(tKey) ? PICKED_STYLE : undefined}
                  title={`${t.name} — drag into the editor, or Ctrl/Cmd-click to select several`}
                  onClick={(e) => {
                    // Ctrl/Cmd/Shift is the selection gesture; a plain click still
                    // expands, which is what every existing user expects.
                    if (e.ctrlKey || e.metaKey || e.shiftKey) pickRow(explIndex.get(tKey), e);
                    else toggleTable(t.name);
                  }}
                >
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <Database size={12} color="var(--text-dim)" />
                  <span className={styles.explTableName}>{t.name}</span>
                  <span className={styles.explCount}>{(t.columns || []).length}</span>
                  <button
                    type="button"
                    className={`btn btn-ghost ${styles.iconBtn}`}
                    title={running ? 'A query is already running' : 'SELECT * (run)'}
                    disabled={running}
                    onClick={(e) => { e.stopPropagation(); peekTable(t); }}
                  >
                    <Play size={11} />
                  </button>
                </div>
                {open && (t.columns || []).map((c) => {
                  const cKey = `c:${t.schema || ''}.${t.name}.${c.name}`;
                  const cRow = explRows[explIndex.get(cKey)];
                  return (
                  <div
                    key={c.name}
                    className={styles.explCol}
                    draggable
                    onDragStart={cRow ? startObjectDrag(cRow) : undefined}
                    style={pickedKeys.has(cKey) ? PICKED_STYLE : undefined}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey || e.shiftKey) pickRow(explIndex.get(cKey), e);
                      else insertAtCursor(c.name);
                    }}
                    title="Click to insert · drag into the editor · Ctrl/Cmd-click to select several"
                  >
                    <span className={styles.explColName}>
                      {c.isPk && <span className={styles.pkTag}>PK</span>}
                      {c.name}
                    </span>
                    <span className={styles.explColType}>{c.type}</span>
                  </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {picked.length > 0 && (
          <div className={styles.filterRow} style={{ gap: 6, flexWrap: 'wrap' }} aria-label="Selected objects">
            <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{picked.length} selected</span>
            <button type="button" className="btn btn-ghost" style={SEL_BTN} onClick={() => addPicked('select')}>
              Add SELECT
            </button>
            <button type="button" className="btn btn-ghost" style={SEL_BTN} onClick={() => addPicked('names')}>
              Add names
            </button>
            <button type="button" className="btn btn-ghost" style={SEL_BTN} aria-label="Clear selection" onClick={() => setPicked([])}>
              <X size={11} />
            </button>
          </div>
        )}
      </div>

      {/* ── Center: editor + output ── */}
      <div className={styles.container}>
        {!activeConnection && (
          <div className={styles.noConnState}>
            <Database size={44} strokeWidth={1.25} />
            <div className={styles.noConnTitle}>No connection</div>
            <p className={styles.noConnText}>Connect to a database to write and run SQL queries.</p>
            <button className="btn btn-primary" onClick={() => setActiveTab('database')}>
              <Plug size={14} /> Open Databases
            </button>
          </div>
        )}
        {activeConnection && (
        <>
        <div className={styles.toolbar}>
          <div className={styles.toolbarGroup}>
            {running ? (
              <button type="button" className={`btn ${styles.tbBtn}`} style={{ color: 'var(--tint-red-text)' }} onClick={cancelRun} title="Cancel the running query">
                <X size={14} /> Cancel
              </button>
            ) : (
              <button
                type="button"
                className={`btn btn-primary ${styles.tbBtn}`}
                onClick={() => runQuery()}
                title={hasSelection
                  ? 'Run ONLY the selected SQL'
                  : 'Run the whole editor — select some SQL to run just that'}
              >
                <Play size={14} /> {hasSelection ? 'Run selection' : 'Run'}
              </button>
            )}
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={runAll} disabled={running} title="Run every statement in the editor as a script">
              <PlaySquare size={14} /> <span className={styles.btnLabel}>Run all</span>
            </button>
          </div>
          <span className={styles.toolbarDivider} />
          <div className={styles.toolbarGroup}>
            {/* Inspections: mistakes that are still valid SQL, so nothing else
                in the stack will complain about them. */}
            <button
              type="button"
              className={`btn ${styles.tbBtn}`}
              onClick={() => { setErrorsOpen((v) => !v); setFunctionsOpen(false); setInspectorOpen(false); }}
              title="Every statement error this session"
            >
              <Bug size={14} /> <span className={styles.btnLabel}>Errors</span>
              {errorEntries.length > 0 && (
                <span className={styles.refactorCount}>{summarizeErrors(errorEntries).total}</span>
              )}
            </button>
            <button
              type="button"
              className={`btn ${styles.tbBtn}`}
              onClick={() => { setFunctionsOpen((v) => !v); setInspectorOpen(false); setErrorsOpen(false); }}
              title="Function reference for this engine"
            >
              <FunctionSquare size={14} /> <span className={styles.btnLabel}>Functions</span>
            </button>
            <button
              type="button"
              className={`btn ${styles.tbBtn}`}
              onClick={() => { setInspectorOpen((v) => !v); setFunctionsOpen(false); setErrorsOpen(false); }}
              title={findings.length
                ? `${findingCounts.error} error(s), ${findingCounts.warning} warning(s), ${findingCounts.info} note(s)`
                : 'No problems found in this script'}
              style={findingCounts.error ? { color: 'var(--tint-red-text)' } : undefined}
            >
              <ShieldAlert size={14} />
              <span className={styles.btnLabel}>
                {findings.length ? `${findings.length} issue${findings.length === 1 ? '' : 's'}` : 'No issues'}
              </span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={dbgStart}
              title="Step through this script inside a transaction that rolls back unless you commit">
              <Bug size={14} /> <span className={styles.btnLabel}>Debug</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={openRefactor}
              title="Rename the identifier at the cursor everywhere in this script (skips comments and string literals)">
              <Pencil size={14} /> <span className={styles.btnLabel}>Rename</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={doExtractCte}
              title="Turn the selected sub-SELECT into a named WITH clause">
              <Scissors size={14} /> <span className={styles.btnLabel}>Extract CTE</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={openHistory}
              title="Every earlier version of this saved script">
              <HistoryIcon size={14} /> <span className={styles.btnLabel}>History</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={commitToGit}
              title="Commit this script to the SQL git repository">
              <GitCommitVertical size={14} /> <span className={styles.btnLabel}>Commit</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => setGitOpen(true)}
              title="See this script at any commit, compare it with the editor, or restore it">
              <GitCommitVertical size={14} /> <span className={styles.btnLabel}>Git log</span>
            </button>
          </div>
          <span className={styles.toolbarDivider} />
          <div className={styles.toolbarGroup}>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => runExplain(false)} disabled={explaining} title="Show the query execution plan">
              {explaining ? <Loader size={14} className={styles.spin} /> : <Zap size={14} />}
              <span className={styles.btnLabel}>Explain</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => runExplain(true)}
              disabled={explaining}
              title="Actual plan: RUNS the query and reports measured rows and timings, not estimates">
              {explaining ? <Loader size={14} className={styles.spin} /> : <Zap size={14} />}
              <span className={styles.btnLabel}>Analyze</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => sqlText.trim() ? setAiExplainOpen(true) : toast('Write some SQL to explain', 'error')} title="Explain this SQL in plain English (AI)">
              <Sparkles size={14} /> <span className={styles.btnLabel}>AI Explain</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => sqlText.trim() ? setTranslateOpen(true) : toast('Write a query to translate', 'error')} title="Translate this query for another database">
              <Languages size={14} /> <span className={styles.btnLabel}>Translate</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => setSnippetsOpen(true)} title="Insert a snippet">
              <Code2 size={14} /> <span className={styles.btnLabel}>Snippets</span>
            </button>
            <button type="button" className={`btn ${styles.tbBtn}`} onClick={formatSQL} title="Format SQL">
              <FileText size={14} /> <span className={styles.btnLabel}>Format</span>
            </button>
            <button
              type="button"
              className={`btn ${styles.tbBtn}`}
              onClick={() => setFindOpen((v) => !v)}
              title="Find and replace — inside the selection when there is one. Also moves lines and statements."
            >
              <Replace size={14} /> <span className={styles.btnLabel}>Find</span>
            </button>
            <button
              type="button"
              className={`btn ${styles.tbBtn}`}
              onClick={doUnquote}
              title={'Clean up SQL pasted out of code: "SELECT * " + "FROM t" becomes plain SQL'}
            >
              <Quote size={14} /> <span className={styles.btnLabel}>Unquote</span>
            </button>
          </div>
          <span className={styles.toolbarDivider} />
          <div className={styles.toolbarGroup}>
            <button type="button" className={`btn ${styles.tbIconBtn}`} onClick={handleCopy} title="Copy SQL"><Copy size={14} /></button>
            <button type="button" className={`btn ${styles.tbIconBtn}`} onClick={handleClear} title="Clear editor and results"><Trash2 size={14} /></button>
            <div className={styles.scriptsWrap} ref={scriptsRef}>
              <button type="button" className={`btn ${styles.tbBtn}`} onClick={() => setScriptsOpen((o) => !o)} title="Saved scripts">
                <FolderOpen size={14} /> <span className={styles.btnLabel}>Scripts</span>
                {scripts.length > 0 && <span className={styles.countBadge}>{scripts.length}</span>}
              </button>
              {scriptsOpen && (
                <div className={styles.scriptsMenu}>
                  <button type="button" className={styles.scriptSave} onClick={() => saveCurrentScript()}>
                    <Save size={13} /> {active.scriptId ? `Save changes to “${active.name}”` : 'Save to the app database…'}
                  </button>
                  {active.scriptId && (
                    <button type="button" className={styles.scriptSave} onClick={() => saveCurrentScript(true)}>
                      <Copy size={13} /> Save as a new script…
                    </button>
                  )}
                  <label className={styles.scriptSave} title="Open a .sql file from disk">
                    <FolderOpen size={13} /> Open a .sql file…
                    <input type="file" accept=".sql,text/plain" style={{ display: 'none' }}
                      onChange={(e) => { openSqlFile(e.target.files?.[0]); setScriptsOpen(false); e.target.value = ''; }} />
                  </label>
                  <button type="button" className={styles.scriptSave}
                    onClick={() => { saveSqlFile(); setScriptsOpen(false); }}>
                    <Download size={13} /> Download as .sql
                  </button>
                  {scripts.length === 0 ? (
                    <div className={styles.scriptEmpty}>No saved scripts yet.</div>
                  ) : (
                    scripts.map((s) => (
                      <div key={s.id} className={styles.scriptItem} onClick={() => loadScript(s)} title={s.sql}>
                        <FileText size={12} />
                        <span className={styles.scriptName}>{s.name}</span>
                        <button type="button" className={styles.scriptDelete} onClick={(e) => removeScript(e, s)} title="Delete script">
                          <X size={12} />
                        </button>
                      </div>
                    ))
                  )}
                  {gitFiles.length > 0 && (
                    <>
                      <div className={styles.scriptEmpty}>In the git folder</div>
                      {gitFiles.map((name) => (
                        <button type="button" key={name} className={styles.scriptSave} onClick={() => openGitScript(name)}>
                          <GitCommitVertical size={13} /> <span className={styles.scriptName}>{name}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className={styles.toolbarRight}>
            {!isSqlite && databases.length > 0 && (
              <select
                className="select"
                value={selectedDb || ''}
                onChange={(e) => setSelectedDb(e.target.value)}
                title="Database"
              >
                {databases.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            )}
            {/* Default schema. Offered only where the engine has the concept
                this client can honour: MySQL, where schema and database are the
                same thing, and SQL Server, where they are not. */}
            {schemaChoices.length > 0 && (
              <select
                className="select"
                value={defaultSchema}
                onChange={(e) => {
                  setDefaultSchema(e.target.value);
                  // In MySQL the schema IS the database, so the two controls are
                  // one knob and must not drift apart.
                  if (wireKind === 'mysql' && e.target.value) setSelectedDb(e.target.value);
                }}
                title="Default schema: tables in it are written unqualified, others get their schema prefix"
                aria-label="Default schema"
              >
                <option value="">(no default schema)</option>
                {schemaChoices.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
            <span className={styles.hint}>⌘/Ctrl+Enter to run</span>
          </div>
        </div>

        <div className={styles.editorPane}>
          <div className={`${styles.paneHeader} ${styles.paneHeaderTabs}`}>
            {/* Query tabs — one editor document each, shared connection */}
            <div className={styles.tabStrip}>
              {tabs.map((t, i) => (
                <div key={t.id} className={`${styles.qtab} ${t.id === activeId ? styles.qtabActive : ''}`}>
                  <button
                    type="button"
                    className={styles.qtabPick}
                    onClick={() => selectTab(t.id)}
                    title={t.sql ? t.sql.slice(0, 200) : 'Empty query'}
                  >
                    {t.running || t.explaining
                      ? <Loader size={10} className={styles.spin} />
                      : <span className={`${styles.qtabDot} ${t.sql !== t.baseSql ? styles.qtabDirty : ''}`} />}
                    <span className={styles.qtabName}>{tabLabel(t.sql, i)}</span>
                  </button>
                  <button type="button" className={styles.qtabClose} onClick={() => closeTab(t.id)} title="Close tab">
                    <X size={11} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={styles.qtabAdd}
                onClick={() => addTab()}
                title="New query tab"
                disabled={tabs.length >= MAX_TABS}
              >
                <Plus size={13} />
              </button>
            </div>
            <div className={styles.paneHeaderRight}>
              {alsoOpen.length > 0 && (
                <span className={styles.connName} role="status">
                  <Users size={12} style={{ verticalAlign: -2 }} /> <span>Also has this script open:</span> {alsoOpen.join(', ')}
                </span>
              )}
              {together.here && (
                <span className={styles.connName} role="status">
                  <span>{!together.joined ? 'Joining…'
                    : !together.online ? 'Connection lost. What you type is kept and sent when it is back.'
                      : together.viewOnly ? 'Typing together: view only'
                        : `Typing together (${together.count} here)`}</span>
                </span>
              )}
              {together.available && active.scriptId && (
                <button type="button" className={`btn ${styles.tbBtn}`} onClick={together.here ? together.stop : () => together.start(active)}
                  title="Everyone who chooses this for this saved script sees one text and can type in it. Saving works as before.">
                  {together.here ? 'Stop typing together' : 'Type together'}
                </button>
              )}
              <span className={styles.connName}>{activeConnection.name}</span>
              <span className={styles.dialectBadge}>{ENGINE_LABELS[dialectLabel] || dialectLabel}</span>
            </div>
          </div>
          <div
            className={styles.editorHost}
            data-testid="editor-drop"
            onDragOver={onEditorDragOver}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
            onDrop={onEditorDrop}
            style={dragOver ? DROP_ACTIVE_STYLE : { position: 'relative' }}
          >
            {/* The affordance: without it a drag over a plain text area gives no
                sign it will be accepted, and people drop into the void. */}
            {dragOver && <div style={DROP_HINT_STYLE}>Drop to insert SQL</div>}
            {(() => {
              const editor = {
                onChange, onCreateEditor, extensions, theme: cmTheme, height: '100%', className: styles.cm,
                placeholder: notSql ? 'Write a query, then Run (⌘/Ctrl+Enter)…' : 'Write SQL, then Run (⌘/Ctrl+Enter)…',
                basicSetup: { lineNumbers: true, foldGutter: false, highlightActiveLine: true, autocompletion: true },
              };
              return together.viewing
                ? <SharedCodeMirror key="together" read={together.read} readOnly={together.viewOnly} {...editor} />
                : <CodeMirror key="own" value={sqlText} {...editor} />;
            })()}
          </div>
        </div>

        <div className={styles.outputPane}>
          {stmtResults && stmtResults.length > 1 && (
            <div className={styles.stmtTabRow}>
              <span className={styles.stmtTabLabel}>Statements</span>
              {stmtResults.map((s, i) => (
                <button
                  type="button"
                  key={i}
                  className={`${styles.stmtTab} ${activeStmt === i ? styles.stmtTabActive : ''} ${s.error ? styles.stmtTabErr : ''}`}
                  onClick={() => selectStmt(i)}
                  title={s.sql}
                >
                  {i + 1}{s.error ? ' failed' : ''}
                </button>
              ))}
            </div>
          )}
          <div className={styles.outputHeader}>
            <div className={styles.tabRow}>
              <button
                type="button"
                className={`${styles.tabChip} ${outputTab === 'results' ? styles.tabChipActive : ''}`}
                onClick={() => updateTab(activeId, { outputTab: 'results' })}
              >
                <Database size={12} /> Results
              </button>
              <button
                type="button"
                className={`${styles.tabChip} ${outputTab === 'explain' ? styles.tabChipActive : ''}`}
                onClick={() => updateTab(activeId, { outputTab: 'explain' })}
                disabled={!explainResult}
              >
                <Zap size={12} /> Explain
              </button>
              <button
                type="button"
                className={`${styles.tabChip} ${outputTab === 'chart' ? styles.tabChipActive : ''}`}
                onClick={() => updateTab(activeId, { outputTab: 'chart' })}
                disabled={!result || result.rows.length === 0}
              >
                <BarChart3 size={12} /> Chart
              </button>
            </div>
            <div className={styles.outputMeta}>
              {outputTab === 'results' && result && (
                <span className={styles.metaText}>
                  <Clock size={11} /> {result.rowCount} row(s) · {result.ms} ms · {result.fields.length} col(s)
                </span>
              )}
              {outputTab === 'results' && result && result.rows.length > 0 && (
                <span className={styles.exportBtns}>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={exportCSV} title="Export CSV"><Download size={13} /> CSV</button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={exportJSON} title="Export JSON"><FileJson size={13} /> JSON</button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={exportExcel} title="Export Excel"><Download size={13} /> Excel</button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={exportXML} title="Export XML"><Download size={13} /> XML</button>
                  {/* Everything above exports the rows already loaded here.
                      This one re-runs the query on the server and streams the
                      whole result to disk, so the row limit stops being the
                      ceiling on what can be exported. */}
                  <button
                    type="button"
                    className={`btn btn-ghost ${styles.iconBtn}`}
                    onClick={() => exportAll('csv')}
                    disabled={exporting !== null}
                    title="Re-run the query and stream every row to a file"
                  >
                    <Download size={13} /> {exporting !== null ? `Exporting ${humanBytes(exporting)}…` : 'All rows'}
                  </button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={exportParquet} title="Export Parquet — columnar, for DuckDB / Spark / pandas"><Download size={13} /> Parquet</button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn}`} onClick={() => setShowReport(true)} title="Printable report"><FileText size={13} /> Report</button>
                  <CsvOptions floating />
                </span>
              )}
              {outputTab === 'results' && result?.rows?.length > 0 && (
                <span className={styles.editState} data-on={editability.editable ? 'yes' : 'no'}
                  title={editability.editable
                    ? `Double-click a cell to edit. Rows are identified by ${editability.pkCols.join(', ')}.`
                    : editability.reason}>
                  {editability.editable ? `Editable · ${editability.table}` : 'Read-only results'}
                </span>
              )}
              {outputTab === 'results' && result?.rows?.length > 0 && editability.editable && (
                <span className={styles.planKind}>Double-click a cell to edit</span>
              )}
              {outputTab === 'explain' && explainResult && (
                <span className={styles.planKind} data-actual={explainResult.actual ? 'yes' : 'no'}>
                  {explainResult.actual
                    ? 'Actual plan — measured rows and timings'
                    : 'Estimated plan — the planner’s guesses, nothing was executed'}
                </span>
              )}
              {outputTab === 'explain' && explainResult?.tree && (
                <span className={styles.exportBtns}>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn} ${explainView === 'tree' ? styles.viewToggleActive : ''}`} onClick={() => updateTab(activeId, { explainView: 'tree' })} title="Visual plan tree">Tree</button>
                  <button type="button" className={`btn btn-ghost ${styles.iconBtn} ${explainView === 'text' ? styles.viewToggleActive : ''}`} onClick={() => updateTab(activeId, { explainView: 'text' })} title="Raw plan text">Text</button>
                </span>
              )}
            </div>
          </div>

          <div className={styles.outputBody}>
            {error && (
              <div className={styles.errorNotice}>
                <AlertTriangle size={13} />
                <span><strong>Error:</strong> {error}</span>
              </div>
            )}

            {outputTab === 'chart' ? (
              result && result.rows.length > 0 ? (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 8px 0' }}>
                    <button
                      type="button"
                      className="btn"
                      title="Pin this query to the connection's dashboard as an auto-refreshing panel"
                      onClick={async () => {
                        if (!activeConnection) { toast?.('Connect to a database first', 'error'); return; }
                        const title = await askText({ title: 'Pin to dashboard', message: 'Panel title for the dashboard:', defaultValue: 'My panel', confirmLabel: 'Pin' });
                        if (!title) return;
                        try {
                          const key = `bbf_dash_${activeConnection.id}`;
                          const panels = JSON.parse(localStorage.getItem(key) || '[]');
                          panels.push({ id: crypto.randomUUID(), title, sql: sqlText, chartType: 'bar', xKey: '', yKey: '', refreshSec: 30 });
                          localStorage.setItem(key, JSON.stringify(panels));
                          toast?.(`Pinned "${title}" — see Databases → Dashboard`, 'success');
                        } catch { toast?.('Could not pin the panel', 'error'); }
                      }}
                    >
                      <BarChart3 size={13} /> Pin to dashboard
                    </button>
                  </div>
                  <ResultChart rows={result.rows} fields={result.fields} />
                </div>
              ) : (
                <div className={styles.emptyState}><BarChart3 size={20} /><span>Run a query to chart its results.</span></div>
              )
            ) : outputTab === 'explain' ? (
              explainResult ? (
                explainResult.tree && explainView === 'tree' ? (
                  <div className={styles.planTree}>
                    {explainResult.tree.map((n, i) => <PlanNode key={i} node={n} depth={0} maxCost={planMax} />)}
                  </div>
                ) : (
                  <pre className={styles.explainBox}>{explainResult.text}</pre>
                )
              ) : (
                <div className={styles.emptyState}><Zap size={20} /><span>Run EXPLAIN to see the query plan.</span></div>
              )
            ) : result ? (
              result.rows.length > 0 ? (
                <div className={styles.resultScroll}>
                  <table className={styles.resultTable}>
                    <thead>
                      <tr>
                        <th className={styles.rowNumHead}>#</th>
                        {result.fields.map((f) => (
                          <th key={f} onClick={() => toggleSort(f)} className={styles.sortable}>
                            {f}
                            <span className={styles.sortIcon}>{sortCol === f ? (sortDir === 'asc' ? '▲' : '▼') : ''}</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sortedRows.map((row, i) => (
                        <tr key={i}>
                          <td className={styles.rowNum}>{i + 1}</td>
                          {result.fields.map((f) => {
                            const txt = cellText(row[f]);
                            const canEditCell = editability.editable
                              && editableColumns(result.fields, editability.pkCols).includes(f);
                            const editing = cellEdit && cellEdit.row === row && cellEdit.col === f;

                            if (editing) {
                              return (
                                <td key={f} className={styles.editingCell}>
                                  <input
                                    autoFocus
                                    className={styles.cellInput}
                                    value={cellEdit.value}
                                    disabled={savingCell}
                                    onChange={(e) => setCellEdit((c) => ({ ...c, value: e.target.value }))}
                                    onBlur={() => saveCell(row, f, cellEdit.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') { e.preventDefault(); saveCell(row, f, cellEdit.value); }
                                      if (e.key === 'Escape') { e.preventDefault(); setCellEdit(null); }
                                    }}
                                  />
                                </td>
                              );
                            }
                            return (
                              <td
                                key={f}
                                title={canEditCell
                                  ? `${txt == null ? 'NULL' : txt}

Double-click to edit`
                                  : (txt == null ? 'NULL' : txt)}
                                className={canEditCell ? styles.editableCell : undefined}
                                onDoubleClick={canEditCell
                                  ? () => setCellEdit({ row, col: f, value: row[f] == null ? '' : String(row[f]) })
                                  : undefined}
                              >
                                {txt == null ? <span className={styles.nullCell}>NULL</span> : txt}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className={styles.emptyState}><Database size={20} /><span>Query executed successfully. No rows returned.</span></div>
              )
            ) : cancelNote ? (
              <div className={styles.emptyState}><X size={20} /><span>{cancelNote}</span></div>
            ) : (
              <div className={styles.emptyState}><Play size={20} /><span>Run a query to see results here.</span></div>
            )}
          </div>
        </div>
        </>
        )}
      </div>

        {params.length > 0 && (
          <div className={styles.paramBar}>
            <span className={styles.paramLabel}>
              Parameter{params.length === 1 ? '' : 's'}
            </span>
            {params.map((prm) => (
              <label key={prm.name} className={styles.paramField}>
                <span className={styles.paramName}>:{prm.name}</span>
                <input
                  value={paramValues[prm.name] ?? ''}
                  onChange={(e) => setParamValues((v) => ({ ...v, [prm.name]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') runQuery(); }}
                  placeholder="value"
                  aria-label={`Value for ${prm.name}`}
                />
              </label>
            ))}
            <span className={styles.paramHint}>
              Sent as bind values, not pasted in. Quote a value to keep it text (&apos;0123&apos;);
              NULL, true and false are recognised.
            </span>
          </div>
        )}

        {dbg && (
          <div className={styles.debugger}>
            <div className={styles.dbgHead}>
              <strong>Debugging</strong>
              <span className={styles.dbgPos}>
                statement {Math.min(dbg.cursor + 1, dbg.total)} of {dbg.total}
              </span>
              <span className={styles.dbgState} data-s={dbg.state}>{dbg.state}</span>
              <button type="button" className={styles.dbgBtn} onClick={() => dbgAct(api.debugStep)}
                disabled={dbg.state === 'finished'}>Step</button>
              <button type="button" className={styles.dbgBtn} onClick={() => dbgAct(api.debugRun)}
                disabled={dbg.state === 'finished'}>Run to breakpoint</button>
              <span className={styles.dbgSpacer} />
              <button type="button" className={styles.dbgCommit} onClick={() => dbgEnd('commit')}>
                Commit
              </button>
              <button type="button" className={styles.dbgBtn} onClick={() => dbgEnd('rollback')}>
                Discard
              </button>
            </div>

            <div className={styles.dbgCols}>
              <div className={styles.dbgList}>
                {dbg.statements.map((st) => (
                  <div key={st.index}
                    className={`${styles.dbgStmt} ${st.index === dbg.cursor ? styles.dbgStmtNext : ''}`}>
                    <button type="button"
                      className={`${styles.dbgBp} ${st.breakpoint ? styles.dbgBpOn : ''}`}
                      title={st.breakpoint ? 'Remove breakpoint' : 'Break before this statement'}
                      onClick={() => dbgAct(api.debugBreakpoint, st.index, !st.breakpoint)}>
                      ●
                    </button>
                    <span className={styles.dbgLine}>{st.line}</span>
                    <code>{st.preview}</code>
                  </div>
                ))}
              </div>

              <div className={styles.dbgSide}>
                <div className={styles.dbgSideTitle}>Watches</div>
                <form className={styles.dbgWatchAdd} onSubmit={(e) => {
                  e.preventDefault();
                  if (watchText.trim()) { dbgAct(api.debugWatch, watchText.trim()); setWatchText(''); }
                }}>
                  <input value={watchText} onChange={(e) => setWatchText(e.target.value)}
                    placeholder="SELECT count(*) FROM …" aria-label="Watch expression" />
                  <button type="submit">Add</button>
                </form>
                {!dbg.watches.length && (
                  <div className={styles.dbgEmpty}>
                    A watch is a SELECT re-run after every step, so you can see state change.
                  </div>
                )}
                {dbg.watches.map((w) => (
                  <div key={w.id} className={styles.dbgWatch}>
                    <code title={w.expression}>{w.expression}</code>
                    <span className={w.error ? styles.dbgWatchErr : styles.dbgWatchVal}>
                      {w.error || (typeof w.value === 'object' ? JSON.stringify(w.value) : String(w.value ?? '—'))}
                    </span>
                    <button type="button" onClick={() => dbgAct(api.debugUnwatch, w.id)} aria-label="Remove watch">×</button>
                  </div>
                ))}

                {dbg.history.length > 0 && (
                  <>
                    <div className={styles.dbgSideTitle}>Steps</div>
                    {dbg.history.slice(-8).reverse().map((h, i) => (
                      <div key={i} className={styles.dbgRun} data-ok={h.success}>
                        <span className={styles.dbgLine}>{h.line}</span>
                        {h.success ? `${h.rowCount ?? 0} row(s), ${h.ms}ms` : h.error}
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Only in the tab that holds that script: restored elsewhere and saved, it would overwrite another. */}
        {verHistory && verHistory.scriptId === active.scriptId && (
          <div className={styles.refactor}>
            <div className={styles.refactorHead}>
              <strong>Local history</strong>
              <span className={styles.refactorCount}>
                {verHistory.versions.length} version{verHistory.versions.length === 1 ? '' : 's'}
              </span>
              <button type="button" className={styles.refactorGo} onClick={() => setVerHistory(null)}>Close</button>
            </div>
            <div className={styles.refactorList}>
              {!verHistory.versions.length && (
                <div className={styles.refactorEmpty}>
                  No earlier versions yet. One is kept each time the text actually changes.
                </div>
              )}
              {verHistory.versions.map((v) => (
                <div key={v.id} className={styles.refactorRow}>
                  <span className={styles.refactorLoc}>{v.saved_at}</span>
                  <code>{v.size} chars</code>
                  <button type="button" className={styles.refactorGo}
                    onClick={() => restoreVersion(v.id)}>Restore</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {refactor && (
          <div className={styles.refactor}>
            <div className={styles.refactorHead}>
              <strong>Rename</strong>
              <code>{refactor.name}</code>
              <span className={styles.refactorCount}>
                {refactor.usages.length} usage{refactor.usages.length === 1 ? '' : 's'}
              </span>
              <input
                className={styles.refactorInput}
                value={refactor.to}
                autoFocus
                onChange={(e) => setRefactor((r) => ({ ...r, to: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') doRename();
                  if (e.key === 'Escape') setRefactor(null);
                }}
                aria-label="New name"
              />
              <button type="button" className={styles.refactorGo} onClick={doRename}>Rename all</button>
              <button type="button" className={styles.refactorGo} onClick={() => setRefactor(null)}>Cancel</button>
            </div>
            <div className={styles.refactorList}>
              {!refactor.usages.length && (
                <div className={styles.refactorEmpty}>
                  No usages in this script — occurrences inside comments and string literals are
                  deliberately not counted.
                </div>
              )}
              {refactor.usages.map((u, i) => (
                <div key={i} className={styles.refactorRow}>
                  <span className={styles.refactorLoc}>{u.line}:{u.column}</span>
                  <code>{u.text}</code>
                  {u.quoted && <span className={styles.refactorTag}>quoted</span>}
                  {u.qualified && <span className={styles.refactorTag}>qualified</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        {findOpen && (
          <div className={styles.refactor}>
            <div className={styles.refactorHead}>
              <strong>Find</strong>
              <input
                className={styles.refactorInput}
                value={find.what}
                autoFocus
                placeholder={find.regex ? 'pattern' : 'text to find'}
                onChange={(e) => setFind((f) => ({ ...f, what: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') doReplace();
                  if (e.key === 'Escape') setFindOpen(false);
                }}
                aria-label="Find"
              />
              <input
                className={styles.refactorInput}
                value={find.replaceWith}
                placeholder={find.regex ? 'replacement ($1 for a group)' : 'replace with'}
                onChange={(e) => setFind((f) => ({ ...f, replaceWith: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') doReplace();
                  if (e.key === 'Escape') setFindOpen(false);
                }}
                aria-label="Replace with"
              />
              <label className={styles.refactorCount}>
                <input type="checkbox" checked={find.regex}
                  onChange={(e) => setFind((f) => ({ ...f, regex: e.target.checked }))} /> Regex
              </label>
              <label className={styles.refactorCount}>
                <input type="checkbox" checked={find.caseSensitive}
                  onChange={(e) => setFind((f) => ({ ...f, caseSensitive: e.target.checked }))} /> Match case
              </label>
              <button type="button" className={styles.refactorGo} onClick={doReplace}>
                {hasSelection ? 'Replace in selection' : 'Replace in script'}
              </button>
              <button type="button" className={styles.refactorGo} onClick={() => setFindOpen(false)}>Close</button>
            </div>
            <div className={styles.refactorHead}>
              <span className={styles.refactorCount}>Move</span>
              <button type="button" className={styles.refactorGo} onClick={() => doMoveLine(-1)} title="Move the current line up (Alt+↑)">
                <ArrowUp size={12} /> Line
              </button>
              <button type="button" className={styles.refactorGo} onClick={() => doMoveLine(1)} title="Move the current line down (Alt+↓)">
                <ArrowDown size={12} /> Line
              </button>
              <button type="button" className={styles.refactorGo} onClick={() => doMoveStatement(-1)} title="Move the whole statement up (Shift+Alt+↑)">
                <ArrowUp size={12} /> Statement
              </button>
              <button type="button" className={styles.refactorGo} onClick={() => doMoveStatement(1)} title="Move the whole statement down (Shift+Alt+↓)">
                <ArrowDown size={12} /> Statement
              </button>
              <span className={styles.refactorCount}>
                {hasSelection
                  ? 'A replacement stays inside the selection.'
                  : 'Select some SQL first to scope the replacement to it.'}
              </span>
            </div>
          </div>
        )}

        {errorsOpen && (
          <div className={styles.inspector}>
            <div className={styles.refactorHead}>
              <span className={styles.refactorCount}>
                {errorEntries.length
                  ? `${summarizeErrors(errorEntries).total} error${summarizeErrors(errorEntries).total === 1 ? '' : 's'}`
                  : 'No errors yet'}
              </span>
              <button
                type="button"
                className={styles.refactorGo}
                onClick={() => { errorLogRef.current.clear(); }}
                disabled={!errorEntries.length}
              >
                Clear
              </button>
              <button type="button" className={styles.refactorGo} onClick={() => setErrorsOpen(false)}>Close</button>
            </div>
            {!errorEntries.length && (
              <div className={styles.inspectorEmpty}>
                Statements that fail are collected here, so a failure part-way through a long
                script is still readable after the next one runs.
              </div>
            )}
            {errorEntries.map((e) => {
              // Explain the vendor code where we know it. lookupError returns
              // null rather than guessing, so an unknown code simply shows the
              // driver's own text.
              const known = lookupError(engineKind, e.code || e.error);
              return (
                <div key={e.id} className={styles.inspectorRow} data-sev="error">
                  <span className={styles.inspectorSev} data-sev="error">
                    {e.count > 1 ? `\u00d7${e.count}` : 'error'}
                  </span>
                  <div className={styles.inspectorBody}>
                    <div>{e.error}</div>
                    {known && (
                      <div style={{ fontSize: 11, opacity: 0.85, marginTop: 3 }}>
                        <strong>{known.title}</strong> — {known.meaning}
                        <div style={{ marginTop: 2 }}>{known.whatToDo}</div>
                      </div>
                    )}
                    <code style={{ display: 'block', opacity: 0.6, marginTop: 3 }}>
                      {String(e.sql || '').slice(0, 160)}
                    </code>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {functionsOpen && (
          <div className={styles.inspector}>
            <div className={styles.refactorHead}>
              <input
                className={styles.refactorInput}
                placeholder={`Search ${fnDialect || 'all'} functions…`}
                value={fnQuery}
                onChange={(e) => setFnQuery(e.target.value)}
                aria-label="Search functions"
              />
              <span className={styles.refactorCount}>{fnList.length}</span>
              <button type="button" className={styles.refactorGo} onClick={() => setFunctionsOpen(false)}>Close</button>
            </div>
            {!fnList.length && <div className={styles.inspectorEmpty}>No function matches that.</div>}
            {groupFunctions(fnList).map(({ group, items }) => (
              <React.Fragment key={group}>
                <div style={{ padding: '6px 10px', fontSize: 11, opacity: 0.6 }}>{group}</div>
                {items.map((f) => (
                  <div key={f.name + f.args} className={styles.inspectorRow}>
                    <div className={styles.inspectorBody}>
                      <code style={{ fontWeight: 600 }}>{f.name}</code>
                      <span style={{ opacity: 0.7 }}>{f.args}</span>
                      <span style={{ opacity: 0.5 }}> → {f.returns}</span>
                      <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>{f.summary}</div>
                    </div>
                    <button
                      type="button"
                      className={styles.refactorGo}
                      onClick={() => insertAtCursor(snippetFor(f))}
                      title={`Insert ${f.name}`}
                    >
                      Insert
                    </button>
                  </div>
                ))}
              </React.Fragment>
            ))}
          </div>
        )}

        {inspectorOpen && (
          <div className={styles.inspector}>
            {!findings.length && (
              <div className={styles.inspectorEmpty}>Nothing to flag in this script.</div>
            )}
            {findings.map((f, i) => (
              <div key={`${f.id}-${f.offset}-${i}`} className={styles.inspectorRow} data-sev={f.severity}>
                <span className={styles.inspectorSev} data-sev={f.severity}>{f.severity}</span>
                <div className={styles.inspectorBody}>
                  <div className={styles.inspectorMsg}>
                    <span className={styles.inspectorLine}>line {f.line}</span> {f.message}
                  </div>
                  <div className={styles.inspectorWhy}>{f.why}</div>
                </div>
                {f.fix && (
                  <button
                    type="button"
                    className={styles.inspectorFix}
                    onClick={() => onChange(applyFix(active.sql, f))}
                    title="Rewrite the script to fix this"
                  >
                    {f.fix.label}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

      {gitOpen && (
        <GitHistoryPanel
          scriptName={active.name || 'untitled'}
          editorSql={active.sql}
          onRestore={(text) => { onChange(text); toast?.('Restored from git — save to keep it', 'success'); }}
          onClose={() => setGitOpen(false)}
        />
      )}
      {historySearchOpen && (
        <HistorySearchModal
          onOpen={(h) => { openSql(h.sql || ''); viewRef.current?.focus(); }}
          onClose={() => setHistorySearchOpen(false)}
        />
      )}

      {/* ── Right: query history ── */}
      <div className={styles.rightSidebar}>
        <div className={styles.sidebarHeader}>
          <HistoryIcon size={13} /> Query History
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
            <button className={`btn btn-ghost ${styles.iconBtn}`} onClick={() => setHistorySearchOpen(true)} title="Search history across all connections" aria-label="Search all history">
              <Search size={13} />
            </button>
            <button className={`btn btn-ghost ${styles.iconBtn}`} onClick={loadHistory} title="Refresh history" disabled={!activeConnection}>
              <RefreshCw size={13} />
            </button>
            <button className={`btn btn-ghost ${styles.iconBtn}`} onClick={clearHistory} title="Clear history" disabled={!activeConnection || history.length === 0}>
              <Trash2 size={13} />
            </button>
          </div>
        </div>
        <div className={styles.sidebarContent}>
          {!activeConnection && (
            <div className={styles.sideQuiet}>History appears once connected.</div>
          )}
          {activeConnection && history.length === 0 && (
            <div className={styles.emptyState}><HistoryIcon size={18} /><span>No queries yet.</span></div>
          )}
          {history.map((h) => (
            <div key={h.id} className={styles.histItem} onClick={() => loadHistoryEntry(h)} title="Click to load into editor">
              <div className={styles.histTop}>
                <span className={`${styles.histDot} ${h.success ? styles.histOk : styles.histFail}`} />
                <span className={styles.histMeta}>
                  {(h.row_count != null ? `${h.row_count} rows` : '—')}
                  {h.ms != null ? ` · ${h.ms} ms` : ''}
                </span>
                <span className={styles.histTime}>{relTime(h.ran_at)}</span>
              </div>
              <div className={styles.histSql}>{h.sql}</div>
            </div>
          ))}
        </div>
      </div>
      {showReport && result && (
        <ReportModal title="Query results" columns={result.fields} rows={sortedRows} onClose={() => setShowReport(false)} toast={toast} />
      )}
      {translateOpen && (
        <TranslateModal sql={sqlText} engine={activeConnection?.type} tables={schemaTables} onClose={() => setTranslateOpen(false)} onOpen={(text) => addTab(text)} />
      )}
      {aiExplainOpen && (
        <AiExplainModal sql={sqlText} engine={activeConnection?.type} onClose={() => setAiExplainOpen(false)} />
      )}
      {/* Mounted only while open, so each open starts clean. */}
      {snippetsOpen && (
        <SnippetPicker
          onClose={() => setSnippetsOpen(false)}
          onInsert={insertSnippet}
          toast={toast}
          engine={activeConnection?.type || null}
        />
      )}
    </div>
  );
}

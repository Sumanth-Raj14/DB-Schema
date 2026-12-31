import React, { useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import {
  X, Loader2, RefreshCw, Table2,
  Plus, Trash2, Download, ArrowUp, ArrowDown, Key, ExternalLink, Check,
  Upload, ArrowRightLeft, Sigma, Maximize2, Wand2, GitCompare, FileText, GitBranch, Undo2, Pencil, Columns3, Bookmark, ClipboardList, Pin,
  Hash,
} from 'lucide-react';
import { api } from '../utils/api';
import Diagnostics from './Diagnostics';
import ImportDataModal from './ImportDataModal';
import DataTransferModal from './DataTransferModal';
import CellViewer from './CellViewer';
import { worthViewing } from '../utils/cellTypes';
import MockDataModal from './MockDataModal';
import DataCompareModal from './DataCompareModal';
import ReportModal from './ReportModal';
import RecordForm from './RecordForm';
import RowSqlMenu from './RowSqlMenu';
import { tableKey, loadFilters, saveFilter, deleteFilter, loadLayouts, saveLayout, deleteLayout, applyLayout } from '../utils/gridPrefs';
import { exportRowsToExcel } from '../utils/exportUtils';
import { rowsToXml, rowsToParquet, rowsToHtml, rowsToInsertSql } from '../utils/rowExport';
import { toClipboardTsv, rowsToCsv, selectionToRows } from '../utils/delimitedText';
import { loadCsvOptions } from '../utils/csvOptions';
import CsvOptions from './CsvOptions';
import { nextSort, sortPosition, sortDirection, frozenOffsets, frozenWidth } from '../utils/gridSort';
import { childFilterFor, describeReference } from '../utils/references';
import { ddlKind } from '../utils/objectDdl';
import { CATALOG_BY_TYPE, NOT_SQL } from '../utils/engines';
import styles from './DataModal.module.css';
import { askText, askConfirm } from '../utils/dialogs';
import { confirmProduction } from '../utils/environment';
import { backdrop } from '../utils/backdrop';
import { BULK_SCOPES, scopeRows, scopeCount, checkFilteredScope, describeBulkScope } from '../utils/bulkScope';
import { parseClipboardTable, looksLikeTable, planPaste, describePaste } from '../utils/clipboardTable';
import { FORMATS, formatCell, alignsRight, loadFormats, saveFormat } from '../utils/cellFormat';
import { normalizeVfks, mergeWithReal, linksFor } from '../utils/virtualLinks';

/** Rows fetched per scroll chunk (server caps pageSize at 1000). */
const CHUNK_SIZES = [25, 50, 100, 250, 500, 1000];
/** Fixed row height, in px. MUST match `.table tbody tr/td` height in the CSS —
 * the virtual spacers are computed from it, so layout and math cannot disagree. */
const ROW_H = 26;
const OVERSCAN = 8;              // extra rows mounted above/below the viewport
const MAX_BUFFER = 200000;       // hard ceiling: stop auto-fetching, don't grow unbounded
const FK_OPTION_LIMIT = 200;     // rows pulled from a referenced table for the FK dropdown
/** Fixed column widths (px) — see `<colgroup>`. The table is `table-layout: fixed`
 * so geometry can't be re-derived from whichever rows happen to be mounted. */
const W_CHECK = 30, W_ROWNUM = 60, W_ACTIONS = 92, W_COL = 180;
/** Export guards: the buffer can hold MAX_BUFFER rows; the old ceiling was one page. */
const EXPORT_CONFIRM = 50000;    // ask before serialising more than this
const XLS_MAX = 65000;           // legacy .xls sheet ceiling (and a sane HTML-report cap)

/** Frozen-column count per table scope. Never throws: storage can be unavailable. */
const FROZEN_KEY = 'bbf_frozen_columns';
function loadFrozenCount(scope) {
  try { return Number(JSON.parse(localStorage.getItem(FROZEN_KEY) || '{}')?.[scope]) || 0; } catch { return 0; }
}
function saveFrozenCount(scope, n) {
  try {
    const m = JSON.parse(localStorage.getItem(FROZEN_KEY) || '{}') || {};
    if (n > 0) m[scope] = n; else delete m[scope];
    localStorage.setItem(FROZEN_KEY, JSON.stringify(m));
  } catch { /* storage unavailable: the freeze just is not remembered */ }
}

/** Column types that make a "contains" (LIKE) filter more useful than exact match. */
const TEXTISH = /char|text|string|symbol|uuid|json|date|time|enum|bytea|clob|xml|inet|cidr|name|bit/i;
const opForType = (type) => (TEXTISH.test(String(type || '')) ? 'LIKE' : '=');

/** Cache key for one FK lookup list. */
const fkKey = (m) => `${m.refSchema || ''}.${m.refTable}.${m.refColumn}`;

/** Obvious "human readable" column names for an FK dropdown label. */
const LABELISH = /^(name|title|label|email|description|desc|username|display_name|full_name|caption|subject|slug|code)$/i;

/** Pick a column to label FK options with: an obviously human column first, else
 * the first string-valued column that isn't the key itself. Null = show the value alone. */
function pickLabelColumn(rows, refColumn) {
  const keys = Object.keys(rows[0] || {}).filter((k) => k !== refColumn);
  return keys.find((k) => LABELISH.test(k))
    ?? keys.find((k) => rows.some((r) => typeof r[k] === 'string' && r[k].length > 0 && r[k].length <= 120))
    ?? null;
}

/** Turn the applied per-column filter drafts into the server's filters[] shape.
 * `fkExact` ({col,value}) forces an exact `=` match for a foreign-key click-through
 * so navigating to key 'A1' doesn't LIKE-match 'A10'/'XA1' on a text/uuid column. */
function buildFilters(applied, columns, fkExact) {
  const typeByName = {};
  (columns || []).forEach((c) => { typeByName[c.name] = c.type || c.rawType || ''; });
  return Object.entries(applied)
    .filter(([, v]) => v !== '' && v != null)
    .map(([col, v]) => {
      const exact = fkExact && col === fkExact.col && String(v) === fkExact.value;
      const op = exact ? '=' : opForType(typeByName[col]);
      return { col, op, value: op === 'LIKE' ? `%${v}%` : v };
    });
}

/** Render any DB value as a display string. */
const fmt = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const isNull = (v) => v == null;

/** Client-side blob download (CSV / JSON export). */
// `content` is text for CSV/JSON/XML and an ArrayBuffer for Parquet; Blob takes both.
function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * DataModal — an editable data grid over a live table.
 *
 * Browse (continuous scroll — chunks are appended as you reach the bottom and only
 * the visible window is mounted as real <tr>s — click-header sort, per-column filter
 * row), inline edit (double-click a cell → save via api.updateRow using the table's
 * primary key; FK columns get a value dropdown), insert a blank row, per-row delete,
 * CSV/JSON export, and FK navigation.
 *
 * Props: { table, engine, connectionId, database, multi, onClose, toast, onOpenTable?, initialFilter? }
 * `table` is a relational-model Table (.name, .schema, .columns[], .primaryKey[]).
 * `initialFilter` ({col,value,schema}) seeds a filter when opened via FK click-through.
 */
export default function DataModal({ table, engine, connectionId, database, multi, onClose, toast, onOpenTable, initialFilter, connections, references = [] }) {
  const [showImport, setShowImport] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  // `engine` is only used for "Copy as SQL": the /api/data endpoints quote
  // server-side, but a statement copied to the clipboard has to be quoted here.
  const [chunkSize, setChunkSize] = useState(100);
  const [rows, setRows] = useState([]);       // append buffer — every chunk fetched so far
  const [done, setDone] = useState(false);    // server returned a short chunk → no more rows
  const [fields, setFields] = useState([]);
  const [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(false); // a chunk is in flight
  const [error, setError] = useState(null);
  const [diag, setDiag] = useState(null);
  // Index of the first row under the viewport top — NOT the raw pixel offset: the
  // window only moves once per ROW_H, so storing the index lets React's eager
  // bailout drop the other ~25 of every 26 scroll events instead of re-rendering.
  const [topIndex, setTopIndex] = useState(0);
  const [viewH, setViewH] = useState(() => window.innerHeight);

  // Multi-column sort. `sortCol`/`sortDir` are DERIVED from the first term so
  // saved layouts, saved filters and the request builder keep working unchanged.
  const [sortList, setSortList] = useState([]);   // [{ col, dir }]
  const sortCol = sortList[0]?.col ?? null;
  const sortDir = sortList[0]?.dir ?? 'ASC';
  const [filterDraft, setFilterDraft] = useState({});
  const [appliedFilters, setAppliedFilters] = useState({});

  const [edit, setEdit] = useState(null);          // { rowIndex, col, value }
  const [inserting, setInserting] = useState(false);
  const [insertDraft, setInsertDraft] = useState({});
  const [confirmDelete, setConfirmDelete] = useState(null); // rowIndex
  const [busy, setBusy] = useState(false);          // insert in flight
  const [selected, setSelected] = useState(() => new Set()); // bulk-select: PK-identity keys
  const [confirmBulk, setConfirmBulk] = useState(false);
  // A block of cells: `anchor` is the cell first clicked (also where a spreadsheet
  // paste lands), `blockEnd` the opposite corner. Needs no primary key.
  const [anchor, setAnchor] = useState(null);      // { rowIndex, col }
  const [blockEnd, setBlockEnd] = useState(null);  // { rowIndex, col }
  const dragRef = useRef(false);                   // false | 'cell' | 'row'
  const [bulkBusy, setBulkBusy] = useState(false);
  // Bulk SET: one column/value applied to a chosen scope of rows.
  const [bulkSet, setBulkSet] = useState(null); // { col, value, scope } — null when closed

  // ── Saved filters + named column layouts (per table, per user) ────────────
  const scope = tableKey(connectionId, table.schema, table.name);
  const [layoutPick, setLayoutPick] = useState(null);   // { scope, layout } — null layout = natural order
  const layout = layoutPick?.scope === scope ? layoutPick.layout : null;
  const setLayout = (next) => setLayoutPick({ scope, layout: next });
  // Frozen (pinned) columns: the first N of the visible layout stay put while
  // the rest scroll. Remembered per table.
  const [frozenPick, setFrozenPick] = useState(() => ({ scope, n: loadFrozenCount(scope) }));
  const frozenCount = frozenPick.scope === scope ? frozenPick.n : loadFrozenCount(scope);
  const [savedFilters, setSavedFilters] = useState(() => ({ scope, list: loadFilters(scope) }));
  const [savedLayouts, setSavedLayouts] = useState(() => ({ scope, list: loadLayouts(scope) }));
  const filterList = savedFilters.scope === scope ? savedFilters.list : loadFilters(scope);
  const layoutList = savedLayouts.scope === scope ? savedLayouts.list : loadLayouts(scope);
  // Grid or form. A form is the same rows, one record at a time — the shape
  // data entry actually takes (Valentina's Forms Editor).
  const [view, setView] = useState('grid');
  const [recordIndex, setRecordIndex] = useState(0);
  const [showCols, setShowCols] = useState(false);      // column-layout popover
  const [showViews, setShowViews] = useState(false);    // saved-filter popover
  const [showExport, setShowExport] = useState(false);  // export-format popover

  // ── Manual-commit (transaction) mode ──────────────────────────────────────
  // While a session is open every edit/insert/delete runs inside ONE server-held
  // transaction and stays invisible to everyone else until Commit. The server
  // builds the same parameterized statements as autocommit mode — passing
  // `sessionId` is the only difference — so nothing is re-implemented here.
  const [txn, setTxn] = useState(null);       // { sessionId, pending }
  const [txnBusy, setTxnBusy] = useState(false);
  const txnRef = useRef(null); txnRef.current = txn;
  const sessionId = txn?.sessionId;
  const bumpPending = () => setTxn((t) => (t ? { ...t, pending: t.pending + 1 } : t));

  // A production connection asks for its name: once per table for single edits,
  // and every time for deletes and changes to many rows.
  const conn = connections?.find((c) => c.id === connectionId);
  const editsOk = useRef(null);
  const allow = (what) => confirmProduction(conn, `${what} ${table.name}`);
  const allowEdit = async () => {
    const key = `${database}.${table.schema}.${table.name}`;
    if (editsOk.current !== key && await allow('edit rows in')) editsOk.current = key;
    return editsOk.current === key;
  };
  const [showAgg, setShowAgg] = useState(false); // calc/aggregate panel (current page)
  const [viewerCell, setViewerCell] = useState(null); // { value, col, rowIndex } for CellViewer
  // Reverse FK navigation: which row's "referenced by" menu is open.
  const [refsFor, setRefsFor] = useState(null); // row index | null
  const [showMock, setShowMock] = useState(false); // mock-data generator
  const [showCompare, setShowCompare] = useState(false); // data compare & sync
  const [showReport, setShowReport] = useState(false); // printable report
  const [fkOptions, setFkOptions] = useState({}); // "schema.table.col" → [{value,label}] (modal-lifetime cache)
  // Virtual (user-declared) foreign keys for this connection+database. Schemas
  // built by an ORM often declare no database-level FKs at all, so without these
  // the FK arrow simply never appears on the columns that are, in fact, keys.
  const [vfkRows, setVfkRows] = useState([]);

  const reqRef = useRef(0);          // epoch: bumped on every buffer reset
  const nextChunkRef = useRef(0);    // next server page index to append
  const inFlightRef = useRef(false); // a chunk request is outstanding
  const scrollRef = useRef(null);    // the scrolling table container
  const fkFetchRef = useRef(new Set()); // FK lookup keys already fetched (or failed)
  const editInputRef = useRef(null);
  const fkExactRef = useRef(null); // {col,value} of an FK click-through → exact match
  const listId = useId();          // unique <datalist> id for the FK editor

  // ── Derived model info ────────────────────────────────────────────────────
  // Every column the table actually has — the insert form, PK detection and FK
  // lookups all work from this, so hiding a column never breaks editing.
  const allColumns = useMemo(() => {
    if (table.columns?.length) return [...table.columns].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
    return (fields || []).map((name) => ({ name, type: '', nullable: true, isPk: false, isFk: false }));
  }, [table, fields]);

  // What the grid shows: the current column layout applied to the real columns.
  const columns = useMemo(() => applyLayout(allColumns, layout), [allColumns, layout]);

  const colByName = useMemo(() => Object.fromEntries(allColumns.map((c) => [c.name, c])), [allColumns]);

  // Calc/aggregate panel — per-column stats over the LOADED buffer's rows.
  // ponytail: buffer-scoped (not whole-table); server-side aggregate if that matters.
  const aggregates = useMemo(() => {
    if (!showAgg) return [];
    return columns.map((c) => {
      const vals = rows.map((r) => r[c.name]);
      const nonNull = vals.filter((v) => v != null);
      const distinct = new Set(nonNull.map((v) => (typeof v === 'object' ? JSON.stringify(v) : v))).size;
      const nums = nonNull.map(Number).filter((n) => Number.isFinite(n));
      const numeric = nonNull.length > 0 && nums.length === nonNull.length;
      const sum = numeric ? nums.reduce((a, b) => a + b, 0) : null;
      return {
        name: c.name,
        count: nonNull.length,
        nulls: vals.length - nonNull.length,
        distinct,
        numeric,
        sum,
        avg: numeric ? sum / nums.length : null,
        min: numeric ? nums.reduce((a, b) => (b < a ? b : a), Infinity) : null,
        max: numeric ? nums.reduce((a, b) => (b > a ? b : a), -Infinity) : null,
      };
    });
  }, [showAgg, columns, rows]);
  const fmtN = (n) => (n == null ? '' : Number.isInteger(n) ? String(n) : n.toFixed(2));

  const pkCols = useMemo(() => {
    if (table.primaryKey?.length) return table.primaryKey;
    return allColumns.filter((c) => c.isPk).map((c) => c.name);
  }, [table, allColumns]);
  const canEdit = pkCols.length > 0;
  // Rows are shown but not changed here where the database is not asked in SQL.
  const fixedRows = NOT_SQL.has(CATALOG_BY_TYPE[engine]?.kind);

  // "Copy as SQL" options. EVERY real column, not the visible layout: a column
  // hidden from the grid still exists, and an INSERT that omits a NOT NULL one
  // fails when pasted.
  const sqlOptions = useMemo(() => ({
    kind: ddlKind(engine),
    schema: table.schema || null,
    table: table.name,
    keyColumns: pkCols,
    columns: allColumns.map((c) => c.name),
  }), [engine, table, pkCols, allColumns]);

  // Frozen geometry. The checkbox and row-number columns sit to the LEFT of the
  // data columns, so they must stick too; otherwise a frozen column would slide
  // over them as the grid scrolls.
  const LEAD = W_CHECK + W_ROWNUM;
  const frozenN = Math.min(frozenCount, columns.length);
  const frozenMap = useMemo(() => frozenOffsets(columns, frozenN, {}, W_COL), [columns, frozenN]);
  const fzClass = (name) => {
    const f = frozenMap[name];
    return f ? ` ${styles.frozen}${f.last ? ` ${styles.frozenEdge}` : ''}` : '';
  };
  const fzStyle = (name) => (frozenMap[name] ? { left: LEAD + frozenMap[name].left } : undefined);
  const leadClass = frozenN ? ` ${styles.frozen}` : '';
  const leadStyle = (which) => (frozenN ? { left: which === 'check' ? 0 : W_CHECK } : undefined);
  const setFrozen = (n) => {
    const next = Math.max(0, Math.min(n, columns.length));
    if (next > frozenN) {
      // Refuse a freeze that leaves nothing to scroll: past ~3/4 of the view the
      // scrolling part is a sliver and the grid is effectively broken.
      const avail = scrollRef.current?.clientWidth || window.innerWidth;
      if (LEAD + frozenWidth(columns, next, {}, W_COL) > avail * 0.75) {
        toast?.('Freezing that many columns would leave almost no room to scroll the rest.', 'error');
        return;
      }
    }
    saveFrozenCount(scope, next);
    setFrozenPick({ scope, n: next });
  };

  // Map FK column → { refTable, refColumn, refSchema, virtual } for cell navigation.
  // Real constraints and virtual links go through the SAME path — following one
  // is the same action either way — but the arrow is tagged so the user can see
  // which claim the jump rests on.
  const fkByCol = useMemo(() => {
    // dropDangling:false — this modal holds only the open table, so it has no
    // table universe to validate a target against. The host's onOpenTable
    // already reports a missing table rather than opening nothing.
    const merged = mergeWithReal([table], normalizeVfks(vfkRows), { dropDangling: false });
    const m = {};
    for (const l of linksFor(table, merged).outgoing) {
      // First writer wins, and mergeWithReal emits real links first: a column
      // carrying both an enforced FK and a virtual guess navigates by the FK.
      if (!m[l.fromColumn]) m[l.fromColumn] = { refTable: l.toTable, refColumn: l.toColumn, refSchema: l.toSchema, virtual: l.virtual };
    }
    return m;
  }, [table, vfkRows]);

  const buildPk = useCallback((row) => {
    const pk = {};
    for (const c of pkCols) pk[c] = row[c];
    return pk;
  }, [pkCols]);

  // Stable per-row identity for bulk selection (only rows with a full PK are
  // selectable — the same requirement as single delete). Null = unselectable.
  const rowKey = useCallback((row) => {
    if (!canEdit) return null;
    for (const c of pkCols) if (isNull(row[c])) return null;
    return JSON.stringify(buildPk(row));
  }, [canEdit, pkCols, buildPk]);

  // How many loaded rows are selectable. A COUNT, not a key list: `rows` gets a new
  // identity on every appended chunk, so materialising 200k JSON.stringify'd keys here
  // would be quadratic over a browse. The key list is built in toggleAll, where it's used.
  const selectableCount = useMemo(() => (
    canEdit ? rows.reduce((n, r) => n + (pkCols.every((c) => !isNull(r[c])) ? 1 : 0), 0) : 0
  ), [canEdit, pkCols, rows]);
  const allSelected = selectableCount > 0 && selected.size >= selectableCount;

  const toggleRow = (row) => {
    const k = rowKey(row);
    if (!k) return;
    setSelected((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  };
  const toggleAll = () => {
    setSelected((prev) => (selectableCount > 0 && prev.size >= selectableCount
      ? new Set()
      : new Set(rows.map(rowKey).filter(Boolean))));
  };

  // Jump the grid back to row 0. Both halves are needed: the state drives the
  // virtual window, the DOM call drives the actual scroll container.
  const scrollToTop = useCallback(() => {
    setTopIndex(0);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);

  // ── Fetch ──────────────────────────────────────────────────────────────────
  // One chunk of rows. `reset` starts a fresh buffer (table/sort/filter/chunk-size
  // change, or manual refresh) and bumps the epoch so a chunk still in flight for
  // the previous view can never append into the new buffer. Rows are kept on screen
  // until the replacement chunk lands, so a re-sort doesn't blank the grid.
  const fetchChunk = useCallback(async (reset) => {
    if (!reset && inFlightRef.current) return;
    const rid = reset ? ++reqRef.current : reqRef.current;
    const chunk = reset ? 0 : nextChunkRef.current;
    if (reset) {
      nextChunkRef.current = 0;
      setDone(false); setError(null); setDiag(null);
      // Selection/edit state is per-view: a reset clears it so stale row indices
      // and PK keys from the previous view can't linger in an action.
      setSelected(new Set()); setConfirmBulk(false);
      setEdit(null); setConfirmDelete(null);
      setAnchor(null); setBlockEnd(null);
    }
    inFlightRef.current = true;
    setLoading(true);
    try {
      const res = await api.fetchRows(connectionId, {
        database, schema: table.schema, table: table.name,
        page: chunk, pageSize: chunkSize, // server paging is 0-based (offset = page * pageSize)
        // LIMIT/OFFSET across separate statements is only stable under an ORDER BY that
        // no two rows share, so the key settles every tie. (table.primaryKey, not the
        // pkCols memo: that derives from `fields`, which this very function sets.)
        // Unsorted, the first key column is still asked for: the non-SQL drivers take no tieBreak.
        ...(sortList.length ? { orderBy: sortCol, orderDir: sortDir, orderList: sortList }
          : table.primaryKey?.[0] ? { orderBy: table.primaryKey[0], orderDir: 'ASC' } : {}),
        tieBreak: table.primaryKey,
        // The server's COUNT(*) is a second full query. It only changes on a reset,
        // so appends opt out instead of paying for it once per scroll chunk.
        ...(chunk === 0 ? {} : { withCount: false }),
        filters: buildFilters(appliedFilters, table.columns || [], fkExactRef.current),
      });
      if (rid !== reqRef.current) return;
      if (res.success) {
        const got = res.rows || [];
        setFields(res.fields || []);
        nextChunkRef.current = chunk + 1;
        setRows((prev) => (chunk === 0 ? got : prev.concat(got)));
        if (got.length < chunkSize) setDone(true); // short chunk = end of the result set
        if (chunk === 0) {
          setTotal(res.total ?? null);
          scrollToTop();
          // Index-keyed state must die when the buffer is REPLACED, not when the
          // request starts: the old rows stay on screen until this lands, so an
          // edit/delete armed in that window would re-point at a different row.
          setEdit(null); setConfirmDelete(null);
        }
      } else {
        // A refusal (e.g. { code:'READ_ONLY' }) is a normal envelope, not a crash:
        // show it and stop auto-fetching instead of hammering the server.
        // `error` (not `done`) gates further fetches, so the footer can say "stopped"
        // rather than "all rows loaded" and Retry can resume from nextChunkRef.
        setError(res.error || 'Query failed'); setDiag(res.diagnostics || null);
        if (chunk === 0) setRows([]);
      }
    } catch (e) {
      if (rid === reqRef.current) setError(e.message);
    } finally {
      if (rid === reqRef.current) { inFlightRef.current = false; setLoading(false); }
    }
  }, [connectionId, database, table, chunkSize, sortCol, sortDir, sortList, appliedFilters, scrollToTop]);

  const reload = useCallback(() => fetchChunk(true), [fetchChunk]);
  useEffect(() => { reload(); }, [reload]);

  const capped = rows.length >= MAX_BUFFER;
  const canLoadMore = !done && !capped && !loading && !error && rows.length > 0;

  // Chunk 1 may not fill the viewport (small chunk size / tall window), which would
  // leave nothing to scroll and so nothing to trigger the next fetch. Top it up.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !canLoadMore) return;
    if (el.scrollHeight - el.clientHeight < ROW_H) fetchChunk(false);
  }, [rows.length, canLoadMore, fetchChunk]);

  // The virtual window is sized off the window height (always ≥ the grid's own
  // height, so we never render fewer rows than are visible).
  useEffect(() => {
    const onResize = () => setViewH(window.innerHeight);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const onScroll = (e) => {
    const el = e.currentTarget;
    // Derived index, not raw pixels: unchanged value → React bails out of the render.
    setTopIndex(Math.floor(el.scrollTop / ROW_H));
    if (canLoadMore && el.scrollHeight - el.scrollTop - el.clientHeight < ROW_H * 10) fetchChunk(false);
  };

  // When the browsed table changes (e.g. FK click-through reuses this instance),
  // reset view state and seed the initial filter onto the referenced column.
  useEffect(() => {
    setSortList([]);
    setEdit(null); setInserting(false); setInsertDraft({}); setConfirmDelete(null);
    const cols = table.columns || [];
    const valid = initialFilter && initialFilter.col != null && initialFilter.value != null
      && cols.some((c) => c.name === initialFilter.col);
    const seed = valid ? { [initialFilter.col]: String(initialFilter.value) } : {};
    fkExactRef.current = valid ? { col: initialFilter.col, value: String(initialFilter.value) } : null;
    const eq = (a) => JSON.stringify(a) === JSON.stringify(seed);
    setFilterDraft((prev) => (eq(prev) ? prev : seed));
    setAppliedFilters((prev) => (eq(prev) ? prev : seed));
  }, [table, initialFilter]);

  // Load the virtual links once per connection+database. allowFailure on the API
  // call means an older server without /vfk resolves instead of throwing, so the
  // grid still opens — virtual links are an enhancement, never a prerequisite.
  useEffect(() => {
    if (!connectionId) { setVfkRows([]); return undefined; }
    let alive = true;
    // Promise.resolve, not a bare call: an older bundle (or a test that stubs
    // only the api methods it cares about) has no listVirtualFks, and a missing
    // enhancement must never be the reason the data grid fails to mount.
    Promise.resolve(api.listVirtualFks?.(connectionId, database || ''))
      .then((r) => { if (alive && r?.success) setVfkRows(r.vfks || []); })
      .catch(() => { /* no virtual links is a normal state, not an error */ });
    return () => { alive = false; };
  }, [connectionId, database]);

  // Debounce the filter row into applied filters (which resets the buffer).
  useEffect(() => {
    const id = setTimeout(() => {
      setAppliedFilters((prev) => (JSON.stringify(prev) === JSON.stringify(filterDraft) ? prev : filterDraft));
    }, 350);
    return () => clearTimeout(id);
  }, [filterDraft]);

  // Focus the edit input when a cell enters edit mode.
  useEffect(() => { if (edit && editInputRef.current) editInputRef.current.focus(); }, [edit]);

  // Escape cancels an in-progress edit/insert, otherwise closes the modal.
  // Read live state through a ref so the single listener never sees a stale
  // value (registering per-render risks the active handler capturing old state).
  // Closing the grid with a transaction still open would leave the server holding
  // it (and its locks) until the idle timeout — roll it back on the way out.
  // Cleanup-only: no setState, so this can't trip react-hooks/set-state-in-effect.
  useEffect(() => () => {
    const t = txnRef.current;
    if (t) api.txnEnd(t.sessionId, 'rollback').catch(() => {});
  }, []);

  // Every way out goes through here, so uncommitted work is asked about.
  const requestClose = async () => {
    const n = txnRef.current?.pending;
    if (n && !await askConfirm({ title: 'Discard uncommitted changes?', message: `${n} change(s) made in this grid are not committed and will be rolled back.`, confirmLabel: 'Discard', danger: true })) return;
    onClose();
  };
  const childOpen = showImport || showTransfer || showMock || showCompare || showReport || viewerCell != null;

  const escState = useRef({});
  escState.current = { edit, inserting, childOpen, requestClose };
  useEffect(() => {
    const onKey = (e) => {
      const s = escState.current;
      // A question or a window opened from here has the key, and closes only itself.
      if (e.key !== 'Escape' || e.defaultPrevented || s.childOpen || document.querySelector('[aria-modal="true"]')) return;
      if (s.edit) { setEdit(null); return; }
      if (s.inserting) { setInserting(false); setInsertDraft({}); return; }
      s.requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── Sort / filter handlers ──────────────────────────────────────────────────
  // Shift-click adds a column instead of replacing the sort, so "country, then
  // name within it" is expressible. A plain click behaves exactly as before.
  const toggleSort = (name, additive = false) => {
    setSortList((cur) => nextSort(cur, name, { additive }));
  };

  // ── FK value lookup (editor dropdown) ───────────────────────────────────────
  // Lazily pull up to FK_OPTION_LIMIT rows from the referenced table the first time
  // an FK cell is edited, cached per (refSchema, refTable, refColumn) for the modal's
  // lifetime. A failure caches an empty list: the editor silently stays a plain text
  // input rather than blocking the edit.
  const loadFkOptions = useCallback(async (meta) => {
    const key = fkKey(meta);
    if (fkFetchRef.current.has(key)) return;
    fkFetchRef.current.add(key);
    let opts = [];
    try {
      const res = await api.fetchRows(connectionId, {
        database, schema: meta.refSchema, table: meta.refTable,
        page: 0, pageSize: FK_OPTION_LIMIT, orderBy: meta.refColumn, withCount: false,
      });
      if (res?.success) {
        const refRows = res.rows || [];
        const labelCol = pickLabelColumn(refRows, meta.refColumn);
        opts = refRows
          .map((r) => ({ value: fmt(r[meta.refColumn]), label: labelCol ? fmt(r[labelCol]) : '' }))
          .filter((o) => o.value !== '');
      }
    } catch { /* quiet — fall back to the plain text input */ }
    setFkOptions((m) => ({ ...m, [key]: opts }));
  }, [connectionId, database]);

  // ── Inline edit ─────────────────────────────────────────────────────────────
  // Per-column display formatting. Display only: editing, filtering and export
  // all keep working on the stored value, because a formatted number in a CSV
  // is a number the next tool cannot read.
  const fmtScope = tableKey(connectionId, table.schema, table.name);
  const [colFormats, setColFormats] = useState(() => (
    typeof localStorage === 'undefined' ? {} : loadFormats(localStorage, fmtScope)));
  const [formatFor, setFormatFor] = useState(null);     // column name whose picker is open
  const setColFormat = (col, id) => {
    if (typeof localStorage === 'undefined') return;
    setColFormats(saveFormat(localStorage, fmtScope, col, id));
    setFormatFor(null);
  };
  /** Display text for a cell: the column's format if it has one, else as before. */
  const show = (col, v) => {
    const f = colFormats[col];
    return (f && formatCell(v, f)) ?? fmt(v);
  };

  // The marked rectangle, as row numbers and places in the visible column order.
  const block = (() => {
    if (!anchor) return null;
    const end = blockEnd || anchor;
    const a = columns.findIndex((c) => c.name === anchor.col);
    const b = columns.findIndex((c) => c.name === end.col);
    if (a < 0 || b < 0) return null;
    return {
      top: Math.min(anchor.rowIndex, end.rowIndex), bottom: Math.max(anchor.rowIndex, end.rowIndex),
      left: Math.min(a, b), right: Math.max(a, b),
    };
  })();

  // Click, Shift+click or drag marks cells; on a row number it marks whole rows.
  const pickCells = (e, rowIndex, col) => {
    if (e.button !== 0 || !columns.length) return;
    const row = col === null;
    const from = { rowIndex, col: row ? columns[0].name : col };
    const to = { rowIndex, col: row ? columns[columns.length - 1].name : col };
    window.getSelection?.()?.removeAllRanges();
    if (e.shiftKey && anchor) {
      if (row) setAnchor({ rowIndex: anchor.rowIndex, col: from.col });
    } else setAnchor(from);
    setBlockEnd(to);
    dragRef.current = row ? 'row' : 'cell';
    window.addEventListener('mouseup', () => { dragRef.current = false; }, { once: true });
  };
  const dragCells = (e, rowIndex, col) => {
    if (!dragRef.current || e.buttons !== 1) return;
    setBlockEnd({ rowIndex, col: dragRef.current === 'row' ? columns[columns.length - 1].name : col });
  };

  // Stored values, not the display formats, the same as copying ticked rows.
  const copyBlock = async (withHeaders) => {
    if (!block) return;
    const { headers, rows: cells } = selectionToRows(rows, columns.map((c) => c.name), block);
    try {
      await navigator.clipboard.writeText(toClipboardTsv(cells, withHeaders ? headers : null));
      toast?.(`Cells copied: ${cells.length} × ${headers.length}`, 'success');
    } catch {
      toast?.('The browser blocked clipboard access', 'error');
    }
  };

  /**
   * Paste a block copied from Excel / Sheets / another grid.
   * Clipped to the rows and columns that exist (planPaste decides), then one
   * updateRow per row so a wide paste is not one request per cell.
   */
  const pasteBlock = async (text) => {
    if (!canEdit) { toast?.('This table has no primary key — rows are read-only', 'warn'); return; }
    const grid = parseClipboardTable(text);
    const plan = planPaste(grid, {
      startRow: block?.top ?? 0,
      startCol: block?.left ?? 0,
      columns,
      rowCount: rows.length,
      isEditable: (c) => !pkCols.includes(c.name),
    });
    if (!plan.cells) { toast?.(describePaste(plan), 'warn'); return; }
    if (!await allow(`paste over ${plan.updates.length} row(s) of`)) return;

    const rid = reqRef.current;
    const before = rows;
    setRows((rs) => {
      const copy = rs.slice();
      for (const u of plan.updates) copy[u.rowIndex] = { ...copy[u.rowIndex], ...u.changes };
      return copy;
    });

    let failed = 0;
    for (const u of plan.updates) {
      const row = before[u.rowIndex];
      const res = await api.updateRow(connectionId, {
        database, schema: table.schema, table: table.name, pk: buildPk(row), changes: u.changes, sessionId,
      });
      if (!res || !res.success) failed += 1;
      else if (sessionId) bumpPending();
    }
    if (rid !== reqRef.current) return;
    if (failed === plan.updates.length) {
      setRows(before);
      toast?.(`Paste failed on ${failed} row${failed === 1 ? '' : 's'} — nothing was changed`, 'error');
    } else if (failed) {
      reload();                              // the other rows are written: show what is there
      toast?.(`Paste failed on ${failed} of ${plan.updates.length} rows; the others were changed`, 'error');
    } else {
      toast?.(describePaste(plan), 'success');
    }
  };

  const startEdit = (rowIndex, col) => {
    if (!canEdit) return;
    if (pkCols.includes(col)) return; // PK is the WHERE target; keep it locked
    const fk = fkByCol[col];
    if (fk?.refTable && fk?.refColumn) loadFkOptions(fk);
    setEdit({ rowIndex, col, value: fmt(rows[rowIndex][col]) });
  };

  const beginTxn = async () => {
    setTxnBusy(true);
    const r = await api.txnBegin(connectionId, database);
    setTxnBusy(false);
    if (!r || !r.success) {
      // READ_ONLY / UNSUPPORTED are expected states, not crashes.
      toast?.(r?.error || 'Could not start a transaction', r?.code === 'READ_ONLY' ? 'warn' : 'error');
      return;
    }
    setTxn({ sessionId: r.sessionId, pending: 0 });
    toast?.('Transaction started — changes stay private until you commit', 'info');
  };

  // action: 'commit' | 'rollback'. Always clears local state and reloads, so the
  // grid shows the database's real contents rather than optimistic edits that
  // may have just been discarded.
  const endTxn = async (action) => {
    const t = txnRef.current;
    if (!t) return;
    setTxnBusy(true);
    const r = await api.txnEnd(t.sessionId, action);
    setTxnBusy(false);
    setTxn(null);
    if (!r || !r.success) toast?.(r?.error || (action === 'commit' ? 'Could not commit' : 'Could not roll back'), 'error');
    else toast?.(action === 'commit' ? `Committed ${t.pending} change${t.pending === 1 ? '' : 's'}` : `Rolled back ${t.pending} change${t.pending === 1 ? '' : 's'}`, action === 'commit' ? 'success' : 'info');
    reload();
  };

  /**
   * Write one cell directly, without going through the inline editor.
   *
   * The CellViewer's "Load file" needs this: commitEdit reads from the `edit`
   * state, which is not set when the value came from a file picker.
   */
  const setCellValue = async (rowIndex, col, newVal) => {
    const row = rows[rowIndex];
    if (!row || !canEdit || !await allowEdit()) return;
    const rid = reqRef.current;
    const pk = buildPk(row);
    setRows((rs) => { const c = rs.slice(); c[rowIndex] = { ...row, [col]: newVal }; return c; });

    const res = await api.updateRow(connectionId, {
      database, schema: table.schema, table: table.name, pk, changes: { [col]: newVal }, sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    if (rid !== reqRef.current) return;
    if (!res || !res.success) {
      setRows((rs) => { const c = rs.slice(); c[rowIndex] = row; return c; });
      toast?.(`Update failed: ${(res && res.error) || 'error'}`, 'error');
    } else {
      toast?.('Cell updated from file', 'success');
    }
  };

  const commitEdit = async () => {
    if (!edit) return;
    const { rowIndex, col, value } = edit;
    setEdit(null);
    const row = rows[rowIndex];
    if (!row) return;
    const meta = colByName[col];
    let newVal = value;
    if (newVal === '' && meta?.nullable) newVal = null;
    if (String(row[col] ?? '') === String(newVal ?? '')) return; // no change
    if (!await allowEdit()) return;

    // Row indices only mean anything within one epoch — a reset replaces the whole
    // buffer, so anything that resolves after one must not write back into it.
    const rid = reqRef.current;
    const pk = buildPk(row);
    setRows((rs) => { const c = rs.slice(); c[rowIndex] = { ...row, [col]: newVal }; return c; }); // optimistic

    const res = await api.updateRow(connectionId, {
      database, schema: table.schema, table: table.name, pk, changes: { [col]: newVal }, sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    if (rid !== reqRef.current) return; // the view moved on — its own fetch owns the buffer
    if (!res || !res.success) {
      setRows((rs) => { const c = rs.slice(); c[rowIndex] = row; return c; }); // rollback
      toast?.(`Update failed: ${(res && res.error) || 'error'}`, 'error');
    } else {
      toast?.('Row updated', 'success');
    }
  };

  // ── Delete ───────────────────────────────────────────────────────────────────
  const doDelete = async (rowIndex) => {
    const row = rows[rowIndex];
    setConfirmDelete(null);
    if (!row || !await allow('delete a row from')) return;
    const rid = reqRef.current;
    setRows((rs) => rs.filter((_, i) => i !== rowIndex)); // optimistic (functional: keeps appends)
    const res = await api.deleteRow(connectionId, {
      database, schema: table.schema, table: table.name, pk: buildPk(row), sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    if (rid !== reqRef.current) return; // a reset replaced the buffer — nothing to roll back into
    if (!res || !res.success) {
      // Put the row back where it was instead of restoring the whole pre-delete
      // array, which would drop any chunk appended while the DELETE was in flight.
      setRows((rs) => { const c = rs.slice(); c.splice(rowIndex, 0, row); return c; });
      toast?.(`Delete failed: ${(res && res.error) || 'error'}`, 'error');
    } else {
      setTotal((t) => (t != null ? Math.max(0, t - 1) : t));
      toast?.('Row deleted', 'success');
    }
  };

  // ── Bulk delete (selected rows) ────────────────────────────────────────────────
  const bulkDelete = async () => {
    const targets = rows.filter((r) => { const k = rowKey(r); return k && selected.has(k); });
    if (!targets.length || !await allow(`delete ${targets.length} row(s) from`)) return;
    const rid = reqRef.current;
    setBulkBusy(true);
    let ok = 0;
    for (const row of targets) {
      // Reuse the parameterized single-delete endpoint per row (dialect-safe).
      const res = await api.deleteRow(connectionId, {
        database, schema: table.schema, table: table.name, pk: buildPk(row), sessionId,
      });
      if (res && res.success) { ok++; if (sessionId) bumpPending(); }
    }
    setBulkBusy(false);
    if (rid !== reqRef.current) return; // the view changed mid-run — don't touch the new one
    setConfirmBulk(false);
    setSelected(new Set());
    if (ok > 0) setTotal((t) => (t != null ? Math.max(0, t - ok) : t));
    toast?.(
      ok === targets.length ? `Deleted ${ok} row(s)` : `Deleted ${ok}/${targets.length} — ${targets.length - ok} failed`,
      ok === targets.length ? 'success' : 'error',
    );
    reload();
  };

  // ── Bulk update (one column, over a chosen scope) ─────────────────────────
  // Selected rows and all loaded rows reuse the per-row parameterized endpoint,
  // so quoting, transactions and the read-only guard behave exactly like a
  // single-cell edit. The filtered scope cannot: it has to reach rows that were
  // never loaded, so it is ONE server-side UPDATE … WHERE built from the same
  // filters the browse SELECT uses.
  const bulkScope = bulkSet?.scope || 'selected';
  // Only while the panel is open: rowKey JSON.stringify's a row, so filtering a
  // 200k-row scroll buffer is not something to do on every render — the same
  // reason selectableCount above counts instead of building a key list. `bulkOpen`
  // rather than `bulkSet` as the dependency keeps typing in the value box cheap.
  const bulkOpen = bulkSet != null;
  const bulkTargets = useMemo(() => (bulkOpen ? scopeRows(bulkScope, rows, {
    editable: (r) => rowKey(r) != null,
    isSelected: (r) => selected.has(rowKey(r)),
  }) : []), [bulkOpen, bulkScope, rows, rowKey, selected]);
  const bulkCount = scopeCount(bulkScope, { rowCount: bulkTargets.length, total });

  const bulkUpdateFiltered = async (col, value) => {
    const filters = buildFilters(appliedFilters, table.columns || [], fkExactRef.current);
    // The refusal that matters: with no usable filter this is an UPDATE with no
    // WHERE — the whole table. Refused here, and again on the server, which
    // checks the clause it actually built rather than trusting this one.
    const check = checkFilteredScope(filters, total);
    if (!check.ok) { toast?.(check.reason, 'error'); return; }
    // Typing the table name rather than clicking OK: an OK button is something
    // people learn to click through, and this one can rewrite a table.
    const typed = await askText({
      title: 'Update every matching row',
      message: describeBulkScope('filtered', { count: check.count, table: table.name, column: col }),
      confirmWord: table.name,
      placeholder: table.name,
      confirmLabel: 'Update',
      danger: true,
    });
    if (typed == null) return;

    const rid = reqRef.current;
    setBulkBusy(true);
    const res = await api.updateRow(connectionId, {
      database, schema: table.schema, table: table.name,
      scope: 'filtered', filters, changes: { [col]: value }, sessionId,
    });
    setBulkBusy(false);
    if (rid !== reqRef.current) return; // the view changed mid-run
    setBulkSet(null);
    if (res && res.success) {
      if (sessionId) bumpPending();
      toast?.(`Updated ${res.affected ?? 0} row(s)`, 'success');
    } else {
      toast?.(`Update failed: ${(res && res.error) || 'error'}`, 'error');
    }
    reload();
  };

  const bulkUpdate = async () => {
    const col = bulkSet?.col;
    if (!col) return;
    const meta = colByName[col];
    const value = (bulkSet.value === '' && meta?.nullable) ? null : bulkSet.value;
    if (!await allow('change many rows of')) return;

    if (bulkScope === 'filtered') return bulkUpdateFiltered(col, value);

    const targets = bulkTargets;
    if (!targets.length) return;
    // "All loaded rows" can be the whole scroll buffer, which nobody ticked —
    // so it is confirmed. "Selected" already required ticking each row.
    if (bulkScope === 'loaded') {
      const proceed = await askConfirm({
        title: 'Update all loaded rows',
        message: describeBulkScope('loaded', { count: targets.length, table: table.name, column: col }),
        confirmLabel: 'Update',
        danger: true,
      });
      if (!proceed) return;
    }

    const rid = reqRef.current;
    setBulkBusy(true);
    let ok = 0;
    for (const row of targets) {
      const res = await api.updateRow(connectionId, {
        database, schema: table.schema, table: table.name, pk: buildPk(row), changes: { [col]: value }, sessionId,
      });
      if (res && res.success) { ok++; if (sessionId) bumpPending(); }
    }
    setBulkBusy(false);
    if (rid !== reqRef.current) return; // the view changed mid-run
    setBulkSet(null);
    setSelected(new Set());
    toast?.(
      ok === targets.length ? `Updated ${ok} row(s)` : `Updated ${ok}/${targets.length} — ${targets.length - ok} failed`,
      ok === targets.length ? 'success' : 'error',
    );
    reload();
  };

  // ── Saved filters ─────────────────────────────────────────────────────────
  const applySavedFilter = (f) => {
    setFilterDraft(f.filters || {});
    setAppliedFilters(f.filters || {});
    // A saved filter stores one sort column; a saved multi-column sort round-trips
    // through `f.sort.list` when present.
    if (Array.isArray(f.sort?.list) && f.sort.list.length) setSortList(f.sort.list);
    else if (f.sort?.col) setSortList([{ col: f.sort.col, dir: f.sort.dir === 'DESC' ? 'DESC' : 'ASC' }]);
    setShowViews(false);
  };
  const saveCurrentFilter = async () => {
    const live = Object.entries(appliedFilters).filter(([, v]) => v !== '' && v != null);
    if (!live.length) { toast?.('Type a filter first — there is nothing to save', 'warn'); return; }
    const name = await askText({ title: 'Name this filter', placeholder: 'e.g. Open orders', confirmLabel: 'Save' });
    if (name == null) return;
    const list = saveFilter(scope, name, appliedFilters,
      sortList.length ? { col: sortCol, dir: sortDir, list: sortList } : null);
    setSavedFilters({ scope, list });
    toast?.(`Saved filter "${name.trim()}"`, 'success');
  };
  const removeSavedFilter = (name) => setSavedFilters({ scope, list: deleteFilter(scope, name) });

  // ── Column layout ─────────────────────────────────────────────────────────
  // The working layout is always a full, explicit order + hidden set, so a
  // reorder does not depend on which columns happened to be visible.
  const currentLayout = () => ({
    order: (layout?.order?.length ? layout.order : allColumns.map((c) => c.name)),
    hidden: layout?.hidden || [],
  });
  const toggleColumn = (name) => {
    const l = currentLayout();
    const hidden = l.hidden.includes(name) ? l.hidden.filter((n) => n !== name) : [...l.hidden, name];
    if (hidden.length >= allColumns.length) { toast?.('At least one column has to stay visible', 'warn'); return; }
    setLayout({ ...l, hidden });
  };
  const moveColumn = (name, delta) => {
    const l = currentLayout();
    const order = l.order.filter((n) => allColumns.some((c) => c.name === n));
    const i = order.indexOf(name);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    setLayout({ ...l, order });
  };
  const saveCurrentLayout = async () => {
    const name = await askText({ title: 'Name this column layout', placeholder: 'e.g. Billing view', confirmLabel: 'Save' });
    if (name == null) return;
    const list = saveLayout(scope, name, currentLayout());
    setSavedLayouts({ scope, list });
    toast?.(`Saved layout "${name.trim()}"`, 'success');
  };
  const removeSavedLayout = (name) => setSavedLayouts({ scope, list: deleteLayout(scope, name) });

  // Export just the selected rows (falls back to nothing if none selected).
  /**
   * Copy the selected rows to the clipboard as TSV — what a spreadsheet expects
   * on paste. The grid could export a file but had no way to get a few rows
   * into an email or a sheet, which is the far more common need.
   */
  const copySelected = async () => {
    // Same row-identity rule as exportSelected: only rows with a full primary
    // key are selectable, and rowKey returns null for the rest.
    const chosen = rows.filter((r) => { const k = rowKey(r); return k && selected.has(k); });
    if (!chosen.length) return;
    const cols = columns.map((c) => (typeof c === 'string' ? c : c.name));
    const text = toClipboardTsv(chosen.map((r) => cols.map((c) => r[c])), cols);
    try {
      await navigator.clipboard.writeText(text);
      toast?.(`${chosen.length} row${chosen.length === 1 ? '' : 's'} copied as TSV`, 'success');
    } catch {
      toast?.('The browser blocked clipboard access', 'error');
    }
  };

  const exportSelected = () => {
    const chosen = rows.filter((r) => { const k = rowKey(r); return k && selected.has(k); });
    if (!chosen.length) return;
    download(`${table.name}_selected.csv`, rowsToCsv(columns.map((c) => c.name), chosen, loadCsvOptions()), 'text/csv;charset=utf-8');
  };

  // ── Insert ───────────────────────────────────────────────────────────────────
  const saveInsert = async () => {
    const values = {};
    for (const c of columns) {
      const v = insertDraft[c.name];
      if (v === undefined || v === '') continue; // empty → let the DB default / auto-increment
      values[c.name] = v;
    }
    if (Object.keys(values).length === 0) { toast?.('Enter at least one value', 'warn'); return; }
    if (!await allowEdit()) return;
    setBusy(true);
    const res = await api.insertRow(connectionId, {
      database, schema: table.schema, table: table.name, values, sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    setBusy(false);
    if (!res || !res.success) { toast?.(`Insert failed: ${(res && res.error) || 'error'}`, 'error'); return; }
    toast?.('Row inserted', 'success');
    setInserting(false); setInsertDraft({});
    reload();
  };

  // The form addresses its lookups by the LOCAL column name, while the cache is
  // keyed by the referenced (schema, table, column). Map through fkByCol so the
  // two always agree — matching on the bare column name was a coincidence.
  const formFkOptions = useMemo(() => {
    const out = {};
    for (const [col, meta] of Object.entries(fkByCol)) {
      const opts = fkOptions[fkKey(meta)];
      if (opts?.length) out[col] = opts;
    }
    return out;
  }, [fkByCol, fkOptions]);

  // Nothing loaded FK lists outside the grid's cell editor, so a user who went
  // straight to Form view got empty dropdowns. Load them when the form opens.
  useEffect(() => {
    if (view !== 'form') return;
    for (const meta of Object.values(fkByCol)) {
      if (meta?.refTable && meta?.refColumn) loadFkOptions(meta);
    }
  }, [view, fkByCol, loadFkOptions]);

  // ── Record form writes ────────────────────────────────────────────────────
  // Same endpoints as the grid, so transactions, quoting and the read-only
  // guard behave identically; only the shape of the input differs.
  const formSave = async (changes) => {
    const row = rows[recordIndex];
    if (!row || !await allowEdit()) return false;
    const rid = reqRef.current;
    setBusy(true);
    const res = await api.updateRow(connectionId, {
      database, schema: table.schema, table: table.name, pk: buildPk(row), changes, sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    setBusy(false);
    if (!res || !res.success) { toast?.(`Update failed: ${(res && res.error) || 'error'}`, 'error'); return false; }
    // Patch the buffer in place: a full reload would lose the reader's position.
    if (rid === reqRef.current) {
      setRows((rs) => { const c = rs.slice(); if (c[recordIndex]) c[recordIndex] = { ...c[recordIndex], ...changes }; return c; });
    }
    toast?.('Record saved', 'success');
    return true;
  };

  const formInsert = async (values) => {
    if (!await allowEdit()) return false;
    setBusy(true);
    const res = await api.insertRow(connectionId, {
      database, schema: table.schema, table: table.name, values, sessionId,
    });
    if (res && res.success && sessionId) bumpPending();
    setBusy(false);
    if (!res || !res.success) { toast?.(`Insert failed: ${(res && res.error) || 'error'}`, 'error'); return false; }
    toast?.('Record inserted', 'success');
    reload();
    return true;
  };

  const formDelete = () => {
    if (!rows[recordIndex]) return;
    if (!window.confirm('Delete this record? This cannot be undone.')) return;
    doDelete(recordIndex);
    // The row leaves the buffer, so step back if it was the last one.
    setRecordIndex((i) => Math.max(0, Math.min(i, rows.length - 2)));
  };

  // ── FK navigation ─────────────────────────────────────────────────────────────
  const openFk = (col, value) => {
    const meta = fkByCol[col];
    if (!meta || !onOpenTable || value == null) return;
    onOpenTable(meta.refTable, { col: meta.refColumn, value, schema: meta.refSchema });
  };

  // ── Export (the loaded buffer) ────────────────────────────────────────────────
  // The buffer now holds up to MAX_BUFFER rows (it used to be one page of ≤500), and
  // every exporter serialises the whole thing into one string on the main thread.
  const base = table.name;
  const bigOk = (n) => n <= EXPORT_CONFIRM
    || window.confirm(`Export ${n.toLocaleString()} rows? Building the file can freeze this tab for a while.`);
  // .xls (and a printable HTML report) can't carry more than XLS_MAX rows usefully.
  const xlsRows = () => (rows.length > XLS_MAX ? rows.slice(0, XLS_MAX) : rows);
  const warnCap = () => {
    if (rows.length > XLS_MAX) toast?.(`Limited to the first ${XLS_MAX.toLocaleString()} of ${rows.length.toLocaleString()} loaded rows.`, 'warn');
  };
  const exportCSV = () => { if (bigOk(rows.length)) download(`${base}.csv`, rowsToCsv(columns.map((c) => c.name), rows, loadCsvOptions()), 'text/csv;charset=utf-8'); };
  const exportJSON = () => { if (bigOk(rows.length)) download(`${base}.json`, JSON.stringify(rows, null, 2), 'application/json'); };
  const exportExcel = () => {
    if (!bigOk(Math.min(rows.length, XLS_MAX))) return;
    warnCap();
    exportRowsToExcel(columns.map((c) => c.name), xlsRows(), `${base}.xls`);
  };
  const exportHtml = () => {
    if (!bigOk(rows.length)) return;
    download(
      `${base}.html`,
      rowsToHtml(columns.map((c) => c.name), rows, { title: `${table.schema ? `${table.schema}.` : ''}${table.name}` }),
      'text/html;charset=utf-8',
    );
  };

  // INSERT statements for the loaded rows. The dialect comes from the live
  // connection so the identifier quoting matches the engine the rows came from
  // — a file full of "orders" that MySQL cannot read is not a backup.
  const exportInsertSql = () => {
    if (!bigOk(rows.length)) return;
    try {
      download(
        `${base}.sql`,
        rowsToInsertSql(columns.map((c) => c.name), rows, {
          table: table.name,
          schema: table.schema || '',
          dialect: String(engine || 'postgresql').toLowerCase(),
        }),
        'text/sql;charset=utf-8',
      );
    } catch (err) {
      toast?.(`SQL export failed: ${err.message}`, 'error');
    }
  };

  const exportXML = () => {
    if (!bigOk(rows.length)) return;
    download(`${base}.xml`, rowsToXml(columns.map((c) => c.name), rows, { row: table.name }), 'application/xml');
  };
  const exportParquet = () => {
    if (!bigOk(rows.length)) return;
    try {
      // Bytes, not text — Parquet is a binary columnar file.
      const buf = rowsToParquet(columns.map((c) => c.name), rows);
      download(`${base}.parquet`, buf, 'application/octet-stream');
    } catch (err) {
      toast?.(`Parquet export failed: ${err.message}`, 'error');
    }
  };

  const openReport = () => {
    if (!bigOk(Math.min(rows.length, XLS_MAX))) return;
    warnCap();
    setShowReport(true);
  };

  const colSpan = columns.length + 3; // checkbox + rownum + actions

  // ── Virtual window ────────────────────────────────────────────────────────────
  // Only this slice is mounted; two spacer <tr>s stand in for the rows above and
  // below so the scrollbar geometry matches the full buffer.
  const windowRows = Math.ceil(viewH / ROW_H) + OVERSCAN * 2;
  const firstRow = Math.max(0, Math.min(
    topIndex - OVERSCAN,
    Math.max(0, rows.length - windowRows),
  ));
  const lastRow = Math.min(rows.length, firstRow + windowRows);
  const padTop = firstRow * ROW_H;
  const padBottom = (rows.length - lastRow) * ROW_H;

  return (
    <>
    <div className={styles.overlay} {...backdrop(requestClose)}>
      <div className={styles.modal} role="dialog" aria-label={`Data — ${table.name}`}>
        {/* Header */}
        <div className={styles.header}>
          <Table2 size={15} className={styles.icon} />
          <span className={styles.title}>{multi ? `${table.schema}.${table.name}` : table.name}</span>
          <span className={styles.sub}>
            {rows.length.toLocaleString()} loaded{total != null ? ` of ${total.toLocaleString()}` : ''}
          </span>
          <div className={styles.spacer} />
          {/* The draft row is the first tbody child, so jump to the top or it lands
              off-screen at any scroll depth (the buffer can be 200k rows tall). */}
          {!fixedRows && <button className={`btn btn-primary ${styles.tool}`} disabled={inserting} onClick={() => { setInserting(true); setInsertDraft({}); scrollToTop(); }} title="Insert a new row">
            <Plus size={14} /> Add row
          </button>}
          <div className={styles.popWrap}>
            <button
              className={`btn ${styles.tool}`}
              onClick={() => { setShowExport((v) => !v); setShowCols(false); setShowViews(false); }}
              disabled={!rows.length}
              title="Export the loaded rows"
            >
              <Download size={13} /> Export
            </button>
            {showExport && (
              <div className={styles.pop}>
                <div className={styles.popHead}>
                  Export {rows.length.toLocaleString()} loaded row{rows.length === 1 ? '' : 's'}
                  <button className={styles.iconBtn} onClick={() => setShowExport(false)} title="Close"><X size={13} /></button>
                </div>
                <div className={styles.popList}>
                  {[
                    ['csv', 'CSV', exportCSV, 'Delimited text for spreadsheets, written as the CSV options say'],
                    ['json', 'JSON', exportJSON, 'One array of row objects'],
                    ['excel', 'Excel', exportExcel, `Opens in Excel / LibreOffice (first ${XLS_MAX.toLocaleString()} rows)`],
                    ['xml', 'XML', exportXML, 'One element per row, nulls marked xsi:nil'],
                    ['parquet', 'Parquet', exportParquet, 'Columnar — DuckDB, Spark, pandas'],
                    ['html', 'HTML', exportHtml, 'A standalone table, for mailing or a ticket'],
                    ['sql', 'SQL', exportInsertSql, 'INSERT statements, quoted for this engine'],
                  ].map(([id, label, fn, hint]) => (
                    <button
                      key={id}
                      className={styles.popApply}
                      onClick={() => { setShowExport(false); fn(); }}
                      title={hint}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <CsvOptions />
              </div>
            )}
          </div>
          {!fixedRows && <button className={`btn ${styles.tool}`} onClick={() => setShowImport(true)} title="Import rows from CSV/JSON into this table">
            <Upload size={13} /> Import
          </button>}
          <button className={`btn ${styles.tool}`} onClick={() => setShowTransfer(true)} title="Copy this table's rows to another database">
            <ArrowRightLeft size={13} /> Transfer
          </button>
          <button className={`btn ${styles.tool}`} onClick={() => setShowAgg((s) => !s)} title="Aggregate / calc panel (loaded rows)">
            <Sigma size={13} /> Stats
          </button>
          <span className={styles.viewSwitch} role="group" aria-label="View">
            {['grid', 'form'].map((v) => (
              <button
                key={v}
                type="button"
                className={`${styles.viewBtn} ${view === v ? styles.viewBtnOn : ''}`}
                aria-pressed={view === v}
                onClick={() => setView(v)}
                title={v === 'grid' ? 'Table of rows' : 'One record at a time, in a form'}
              >
                {v === 'grid' ? <Table2 size={13} /> : <ClipboardList size={13} />}
                {v === 'grid' ? 'Grid' : 'Form'}
              </button>
            ))}
          </span>
          <div className={styles.popWrap}>
            <button
              className={`btn ${styles.tool} ${layout ? styles.toolOn : ''}`}
              onClick={() => { setShowCols((v) => !v); setShowViews(false); }}
              title="Show, hide and reorder columns"
            >
              <Columns3 size={13} /> Columns{allColumns.length > columns.length ? ` (${allColumns.length - columns.length} hidden)` : ''}
            </button>
            {showCols && (
              <div className={styles.pop}>
                <div className={styles.popHead}>
                  Columns
                  <button className={styles.iconBtn} onClick={() => setShowCols(false)} title="Close"><X size={13} /></button>
                </div>
                <div className={styles.popList}>
                  {currentLayout().order
                    .map((n) => allColumns.find((c) => c.name === n))
                    .filter(Boolean)
                    .map((c, i, arr) => (
                      <div key={c.name} className={styles.popRow}>
                        <label className={styles.popLabel}>
                          <input
                            type="checkbox"
                            checked={!(layout?.hidden || []).includes(c.name)}
                            onChange={() => toggleColumn(c.name)}
                          />
                          {c.name}
                        </label>
                        <button className={styles.iconBtn} disabled={i === 0} onClick={() => moveColumn(c.name, -1)} title="Move up"><ArrowUp size={12} /></button>
                        <button className={styles.iconBtn} disabled={i === arr.length - 1} onClick={() => moveColumn(c.name, 1)} title="Move down"><ArrowDown size={12} /></button>
                      </div>
                    ))}
                </div>
                <div className={styles.popFoot}>
                  <button className={`btn ${styles.tool}`} onClick={saveCurrentLayout}>Save as…</button>
                  <button className={`btn ${styles.tool}`} onClick={() => setLayout(null)} disabled={!layout}>Reset</button>
                </div>
                {layoutList.length > 0 && (
                  <div className={styles.popList}>
                    {layoutList.map((l) => (
                      <div key={l.name} className={styles.popRow}>
                        <button className={styles.popApply} onClick={() => { setLayout({ order: l.order, hidden: l.hidden }); setShowCols(false); }}>
                          {l.name}
                        </button>
                        <button className={styles.iconBtn} onClick={() => removeSavedLayout(l.name)} title={`Delete layout ${l.name}`}><Trash2 size={12} /></button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className={styles.popWrap}>
            <button
              className={`btn ${styles.tool}`}
              onClick={() => { setShowViews((v) => !v); setShowCols(false); }}
              title="Saved filters for this table"
            >
              <Bookmark size={13} /> Filters{filterList.length ? ` (${filterList.length})` : ''}
            </button>
            {showViews && (
              <div className={styles.pop}>
                <div className={styles.popHead}>
                  Saved filters
                  <button className={styles.iconBtn} onClick={() => setShowViews(false)} title="Close"><X size={13} /></button>
                </div>
                {filterList.length === 0 ? (
                  <div className={styles.popEmpty}>Type a filter in the grid, then save it here.</div>
                ) : (
                  <div className={styles.popList}>
                    {filterList.map((f) => (
                      <div key={f.name} className={styles.popRow}>
                        <button
                          className={styles.popApply}
                          onClick={() => applySavedFilter(f)}
                          title={Object.entries(f.filters).map(([k, v]) => `${k}=${v}`).join(', ')}
                        >
                          {f.name}
                        </button>
                        <button className={styles.iconBtn} onClick={() => removeSavedFilter(f.name)} title={`Delete filter ${f.name}`}><Trash2 size={12} /></button>
                      </div>
                    ))}
                  </div>
                )}
                <div className={styles.popFoot}>
                  <button className={`btn ${styles.tool}`} onClick={saveCurrentFilter}>Save current</button>
                </div>
              </div>
            )}
          </div>
          {/* Entry point for the wider scopes. The bulk bar's own "Set column"
              needs a selection to exist; "every row matching the filter" is the
              case where there is deliberately nothing selected. */}
          {!fixedRows && <button
            className={`btn ${styles.tool}`}
            onClick={() => setBulkSet({ col: allColumns[0]?.name || '', value: '', scope: selected.size ? 'selected' : 'filtered' })}
            disabled={!!bulkSet}
            title="Set one column across the selected rows, every loaded row, or every row matching the filter"
          >
            <Pencil size={13} /> Set column
          </button>}
          {canEdit && (
            <button className={`btn ${styles.tool}`} onClick={() => setShowMock(true)} title="Generate mock/test data into this table">
              <Wand2 size={13} /> Generate
            </button>
          )}
          <button className={`btn ${styles.tool}`} onClick={() => setShowCompare(true)} title="Compare & sync this table against another">
            <GitCompare size={13} /> Compare
          </button>
          <button className={`btn ${styles.tool}`} onClick={openReport} disabled={!rows.length} title="Generate a printable report of the loaded rows">
            <FileText size={13} /> Report
          </button>
          {canEdit && !txn && (
            <button
              type="button"
              className={`btn ${styles.tool}`}
              onClick={beginTxn}
              disabled={txnBusy}
              title="Manual-commit mode: batch your edits into one transaction and commit or discard them together"
            >
              <GitBranch size={13} /> Txn
            </button>
          )}
          {txn && (
            <>
              <span className={styles.txnBadge} title="Changes made in this transaction, not yet visible to anyone else">
                TXN · {txn.pending} pending
              </span>
              <button type="button" className={`btn ${styles.tool}`} onClick={() => endTxn('commit')} disabled={txnBusy} title="Commit every change in this transaction">
                <Check size={13} /> Commit
              </button>
              <button type="button" className={`btn ${styles.tool} ${styles.txnDiscard}`} onClick={() => endTxn('rollback')} disabled={txnBusy} title="Discard every change in this transaction">
                <Undo2 size={13} /> Rollback
              </button>
            </>
          )}
          <button className={styles.iconBtn} onClick={() => reload()} title="Reload"><RefreshCw size={14} className={loading ? styles.spin : ''} /></button>
          <button className={styles.iconBtn} onClick={requestClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Editing-disabled notice */}
        {!canEdit && (
          <div className={styles.note}>
            <Key size={12} /> This table has no primary key — rows are read-only (no inline edit or delete).
          </div>
        )}

        {/* Bulk action bar — rows are selected, or Set column is open over a
            wider scope that needs no selection at all. */}
        {(selected.size > 0 || bulkSet) && (
          <div className={styles.bulkBar}>
            <span className={styles.bulkCount}>{selected.size > 0 ? `${selected.size} selected` : 'Set column'}</span>
            <div className={styles.spacer} />
            {selected.size > 0 && (
              <>
                <button className={`btn ${styles.tool}`} onClick={copySelected}
                  title="Copy the selected rows to the clipboard as TSV — paste straight into a spreadsheet">
                  <ClipboardList size={13} /> Copy
                </button>
                <button className={`btn ${styles.tool}`} onClick={exportSelected} title="Export selected rows as CSV">
                  <Download size={13} /> Export selected
                </button>
                <RowSqlMenu
                  rows={rows.filter((r) => { const k = rowKey(r); return k && selected.has(k); })}
                  sqlOptions={sqlOptions} toast={toast} label="Copy as SQL"
                />
              </>
            )}
            {bulkSet ? (
              <>
                <select
                  className={`select ${styles.tool}`}
                  value={bulkScope}
                  onChange={(e) => setBulkSet((b) => ({ ...b, scope: e.target.value }))}
                  aria-label="Which rows to set"
                >
                  {BULK_SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
                <select
                  className={`select ${styles.tool}`}
                  value={bulkSet.col}
                  onChange={(e) => setBulkSet((b) => ({ ...b, col: e.target.value }))}
                  aria-label="Column to set on every selected row"
                >
                  {allColumns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
                <span className={styles.bulkEq}>=</span>
                <input
                  className={`input ${styles.bulkInput}`}
                  value={bulkSet.value}
                  placeholder={colByName[bulkSet.col]?.nullable ? 'blank = NULL' : 'value'}
                  onChange={(e) => setBulkSet((b) => ({ ...b, value: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') bulkUpdate(); if (e.key === 'Escape') setBulkSet(null); }}
                  aria-label="Value to set on every selected row"
                />
                <button
                  className={`btn btn-primary ${styles.tool}`}
                  onClick={bulkUpdate}
                  // The filtered scope needs no primary key — the server
                  // addresses rows by the filter, not by key — so it stays
                  // available on a keyless table, where the other two cannot be.
                  disabled={bulkBusy || (bulkScope !== 'filtered' && !canEdit) || bulkCount === 0}
                  title={describeBulkScope(bulkScope, { count: bulkCount, table: table.name, column: bulkSet.col })}
                >
                  {bulkBusy ? <Loader2 size={13} className={styles.spin} /> : <Check size={13} />} Set {bulkCount == null ? 'matching' : bulkCount.toLocaleString()}
                </button>
                <button className={`btn ${styles.tool}`} onClick={() => setBulkSet(null)} disabled={bulkBusy}>Cancel</button>
              </>
            ) : (
              <button
                className={`btn ${styles.tool}`}
                onClick={() => setBulkSet({ col: allColumns[0]?.name || '', value: '', scope: 'selected' })}
                disabled={!canEdit}
                title={canEdit ? 'Set one column on every selected row' : 'This table has no primary key — rows are read-only'}
              >
                <Pencil size={13} /> Set column
              </button>
            )}
            {/* Bulk delete is selection-only; it has no widened scope. */}
            {selected.size > 0 && (confirmBulk ? (
              <>
                <button className={`btn btn-danger ${styles.tool}`} onClick={bulkDelete} disabled={bulkBusy} title="Confirm bulk delete">
                  {bulkBusy ? <Loader2 size={13} className={styles.spin} /> : <Trash2 size={13} />} Confirm delete {selected.size}
                </button>
                <button className={`btn ${styles.tool}`} onClick={() => setConfirmBulk(false)} disabled={bulkBusy}>Cancel</button>
              </>
            ) : (
              <button className={`btn btn-r ${styles.tool}`} onClick={() => setConfirmBulk(true)} title="Delete all selected rows">
                <Trash2 size={13} /> Delete selected
              </button>
            ))}
            <button className={styles.iconBtn} onClick={() => { setSelected(new Set()); setConfirmBulk(false); setBulkSet(null); }} title="Clear selection"><X size={14} /></button>
          </div>
        )}

        {/* Calc / aggregate panel (current page) */}
        {showAgg && (
          <div className={styles.aggPanel}>
            <span className={styles.aggTitle}>Stats · loaded rows ({rows.length.toLocaleString()} rows)</span>
            <div className={styles.aggScroll}>
              {aggregates.map((a) => (
                <div key={a.name} className={styles.aggCard}>
                  <div className={styles.aggName} title={a.name}>{a.name}</div>
                  <div className={styles.aggRow}><span>count</span><b>{a.count}</b></div>
                  <div className={styles.aggRow}><span>distinct</span><b>{a.distinct}</b></div>
                  {a.nulls > 0 && <div className={styles.aggRow}><span>nulls</span><b>{a.nulls}</b></div>}
                  {a.numeric && (
                    <>
                      <div className={styles.aggRow}><span>sum</span><b>{fmtN(a.sum)}</b></div>
                      <div className={styles.aggRow}><span>avg</span><b>{fmtN(a.avg)}</b></div>
                      <div className={styles.aggRow}><span>min</span><b>{fmtN(a.min)}</b></div>
                      <div className={styles.aggRow}><span>max</span><b>{fmtN(a.max)}</b></div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Body */}
        <div className={styles.body}>
          {error && (
            <div className={styles.errWrap}>
              <Diagnostics diagnostics={diag} message={error} />
              {/* A chunk can fail mid-buffer: resume from where it stopped instead of
                  forcing a Refresh that throws away everything already loaded. */}
              {rows.length > 0 && !loading && (
                <button type="button" className={`btn ${styles.tool} ${styles.retryBtn}`} onClick={() => { setError(null); setDiag(null); fetchChunk(false); }}>
                  <RefreshCw size={13} /> Retry loading more
                </button>
              )}
            </div>
          )}
          {view === 'form' ? (
            <RecordForm
              columns={allColumns}
              rows={rows}
              index={Math.min(recordIndex, Math.max(0, rows.length - 1))}
              onIndex={setRecordIndex}
              onSave={formSave}
              onInsert={formInsert}
              onDelete={formDelete}
              canEdit={canEdit}
              fkOptions={formFkOptions}
              scope={scope}
              busy={busy}
              toast={toast}
            />
          ) : loading && rows.length === 0 && !inserting ? (
            <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Loading…</div>
          ) : !error && rows.length === 0 && !inserting ? (
            <div className={styles.center}>No rows.</div>
          ) : (
            <div
                className={styles.tableWrap}
                ref={scrollRef}
                onScroll={onScroll}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'c' || !block) return;
                  // Text being edited or marked elsewhere keeps the normal copy.
                  if (e.target.closest('input, textarea, select') || String(window.getSelection?.() || '')) return;
                  e.preventDefault();
                  copyBlock(false);
                }}
                onPaste={(e) => {
                  // Only intercept a real block; a single value pasted into the
                  // open cell editor must keep working the way it always has.
                  if (edit) return;
                  const text = e.clipboardData?.getData('text/plain') || '';
                  if (!looksLikeTable(text)) return;
                  e.preventDefault();
                  pasteBlock(text);
                }}
              >
              <table className={styles.table}>
                {/* Fixed geometry. Without it the browser re-derives column widths from
                    whichever ~58 rows are mounted, so columns jitter on every scroll frame. */}
                <colgroup>
                  <col style={{ width: W_CHECK }} />
                  <col style={{ width: W_ROWNUM }} />
                  {columns.map((c) => <col key={c.name} style={{ width: W_COL }} />)}
                  <col style={{ width: W_ACTIONS }} />
                </colgroup>
                <thead>
                  <tr>
                    <th className={`${styles.checkH}${leadClass}`} style={leadStyle('check')}>
                      <input
                        type="checkbox"
                        className={styles.checkbox}
                        checked={allSelected}
                        disabled={!canEdit || selectableCount === 0}
                        onChange={toggleAll}
                        title="Select all loaded rows"
                      />
                    </th>
                    <th className={`${styles.rownumH}${leadClass}`} style={leadStyle('rownum')}>#</th>
                    {columns.map((c, ci) => {
                      const pos = sortPosition(sortList, c.name);
                      const isFrozen = !!frozenMap[c.name];
                      const active = pos > 0;
                      const dir = sortDirection(sortList, c.name);
                      return (
                        <th key={c.name} className={`${styles.colHead}${fzClass(c.name)}`} style={fzStyle(c.name)} onClick={(e) => toggleSort(c.name, e.shiftKey)} title={`${c.name} — ${c.type || ''}`}>
                          <span className={styles.colHeadInner}>
                            {c.isPk && <Key size={10} className={styles.pkIcon} />}
                            <span className={styles.colName}>{c.name}</span>
                            {c.isFk && <span className={styles.fkTag}>FK</span>}
                            {active && (dir === 'ASC' ? <ArrowUp size={11} className={styles.sortIcon} /> : <ArrowDown size={11} className={styles.sortIcon} />)}
                            {sortList.length > 1 && pos > 0 && <span className={styles.sortPos}>{pos}</span>}
                            <button
                              className={`${styles.pinBtn} ${isFrozen ? styles.pinOn : ''}`}
                              onClick={(e) => { e.stopPropagation(); setFrozen(isFrozen ? ci : ci + 1); }}
                              aria-label={isFrozen ? `Unfreeze from ${c.name}` : `Freeze through ${c.name}`}
                              title={isFrozen ? 'Unfreeze this column and the ones after it' : 'Freeze every column up to and including this one'}
                            >
                              <Pin size={10} />
                            </button>
                            <button
                              className={`${styles.pinBtn} ${colFormats[c.name] ? styles.pinOn : ''}`}
                              onClick={(e) => { e.stopPropagation(); setFormatFor(formatFor === c.name ? null : c.name); }}
                              aria-label={`Format ${c.name}`}
                              title={colFormats[c.name] ? `Shown as ${colFormats[c.name].id}` : 'Number format for this column'}
                            >
                              <Hash size={10} />
                            </button>
                            {formatFor === c.name && (
                              <div className={styles.pop} onClick={(e) => e.stopPropagation()}>
                                <div className={styles.popHead}>Format {c.name}</div>
                                <div className={styles.popList}>
                                  {FORMATS.map((f) => (
                                    <button
                                      key={f.id}
                                      className={styles.popApply}
                                      onClick={() => setColFormat(c.name, f.id === 'currency' ? { id: 'currency', currency: 'USD' } : f.id)}
                                    >
                                      {f.label}{colFormats[c.name]?.id === f.id ? ' ✓' : ''}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </span>
                        </th>
                      );
                    })}
                    <th className={styles.actionsH}></th>
                  </tr>
                  <tr className={styles.filterRow}>
                    <th className={`${styles.checkH}${leadClass}`} style={leadStyle('check')}></th>
                    <th className={`${styles.rownumH}${leadClass}`} style={leadStyle('rownum')}></th>
                    {columns.map((c) => (
                      <th key={c.name} className={`${styles.filterCell}${fzClass(c.name)}`} style={fzStyle(c.name)}>
                        <input
                          className={styles.filterInput}
                          value={filterDraft[c.name] ?? ''}
                          placeholder={opForType(c.type) === 'LIKE' ? 'contains…' : '= value'}
                          onChange={(e) => setFilterDraft((f) => ({ ...f, [c.name]: e.target.value }))}
                        />
                      </th>
                    ))}
                    <th className={styles.actionsH}></th>
                  </tr>
                </thead>
                <tbody>
                  {/* Insert draft row */}
                  {inserting && (
                    <tr className={styles.insertRow}>
                      <td className={`${styles.checkCell}${leadClass}`} style={leadStyle('check')}></td>
                      <td className={`${styles.rownum}${leadClass}`} style={leadStyle('rownum')}><Plus size={12} /></td>
                      {columns.map((c) => (
                        <td key={c.name} className={`${styles.editingCell}${fzClass(c.name)}`} style={fzStyle(c.name)}>
                          <input
                            className={styles.cellInput}
                            value={insertDraft[c.name] ?? ''}
                            placeholder={c.isAutoIncrement ? '(auto)' : c.nullable ? 'null' : ''}
                            onChange={(e) => setInsertDraft((d) => ({ ...d, [c.name]: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') saveInsert(); }}
                          />
                        </td>
                      ))}
                      <td className={styles.actions}>
                        <button className={styles.saveBtn} onClick={saveInsert} disabled={busy} title="Save new row">
                          {busy ? <Loader2 size={13} className={styles.spin} /> : <Check size={13} />}
                        </button>
                        <button className={styles.cancelBtn} onClick={() => { setInserting(false); setInsertDraft({}); }} title="Cancel"><X size={13} /></button>
                      </td>
                    </tr>
                  )}

                  {/* Virtual spacer — the rows scrolled off the top */}
                  {padTop > 0 && (
                    <tr className={styles.vpad} aria-hidden="true"><td colSpan={colSpan} style={{ height: padTop }} /></tr>
                  )}

                  {/* Data rows (visible window only) */}
                  {rows.slice(firstRow, lastRow).map((row, vi) => {
                    const i = firstRow + vi; // absolute index into the buffer
                    const rowPk = canEdit && pkCols.every((c) => !isNull(row[c]));
                    const key = rowKey(row);
                    return (
                      <tr
                        key={i}
                        className={`${i % 2 ? styles.zebra : ''} ${key && selected.has(key) ? styles.selectedRow : ''}`}
                      >
                        <td className={`${styles.checkCell}${leadClass}`} style={leadStyle('check')}>
                          {key && (
                            <input
                              type="checkbox"
                              className={styles.checkbox}
                              checked={selected.has(key)}
                              onChange={() => toggleRow(row)}
                              title="Select row"
                            />
                          )}
                        </td>
                        <td
                          className={`${styles.rownum} ${styles.rowPick}${leadClass}`}
                          style={leadStyle('rownum')}
                          onMouseDown={(e) => pickCells(e, i, null)}
                          onMouseEnter={(e) => dragCells(e, i, columns[columns.length - 1]?.name)}
                          title="Select the whole row for copying"
                        >{i + 1}</td>
                        {columns.map((c, ci) => {
                          const editing = edit && edit.rowIndex === i && edit.col === c.name;
                          const val = row[c.name];
                          const fk = fkByCol[c.name];
                          const locked = pkCols.includes(c.name);
                          if (editing) {
                            // FK columns get a datalist of referenced values (free typing
                            // still allowed — a value the list doesn't carry is never blocked).
                            const opts = fk ? fkOptions[fkKey(fk)] : null;
                            return (
                              <td key={c.name} className={`${styles.editingCell}${fzClass(c.name)}`} style={fzStyle(c.name)}>
                                <input
                                  ref={editInputRef}
                                  className={styles.cellInput}
                                  value={edit.value}
                                  list={opts?.length ? listId : undefined}
                                  placeholder={fk ? `${fk.refTable}.${fk.refColumn}` : undefined}
                                  onChange={(e) => setEdit((ed) => ({ ...ed, value: e.target.value }))}
                                  onBlur={commitEdit}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitEdit(); }
                                    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEdit(null); }
                                  }}
                                />
                                {opts?.length > 0 && (
                                  <datalist id={listId}>
                                    {opts.map((o) => (
                                      o.label ? <option key={o.value} value={o.value}>{o.label}</option>
                                        : <option key={o.value} value={o.value} />
                                    ))}
                                  </datalist>
                                )}
                              </td>
                            );
                          }
                          return (
                            <td
                              key={c.name}
                              className={`${styles.cell} ${locked ? styles.lockedCell : ''} ${canEdit && !locked ? styles.editable : ''}${fzClass(c.name)}`}
                              style={{ ...fzStyle(c.name), ...(alignsRight(colFormats[c.name]) ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } : {}) }}
                              title={show(c.name, val)}
                              onMouseDown={(e) => pickCells(e, i, c.name)}
                              onMouseEnter={(e) => dragCells(e, i, c.name)}
                              onDoubleClick={() => startEdit(i, c.name)}
                              data-picked={block && i >= block.top && i <= block.bottom && ci >= block.left && ci <= block.right ? 'true' : undefined}
                            >
                              {isNull(val) ? (
                                <span className={styles.nullTag}>NULL</span>
                              ) : fk && onOpenTable ? (
                                <span className={styles.fkCell}>
                                  <span className={styles.cellText}>{show(c.name, val)}</span>
                                  <button
                                    className={styles.fkBtn}
                                    onClick={(e) => { e.stopPropagation(); openFk(c.name, val); }}
                                    data-virtual={fk.virtual ? 'true' : undefined}
                                    // Dashed, matching the ERD's convention for the same thing.
                                    // Inline rather than a CSS class because the distinction is
                                    // one property and the stylesheet has no virtual variant.
                                    style={fk.virtual ? { outline: '1px dashed currentColor', outlineOffset: '1px' } : undefined}
                                    title={fk.virtual
                                      ? `Open ${fk.refTable} where ${fk.refColumn} = ${fmt(val)} — virtual relationship, declared here and not enforced by the database`
                                      : `Open ${fk.refTable} where ${fk.refColumn} = ${fmt(val)}`}
                                  >
                                    <ExternalLink size={11} />
                                  </button>
                                </span>
                              ) : (typeof val === 'object' || (typeof val === 'string' && (val.length > 60 || worthViewing(val)))) ? (
                                <span className={styles.fkCell}>
                                  <span className={styles.cellText}>{show(c.name, val)}</span>
                                  <button
                                    className={styles.fkBtn}
                                    onClick={(e) => { e.stopPropagation(); setViewerCell({ value: val, col: c.name, rowIndex: i }); }}
                                    title="View value"
                                  >
                                    <Maximize2 size={11} />
                                  </button>
                                </span>
                              ) : (
                                <span className={styles.cellText}>{show(c.name, val)}</span>
                              )}
                            </td>
                          );
                        })}
                        <td className={styles.actions}>
                          <RowSqlMenu rows={[row]} sqlOptions={sqlOptions} toast={toast} />
                          {references.length > 0 && (
                            <span className={styles.refsWrap}>
                              <button
                                className={styles.refBtn}
                                onClick={() => setRefsFor(refsFor === i ? null : i)}
                                title={`Rows in other tables that reference this one (${references.length})`}
                              >
                                <GitBranch size={13} />
                              </button>
                              {refsFor === i && (
                                <>
                                  <span className={styles.refsBackdrop} onClick={() => setRefsFor(null)} />
                                  <span className={styles.refsMenu} role="menu">
                                    <span className={styles.refsTitle}>Referenced by</span>
                                    {references.map((ref) => {
                                      const filter = childFilterFor(ref, row);
                                      return (
                                        <button
                                          key={ref.name}
                                          role="menuitem"
                                          className={styles.refsItem}
                                          disabled={!filter || !onOpenTable}
                                          title={filter
                                            ? `Open ${ref.table} filtered to this row`
                                            : 'This reference cannot be followed (composite key, or the value is NULL)'}
                                          onClick={() => {
                                            setRefsFor(null);
                                            if (filter && onOpenTable) onOpenTable(ref.table, filter);
                                          }}
                                        >
                                          {describeReference(ref)}
                                        </button>
                                      );
                                    })}
                                  </span>
                                </>
                              )}
                            </span>
                          )}
                          {canEdit && (
                            confirmDelete === i ? (
                              <span className={styles.confirm}>
                                <button className={styles.confirmYes} onClick={() => doDelete(i)} title="Confirm delete"><Check size={12} /></button>
                                <button className={styles.cancelBtn} onClick={() => setConfirmDelete(null)} title="Cancel"><X size={12} /></button>
                              </span>
                            ) : (
                              <button
                                className={styles.delBtn}
                                disabled={!rowPk}
                                onClick={() => setConfirmDelete(i)}
                                title={rowPk ? 'Delete row' : 'Cannot delete: primary key value is null'}
                              >
                                <Trash2 size={13} />
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {/* Virtual spacer — the rows below the window */}
                  {padBottom > 0 && (
                    <tr className={styles.vpad} aria-hidden="true"><td colSpan={colSpan} style={{ height: padBottom }} /></tr>
                  )}

                  {loading && rows.length > 0 && (
                    <tr><td className={styles.moreRow} colSpan={colSpan}><Loader2 size={12} className={styles.spin} /> Loading more…</td></tr>
                  )}
                  {rows.length === 0 && inserting && (
                    <tr><td className={styles.emptyHint} colSpan={colSpan}>No rows yet — fill the row above and save.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <div className={styles.footL}>
            <label className={styles.pageSizeLbl} title="Rows fetched per scroll chunk">
              Chunk
              <select
                className={styles.pageSizeSel}
                value={chunkSize}
                onChange={(e) => setChunkSize(Number(e.target.value))}
              >
                {CHUNK_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            {block && view === 'grid' && (
              <span className={styles.blockTools}>
                <span className={styles.pageInfo}>{`Selected cells: ${block.bottom - block.top + 1} × ${block.right - block.left + 1}`}</span>
                <button type="button" className={styles.popApply} onClick={() => copyBlock(false)} title="Copy the selected cells (Ctrl+C)">Copy cells</button>
                <button type="button" className={styles.popApply} onClick={() => copyBlock(true)}>Copy with headers</button>
              </span>
            )}
          </div>
          <div className={styles.footC}>
            <span className={styles.pageInfo}>
              {rows.length.toLocaleString()} rows loaded
              {capped ? ' · buffer limit reached — filter to narrow the result'
                : error ? ' · stopped — see the error above'
                  : done ? ' · all rows loaded'
                    : loading ? ' · loading…' : ''}
            </span>
            {/* A click or a drag marks cells, so editing has to be told. */}
            {canEdit && view === 'grid' && <span className={styles.pageInfo}>Double-click a cell to edit</span>}
          </div>
          <div className={styles.footR}>
            {sortCol && <span className={styles.sortNote}>sorted by {sortList.map((s) => `${s.col} ${s.dir}`).join(', ')}</span>}
          </div>
        </div>
      </div>
    </div>
    {showImport && (
      <ImportDataModal
        connectionId={connectionId} database={database}
        table={table} columns={columns} connection={conn}
        onClose={() => { setShowImport(false); reload(); }} toast={toast}
      />
    )}
    {showTransfer && (
      <DataTransferModal
        connections={connections || []}
        sourceConnectionId={connectionId} sourceDatabase={database}
        sourceTable={table} sourceColumns={columns}
        onClose={() => setShowTransfer(false)} toast={toast}
      />
    )}
    {viewerCell && (
      <CellViewer
          value={viewerCell.value}
          columnName={viewerCell.col}
          column={colByName[viewerCell.col]}
          engine={engine}
          onClose={() => setViewerCell(null)}
          onReplace={canEdit && viewerCell.rowIndex != null
            ? (v) => setCellValue(viewerCell.rowIndex, viewerCell.col, v)
            : undefined}
        />
    )}
    {showMock && (
      <MockDataModal
        table={table} columns={columns}
        connectionId={connectionId} database={database}
        onClose={() => { setShowMock(false); reload(); }} toast={toast}
      />
    )}
    {showCompare && (
      <DataCompareModal
        sourceConnectionId={connectionId} sourceDatabase={database}
        sourceTable={table} sourceColumns={columns}
        connections={connections || []}
        onClose={() => setShowCompare(false)} toast={toast}
      />
    )}
    {showReport && (
      <ReportModal
        title={table.name} columns={columns.map((c) => c.name)} rows={xlsRows()}
        onClose={() => setShowReport(false)}
        toast={toast}
      />
    )}
    </>
  );
}

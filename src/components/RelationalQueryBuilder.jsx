import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Database, Plug, Search, X, Play, Loader, Copy, AlertTriangle,
  ChevronDown, ChevronRight, Plus, Table2, Save, Files,
} from 'lucide-react';
import { useSchema } from '../contexts/SchemaContext';
import { api } from '../utils/api';
import { buildRelationalSchema, isSystemSchema } from '../utils/relationalModel';
import { buildQuerySQL, suggestJoins } from '../utils/queryBuild';
import { normalizeVfks, mergeWithReal, joinCondition } from '../utils/virtualLinks';
import { createTempTableSql, duplicateQuery, tempTableKind } from '../utils/tempTableSql';
import { askText } from '../utils/dialogs';
import { confirmProduction } from '../utils/environment';
import Diagnostics from './Diagnostics';
import styles from './RelationalQueryBuilder.module.css';

const OPS = ['=', '!=', '>', '>=', '<', '<=', 'LIKE', 'NOT LIKE', 'IN', 'NOT IN', 'IS NULL', 'IS NOT NULL'];
const AGGS = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COUNT DISTINCT'];
const JOIN_TYPES = ['INNER', 'LEFT', 'RIGHT', 'FULL'];
const MAX_GRID_ROWS = 200;

/* ── saved queries ───────────────────────────────────────────────────────────
   Keyed per connection: a saved query names tables, and loading one built
   against a different database would quietly produce SQL for tables that are
   not there. Every access is guarded — a private window or blocked site data
   makes localStorage THROW on read, not merely return null, and a saved query
   must never be the reason the builder fails to render. */
const QUERIES_KEY = 'bbf_builder_queries';
function loadSavedQueries(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(`${QUERIES_KEY}:${key}`));
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}
function persistSavedQueries(key, list) {
  try { localStorage.setItem(`${QUERIES_KEY}:${key}`, JSON.stringify(list)); } catch { /* quota / unavailable */ }
}

/* ── small helpers (same idioms as PracticeView/SqlEditor) ── */
function fieldNames(res) {
  if (Array.isArray(res?.fields) && res.fields.length) {
    return res.fields.map((f) => (typeof f === 'string' ? f : f?.name || String(f)));
  }
  if (Array.isArray(res?.rows) && res.rows.length) return Object.keys(res.rows[0]);
  return [];
}
function cellText(v) {
  if (v == null) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
// Encode an alias.column pair as a <select> value (column names may contain dots).
const enc = (alias, column) => JSON.stringify([alias, column]);
const dec = (v) => { try { return JSON.parse(v); } catch { return null; } };
// Same join edge in either direction (used to hide already-accepted suggestions).
const sameEdge = (a, b) =>
  (a.leftAlias === b.leftAlias && a.leftColumn === b.leftColumn && a.rightAlias === b.rightAlias && a.rightColumn === b.rightColumn) ||
  (a.leftAlias === b.rightAlias && a.leftColumn === b.rightColumn && a.rightAlias === b.leftAlias && a.rightColumn === b.leftColumn);

/* Read-only result grid — every value rendered as a React child (XSS-safe). */
function ResultGrid({ fields, rows }) {
  if (!rows.length) {
    return <div className={styles.gridEmpty}>Query ran successfully — no rows returned.</div>;
  }
  const shown = rows.slice(0, MAX_GRID_ROWS);
  return (
    <div className={styles.resultScroll}>
      <table className={styles.resultTable}>
        <thead>
          <tr>
            <th className={styles.rowNumHead}>#</th>
            {fields.map((f) => <th key={f}>{f}</th>)}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, i) => (
            <tr key={i}>
              <td className={styles.rowNum}>{i + 1}</td>
              {fields.map((f) => {
                const txt = cellText(row[f]);
                return (
                  <td key={f} title={txt == null ? 'NULL' : txt}>
                    {txt == null ? <span className={styles.nullCell}>NULL</span> : txt}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RelationalQueryBuilder() {
  const { activeConnection, toast, setActiveTab } = useSchema();
  const connId = activeConnection?.id;
  const engine = String(activeConnection?.type || '').toLowerCase();
  const isSqlite = engine.startsWith('sqlite');

  /* ── schema model ── */
  const [model, setModel] = useState(null); // flat model tables (user schemas only)
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  // Virtual (user-declared) foreign keys. A schema built by an ORM often declares
  // none at the database level, which left this builder offering no join
  // suggestions at all on exactly the schemas that need them most.
  const [vfkRows, setVfkRows] = useState([]);

  /* ── database selection ────────────────────────────────────────────────────
     A saved connection often has NO default database (e.g. host "localhost:5432/"
     with nothing after the slash). Introspecting without one hits the server's
     default database, which usually has no user tables — the grid then reads
     "No tables found" even though the connection is live. So pick a database
     here rather than inheriting a blank one. Key-tagged by connection id so a
     switch derives a fresh value during render instead of via an effect. */
  const [dbPick, setDbPick] = useState(null);   // { key, name }
  const [dbList, setDbList] = useState(null);   // { key, names[] }
  const dbKey = String(connId ?? '');
  const dbNames = dbList?.key === dbKey ? dbList.names : null;
  const db = dbPick?.key === dbKey
    ? dbPick.name
    : (activeConnection?.database || (dbNames && dbNames[0]) || '');

  // Enumerate databases for engines that have more than one (sqlite is a file).
  useEffect(() => {
    if (!connId || isSqlite) return undefined;
    let cancelled = false;
    api.listDatabases(connId)
      .then((r) => {
        if (cancelled) return;
        const names = (r?.databases || r?.rows || []).map((d) => (typeof d === 'string' ? d : d.name)).filter(Boolean);
        if (names.length) setDbList({ key: String(connId), names });
      })
      .catch(() => { /* not fatal — the picker just stays hidden */ });
    return () => { cancelled = true; };
  }, [connId, isSqlite]);

  /* ── query spec ── */
  const [tables, setTables] = useState([]);       // [{ name, alias }]
  const [joins, setJoins] = useState([]);         // [{ type, leftAlias, leftColumn, rightAlias, rightColumn }]
  const [cols, setCols] = useState([]);           // [{ alias, column, agg, as }]
  const [filters, setFilters] = useState([]);     // [{ conj, alias, column, op, value }]
  const [orderBy, setOrderBy] = useState([]);     // [{ alias, column, dir }]
  const [limit, setLimit] = useState('');
  const [distinct, setDistinct] = useState(false);
  // Statement kind. SELECT reads; the other three write, and take a different
  // half of the spec (values/set instead of columns/joins/order).
  const [mode, setMode] = useState('select');
  const [writeCols, setWriteCols] = useState([]);   // [{ column, value, raw }]
  const [allowNoWhere, setAllowNoWhere] = useState(false);

  /* ── saved queries + temporary table ── */
  const [saved, setSaved] = useState(() => loadSavedQueries(String(connId ?? '')));
  const [tempOn, setTempOn] = useState(false);
  const [tempName, setTempName] = useState('');
  const [tempRam, setTempRam] = useState(false);
  // null for engines with no temporary-table syntax (MongoDB, Redis, …), which
  // is how the section stays hidden rather than offering SQL that cannot run.
  const tempKind = tempTableKind(activeConnection?.type);

  /* ── UI state ── */
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [mjLeft, setMjLeft] = useState('');
  const [mjRight, setMjRight] = useState('');
  const [mjType, setMjType] = useState('INNER');

  /* ── run state ── */
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null); // { rows, fields, rowCount }
  const [runError, setRunError] = useState(null); // { message, diagnostics? }
  // Bumped on every connection change so an in-flight run() from the previous
  // connection can't repaint its results/errors into the fresh builder.
  const runEpoch = useRef(0);

  /* Reset the whole spec and (re)load the schema when the connection changes. */
  useEffect(() => {
    runEpoch.current += 1;
    setTables([]); setJoins([]); setCols([]); setFilters([]); setOrderBy([]);
    setLimit(''); setDistinct(false); setSearch(''); setCollapsed(new Set());
    setMode('select'); setWriteCols([]); setAllowNoWhere(false);
    setMjLeft(''); setMjRight(''); setMjType('INNER');
    setResult(null); setRunError(null); setLoadError(null);
    setTempOn(false); setTempName(''); setTempRam(false);
    setSaved(loadSavedQueries(String(connId ?? '')));
    setVfkRows([]);
    if (!connId) { setModel(null); return undefined; }
    let cancelled = false;
    setLoading(true);
    api.introspectSchema(connId, db || undefined)
      .then((r) => {
        if (cancelled) return;
        if (!r.success) { setModel(null); setLoadError({ message: r.error || 'Could not load the schema', diagnostics: r.diagnostics }); return; }
        const schema = buildRelationalSchema(r, { engine });
        const flat = schema.schemas
          .filter((s) => !isSystemSchema(s.name))
          .flatMap((s) => [...s.tables, ...s.views]);
        setModel(flat);
      })
      .catch((err) => { if (!cancelled) { setModel(null); setLoadError({ message: err.message }); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [connId, engine, db]);

  /* Virtual links are scoped to (connection, database), same as the schema. */
  useEffect(() => {
    if (!connId) return undefined;
    let cancelled = false;
    // Promise.resolve, not a bare call: a bundle (or a test stub) without
    // listVirtualFks must still give a working builder, just no virtual joins.
    Promise.resolve(api.listVirtualFks?.(connId, db || ''))
      .then((r) => { if (!cancelled && r?.success) setVfkRows(r.vfks || []); })
      .catch(() => { /* an older server has no /vfk route — joins still work */ });
    return () => { cancelled = true; };
  }, [connId, db]);

  /* ── derived lookups ── */
  const isWrite = mode !== 'select';
  const byName = useMemo(() => {
    const m = new Map();
    (model || []).forEach((t) => { if (!m.has(t.name)) m.set(t.name, t); });
    return m;
  }, [model]);

  const filteredModel = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = model || [];
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }, [model, search]);

  // Every selectable alias.column across the added tables.
  const colOptions = useMemo(
    () => tables.flatMap((t) =>
      (byName.get(t.name)?.columns || []).map((c) => ({ alias: t.alias, column: c.name, label: `${t.alias}.${c.name}` }))),
    [tables, byName],
  );

  // The model the join suggester sees: real FKs plus the user's virtual links,
  // with links to tables that are gone already dropped — a suggestion for a
  // table that is not there would build a JOIN the server rejects.
  const merged = useMemo(() => mergeWithReal(model || [], normalizeVfks(vfkRows)), [model, vfkRows]);

  const suggestions = useMemo(() => {
    if (tables.length < 2 || !model) return [];
    try { return suggestJoins(tables, merged); } catch { return []; }
  }, [tables, model, merged]);
  const openSuggestions = suggestions.filter((s) => !joins.some((j) => sameEdge(j, s)));

  // Which suggested edges came from a virtual link. Taken from `merged`, not the
  // raw rows: a virtual link duplicating a real constraint is already gone from
  // merged, so the surviving suggestion is correctly labelled as the real one.
  const virtualEdges = useMemo(() => {
    const set = new Set();
    for (const t of merged) {
      for (const fk of t.foreignKeys || []) {
        if (!fk.virtual) continue;
        (fk.columns || []).forEach((c, i) => set.add(`${t.name}.${c}>${fk.refTable}.${(fk.refColumns || [])[i]}`));
      }
    }
    return set;
  }, [merged]);
  const nameOf = useMemo(() => Object.fromEntries(tables.map((t) => [t.alias, t.name])), [tables]);
  const linkOf = (s) => ({
    fromTable: nameOf[s.leftAlias], fromColumn: s.leftColumn,
    toTable: nameOf[s.rightAlias], toColumn: s.rightColumn,
  });
  const isVirtual = (s) => {
    const l = linkOf(s);
    return virtualEdges.has(`${l.fromTable}.${l.fromColumn}>${l.toTable}.${l.toColumn}`);
  };

  /* ── live SQL preview ── */
  const built = useMemo(() => {
    if (!tables.length) return { empty: true };
    if (mode !== 'select') {
      try {
        return {
          sql: buildQuerySQL({
            mode,
            tables,
            values: writeCols,
            set: writeCols,
            where: filters,
            allowNoWhere,
          }, engine),
          write: true,
        };
      } catch (err) {
        return { error: err.message };
      }
    }
    const n = Number(limit);
    try {
      const sql = buildQuerySQL({
        tables,
        joins,
        columns: cols.map((c) => ({
          alias: c.alias,
          column: c.column,
          agg: c.agg || undefined,
          as: c.as?.trim() || undefined,
        })),
        where: filters,
        orderBy,
        limit: limit.trim() !== '' && Number.isFinite(n) ? n : null,
        distinct,
      }, engine);
      // Materialising the SELECT into a temporary table replaces the statement
      // rather than sitting beside it, so Copy and Run keep working unchanged.
      if (tempOn && tempKind) {
        return {
          sql: createTempTableSql({ name: tempName, fromSelect: sql, ram: tempRam }, tempKind),
          write: true,
          temp: true,
        };
      }
      return { sql };
    } catch (err) {
      return { error: err.message };
    }
  }, [mode, writeCols, allowNoWhere, tables, joins, cols, filters, orderBy, limit, distinct, engine,
    tempOn, tempKind, tempName, tempRam]);

  /* ── spec mutations ── */
  const addTable = (name) => {
    setTables((prev) => {
      const used = new Set(prev.map((t) => t.alias));
      let i = 1;
      while (used.has(`t${i}`)) i += 1;
      return [...prev, { name, alias: `t${i}` }];
    });
  };
  const removeTable = (alias) => {
    setTables((prev) => prev.filter((t) => t.alias !== alias));
    setJoins((prev) => prev.filter((j) => j.leftAlias !== alias && j.rightAlias !== alias));
    setCols((prev) => prev.filter((c) => c.alias !== alias));
    setFilters((prev) => prev.filter((f) => f.alias !== alias));
    setOrderBy((prev) => prev.filter((o) => o.alias !== alias));
  };

  const toggleCol = (alias, column) => {
    setCols((prev) => {
      const i = prev.findIndex((c) => c.alias === alias && c.column === column);
      if (i >= 0) return prev.filter((_, k) => k !== i);
      return [...prev, { alias, column, agg: '', as: '' }];
    });
  };
  const updateCol = (alias, column, patch) => {
    setCols((prev) => prev.map((c) => (c.alias === alias && c.column === column ? { ...c, ...patch } : c)));
  };
  const selectAll = (t) => {
    const all = (byName.get(t.name)?.columns || []).map((c) => c.name);
    setCols((prev) => {
      const have = new Set(prev.filter((c) => c.alias === t.alias).map((c) => c.column));
      return [...prev, ...all.filter((n) => !have.has(n)).map((n) => ({ alias: t.alias, column: n, agg: '', as: '' }))];
    });
  };
  const selectNone = (t) => setCols((prev) => prev.filter((c) => c.alias !== t.alias));

  const addManualJoin = () => {
    const l = dec(mjLeft); const r = dec(mjRight);
    if (!l || !r) { toast('Pick both sides of the join', 'error'); return; }
    if (l[0] === r[0]) { toast('A join needs two different table aliases', 'error'); return; }
    setJoins((prev) => [...prev, { type: mjType, leftAlias: l[0], leftColumn: l[1], rightAlias: r[0], rightColumn: r[1] }]);
    setMjLeft(''); setMjRight('');
  };

  const addWriteCol = () => {
    const first = (byName.get(tables[0]?.name)?.columns || [])
      .find((c) => !writeCols.some((w) => w.column === c.name));
    if (!first) { toast('Every column is already set', 'error'); return; }
    setWriteCols((prev) => [...prev, { column: first.name, value: '', raw: false }]);
  };
  const updateWriteCol = (i, patch) => setWriteCols((prev) => prev.map((w, k) => (k === i ? { ...w, ...patch } : w)));

  const addFilter = () => {
    const first = colOptions[0];
    if (!first) { toast('Add a table first', 'error'); return; }
    setFilters((prev) => [...prev, { conj: 'AND', alias: first.alias, column: first.column, op: '=', value: '' }]);
  };
  const updateFilter = (i, patch) => setFilters((prev) => prev.map((f, k) => (k === i ? { ...f, ...patch } : f)));

  const addOrder = () => {
    const first = colOptions[0];
    if (!first) { toast('Add a table first', 'error'); return; }
    setOrderBy((prev) => [...prev, { alias: first.alias, column: first.column, dir: 'ASC' }]);
  };
  const updateOrder = (i, patch) => setOrderBy((prev) => prev.map((o, k) => (k === i ? { ...o, ...patch } : o)));

  const toggleGroup = (alias) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(alias)) next.delete(alias); else next.add(alias);
      return next;
    });
  };

  /* ── saved queries ── */
  const persistQueries = (next) => { setSaved(next); persistSavedQueries(dbKey, next); };

  const saveQuery = async () => {
    // askText, not window.prompt: prompt() throws in Electron, so a packaged
    // build would lose this button entirely.
    const name = await askText({
      title: 'Save query',
      message: 'Name this query so you can come back to it.',
      defaultValue: `Query ${saved.length + 1}`,
    });
    if (name == null || !name.trim()) return;
    const spec = { mode, tables, joins, cols, filters, orderBy, limit, distinct, writeCols, allowNoWhere };
    persistQueries([...saved, { id: crypto.randomUUID(), name: name.trim(), spec: structuredClone(spec) }]);
    toast('Query saved', 'success');
  };

  const openQuery = (q) => {
    // Clone on the way out too: without it the builder's state would be the
    // same objects the saved list holds, and editing would rewrite the save.
    const s = structuredClone(q.spec || {});
    setMode(s.mode || 'select');
    setTables(s.tables || []); setJoins(s.joins || []); setCols(s.cols || []);
    setFilters(s.filters || []); setOrderBy(s.orderBy || []);
    setLimit(s.limit ?? ''); setDistinct(!!s.distinct);
    setWriteCols(s.writeCols || []); setAllowNoWhere(!!s.allowNoWhere);
    setResult(null); setRunError(null);
  };

  const duplicate = (q) => {
    persistQueries([...saved, duplicateQuery(q, crypto.randomUUID())]);
    toast(`Duplicated "${q.name}"`, 'success');
  };

  const deleteQuery = (q) => {
    // The X sits next to Duplicate; a misclick would otherwise throw away work
    // with no undo, since nothing else holds a copy of the spec.
    if (!window.confirm(`Delete the saved query "${q.name}"?`)) return;
    persistQueries(saved.filter((x) => x.id !== q.id));
  };

  /* ── actions ── */
  const copySql = async () => {
    if (!built.sql) return;
    try { await navigator.clipboard.writeText(built.sql); toast('SQL copied to clipboard', 'success'); }
    catch { toast('Copy failed', 'error'); }
  };

  const run = async () => {
    if (!built.sql || running) return;
    // A write is not a preview. Confirm the exact statement once, and again
    // (by typed name) when the target is marked production.
    if (built.temp) {
      // A temporary table is session-scoped and cannot change existing data, so
      // it gets the one confirmation that it is a write and skips the typed-name
      // production guard — that guard exists for statements that alter the data.
      if (!window.confirm(`Create a temporary table on "${activeConnection.name}"?`)) return;
    } else if (built.write) {
      const verb = mode.toUpperCase();
      // Only UPDATE/DELETE sweep existing rows — an INSERT adds one.
      const scope = (mode !== 'insert' && filters.length === 0) ? ' This affects EVERY row in the table.' : '';
      if (!window.confirm(`Run this ${verb} against "${activeConnection.name}"?${scope}`)) return;
      if (!await confirmProduction(activeConnection, `run a ${verb} on ${tables[0]?.name}`)) return;
    }
    const epoch = runEpoch.current; // stale after a connection switch → discard the response
    setRunning(true); setRunError(null); setResult(null);
    try {
      // Run against the SAME database the schema was introspected from, not the
      // connection's (often empty) default — otherwise the query targets a
      // different database than the tables the builder just showed.
      const r = await api.executeQuery(activeConnection.id, built.sql, { database: db || undefined, allowWrite: !!built.write });
      if (epoch !== runEpoch.current) return;
      if (r.success) {
        const rows = r.rows || [];
        const rowCount = r.rowCount != null ? r.rowCount : rows.length;
        setResult({ rows, fields: fieldNames(r), rowCount });
        // A write reports rows CHANGED; a read reports rows returned. DDL
        // reports neither, so counting rows there would always print "0".
        if (built.temp) toast(`Temporary table "${tempName}" created`, 'success');
        else if (built.write) toast(`${r.affected ?? 0} row(s) ${mode === 'delete' ? 'deleted' : mode === 'insert' ? 'inserted' : 'updated'}`, 'success');
        else toast(`${rowCount} row(s)`, 'success');
      } else {
        setRunError({ message: r.error || 'Query failed', diagnostics: r.diagnostics });
        // READ_ONLY is the server's default mode, not a fault — say so calmly,
        // and say what to do about it (the same idiom as the DDL apply path).
        if (r.code === 'READ_ONLY') toast('The server is in read-only mode — restart it with ALLOW_DB_WRITES=1 to run writes.', 'warn');
        else toast('Query failed', 'error');
      }
    } catch (err) {
      if (epoch !== runEpoch.current) return;
      setRunError({ message: err.message });
      toast(`Error: ${err.message}`, 'error');
    } finally {
      if (epoch === runEpoch.current) setRunning(false);
    }
  };

  /* ── no connection: quiet empty state (mirrors SqlEditor) ── */
  if (!activeConnection) {
    return (
      <div className={styles.noConn}>
        <Database size={44} strokeWidth={1.25} />
        <div className={styles.noConnTitle}>No connection</div>
        <p className={styles.noConnText}>Connect to a database to build queries visually.</p>
        <button type="button" className="btn btn-primary" onClick={() => setActiveTab('database')}>
          <Plug size={14} /> Open Databases
        </button>
      </div>
    );
  }

  const joinTypeSelect = (value, onChange, idSuffix) => (
    <select
      className={`select ${styles.smallSelect}`}
      value={value}
      onChange={onChange}
      aria-label={`Join type ${idSuffix}`}
    >
      {JOIN_TYPES.map((jt) => (
        <option
          key={jt}
          value={jt}
          disabled={isSqlite && (jt === 'RIGHT' || jt === 'FULL')}
          title={isSqlite && (jt === 'RIGHT' || jt === 'FULL') ? 'SQLite does not support RIGHT/FULL JOIN — flip the join direction instead.' : undefined}
        >
          {jt}
        </option>
      ))}
    </select>
  );

  return (
    <div className={styles.root}>
      {/* ── LEFT: tables ── */}
      <div className={styles.pane}>
        <div className={styles.paneHead}>Tables</div>
        {!isSqlite && dbNames && dbNames.length > 0 && (
          <div className={styles.searchWrap}>
            <Database size={13} />
            <select
              className={styles.searchInput}
              value={db}
              onChange={(e) => setDbPick({ key: dbKey, name: e.target.value })}
              aria-label="Database"
              title="Which database to browse and query"
            >
              {!db && <option value="">— database —</option>}
              {dbNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        )}
        <div className={styles.searchWrap}>
          <Search size={13} />
          <input
            className={styles.searchInput}
            placeholder="Search tables…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tables"
          />
        </div>
        {tables.length > 0 && (
          <div className={styles.chips}>
            {tables.map((t) => (
              <span key={t.alias} className={styles.chip} title={`${t.name} as ${t.alias}`}>
                <span className={styles.chipAlias}>{t.alias}</span>
                {t.name}
                <button type="button" className={styles.chipX} onClick={() => removeTable(t.alias)} aria-label={`Remove ${t.name} (${t.alias})`}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className={styles.tableList}>
          {loading && <div className={styles.paneNote}><Loader size={14} className={styles.spin} /> Loading schema…</div>}
          {!loading && loadError && (
            <Diagnostics diagnostics={loadError.diagnostics} message={loadError.message} />
          )}
          {!loading && !loadError && filteredModel.length === 0 && (
            <div className={styles.paneNote}>No tables found.</div>
          )}
          {!loading && filteredModel.map((t) => (
            <button
              key={`${t.schema}.${t.name}`}
              type="button"
              className={styles.tableItem}
              onClick={() => addTable(t.name)}
              title={`Add ${t.schema}.${t.name} to the query`}
            >
              <span className={styles.tableName}><Table2 size={12} /> {t.name}</span>
              <span className={styles.tableCount}>{t.columns.length}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ── MIDDLE: builder ── */}
      <div className={styles.pane}>
        <div className={styles.paneHead}>
          Builder
          <span className={styles.modeSwitch} role="group" aria-label="Statement type">
            {['select', 'insert', 'update', 'delete'].map((m) => (
              <button
                key={m}
                type="button"
                className={`${styles.modeBtn} ${mode === m ? (m === 'delete' ? styles.modeBtnDanger : styles.modeBtnOn) : ''}`}
                aria-pressed={mode === m}
                onClick={() => { setMode(m); setResult(null); setRunError(null); }}
              >
                {m.toUpperCase()}
              </button>
            ))}
          </span>
        </div>
        <div className={styles.builderScroll}>
          {/* SAVED QUERIES — deliberately outside the "has tables" check: the
              point of saving one is being able to reopen it on an empty
              builder, which is exactly when there are no tables yet. */}
          <section className={styles.section}>
            <div className={styles.sectionTitle}>
              Saved queries
              <span className={styles.sectionHint}>{saved.length ? `${saved.length} saved` : 'nothing saved yet'}</span>
            </div>
            {saved.map((q) => (
              <div key={q.id} className={styles.row}>
                <button type="button" className={styles.linkBtn} onClick={() => openQuery(q)} title="Load this query into the builder">
                  {q.name}
                </button>
                <button type="button" className={`btn ${styles.smallBtn}`} onClick={() => duplicate(q)} title="Make an independent copy — editing it will not touch this one">
                  <Files size={12} /> Duplicate
                </button>
                <button type="button" className={styles.rowX} onClick={() => deleteQuery(q)} aria-label={`Delete ${q.name}`}>
                  <X size={12} />
                </button>
              </div>
            ))}
            <button type="button" className={`btn ${styles.smallBtn}`} onClick={saveQuery} disabled={!tables.length}>
              <Save size={12} /> Save current
            </button>
          </section>

          {tables.length === 0 ? (
            <div className={styles.builderEmpty}>Add tables from the left to start building.</div>
          ) : (
            <>
            {/* JOINS */}
            {isWrite ? null : tables.length >= 2 && (
              <section className={styles.section}>
                <div className={styles.sectionTitle}>Joins</div>
                {joins.map((j, i) => (
                  <div key={i} className={styles.row}>
                    {joinTypeSelect(j.type, (e) => setJoins((prev) => prev.map((x, k) => (k === i ? { ...x, type: e.target.value } : x))), `for join ${i + 1}`)}
                    <span className={styles.onClause}>{j.leftAlias}.{j.leftColumn} = {j.rightAlias}.{j.rightColumn}</span>
                    <button type="button" className={styles.rowX} onClick={() => setJoins((prev) => prev.filter((_, k) => k !== i))} aria-label={`Remove join ${i + 1}`}>
                      <X size={12} />
                    </button>
                  </div>
                ))}
                {openSuggestions.length > 0 && (
                  <div className={styles.pills}>
                    {openSuggestions.map((s, i) => {
                      const virt = isVirtual(s);
                      return (
                        <button
                          key={i}
                          type="button"
                          className={styles.pill}
                          data-virtual={virt ? 'true' : undefined}
                          // Dashed is how the ERD already draws a virtual relationship.
                          // Inline rather than a class: it is one property, and the
                          // stylesheet has no virtual variant to extend.
                          style={virt ? { borderStyle: 'dashed' } : undefined}
                          onClick={() => setJoins((prev) => [...prev, { type: s.type || 'INNER', leftAlias: s.leftAlias, leftColumn: s.leftColumn, rightAlias: s.rightAlias, rightColumn: s.rightColumn }])}
                          title={`${virt
                            ? 'Virtual relationship — declared in this app, not enforced by the database'
                            : 'Foreign-key join'}\nON ${joinCondition(linkOf(s), activeConnection?.type)}`}
                        >
                          <Plus size={11} /> {s.label}{virt ? ' (virtual)' : ''}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className={styles.row}>
                  <select className={`select ${styles.smallSelect}`} value={mjLeft} onChange={(e) => setMjLeft(e.target.value)} aria-label="Manual join left column">
                    <option value="">left column…</option>
                    {colOptions.map((o) => <option key={o.label} value={enc(o.alias, o.column)}>{o.label}</option>)}
                  </select>
                  {joinTypeSelect(mjType, (e) => setMjType(e.target.value), 'for the new join')}
                  <select className={`select ${styles.smallSelect}`} value={mjRight} onChange={(e) => setMjRight(e.target.value)} aria-label="Manual join right column">
                    <option value="">right column…</option>
                    {colOptions.map((o) => <option key={o.label} value={enc(o.alias, o.column)}>{o.label}</option>)}
                  </select>
                  <button type="button" className={`btn ${styles.smallBtn}`} onClick={addManualJoin}><Plus size={12} /> Join</button>
                </div>
              </section>
            )}

            {/* VALUES / SET — the write half of the spec */}
            {isWrite && mode !== 'delete' && (
              <section className={styles.section}>
                <div className={styles.sectionTitle}>
                  {mode === 'insert' ? 'Values' : 'Set'}
                  <span className={styles.sectionHint}>on {tables[0]?.name}</span>
                </div>
                {writeCols.map((w, i) => (
                  <div key={i} className={styles.row}>
                    <select
                      className={`select ${styles.smallSelect}`}
                      value={w.column}
                      onChange={(e) => updateWriteCol(i, { column: e.target.value })}
                      aria-label={`Column ${i + 1}`}
                    >
                      {(byName.get(tables[0]?.name)?.columns || []).map((c) => (
                        <option key={c.name} value={c.name}>{c.name}</option>
                      ))}
                    </select>
                    <span className={styles.conjLabel}>=</span>
                    <input
                      className={`input ${styles.valueInput}`}
                      placeholder={w.raw ? 'NULL, DEFAULT, now()…' : 'value'}
                      value={w.value}
                      onChange={(e) => updateWriteCol(i, { value: e.target.value })}
                      aria-label={`Value for column ${i + 1}`}
                    />
                    <label className={styles.inlineLabel} title="Pass this through as SQL instead of quoting it — for NULL, DEFAULT or a function call">
                      <input type="checkbox" checked={!!w.raw} onChange={(e) => updateWriteCol(i, { raw: e.target.checked })} />
                      SQL
                    </label>
                    <button type="button" className={styles.rowX} onClick={() => setWriteCols((prev) => prev.filter((_, k) => k !== i))} aria-label={`Remove column ${i + 1}`}>
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <button type="button" className={`btn ${styles.smallBtn}`} onClick={addWriteCol}><Plus size={12} /> Column</button>
              </section>
            )}

            {/* COLUMNS */}
            {!isWrite && (
            <section className={styles.section}>
              <div className={styles.sectionTitle}>Columns <span className={styles.sectionHint}>{cols.length === 0 ? '(none selected → SELECT *)' : `(${cols.length} selected)`}</span></div>
              {tables.map((t) => {
                const mt = byName.get(t.name);
                const open = !collapsed.has(t.alias);
                return (
                  <div key={t.alias} className={styles.colGroup}>
                    <div className={styles.groupHead}>
                      <button type="button" className={styles.groupToggle} onClick={() => toggleGroup(t.alias)} aria-expanded={open}>
                        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span className={styles.chipAlias}>{t.alias}</span> {t.name}
                      </button>
                      <span className={styles.groupActions}>
                        <button type="button" className={styles.linkBtn} onClick={() => selectAll(t)}>all</button>
                        <button type="button" className={styles.linkBtn} onClick={() => selectNone(t)}>none</button>
                      </span>
                    </div>
                    {open && (mt?.columns || []).map((c) => {
                      const sel = cols.find((x) => x.alias === t.alias && x.column === c.name);
                      return (
                        <div key={c.name} className={styles.colRow}>
                          <label className={styles.colLabel}>
                            <input
                              type="checkbox"
                              checked={!!sel}
                              onChange={() => toggleCol(t.alias, c.name)}
                            />
                            <span className={styles.colName}>{c.name}</span>
                            <span className={styles.colType}>{c.type}</span>
                          </label>
                          {sel && (
                            <span className={styles.colExtras}>
                              <select
                                className={`select ${styles.tinySelect}`}
                                value={sel.agg}
                                onChange={(e) => updateCol(t.alias, c.name, { agg: e.target.value })}
                                aria-label={`Aggregate for ${t.alias}.${c.name}`}
                              >
                                <option value="">—</option>
                                {AGGS.map((a) => <option key={a} value={a}>{a}</option>)}
                              </select>
                              <input
                                className={`input ${styles.tinyInput}`}
                                placeholder="alias"
                                value={sel.as}
                                onChange={(e) => updateCol(t.alias, c.name, { as: e.target.value })}
                                aria-label={`Output alias for ${t.alias}.${c.name}`}
                              />
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </section>
            )}

            {/* FILTERS — the WHERE clause is shared by SELECT, UPDATE and DELETE */}
            {mode !== 'insert' && (
            <section className={styles.section}>
              <div className={styles.sectionTitle}>Filters</div>
              {filters.map((f, i) => {
                const noValue = f.op === 'IS NULL' || f.op === 'IS NOT NULL';
                return (
                  <div key={i} className={styles.row}>
                    {i === 0 ? (
                      <span className={styles.conjLabel}>WHERE</span>
                    ) : (
                      <select className={`select ${styles.tinySelect}`} value={f.conj} onChange={(e) => updateFilter(i, { conj: e.target.value })} aria-label={`Conjunction for filter ${i + 1}`}>
                        <option>AND</option>
                        <option>OR</option>
                      </select>
                    )}
                    <select
                      className={`select ${styles.smallSelect}`}
                      value={enc(f.alias, f.column)}
                      onChange={(e) => { const p = dec(e.target.value); if (p) updateFilter(i, { alias: p[0], column: p[1] }); }}
                      aria-label={`Column for filter ${i + 1}`}
                    >
                      {colOptions.map((o) => (
                        <option key={o.label} value={enc(o.alias, o.column)}>{isWrite ? o.column : o.label}</option>
                      ))}
                    </select>
                    <select className={`select ${styles.tinySelect}`} value={f.op} onChange={(e) => updateFilter(i, { op: e.target.value })} aria-label={`Operator for filter ${i + 1}`}>
                      {OPS.map((op) => <option key={op}>{op}</option>)}
                    </select>
                    {!noValue && (
                      <input
                        className={`input ${styles.valueInput}`}
                        placeholder={f.op === 'IN' || f.op === 'NOT IN' ? 'a, b, c' : 'value'}
                        value={f.value}
                        onChange={(e) => updateFilter(i, { value: e.target.value })}
                        aria-label={`Value for filter ${i + 1}`}
                      />
                    )}
                    <button type="button" className={styles.rowX} onClick={() => setFilters((prev) => prev.filter((_, k) => k !== i))} aria-label={`Remove filter ${i + 1}`}>
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
              <div className={styles.row}>
                <button type="button" className={`btn ${styles.smallBtn}`} onClick={addFilter}><Plus size={12} /> Filter</button>
                {isWrite && filters.length === 0 && (
                  <label className={styles.inlineLabel} title="Without a WHERE clause the statement affects every row">
                    <input type="checkbox" checked={allowNoWhere} onChange={(e) => setAllowNoWhere(e.target.checked)} />
                    Affect all rows
                  </label>
                )}
              </div>
            </section>
            )}

            {/* ORDER BY + LIMIT + DISTINCT */}
            {!isWrite && (
            <section className={styles.section}>
              <div className={styles.sectionTitle}>Order &amp; limit</div>
              {orderBy.map((o, i) => (
                <div key={i} className={styles.row}>
                  <select
                    className={`select ${styles.smallSelect}`}
                    value={enc(o.alias, o.column)}
                    onChange={(e) => { const p = dec(e.target.value); if (p) updateOrder(i, { alias: p[0], column: p[1] }); }}
                    aria-label={`Order by column ${i + 1}`}
                  >
                    {colOptions.map((op) => <option key={op.label} value={enc(op.alias, op.column)}>{op.label}</option>)}
                  </select>
                  <select className={`select ${styles.tinySelect}`} value={o.dir} onChange={(e) => updateOrder(i, { dir: e.target.value })} aria-label={`Direction for order ${i + 1}`}>
                    <option>ASC</option>
                    <option>DESC</option>
                  </select>
                  <button type="button" className={styles.rowX} onClick={() => setOrderBy((prev) => prev.filter((_, k) => k !== i))} aria-label={`Remove order ${i + 1}`}>
                    <X size={12} />
                  </button>
                </div>
              ))}
              <div className={styles.row}>
                <button type="button" className={`btn ${styles.smallBtn}`} onClick={addOrder}><Plus size={12} /> Order by</button>
                <label className={styles.inlineLabel}>
                  Limit
                  <input
                    type="number"
                    min="1"
                    className={`input ${styles.tinyInput}`}
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                    aria-label="Row limit"
                  />
                </label>
                <label className={styles.inlineLabel}>
                  <input type="checkbox" checked={distinct} onChange={(e) => setDistinct(e.target.checked)} />
                  DISTINCT
                </label>
              </div>
            </section>
            )}

            {/* TEMPORARY TABLE — materialise the SELECT instead of returning it */}
            {!isWrite && tempKind && (
            <section className={styles.section}>
              <div className={styles.sectionTitle}>Temporary table</div>
              <div className={styles.row}>
                <label className={styles.inlineLabel} title="Replace the generated SELECT with a CREATE that stores its result">
                  <input type="checkbox" checked={tempOn} onChange={(e) => setTempOn(e.target.checked)} />
                  Create as temporary table
                </label>
                <input
                  className={`input ${styles.valueInput}`}
                  placeholder="table name"
                  value={tempName}
                  onChange={(e) => setTempName(e.target.value)}
                  aria-label="Temporary table name"
                />
                <label
                  className={styles.inlineLabel}
                  title={tempKind === 'mysql'
                    ? 'ENGINE=MEMORY — the rows are held in RAM'
                    : 'This engine has no separate RAM syntax: its temporary tables are already memory-backed'}
                >
                  <input
                    type="checkbox"
                    checked={tempRam}
                    disabled={tempKind !== 'mysql'}
                    onChange={(e) => setTempRam(e.target.checked)}
                  />
                  In memory
                </label>
              </div>
              {tempOn && (
                <div className={styles.sectionHint}>
                  Creating a table is a write — the server needs ALLOW_DB_WRITES=1.
                </div>
              )}
            </section>
            )}
            </>
          )}
        </div>
      </div>

      {/* ── RIGHT: SQL + results ── */}
      <div className={`${styles.pane} ${styles.lastPane}`}>
        <div className={styles.paneHead}>
          SQL
          <span className={styles.paneHeadActions}>
            <button type="button" className={`btn btn-ghost ${styles.smallBtn}`} onClick={copySql} disabled={!built.sql} title="Copy SQL">
              <Copy size={12} /> Copy
            </button>
            <button type="button" className={`btn btn-primary ${styles.smallBtn}`} onClick={run} disabled={!built.sql || running}>
              {running ? <Loader size={12} className={styles.spin} /> : <Play size={12} />}
              {running ? 'Running…' : 'Run'}
            </button>
          </span>
        </div>
        <div className={styles.sqlArea}>
          {built.empty && <div className={styles.paneNote}>Add a table from the left to see the generated SQL.</div>}
          {built.error && (
            <div className={styles.warnBox}><AlertTriangle size={13} /> {built.error}</div>
          )}
          {built.sql && <pre className={styles.sqlPre}>{built.sql}</pre>}
        </div>
        <div className={styles.resultArea}>
          {runError && <Diagnostics diagnostics={runError.diagnostics} message={runError.message} />}
          {result && (
            <>
              <div className={styles.rowCountLine}>
                {result.rowCount} row{result.rowCount === 1 ? '' : 's'}
                {result.rows.length > MAX_GRID_ROWS && ` · showing first ${MAX_GRID_ROWS}`}
              </div>
              <ResultGrid fields={result.fields} rows={result.rows} />
            </>
          )}
          {!result && !runError && !running && (
            <div className={styles.paneNote}>Run the query to see results here.</div>
          )}
        </div>
      </div>
    </div>
  );
}

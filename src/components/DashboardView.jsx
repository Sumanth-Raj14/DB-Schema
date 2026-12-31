import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, LayoutDashboard, Plus, RefreshCw, Timer, X } from 'lucide-react';
import { api } from '../utils/api';
import { confirmProduction } from '../utils/environment';
import { CATALOG_BY_TYPE, ENGINE_BY_TYPE, isFileBased } from '../utils/engines';
import { buildRelationalSchema, isSystemSchema } from '../utils/relationalModel';
import ResultChart from './ResultChart';
import styles from './DashboardView.module.css';

// ── helpers ──────────────────────────────────────────────────────────────────
function toNum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[, ]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function fieldNames(res) {
  if (Array.isArray(res?.fields) && res.fields.length) {
    return res.fields.map((f) => (typeof f === 'string' ? f : f?.name || String(f)));
  }
  if (Array.isArray(res?.rows) && res.rows.length) return Object.keys(res.rows[0]);
  return [];
}

function fmtBytes(b) {
  const n = toNum(b);
  if (n == null) return '—';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

function fmtSecs(s) {
  const n = toNum(s);
  if (n == null) return '—';
  const t = Math.round(n);
  if (t < 60) return `${t}s`;
  if (t < 3600) return `${Math.floor(t / 60)}m ${t % 60}s`;
  return `${Math.floor(t / 3600)}h ${Math.floor((t % 3600) / 60)}m`;
}

// Maintenance actions per engine family. `action` must match the server's
// per-engine whitelist exactly (it maps each one to a hard-coded SQL template);
// `needsTable` actions stay disabled until a table is picked. Engines outside
// these families get no card at all.
const MAINTENANCE = {
  postgres: [
    { action: 'vacuum', label: 'Vacuum' },
    { action: 'vacuum-analyze', label: 'Vacuum + Analyze' },
    { action: 'analyze', label: 'Analyze' },
    { action: 'reindex-table', label: 'Reindex table', needsTable: true },
  ],
  mysql: [
    { action: 'analyze', label: 'Analyze table', needsTable: true },
    { action: 'optimize', label: 'Optimize table', needsTable: true },
  ],
  tds: [
    { action: 'analyze', label: 'Analyze table', needsTable: true },
    { action: 'reindex-table', label: 'Reindex table', needsTable: true },
  ],
  sqlite: [
    { action: 'vacuum', label: 'Vacuum' },
    { action: 'analyze', label: 'Analyze' },
    { action: 'reindex', label: 'Reindex' },
  ],
};

// sqlite's templates take no table, so only the wire families send one.
function maintenanceFamily(type) {
  if (type === 'sqlite') return 'sqlite';
  const wire = ENGINE_BY_TYPE[type]?.wire;
  return wire !== 'sqlite' && MAINTENANCE[wire] ? wire : null;
}

function loadPanels(connId) {
  try {
    const arr = JSON.parse(localStorage.getItem(`bbf_dash_${connId}`) || '[]');
    return Array.isArray(arr) ? arr.filter((p) => p && p.id && p.sql) : [];
  } catch {
    return [];
  }
}

function savePanels(connId, list) {
  try {
    localStorage.setItem(`bbf_dash_${connId}`, JSON.stringify(list));
  } catch {
    /* quota — panels stay in memory for the session */
  }
}

// Mirrors ResultChart's isNumericField: ≥80% of sampled non-null values parse.
function isNumericCol(rows, field) {
  let nonNull = 0;
  let num = 0;
  for (const r of rows || []) {
    const v = r?.[field];
    if (v == null || v === '') continue;
    nonNull += 1;
    if (toNum(v) != null) num += 1;
    if (nonNull >= 50) break;
  }
  return nonNull > 0 && num / nonNull >= 0.8;
}

// ResultChart derives its default X (first non-numeric column) and default Y
// (first NUMERIC column) from field ORDER — hoisting the pinned keys makes them
// the defaults without touching ResultChart. When the pinned X column is itself
// numeric, hoisting it first would make it defaultY and drop the pinned yKey,
// so order [yKey, xKey, ...] instead — defaultY = yKey (a numeric X still can't
// become defaultX without a ResultChart initial-selection prop). chartType stays
// stored per the pin contract; ResultChart's own type toggle controls the type.
function orderFields(fields, rows, xKey, yKey) {
  const pair = xKey && fields.includes(xKey) && isNumericCol(rows, xKey) ? [yKey, xKey] : [xKey, yKey];
  const head = pair.filter((k) => k && fields.includes(k));
  return [...head, ...fields.filter((f) => !head.includes(f))];
}

// ≤1 row with exactly one numeric column → big-number stat instead of a chart.
function statOf(rows, fields) {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const numeric = fields.filter((f) => toNum(rows[0]?.[f]) != null);
  if (numeric.length !== 1) return null;
  return { label: numeric[0], value: toNum(rows[0][numeric[0]]) };
}

// ── tiny presentational bits ─────────────────────────────────────────────────
function Spark({ values }) {
  const pts = (values || []).filter((v) => v != null && Number.isFinite(v));
  if (pts.length < 2) return null;
  // reduce, not Math.min(...spread): a 120k+ point series overflows the stack.
  const min = pts.reduce((a, b) => (b < a ? b : a));
  const span = pts.reduce((a, b) => (b > a ? b : a)) - min || 1;
  const step = 100 / (pts.length - 1);
  const points = pts
    .map((v, i) => `${(i * step).toFixed(1)},${(26 - ((v - min) / span) * 24).toFixed(1)}`)
    .join(' ');
  return (
    <svg className={styles.spark} viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <polyline className={styles.sparkLine} points={points} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Tile({ label, value, sub, spark }) {
  return (
    <div className={styles.tile}>
      <div className={styles.tileLabel}>{label}</div>
      <div className={styles.tileValue}>{value == null ? '—' : value}</div>
      {sub && <div className={styles.tileSub}>{sub}</div>}
      {value != null && spark && <Spark values={spark} />}
    </div>
  );
}

/**
 * DashboardView — live server-health tiles (Section A) + user-pinned query
 * panels with per-panel auto-refresh (Section B), scoped to one connection.
 */
export default function DashboardView({ connection, toast }) {
  const connId = connection?.id;
  const db = connection?.database || '';

  // Epoch guards every async callback: bumped on connection change and unmount,
  // so late responses never call setState on a stale/unmounted view.
  const epochRef = useRef(0);

  // ── Section A: health polling ──
  // Health state is tagged with its connection key, so switching connections
  // "resets" it by derivation rather than synchronous setState in an effect
  // (keeps react-hooks/set-state-in-effect happy — same pattern as WalkthroughView).
  const healthKey = `${connId}|${db}`;
  const [health, setHealth] = useState(null); // { key, snap, hist, unsupported, err }
  const live = health?.key === healthKey ? health : null;
  const snap = live?.snap || null; // last good metrics (+ derived tps)
  const hist = live?.hist || []; // rolling ≤60 of { total, tps, cache }
  const unsupported = !!live?.unsupported;
  const healthErr = live?.err || null;
  const prevXactRef = useRef(null); // { ts, count } for client-side TPS

  useEffect(() => {
    const epoch = ++epochRef.current;
    prevXactRef.current = null;
    if (!connId) return undefined;
    const key = `${connId}|${db}`;
    const patch = (fn) =>
      setHealth((prev) => {
        const base = prev?.key === key ? prev : { key, snap: null, hist: [], unsupported: false, err: null };
        return { ...base, ...fn(base) };
      });

    const tick = async () => {
      if (document.hidden) return; // paused while tab is hidden
      let r;
      try {
        r = await api.serverMetrics(connId, db);
      } catch (err) {
        if (epochRef.current === epoch) patch(() => ({ err: err.message }));
        return;
      }
      if (epochRef.current !== epoch) return;
      if (!r.success) {
        const code = r.code || r.diagnostics?.code;
        patch(() => (code === 'UNSUPPORTED' ? { unsupported: true } : { err: r.error || 'Metrics unavailable' }));
        return;
      }
      const m = r.metrics || {};
      // TPS from successive cumulative counters; first sample → null,
      // counter reset (negative delta) → clamp at 0.
      let tps = null;
      const commits = toNum(m.xact?.commits);
      const rollbacks = toNum(m.xact?.rollbacks);
      if (commits != null || rollbacks != null) {
        const count = (commits || 0) + (rollbacks || 0);
        const now = Date.now();
        const prev = prevXactRef.current;
        if (prev && now > prev.ts) tps = Math.max(0, (count - prev.count) / ((now - prev.ts) / 1000));
        prevXactRef.current = { ts: now, count };
      }
      patch((base) => ({
        err: null,
        snap: { ...m, tps },
        hist: [...base.hist, { total: toNum(m.sessions?.total), tps, cache: toNum(m.cacheHitPct) }].slice(-60),
      }));
    };

    tick();
    const iv = setInterval(tick, 5000);
    const onVis = () => {
      if (!document.hidden) tick(); // catch up immediately on return
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
      epochRef.current += 1;
    };
  }, [connId, db]);

  // ── Maintenance card ──
  // Every piece of maintenance state is tagged with the same `${connId}|${db}`
  // key as health, so switching connections clears the picked table, the busy
  // flag and the last result by derivation — no reset effect, no stuck spinner.
  const engineType = connection?.type || '';
  const family = maintenanceFamily(engineType);
  const maintActions = family ? MAINTENANCE[family] : null;
  const takesTable = family === 'postgres' || family === 'mysql';
  const [maintTables, setMaintTables] = useState(null); // { key, list } — list null = introspection failed
  const [maintPick, setMaintPick] = useState(null); // { key, tkey } — tkey = 'schema.table' option key
  const [maintBusy, setMaintBusy] = useState(null); // { key, action }
  const [maintMsg, setMaintMsg] = useState(null); // { key, tone, text }
  const tableList = maintTables?.key === healthKey ? maintTables.list : undefined; // undefined = still loading
  const pickedKey = maintPick?.key === healthKey ? maintPick.tkey : '';
  const running = maintBusy?.key === healthKey ? maintBusy.action : null;
  const msg = maintMsg?.key === healthKey ? maintMsg : null;

  // One lazy introspection per connection, only for engines with table-scoped
  // actions. Reads the shared epoch without bumping it (like runPanel) so a
  // late response from the previous connection is dropped, not painted.
  useEffect(() => {
    if (!connId || !takesTable) return undefined;
    const key = `${connId}|${db}`;
    const epoch = epochRef.current;
    const fail = () => {
      if (epochRef.current === epoch) setMaintTables({ key, list: null });
    };
    api
      .introspectSchema(connId, db)
      .then((r) => {
        if (epochRef.current !== epoch) return;
        if (!r.success) {
          fail();
          return;
        }
        const model = buildRelationalSchema(r, { engine: engineType });
        const visible = model.schemas.filter((s) => !isSystemSchema(s.name));
        const qualify = visible.length > 1;
        // Only kind === 'table' (buildRelationalSchema keeps views separate).
        // Each option carries its schema, and the payload sends it alongside the
        // table, so `public.users` and `audit.users` are addressed exactly —
        // no search_path guesswork, nothing hidden from the picker.
        const list = visible.flatMap((s) =>
          s.tables.map((t) => ({
            key: `${s.name}.${t.name}`,
            name: t.name,
            schema: s.name,
            label: qualify ? `${s.name}.${t.name}` : t.name,
          }))
        );
        setMaintTables({ key, list });
      })
      .catch(fail);
    return undefined;
  }, [connId, db, takesTable, engineType]);

  const runMaintenance = async (a) => {
    // Resolve the picked OPTION (keyed 'schema.table') — the confirm label and
    // the payload must describe the same table.
    const picked = takesTable ? tableList?.find((t) => t.key === pickedKey) : null;
    const table = picked?.name || '';
    if (a.needsTable && !table) return;
    const target = picked ? picked.label : db || 'this database';
    if (!window.confirm(`Run ${a.label} on ${target}?`)) return;
    if (!await confirmProduction(connection, `run ${a.label} on ${target}`)) return;
    const key = `${connId}|${db}`;
    const epoch = epochRef.current;
    setMaintBusy({ key, action: a.action });
    setMaintMsg(null);
    let r;
    try {
      r = await api.runMaintenance({ connectionId: connId, database: db, action: a.action, table, schema: picked?.schema });
    } catch (err) {
      r = { success: false, error: err.message };
    }
    // Clear BEFORE the epoch guard: if the connection/database changed mid-run
    // the guard returns early, and a busy flag left tagged with the old key
    // re-disables the whole card the moment that connection comes back. Matched
    // on key + action so a run started on the other connection isn't cleared.
    setMaintBusy((b) => (b && b.key === key && b.action === a.action ? null : b));
    if (epochRef.current !== epoch) return;
    if (r.success) {
      toast(`${a.label} finished in ${r.ms} ms`, 'success');
      setMaintMsg(r.detail ? { key, tone: 'maintDetail', text: r.detail } : null);
    } else {
      // READ_ONLY is the expected state in the default (read-only) server mode —
      // calm notice, not an error tone.
      setMaintMsg({
        key,
        tone: r.code === 'READ_ONLY' ? 'maintNotice' : 'maintErr',
        text: r.error || 'Maintenance failed',
      });
    }
  };

  // ── Section B: pinned panels ──
  // Same key-tagged derivation: panels come from localStorage until this
  // connection's list is edited. panelData is keyed by panel UUID, so entries
  // from other connections can never render here — no reset effect needed.
  const stored = useMemo(() => (connId ? loadPanels(connId) : []), [connId]);
  const [panelState, setPanelState] = useState(null); // { key: connId, panels }
  const panels = panelState?.key === connId ? panelState.panels : stored;
  const [panelData, setPanelData] = useState({}); // id → { rows, fields, error, loading }
  const [addingFor, setAddingFor] = useState(null); // connId the add form is open for
  const adding = addingFor != null && addingFor === connId;
  const setAdding = (on) => setAddingFor(on ? connId : null);
  const [form, setForm] = useState({ title: '', sql: '', chartType: 'line', xKey: '', yKey: '', refreshSec: 30 });

  const runPanel = useCallback(
    async (p) => {
      const epoch = epochRef.current;
      setPanelData((d) => ({ ...d, [p.id]: { ...(d[p.id] || {}), loading: true } }));
      let r;
      try {
        r = await api.executeQuery(connId, p.sql, db ? { database: db } : {});
      } catch (err) {
        r = { success: false, error: err.message };
      }
      if (epochRef.current !== epoch) return;
      setPanelData((d) => {
        const prev = d[p.id] || {};
        if (r.success) {
          return { ...d, [p.id]: { rows: r.rows || [], fields: fieldNames(r), error: null, loading: false } };
        }
        // Keep last good rows visible; the error + stale tag render alongside.
        return { ...d, [p.id]: { ...prev, error: r.error || 'Query failed', loading: false } };
      });
    },
    [connId, db]
  );

  useEffect(() => {
    if (!connId || panels.length === 0) return undefined;
    panels.forEach((p) => runPanel(p));
    const ivs = panels.map((p) =>
      setInterval(() => {
        if (!document.hidden) runPanel(p);
      }, Math.max(5, toNum(p.refreshSec) || 30) * 1000)
    );
    return () => ivs.forEach(clearInterval);
  }, [connId, panels, runPanel]);

  const persist = (next) => {
    setPanelState({ key: connId, panels: next });
    savePanels(connId, next);
  };

  const addPanel = () => {
    if (!form.sql.trim()) {
      toast('SQL is required', 'error');
      return;
    }
    const panel = {
      id: crypto.randomUUID(),
      title: form.title.trim() || 'Untitled panel',
      sql: form.sql.trim(),
      chartType: form.chartType,
      xKey: form.xKey.trim(),
      yKey: form.yKey.trim(),
      refreshSec: Math.max(5, toNum(form.refreshSec) || 30),
    };
    persist([...panels, panel]);
    setAdding(false);
    setForm({ title: '', sql: '', chartType: 'line', xKey: '', yKey: '', refreshSec: 30 });
    toast('Panel pinned', 'success');
  };

  const removePanel = (id) => {
    persist(panels.filter((p) => p.id !== id));
    setPanelData((d) => {
      const rest = { ...d };
      delete rest[id];
      return rest;
    });
  };

  // ── render ──
  const kind = CATALOG_BY_TYPE[connection?.type]?.kind;
  const redis = kind === 'redis';
  const sessions = snap?.sessions;
  const cache = toNum(snap?.cacheHitPct);
  const locks = toNum(snap?.locks);
  const longest = toNum(snap?.longestQuerySec);

  const addForm = (
    <div className={styles.formCard}>
      <div className={styles.formTitle}>New panel</div>
      <label className={styles.formLabel}>
        Title
        <input
          className={`input ${styles.formInput}`}
          value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })}
          placeholder="Orders per hour"
        />
      </label>
      <label className={styles.formLabel}>
        SQL (read-only)
        <textarea
          className={`input ${styles.sqlInput}`}
          value={form.sql}
          onChange={(e) => setForm({ ...form, sql: e.target.value })}
          placeholder="SELECT status, COUNT(*) AS n FROM orders GROUP BY status"
          spellCheck={false}
        />
      </label>
      <div className={styles.formRow}>
        <label className={styles.formLabel}>
          Chart
          <select
            className={`select ${styles.formInput}`}
            value={form.chartType}
            onChange={(e) => setForm({ ...form, chartType: e.target.value })}
          >
            <option value="line">Line</option>
            <option value="bar">Bar</option>
            <option value="area">Area</option>
            <option value="pie">Pie</option>
          </select>
        </label>
        <label className={styles.formLabel}>
          X column
          <input
            className={`input ${styles.formInput}`}
            value={form.xKey}
            onChange={(e) => setForm({ ...form, xKey: e.target.value })}
            placeholder="status"
          />
        </label>
        <label className={styles.formLabel}>
          Y column
          <input
            className={`input ${styles.formInput}`}
            value={form.yKey}
            onChange={(e) => setForm({ ...form, yKey: e.target.value })}
            placeholder="n"
          />
        </label>
        <label className={styles.formLabel}>
          Refresh (s)
          <input
            className={`input ${styles.formInput} ${styles.numInput}`}
            type="number"
            min={5}
            value={form.refreshSec}
            onChange={(e) => setForm({ ...form, refreshSec: e.target.value })}
          />
        </label>
      </div>
      <div className={styles.formActions}>
        <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={addPanel}>Pin panel</button>
      </div>
    </div>
  );

  return (
    <div className={styles.root}>
      {/* ── Section A: live health ── */}
      <div className={styles.sectionHead}>
        <Activity size={14} className={styles.sectionIcon} />
        <span className={styles.sectionTitle}>Server health</span>
        {snap && !unsupported && <span className={styles.liveNote}>live · 5s</span>}
      </div>
      {unsupported ? (
        <div className={styles.unsupported}>
          Live health metrics aren&apos;t available for {connection?.type || 'this engine'} yet
        </div>
      ) : (
        <>
          {healthErr && !snap && <div className={styles.healthErr}>{healthErr}</div>}
          {!healthErr && !snap && <div className={styles.loadingLine}>Collecting first snapshot…</div>}
          {snap && (
            <>
              <div className={styles.tiles}>
                <Tile
                  label="Sessions"
                  value={toNum(sessions?.total)?.toLocaleString() ?? null}
                  sub={
                    sessions && (toNum(sessions.active) != null || toNum(sessions.idle) != null)
                      ? `${toNum(sessions.active) ?? '—'} active · ${toNum(sessions.idle) ?? '—'} idle`
                      : null
                  }
                  spark={hist.map((h) => h.total)}
                />
                <Tile
                  label={redis ? 'Commands/s' : 'TPS'}
                  value={snap.tps != null ? (snap.tps >= 100 ? Math.round(snap.tps).toLocaleString() : snap.tps.toFixed(1)) : null}
                  sub={redis ? 'commands per second' : 'commits + rollbacks / sec'}
                  spark={hist.map((h) => h.tps)}
                />
                <Tile
                  label={redis ? 'Key hit ratio' : 'Cache hit'}
                  value={cache != null ? `${cache.toFixed(1)}%` : null}
                  spark={hist.map((h) => h.cache)}
                />
                <Tile label={redis ? 'Memory used' : 'DB size'} value={snap.dbSizeBytes != null ? fmtBytes(snap.dbSizeBytes) : null} />
                <Tile
                  label="Locks"
                  value={locks != null ? locks.toLocaleString() : null}
                  sub={redis ? 'Redis has none' : longest != null ? `longest query ${fmtSecs(longest)}` : null}
                />
              </div>
              {redis && <div className={styles.versionLine}>Redis runs one command at a time, so it has no locks and counts no transactions. The memory it uses stands for the database size.</div>}
              {kind === 'oracle' && <div className={styles.versionLine}>DB size counts what the signed-in user owns, not the whole database.</div>}
              {isFileBased(connection?.type) && <div className={styles.versionLine}>This database is a file, not a server: it has no sessions, transactions per second, cache or locks to show.</div>}
              {healthErr && <div className={styles.staleNote}>Last poll failed — showing previous snapshot</div>}
              {snap.version && <div className={styles.versionLine}>{snap.version}</div>}
            </>
          )}
        </>
      )}

      {/* ── Maintenance (end of Section A) ── */}
      {maintActions && (
        <>
          <div className={styles.maintCard}>
            <span className={styles.maintLabel}>Maintenance</span>
            {takesTable && tableList?.length > 0 && (
              <select
                className={`select ${styles.maintSelect}`}
                value={pickedKey}
                disabled={!!running}
                aria-label="Maintenance target table"
                onChange={(e) => setMaintPick({ key: healthKey, tkey: e.target.value })}
              >
                <option value="">— table —</option>
                {tableList.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            )}
            {maintActions
              // Introspection FAILED (null) → drop the table-scoped actions, keep
              // the rest. Still loading (undefined) → keep them, disabled.
              .filter((a) => !a.needsTable || tableList !== null)
              .map((a) => (
                <button
                  key={a.action}
                  type="button"
                  className={`btn ${styles.maintBtn}`}
                  disabled={!!running || (a.needsTable && !pickedKey)}
                  onClick={() => runMaintenance(a)}
                >
                  {running === a.action && <RefreshCw size={12} className={styles.spin} />}
                  {a.label}
                </button>
              ))}
          </div>
          {msg && <div className={styles[msg.tone]}>{msg.text}</div>}
        </>
      )}

      {/* ── Section B: pinned panels ── */}
      <div className={`${styles.sectionHead} ${styles.sectionGap}`}>
        <LayoutDashboard size={14} className={styles.sectionIcon} />
        <span className={styles.sectionTitle}>Pinned panels</span>
        <span className={styles.spacer} />
        {panels.length > 0 && !adding && (
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add panel
          </button>
        )}
      </div>

      {panels.length === 0 && !adding ? (
        <div className={styles.empty}>
          <LayoutDashboard size={24} />
          <div>Pin the queries you check all the time and watch them refresh live.</div>
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            <Plus size={13} /> Add panel
          </button>
          <div className={styles.emptyHint}>Tip: the SQL editor&apos;s chart tab can pin a result straight to this dashboard.</div>
        </div>
      ) : (
        <div className={styles.panelsGrid}>
          {panels.map((p) => {
            const d = panelData[p.id];
            const rows = d?.rows;
            const fields = d?.fields || [];
            const stat = rows ? statOf(rows, fields) : null;
            return (
              <div key={p.id} className={styles.panel}>
                <div className={styles.panelHead}>
                  <span className={styles.panelTitle} title={p.sql}>{p.title}</span>
                  {d?.error && rows && <span className={styles.staleTag}>stale</span>}
                  <span className={styles.refreshBadge}>
                    <Timer size={10} /> {Math.max(5, toNum(p.refreshSec) || 30)}s
                  </span>
                  <button type="button" className={styles.iconBtn} title="Refresh now" onClick={() => runPanel(p)}>
                    <RefreshCw size={13} className={d?.loading ? styles.spin : undefined} />
                  </button>
                  <button type="button" className={styles.iconBtn} title="Remove panel" onClick={() => removePanel(p.id)}>
                    <X size={14} />
                  </button>
                </div>
                {d?.error && <div className={styles.panelErr}>{d.error}</div>}
                <div className={styles.panelBody}>
                  {rows == null ? (
                    !d?.error && <div className={styles.panelEmpty}>Loading…</div>
                  ) : stat ? (
                    <div className={styles.statWrap}>
                      <div className={styles.statNum}>{stat.value.toLocaleString()}</div>
                      <div className={styles.statLabel}>{stat.label}</div>
                    </div>
                  ) : rows.length === 0 ? (
                    <div className={styles.panelEmpty}>No rows</div>
                  ) : (
                    <ResultChart rows={rows} fields={orderFields(fields, rows, p.xKey, p.yKey)} />
                  )}
                </div>
              </div>
            );
          })}
          {adding ? addForm : (
            <button type="button" className={styles.addCard} onClick={() => setAdding(true)}>
              <Plus size={18} />
              Add panel
            </button>
          )}
        </div>
      )}
    </div>
  );
}

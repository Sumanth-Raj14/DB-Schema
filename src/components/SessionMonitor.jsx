import React, { useState, useEffect, useCallback, useRef } from 'react';
import { X, RefreshCw, Loader2, Activity, Ban, Check, DatabaseZap } from 'lucide-react';
import { api } from '../utils/api';
import styles from './SessionMonitor.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';
import { CATALOG_BY_TYPE, isFileBased } from '../utils/engines';

const AUTO_REFRESH_MS = 3000;

/** Format a duration in seconds (may be fractional) as a compact human string. */
function fmtDuration(sec) {
  const s = Number(sec);
  if (sec == null || Number.isNaN(s)) return '—';
  if (s < 1) return `${s.toFixed(2)}s`;
  const total = Math.floor(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  const parts = [];
  if (h) parts.push(`${h}h`);
  if (h || m) parts.push(`${m}m`);
  parts.push(`${ss}s`);
  return parts.join(' ');
}

/** Pick a tint class from a session state string. */
function stateClass(state) {
  const s = String(state || '').toLowerCase();
  if (!s) return styles.stIdle;
  if (s.includes('idle in transaction') || s.includes('lock') || s.includes('wait')) return styles.stWarn;
  if (s.startsWith('idle') || s === 'sleep') return styles.stIdle;
  return styles.stActive;
}

/**
 * SessionMonitor — a modal panel listing active server-side sessions/queries for
 * a live connection, with per-row termination.
 *
 * Props:
 *   connectionId  {string|number}  App-DB connection id to inspect.
 *   engine        {string}         Engine type (e.g. 'postgresql'); a file database → says it has no sessions.
 *   onClose       {() => void}     Close the panel (also bound to Esc + backdrop click).
 *   toast         {(msg, kind?) => void}  Optional toast reporter ('success'|'error'|'warn').
 *
 * Data: api.listSessions(connectionId) → { success, sessions:[{pid,user,database,state,query,duration,application?}] };
 *       api.killSession(connectionId, pid) → { success }.
 */
export default function SessionMonitor({ connectionId, engine, onClose, toast }) {
  const unsupported = isFileBased(engine); // no server, so no sessions
  const redis = CATALOG_BY_TYPE[engine]?.kind === 'redis';

  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set()); // pids with query expanded
  const [confirmKill, setConfirmKill] = useState(null);       // pid pending confirm
  const [killing, setKilling] = useState(null);               // pid in flight

  const reqRef = useRef(0);
  const mounted = useRef(true);
  // Set true on (re)mount, not just once: StrictMode dev double-mounts, and a
  // cleanup that only ever sets false would leave it false on the second mount,
  // making every resolved fetch skip its setState (stuck "loading").
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // ── Fetch ───────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    if (unsupported || connectionId == null) return;
    const rid = ++reqRef.current;
    setLoading(true); setError(null);
    try {
      const res = await api.listSessions(connectionId);
      if (!mounted.current || rid !== reqRef.current) return;
      if (res && res.success) {
        setSessions(Array.isArray(res.sessions) ? res.sessions : []);
      } else {
        setSessions([]);
        setError((res && res.error) || 'Failed to load sessions');
      }
    } catch (e) {
      if (mounted.current && rid === reqRef.current) setError(e.message);
    } finally {
      if (mounted.current && rid === reqRef.current) { setLoading(false); setLoaded(true); }
    }
  }, [connectionId, unsupported]);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh loop (~3s) — only while enabled and supported.
  useEffect(() => {
    if (!autoRefresh || unsupported) return undefined;
    const id = setInterval(() => { load(); }, AUTO_REFRESH_MS);
    return () => clearInterval(id);
  }, [autoRefresh, unsupported, load]);


  // ── Kill ──────────────────────────────────────────────────────────────────────
  const doKill = async (pid) => {
    setConfirmKill(null);
    setKilling(pid);
    try {
      if (!await confirmTarget(connectionId, `end session ${pid}`, toast)) return;
      const res = await api.killSession(connectionId, pid);
      if (res && res.success) {
        toast?.(`Session ${pid} terminated`, 'success');
        setSessions((list) => list.filter((s) => s.pid !== pid));
        load();
      } else {
        toast?.(`Kill failed: ${(res && res.error) || 'error'}`, 'error');
      }
    } catch (e) {
      toast?.(`Kill failed: ${e.message}`, 'error');
    } finally {
      if (mounted.current) setKilling(null);
    }
  };

  const toggleExpand = (pid) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid); else next.add(pid);
      return next;
    });
  };

  const val = (v) => (v == null || v === '' ? <span className={styles.nullTag}>—</span> : String(v));

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} {...dialog} aria-label="Active sessions" data-busy={killing || undefined}>
        {/* Header */}
        <div className={styles.header}>
          <Activity size={15} className={styles.icon} />
          <span className={styles.title}>Active sessions</span>
          {!unsupported && loaded && (
            <span className={styles.sub}>{sessions.length} session{sessions.length === 1 ? '' : 's'}</span>
          )}
          <div className={styles.spacer} />
          {!unsupported && (
            <label className={styles.autoWrap} title="Refresh every 3 seconds">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="u-position-absolute u-opacity-0 u-width-0 u-height-0"
              />
              <span className={`${styles.switch} ${autoRefresh ? styles.switchOn : ''}`} />
              Auto-refresh
            </label>
          )}
          {!unsupported && (
            <button className={`btn ${styles.tool}`} onClick={() => load()} disabled={loading} title="Refresh now">
              <RefreshCw size={13} className={loading ? styles.spin : ''} /> Refresh
            </button>
          )}
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {error && !unsupported && (
          <div className={styles.errWrap}><Ban size={13} /> {error}</div>
        )}

        {/* Body */}
        <div className={styles.body}>
          {redis && <div className={[styles.centerSub, 'u-padding-6px-14px'].filter(Boolean).join(' ')}>Redis keeps the name of each client’s last command, not its arguments. Duration is the time since that command.</div>}
          {unsupported ? (
            <div className={styles.center}>
              <DatabaseZap size={26} className={styles.muted} />
              <div>This database has no sessions.</div>
              <div className={styles.centerSub}>
                It is a file opened by the program that uses it: there is no server, so there are no sessions to list or end.
              </div>
            </div>
          ) : loading && !loaded ? (
            <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Loading sessions…</div>
          ) : sessions.length === 0 ? (
            <div className={styles.center}>
              <Activity size={24} className={styles.muted} />
              <div>No active sessions.</div>
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.num}>PID</th>
                    <th>User</th>
                    <th>Database</th>
                    <th>State</th>
                    <th className={styles.num}>Duration</th>
                    <th>Query</th>
                    <th>Kill</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s, i) => {
                    const pid = s.pid;
                    const isOpen = expanded.has(pid);
                    const query = s.query == null ? '' : String(s.query);
                    return (
                      <tr key={pid ?? i}>
                        <td className={`${styles.num} ${styles.muted}`}>{val(pid)}</td>
                        <td className={styles.nowrap}>{val(s.user)}</td>
                        <td className={styles.nowrap}>{val(s.database)}</td>
                        <td className={styles.nowrap}>
                          <span className={`${styles.stateBadge} ${stateClass(s.state)}`}>{s.state || 'unknown'}</span>
                        </td>
                        <td className={`${styles.num} ${styles.muted}`}>{fmtDuration(s.duration)}</td>
                        <td className={styles.queryCell}>
                          {query ? (
                            <button
                              className={styles.queryBtn}
                              onClick={() => toggleExpand(pid)}
                              title={isOpen ? 'Collapse' : query}
                            >
                              <span className={isOpen ? styles.queryFull : styles.queryTrunc}>{query}</span>
                              <span className={styles.queryHint}>{isOpen ? 'click to collapse' : 'click to expand'}</span>
                            </button>
                          ) : (
                            <span className={styles.nullTag}>—</span>
                          )}
                        </td>
                        <td className={styles.actions}>
                          {confirmKill === pid && pid != null ? (
                            <span className={styles.confirm}>
                              <button
                                className={`btn btn-danger ${styles.confirmYes}`}
                                onClick={() => doKill(pid)}
                                title="Confirm terminate"
                              >
                                <Check size={12} /> Kill
                              </button>
                              <button className={styles.cancelBtn} onClick={() => setConfirmKill(null)} title="Cancel">
                                <X size={12} />
                              </button>
                            </span>
                          ) : (
                            <button
                              className={`btn btn-r ${styles.killBtn}`}
                              disabled={killing === pid || pid == null}
                              onClick={() => setConfirmKill(pid)}
                              title={pid == null ? 'No pid to terminate' : `Terminate session ${pid}`}
                            >
                              {killing === pid ? <Loader2 size={12} className={styles.spin} /> : <Ban size={12} />} Kill
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <span className={styles.footInfo}>
            {unsupported ? '—' : `${sessions.length} active session${sessions.length === 1 ? '' : 's'}`}
          </span>
          <div className={styles.spacer} />
          {autoRefresh && !unsupported && <span className={styles.footNote}>auto-refresh · 3s</span>}
        </div>
      </div>
    </div>
  );
}

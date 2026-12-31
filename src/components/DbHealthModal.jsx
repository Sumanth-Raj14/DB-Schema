import React, { useState, useEffect, useCallback } from 'react';
import {
  X, RefreshCw, Loader2, AlertTriangle, Ban, Activity, BarChart3, ChevronRight, Info,
} from 'lucide-react';
import { api } from '../utils/api';
import styles from './DbHealthModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';
import { CATALOG_BY_TYPE, isFileBased } from '../utils/engines';

/**
 * DbHealthModal — what is blocking, and what is slow.
 *
 * Two panels that answer the two questions asked during an incident.
 *
 * The blocking panel deliberately does NOT lead with a list of locks. A lock
 * list is what the database has; it is not what the operator needs, which is a
 * single name: the one session whose death frees everyone else. Blocking is
 * transitive, so the session in the middle of a chain looks just as guilty and
 * killing it achieves nothing. The roots are therefore the headline, and the
 * chain behind each one is the supporting detail.
 */
export default function DbHealthModal({ open, onClose, connection, database, toast }) {
  const [tab, setTab] = useState('blocking');
  const [chain, setChain] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);

  const [reports, setReports] = useState([]);
  const [reportId, setReportId] = useState('');
  const [reportRows, setReportRows] = useState(null);
  const [reportError, setReportError] = useState('');
  const [reportBusy, setReportBusy] = useState(false);

  const [killing, setKilling] = useState(null);
  const connectionId = connection?.id;
  // Some databases cannot have a blocking chain. Saying why beats an error.
  const fileBased = isFileBased(connection?.type);
  const mongo = CATALOG_BY_TYPE[connection?.type]?.kind === 'mongodb';
  const redis = CATALOG_BY_TYPE[connection?.type]?.kind === 'redis';
  const noChain = fileBased || mongo || redis;

  const loadChain = useCallback(async () => {
    if (!connectionId || noChain) return;
    setLoading(true);
    try {
      const r = await api.blockingChain(connectionId, database);
      if (r.success) { setChain(r); setError(''); }
      else { setChain(null); setError(r.error || 'Could not read the blocking chain.'); }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [connectionId, database, noChain]);

  useEffect(() => { if (open && tab === 'blocking') loadChain(); }, [open, tab, loadChain]);

  // Polling while a pile-up is on screen: a blocking view that needs a manual
  // refresh is stale exactly when it matters. Stopped while the tab is hidden.
  useEffect(() => {
    if (!open || tab !== 'blocking' || !auto) return undefined;
    const t = setInterval(loadChain, 3000);
    return () => clearInterval(t);
  }, [open, tab, auto, loadChain]);

  useEffect(() => {
    if (!open || tab !== 'reports' || !connectionId) return;
    api.listPerfReports(connectionId).then((r) => {
      if (r.success) setReports(r.reports || []);
      else setReports([]);
    }).catch(() => setReports([]));
  }, [open, tab, connectionId]);

  const runReport = async (id) => {
    setReportId(id); setReportBusy(true); setReportRows(null); setReportError('');
    try {
      const r = await api.runPerfReport(connectionId, id, database);
      if (r.success) setReportRows(r);
      else setReportError(r.error || 'The report failed.');
    } catch (e) {
      setReportError(e.message);
    } finally {
      setReportBusy(false);
    }
  };

  const kill = async (pid, waitingBehind) => {
    const note = waitingBehind
      ? `This should free ${waitingBehind} waiting session${waitingBehind === 1 ? '' : 's'}.`
      : 'Nothing is currently waiting on it.';
    if (!window.confirm(`Terminate session ${pid}?\n\n${note}\n\nAny uncommitted work in it is rolled back.`)) return;
    setKilling(pid);
    try {
      if (!await confirmTarget(connectionId, `end session ${pid}`, toast)) return;
      const r = await api.killSession(connectionId, pid);
      toast?.(r?.success ? `Terminated ${pid}` : (r?.error || 'Could not terminate it'), r?.success ? 'success' : 'error');
      await loadChain();
    } catch (e) {
      toast?.(e.message, 'error');
    } finally {
      setKilling(null);
    }
  };

  if (!open) return null;

  const byPid = new Map((chain?.sessions || []).map((s) => [s.pid, s]));

  // Everyone waiting behind `pids`, however far back, in tree order. Each session
  // is listed once, which also stops a cycle in the graph.
  const waiters = (pids) => {
    const seen = new Set(pids);
    const rows = [];
    const walk = (pid, depth) => {
      for (const child of byPid.get(pid)?.blocking || []) {
        if (seen.has(child)) continue;
        seen.add(child);
        const w = byPid.get(child);
        rows.push(
          <div key={child} className={styles.waiter} style={{ paddingLeft: depth * 18 }}>
            <ChevronRight size={11} />
            <span className={styles.pidSmall}>{child}</span>
            <span className={styles.waiterWait}>
              {w?.waitEventType ? `${w.waitEventType}${w.waitEvent ? `: ${w.waitEvent}` : ''}` : 'waiting'}
              {w?.stateSeconds ? ` · ${w.stateSeconds}s` : ''}
              {(depth > 0 || pids.length > 1) && <span> · behind {w?.blockedBy?.join(', ')}</span>}
            </span>
            <span className={styles.waiterQuery}>{(w?.query || '').slice(0, 90)}</span>
          </div>,
        );
        walk(child, depth + 1);
      }
    };
    pids.forEach((pid) => walk(pid, 0));
    return rows.length > 0 && <div className={styles.waiters}>{rows}</div>;
  };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Database health" data-busy={killing || undefined}>
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}>Blocking &amp; performance</h2>
            <p className={styles.sub}>{connection?.name}{database ? ` · ${database}` : ''}</p>
          </div>
          <div className={styles.headActions}>
            {tab === 'blocking' && !noChain && (
              <label className={styles.autoToggle} title="Re-read every 3 seconds">
                <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                auto
              </label>
            )}
            <button className={styles.iconBtn} onClick={tab === 'blocking' ? loadChain : () => runReport(reportId)} title="Refresh">
              {loading || reportBusy ? <Loader2 size={16} className={styles.spin} /> : <RefreshCw size={16} />}
            </button>
            <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
          </div>
        </div>

        <div className={styles.tabs}>
          <button className={`${styles.tab} ${tab === 'blocking' ? styles.tabOn : ''}`} onClick={() => setTab('blocking')}>
            <Activity size={13} /> Blocking
          </button>
          <button className={`${styles.tab} ${tab === 'reports' ? styles.tabOn : ''}`} onClick={() => setTab('reports')}>
            <BarChart3 size={13} /> Reports
          </button>
        </div>

        {tab === 'blocking' && (
          <div className={styles.body}>
            {fileBased && <div className={styles.empty}>This database is a file opened by the program that uses it: there is no server, so no session can block another.</div>}
            {mongo && <div className={styles.empty}>MongoDB says which operations are waiting for a lock, but not which one holds it, so there is no chain to show. The session monitor marks the waiting ones.</div>}
            {redis && <div className={styles.empty}>Redis runs one command at a time and has no locks, so no session can block another. The session monitor marks the clients that are waiting for data.</div>}
            {error && <div className={styles.error}>{error}</div>}
            {!error && chain && (
              <>
                <div className={`${styles.summary} ${chain.anyBlocking ? styles.summaryBad : styles.summaryOk}`}>
                  {chain.summary}
                </div>

                {chain.deadlocks?.length > 0 && (
                  <div className={styles.deadlock}>
                    <AlertTriangle size={14} />
                    <div>
                      <strong>Deadlock.</strong> These sessions are waiting on each other in a cycle, so
                      no one of them is "the culprit" — the server will usually break it by choosing a
                      victim itself.
                      {chain.deadlocks.map((cyc, i) => (
                        <div key={i} className={styles.cycle}>{cyc.join(' → ')} → {cyc[0]}</div>
                      ))}
                      {waiters(chain.deadlocks.flat())}
                    </div>
                  </div>
                )}

                {chain.roots?.map((root) => (
                  <div key={root.pid} className={styles.rootCard}>
                    <div className={styles.rootHead}>
                      <span className={styles.pid}>{root.pid}</span>
                      <span className={styles.rootWho}>
                        {root.username || 'unknown user'}{root.database ? ` · ${root.database}` : ''}
                        {root.inferred && <span className={styles.inferred} title="Not listed as a session of its own — inferred from what it blocks">inferred</span>}
                      </span>
                      <span className={styles.holding}>
                        holding up {root.waitingBehind} session{root.waitingBehind === 1 ? '' : 's'}
                      </span>
                      <button
                        className={styles.killBtn}
                        disabled={killing === root.pid}
                        onClick={() => kill(root.pid, root.waitingBehind)}
                      >
                        <Ban size={12} /> {killing === root.pid ? 'Terminating…' : 'Terminate'}
                      </button>
                    </div>
                    <div className={styles.rootMeta}>
                      {root.state || 'unknown state'}
                      {root.txnSeconds ? ` · in a transaction for ${root.txnSeconds}s` : ''}
                      {root.stateSeconds ? ` · ${root.stateSeconds}s in this state` : ''}
                    </div>
                    {root.query && <pre className={styles.query}>{root.query}</pre>}
                    {waiters([root.pid])}
                  </div>
                ))}

                {!chain.anyBlocking && (
                  <div className={styles.empty}>
                    Nothing is waiting on anything else right now.
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'reports' && (
          <div className={styles.reportBody}>
            <div className={styles.reportList}>
              {reports.map((r) => (
                <button
                  key={r.id}
                  className={`${styles.reportItem} ${reportId === r.id ? styles.reportOn : ''}`}
                  onClick={() => runReport(r.id)}
                >
                  {r.label}
                  {r.needs && <span className={styles.needs} title={`Needs ${r.needs}`}>needs {r.needs}</span>}
                </button>
              ))}
              {!reports.length && <div className={styles.empty}>No reports for {connection?.type}.</div>}
            </div>
            <div className={styles.reportPane}>
              {reportBusy && <div className={styles.empty}>Running…</div>}
              {reportError && (
                <div className={styles.notice}>
                  <Info size={14} /> {reportError}
                </div>
              )}
              {!reportBusy && !reportError && !reportRows && (
                <div className={styles.empty}>Pick a report.</div>
              )}
              {reportRows && !reportBusy && (
                reportRows.rows.length ? (
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>{(reportRows.fields || Object.keys(reportRows.rows[0])).map((f) => <th key={f}>{f}</th>)}</tr>
                      </thead>
                      <tbody>
                        {reportRows.rows.map((row, i) => (
                          <tr key={i}>
                            {(reportRows.fields || Object.keys(row)).map((f) => (
                              <td key={f} title={String(row[f] ?? '')}>{String(row[f] ?? '')}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className={styles.empty}>
                    Nothing to report — which for this one is good news.
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

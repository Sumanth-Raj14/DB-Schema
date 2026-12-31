import React, { useCallback, useEffect, useState } from 'react';
import { FileText, RefreshCw, X } from 'lucide-react';
import { api } from '../utils/api';
import { useSchema } from '../contexts/SchemaContext';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * ServerLogsModal — read the database server's own log.
 *
 * Every query behind this is a SELECT, so it works with the server in its
 * default read-only mode; needing write mode to read a log would push people
 * into running the whole tool unlocked.
 *
 * The expected failure is a permission error, not an exception — reading the
 * log needs a grant most accounts do not have. So the reply carries a `needs`
 * line and this shows it, because "permission denied" on its own tells the user
 * nothing about what to ask their DBA for.
 */
export default function ServerLogsModal({ close }) {
  const { activeConnection } = useSchema();
  const [sources, setSources] = useState(null);
  const [source, setSource] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  const connId = activeConnection?.id;

  // Ask what this engine offers before asking for anything specific.
  useEffect(() => {
    if (!connId) return;
    let off = false;
    api.serverLogs(connId, { database: activeConnection?.database })
      .then((r) => {
        if (off) return;
        if (r?.success && r.sources) { setSources(r.sources); setSource(r.sources[0]?.id || ''); }
        else setProblem({ error: r?.error || 'This engine has no log this tool can read.' });
      })
      .catch((e) => { if (!off) setProblem({ error: e.message }); });
    return () => { off = true; };
  }, [connId, activeConnection]);

  const load = useCallback(async () => {
    if (!connId || !source) return;
    setBusy(true); setProblem(null); setData(null);
    try {
      const r = await api.serverLogs(connId, { database: activeConnection?.database, source });
      if (r?.success) setData(r);
      else setProblem({ error: r?.error || 'Could not read the log', needs: r?.needs });
    } catch (e) {
      setProblem({ error: e.message });
    } finally {
      setBusy(false);
    }
  }, [connId, source, activeConnection]);

  const rows = data?.rows || [];
  const fields = data?.fields || (rows[0] ? Object.keys(rows[0]) : []);

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={[styles.modal, 'u-width-880px u-max-width-94vw'].filter(Boolean).join(' ')} {...dialog} aria-label="Server log">
        <div className={styles.header}>
          <span className={styles.title}>
            <FileText size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            Server log{activeConnection ? ` — ${activeConnection.name}` : ''}
          </span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          {!connId && <p className="u-font-size-13px">Connect to a database first.</p>}

          {connId && sources && (
            <div className="u-display-flex u-gap-8px u-align-items-center u-margin-bottom-12px">
              <select
                className="select"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                aria-label="Log source"
              >
                {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <button type="button" className="btn btn-primary" onClick={load} disabled={busy || !source}>
                <RefreshCw size={13} /> {busy ? 'Reading…' : 'Read log'}
              </button>
              {data?.ms != null && <span className="u-font-size-11px u-opacity-0p6">{data.ms} ms</span>}
            </div>
          )}

          {problem && (
            <div className="u-font-size-13px u-line-height-1p6">
              <div className="u-color-tint-red-text">{problem.error}</div>
              {problem.needs && (
                <div className="u-margin-top-8px u-opacity-0p85">
                  Reading this log needs: <strong>{problem.needs}</strong>
                </div>
              )}
            </div>
          )}

          {data?.lines && (
            <pre className="u-max-height-58vh u-overflow-auto u-font-size-11px u-line-height-1p5 u-background-bg-main u-padding-10px u-border-radius-4px u-margin-0"
            >
              {data.lines.join('\n')}
            </pre>
          )}
          {data?.truncated && (
            <p className="u-font-size-11px u-opacity-0p7">
              Showing the first part of the file only — this is not the whole log.
            </p>
          )}

          {!data?.lines && rows.length > 0 && (
            <div className="u-max-height-58vh u-overflow-auto">
              <table className="u-font-size-11px u-width-100pct">
                <thead>
                  <tr>{fields.map((f) => <th key={f} className="u-text-align-left u-padding-4px-6px">{f}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {fields.map((f) => (
                        <td key={f} className="u-padding-4px-6px u-vertical-align-top">
                          {r[f] == null ? '' : String(r[f])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data && !data.lines && rows.length === 0 && (
            <p className="u-font-size-13px">The log is empty, or logging to a table is switched off.</p>
          )}
        </div>
      </div>
    </div>
  );
}

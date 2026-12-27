import React, { useCallback, useEffect, useState } from 'react';
import { FileText, RefreshCw, X } from 'lucide-react';
import { api } from '../utils/api';
import { useSchema } from '../contexts/SchemaContext';
import styles from './EditTableModal.module.css';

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
      <div className={styles.modal} style={{ width: 880, maxWidth: '94vw' }}>
        <div className={styles.header}>
          <span className={styles.title}>
            <FileText size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            Server log{activeConnection ? ` — ${activeConnection.name}` : ''}
          </span>
          <button type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          {!connId && <p style={{ fontSize: 13 }}>Connect to a database first.</p>}

          {connId && sources && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
              <select
                className={styles.formSelect ?? ''}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                aria-label="Log source"
                style={{ padding: '4px 8px' }}
              >
                {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              <button type="button" className="btn btn-primary" onClick={load} disabled={busy || !source}>
                <RefreshCw size={13} /> {busy ? 'Reading…' : 'Read log'}
              </button>
              {data?.ms != null && <span style={{ fontSize: 11, opacity: 0.6 }}>{data.ms} ms</span>}
            </div>
          )}

          {problem && (
            <div style={{ fontSize: 13, lineHeight: 1.6 }}>
              <div style={{ color: 'var(--tint-red-text)' }}>{problem.error}</div>
              {problem.needs && (
                <div style={{ marginTop: 8, opacity: 0.85 }}>
                  Reading this log needs: <strong>{problem.needs}</strong>
                </div>
              )}
            </div>
          )}

          {data?.lines && (
            <pre style={{
              maxHeight: '58vh', overflow: 'auto', fontSize: 11, lineHeight: 1.5,
              background: 'var(--bg-main)', padding: 10, borderRadius: 4, margin: 0,
            }}
            >
              {data.lines.join('\n')}
            </pre>
          )}
          {data?.truncated && (
            <p style={{ fontSize: 11, opacity: 0.7 }}>
              Showing the first part of the file only — this is not the whole log.
            </p>
          )}

          {!data?.lines && rows.length > 0 && (
            <div style={{ maxHeight: '58vh', overflow: 'auto' }}>
              <table className={styles.guideTable ?? ''} style={{ fontSize: 11, width: '100%' }}>
                <thead>
                  <tr>{fields.map((f) => <th key={f} style={{ textAlign: 'left', padding: '4px 6px' }}>{f}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {fields.map((f) => (
                        <td key={f} style={{ padding: '4px 6px', verticalAlign: 'top' }}>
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
            <p style={{ fontSize: 13 }}>The log is empty, or logging to a table is switched off.</p>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState, useEffect } from 'react';
import { X, RefreshCw, Loader2, Server } from 'lucide-react';
import { api } from '../utils/api';
import styles from './ServerInfoModal.module.css';

// Which tabs an engine has is the server's to say (server/serverInfo.js). These are all their names.
const VIEW_LABELS = {
  overview: 'Overview', settings: 'Settings', status: 'Status', databases: 'Databases', keyspaces: 'Keyspaces', users: 'Users', roles: 'Roles',
  groups: 'Groups', extensions: 'Extensions', functions: 'Functions', types: 'Types', tablespaces: 'Tablespaces', files: 'Files', storage: 'Storage',
  memory: 'Memory', locks: 'Locks', nodes: 'Nodes', clients: 'Clients', indices: 'Indices', indexes: 'Indexes', targets: 'Targets', warehouses: 'Warehouses',
};

/** Mount it with a key per connection: another server has other tabs. */
export default function ServerInfoModal({ connectionId, database, onClose }) {
  const [asked, setAsked] = useState({});   // { kind }: without one, the server opens its first tab
  const [got, setGot] = useState({ views: [] });   // got.asked: what it answers
  const loading = got.asked !== asked;
  const { views, kind, rows = [], fields: cols = [], error } = got;

  useEffect(() => {
    let left = false;
    api.serverCatalog(connectionId, asked.kind, database).catch((e) => ({ error: e.message })).then((res) => {
      if (left) return;   // another tab was chosen while this one was on its way
      setGot((was) => ({ views: res?.views ?? was.views, kind: res?.kind ?? asked.kind, asked, ...(res?.success ? { rows: res.rows, fields: res.fields } : { error: res?.error || 'Failed to load' }) }));
    });
    return () => { left = true; };
  }, [connectionId, database, asked]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const open = asked.kind ?? kind;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Server info">
        <div className={styles.header}>
          <Server size={15} className={styles.icon} />
          <span className={styles.title}>Server info</span>
          <div className={styles.tabs}>
            {views.map((v) => (
              <button key={v} className={`${styles.tab} ${open === v ? styles.tabOn : ''}`} aria-pressed={open === v} onClick={() => setAsked({ kind: v })}>{VIEW_LABELS[v] ?? v}</button>
            ))}
          </div>
          <div className={styles.spacer} />
          <button className={`btn ${styles.tool}`} onClick={() => setAsked({ kind: open })} disabled={loading} title="Refresh">
            <RefreshCw size={13} className={loading ? styles.spin : ''} />
          </button>
          <button className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          {loading ? (
            <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Loading…</div>
          ) : error ? (
            <div className={styles.center}>{error}</div>
          ) : rows.length === 0 ? (
            <div className={styles.center}>No rows.</div>
          ) : (
            <table className={styles.table}>
              <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>{cols.map((c) => <td key={c} title={r[c] == null ? '' : String(r[c])}>{r[c] == null ? '' : String(r[c])}</td>)}</tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

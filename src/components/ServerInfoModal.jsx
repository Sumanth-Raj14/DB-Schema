import React, { useState, useEffect, useCallback } from 'react';
import { X, RefreshCw, Loader2, Server } from 'lucide-react';
import { api } from '../utils/api';
import styles from './ServerInfoModal.module.css';

// Read-only DB-admin views (PostgreSQL). Each tab hits /admin/catalog with a kind.
const VIEWS = ['roles', 'extensions', 'tablespaces', 'locks', 'settings'];

export default function ServerInfoModal({ connectionId, onClose }) {
  const [kind, setKind] = useState('roles');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await api.serverCatalog(connectionId, kind);
      if (res && res.success) { setRows(res.rows || []); }
      else { setRows([]); setError((res && res.error) || 'Failed to load'); }
    } catch (e) { setRows([]); setError(e.message); }
    finally { setLoading(false); }
  }, [connectionId, kind]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Column names from the first row — robust to driver field-shape differences.
  const cols = rows[0] ? Object.keys(rows[0]) : [];

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Server info">
        <div className={styles.header}>
          <Server size={15} className={styles.icon} />
          <span className={styles.title}>Server info</span>
          <div className={styles.tabs}>
            {VIEWS.map((v) => (
              <button key={v} className={`${styles.tab} ${kind === v ? styles.tabOn : ''}`} onClick={() => setKind(v)}>{v}</button>
            ))}
          </div>
          <div className={styles.spacer} />
          <button className={`btn ${styles.tool}`} onClick={load} disabled={loading} title="Refresh">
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

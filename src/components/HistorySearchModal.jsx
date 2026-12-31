import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, History, Search } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const PAGE = 100;

/**
 * HistorySearchModal — search every query ever run, across every connection.
 *
 * The per-connection sidebar answers "what did I just run here"; this answers
 * "where was that query I ran last week". The server escapes LIKE wildcards, so
 * searching for `100%` finds that text rather than everything.
 */
export default function HistorySearchModal({ onOpen, onClose }) {
  const [q, setQ] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [success, setSuccess] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [connections, setConnections] = useState([]);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  // Each search is numbered; a response from a search that has since been
  // superseded (fast typing) is dropped rather than overwriting newer results.
  const seq = useRef(0);

  const search = useCallback(async (offset = 0) => {
    const id = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await api.searchHistory({
        q, connectionId, success, since,
        // ran_at is 'YYYY-MM-DD HH:MM:SS' and compared as text, so a bare end
        // date would exclude everything run DURING that day. "Until the 31st"
        // means the end of the 31st.
        until: until ? `${until} 23:59:59` : '',
        limit: PAGE, offset,
      });
      if (id !== seq.current) return;
      if (r.success) {
        setRows((prev) => (offset ? [...prev, ...r.history] : r.history));
        setTotal(r.total);
      } else {
        setError(r.error || 'History search failed.');
      }
    } catch (e) {
      if (id === seq.current) setError(e.message);
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }, [q, connectionId, success, since, until]);

  // Load the connection list and the first page on open: both are reads from
  // the server, which is what an effect is for.
  useEffect(() => {
    api.getConnections().then((r) => setConnections(r.connections || [])).catch(() => {});
  }, []);
  // Search as you type / as filters change.
  useEffect(() => { search(0); }, [search]);

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-920px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Search query history">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><History size={17} /> Search query history</h2>
            <p className={base.sub}>Every query run from this workbench, on every connection.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <form className={extra.row} onSubmit={(e) => { e.preventDefault(); search(0); }}>
            <label className={[extra.field, 'u-flex-3'].filter(Boolean).join(' ')}>Text in the query
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="orders, 100%, JOIN customers…" aria-label="Search text" autoFocus />
            </label>
            <label className={extra.field}>Connection
              <select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} aria-label="Connection">
                <option value="">All</option>
                {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label className={extra.field}>Outcome
              <select value={success} onChange={(e) => setSuccess(e.target.value)} aria-label="Outcome">
                <option value="">Any</option>
                <option value="1">Succeeded</option>
                <option value="0">Failed</option>
              </select>
            </label>
            <label className={extra.field}>From<input type="date" value={since} onChange={(e) => setSince(e.target.value)} aria-label="From date" /></label>
            <label className={extra.field}>Until<input type="date" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="Until date" /></label>
            <button type="submit" className={extra.btnPrimary} disabled={busy} aria-label="Search"><Search size={13} /></button>
          </form>

          {error && <div className={base.errBox} role="alert">{error}</div>}
          {total != null && <div className={base.stats}>{total} match{total === 1 ? '' : 'es'}{rows.length < total ? ` — showing ${rows.length}` : ''}</div>}

          <div className="u-max-height-420px u-overflow-auto">
            <table className={extra.table} aria-label="History results">
              <thead><tr><th>When</th><th>Connection</th><th>Query</th><th>ms</th><th>Rows</th><th></th></tr></thead>
              <tbody>
                {rows.map((h) => (
                  <tr key={h.id}>
                    <td className={[extra.muted, 'u-white-space-nowrap'].filter(Boolean).join(' ')}>{h.ran_at}</td>
                    <td>{h.connection_name || `connection ${h.connection_id}`}{h.database ? ` · ${h.database}` : ''}</td>
                    <td className={extra.mono} title={h.sql} style={{ maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: h.success ? undefined : 'var(--tint-red-text, #f87171)' }}>
                      {!h.success && <span aria-label="failed">✗ </span>}{h.sql}
                    </td>
                    <td>{h.ms ?? ''}</td>
                    <td>{h.row_count ?? ''}</td>
                    <td><button className={base.btnGhost} onClick={() => { onOpen?.(h); onClose?.(); }}>Open</button></td>
                  </tr>
                ))}
                {total === 0 && <tr><td colSpan={6} className={extra.muted}>Nothing in the history matches.</td></tr>}
              </tbody>
            </table>
          </div>
          {total != null && rows.length < total && (
            <button className={base.btnGhost} onClick={() => search(rows.length)} disabled={busy}>Load more</button>
          )}
        </div>
      </div>
    </div>
  );
}

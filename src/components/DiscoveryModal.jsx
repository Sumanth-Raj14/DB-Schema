import React, { useCallback, useEffect, useState } from 'react';
import { X, Radar, RefreshCw } from 'lucide-react';
import { api } from '../utils/api';
import { CATALOG_BY_TYPE } from '../utils/engineCatalog';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * Database servers found on the network or on the machine the server runs on.
 * "Use" fills in the connection form; "Bookmark" saves the server to the
 * connection list as it is, to finish later.
 */
export default function DiscoveryModal({ onUse, onSaved, onClose, toast }) {
  const [servers, setServers] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(() => new Set());

  const look = useCallback(() => api.discoverServers()
    .catch((e) => ({ success: false, error: e.message }))
    .then((r) => { setServers(r.success ? r.servers : []); if (!r.success) setError(r.error || 'The search failed.'); }), []);
  useEffect(() => { look(); }, [look]);

  const bookmark = async (s, id) => {
    try {
      await api.createConnection({ name: s.name, type: s.type, host: s.host, port: s.port });
      setSaved((was) => new Set(was).add(id));
      toast?.(`"${s.name}" added to your connections. Add a sign-in to use it.`, 'success');
      onSaved?.();
    } catch (e) { toast?.(e.message, 'error'); }
  };

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-760px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Find servers">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><Radar size={17} /> Find database servers</h2>
            <p className={base.sub}>
              Looks for servers that announce themselves on your network (Bonjour), and for databases on their usual
              port on the computer running this app. It does not sign in to any of them.
            </p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>
        <div className={base.body}>
          {servers === null && <p className={base.hint} role="status">Looking…</p>}
          {error && <div className={base.errBox} role="alert">{error}</div>}
          {servers?.length === 0 && !error && (
            <p className={base.hint}>Nothing found. Most database servers do not announce themselves; add those with New connection.</p>
          )}
          {servers?.length > 0 && (
            <table className={extra.table} aria-label="Servers found">
              <thead><tr><th>Name</th><th>Engine</th><th>Address</th><th>Found</th><th /></tr></thead>
              <tbody>
                {servers.map((s) => {
                  const id = `${s.source} ${s.type} ${s.host}:${s.port}`;
                  return (
                    <tr key={id}>
                      <td>{s.name}</td>
                      <td>{CATALOG_BY_TYPE[s.type]?.label || s.type}</td>
                      <td className={extra.mono}>{s.host}:{s.port}</td>
                      <td>{s.source === 'local' ? 'Usual port' : 'Announced'}</td>
                      <td>
                        <button className={base.btnGhost} onClick={() => { onUse(s); onClose(); }}>Use</button>{' '}
                        <button className={base.btnGhost} disabled={saved.has(id)} onClick={() => bookmark(s, id)}>{saved.has(id) ? 'Bookmarked' : 'Bookmark'}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className={base.foot}>
          <button className={base.btnGhost} onClick={() => { setServers(null); setError(''); look(); }} disabled={servers === null}><RefreshCw size={14} /> Look again</button>
        </div>
      </div>
    </div>
  );
}

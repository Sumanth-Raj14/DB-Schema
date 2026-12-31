import React, { useEffect, useState } from 'react';
import { Puzzle, X } from 'lucide-react';
import { api } from '../utils/api';
import { addPluginEngines } from '../utils/engines';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * PluginsModal — which folder the server reads plug-ins from, what it loaded,
 * what it could not, and the panels themselves. It reads only: there is nothing
 * here that adds one.
 */
export default function PluginsModal({ close }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [open, setOpen] = useState(null);

  useEffect(() => {
    api.getPlugins()
      .then((r) => { addPluginEngines(r.engines); setData(r); })
      .catch((e) => setProblem(e.message));
  }, []);

  const heading = { fontSize: 12, margin: '12px 0 4px' };
  const none = <p style={{ fontSize: 12, opacity: 0.6, margin: 0 }}>None.</p>;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={styles.modal} style={{ width: 760, maxWidth: '94vw' }} {...dialog} aria-label="Plug-ins">
        <div className={styles.header}>
          <span className={styles.title}>
            <Puzzle size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            Plug-ins
          </span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <p style={{ fontSize: 13, marginTop: 0 }}>
            Plug-ins are read from one folder on the computer that runs the server. Whoever looks after that computer
            adds one by putting it there and restarting the server; nothing can be added from the app.
            A plug-in runs with the server’s own rights.
          </p>
          {problem && <p style={{ color: 'var(--tint-red-text)', fontSize: 13 }}>{problem}</p>}
          {data && (
            <>
              <h4 style={heading}>Folder</h4>
              <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{data.folder}</code>

              <h4 style={heading}>Database engines</h4>
              {data.engines.length === 0 ? none : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                  {data.engines.map((e) => <li key={e.id}>{e.label}</li>)}
                </ul>
              )}

              <h4 style={heading}>Panels</h4>
              {data.panels.length === 0 ? none : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {data.panels.map((p) => (
                    <button key={p.id} type="button" className="btn btn-ghost" aria-pressed={open?.id === p.id} onClick={() => setOpen(p)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
              {/* allow-scripts and nothing else: an origin of its own, so no sign-in to use. */}
              {open && (
                <iframe
                  key={open.id}
                  title={open.label}
                  src={api.pluginPanelUrl(open.path)}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  style={{ width: '100%', height: 360, marginTop: 8, border: '1px solid var(--border-color)', background: '#fff' }}
                />
              )}

              {data.errors.length > 0 && (
                <>
                  <h4 style={heading}>Not loaded</h4>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--tint-red-text)' }}>
                    {data.errors.map((e, i) => <li key={i}><code>{e.plugin}</code> {e.error}</li>)}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

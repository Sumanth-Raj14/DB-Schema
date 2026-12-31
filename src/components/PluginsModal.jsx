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
  const none = <p className="u-font-size-12px u-opacity-0p6 u-margin-0">None.</p>;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={[styles.modal, 'u-width-760px u-max-width-94vw'].filter(Boolean).join(' ')} {...dialog} aria-label="Plug-ins">
        <div className={styles.header}>
          <span className={styles.title}>
            <Puzzle size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            Plug-ins
          </span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <p className="u-font-size-13px u-margin-top-0">
            Plug-ins are read from one folder on the computer that runs the server. Whoever looks after that computer
            adds one by putting it there and restarting the server; nothing can be added from the app.
            A plug-in runs with the server’s own rights.
          </p>
          {problem && <p className="u-color-tint-red-text u-font-size-13px">{problem}</p>}
          {data && (
            <>
              <h4 style={heading}>Folder</h4>
              <code className="u-font-size-12px u-word-break-break-all">{data.folder}</code>

              <h4 style={heading}>Database engines</h4>
              {data.engines.length === 0 ? none : (
                <ul className="u-margin-0 u-padding-left-18px u-font-size-12px">
                  {data.engines.map((e) => <li key={e.id}>{e.label}</li>)}
                </ul>
              )}

              <h4 style={heading}>Panels</h4>
              {data.panels.length === 0 ? none : (
                <div className="u-display-flex u-flex-wrap-wrap u-gap-6px">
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
                  className="u-width-100pct u-height-360px u-margin-top-8px u-border-1px-solid-border-color u-background-xfff"
                />
              )}

              {data.errors.length > 0 && (
                <>
                  <h4 style={heading}>Not loaded</h4>
                  <ul className="u-margin-0 u-padding-left-18px u-font-size-12px u-color-tint-red-text">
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

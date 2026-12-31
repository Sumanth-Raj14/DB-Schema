import React, { useCallback, useState } from 'react';
import { FolderOpen, Save, Trash2, X } from 'lucide-react';
import {
  loadWorkspaces, saveWorkspace, deleteWorkspace, openWorkspace, describeWorkspace,
} from '../utils/workspaces';
import { askText } from '../utils/dialogs';
import { useSchema } from '../contexts/SchemaContext';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * WorkspacesModal — name the set of things you have open, and come back to it.
 *
 * Each piece already persisted on its own; what was missing was keeping more
 * than one SET, so moving between two lines of work meant rebuilding every tab.
 * See utils/workspaces.js for what a workspace does and does not own.
 *
 * Restoring rewrites the state other components read at mount, so it reloads
 * rather than trying to push new state into every one of them — the honest
 * version of "apply", and the one that cannot leave half the app on the old
 * workspace.
 */
export default function WorkspacesModal({ close }) {
  const { toast, activeConnection } = useSchema();
  const store = typeof localStorage === 'undefined' ? null : localStorage;
  const [list, setList] = useState(() => (store ? loadWorkspaces(store) : []));
  const [busy, setBusy] = useState(false);

  const save = useCallback(async () => {
    const name = await askText({
      title: 'Save workspace',
      message: 'Keeps the SQL tabs, dashboards, grid filters and layouts you have open now.',
      placeholder: 'e.g. Billing investigation',
      confirmLabel: 'Save',
    });
    if (name == null || !store) return;
    const savedAt = new Date().toLocaleDateString();
    setList(saveWorkspace(store, name, { connectionId: activeConnection?.id ?? null, savedAt }));
    toast?.(`Workspace "${name.trim()}" saved`, 'success');
  }, [store, toast, activeConnection]);

  const open = useCallback((ws) => {
    if (!store) return;
    setBusy(true);
    const r = openWorkspace(store, ws.name);
    if (!r) { setBusy(false); toast?.('That workspace is gone', 'error'); return; }
    // Everything that reads this state does so at mount, so a reload is what
    // actually applies it. Anything less leaves half the app on the old one.
    toast?.(`Opening "${ws.name}"…`, 'info');
    window.location.reload();
  }, [store, toast]);

  const remove = useCallback((ws) => {
    if (!store) return;
    setList(deleteWorkspace(store, ws.name));
    toast?.(`Workspace "${ws.name}" deleted`, 'info');
  }, [store, toast]);

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={styles.modal} style={{ width: 560 }} {...dialog} aria-label="Workspaces" data-busy={busy || undefined}>
        <div className={styles.header}>
          <span className={styles.title}><FolderOpen size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} /> Workspaces</span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            A workspace remembers the SQL tabs, dashboards, grid filters and column layouts you
            have open. Save one per line of work and switch between them.
          </p>

          <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
            <Save size={14} /> Save current workspace
          </button>

          {list.length === 0 ? (
            <p style={{ marginTop: 18, fontSize: 13, color: 'var(--text-dim)' }}>
              No workspaces saved yet.
            </p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: '18px 0 0' }}>
              {list.map((ws) => (
                <li
                  key={ws.name}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0',
                    borderTop: '1px solid var(--border-color)',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{ws.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{describeWorkspace(ws)}</div>
                  </div>
                  <button type="button" className="btn btn-ghost" onClick={() => open(ws)} disabled={busy}>
                    <FolderOpen size={13} /> Open
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => remove(ws)}
                    disabled={busy}
                    aria-label={`Delete ${ws.name}`}
                    title={`Delete ${ws.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

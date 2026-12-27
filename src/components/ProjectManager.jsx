import React, { useCallback, useMemo, useState } from 'react';
import { Boxes, Download, FolderPlus, Pencil, Plug, Trash2, Upload, X } from 'lucide-react';
import {
  PROJECT_KINDS, loadProjects, createProject, renameProject, deleteProject,
  addItem, removeItem, exportProject, importProject,
} from '../utils/projects.js';
import { askText, askConfirm } from '../utils/dialogs.js';
import { useSchema } from '../contexts/SchemaContext';
import styles from './EditTableModal.module.css';

/**
 * ProjectManager — the named projects a person works in, and what each owns.
 *
 * Not the same thing as Workspaces: that remembers which tabs were open, this
 * remembers which connections, queries, reports and scripts belong to a piece
 * of work. See utils/projects.js for where the line is drawn and why.
 *
 * Prompts go through utils/dialogs.js rather than window.prompt, which throws
 * in the packaged Electron app.
 */
export default function ProjectManager({ close }) {
  const { toast, activeConnection } = useSchema();
  const store = typeof localStorage === 'undefined' ? null : localStorage;

  // Hooks first, in order: a useMemo reading a useState declared below it throws
  // on every render and takes the whole panel down with it.
  const [projects, setProjects] = useState(() => loadProjects(store));
  const [selectedId, setSelectedId] = useState(() => loadProjects(store)[0]?.id ?? null);
  const [transfer, setTransfer] = useState('');

  const selected = useMemo(
    () => projects.find((p) => p.id === selectedId) || null,
    [projects, selectedId],
  );
  const groups = useMemo(() => PROJECT_KINDS
    .map((kind) => [kind, (selected?.items || []).filter((i) => i.kind === kind)])
    .filter(([, items]) => items.length), [selected]);

  const refresh = useCallback(() => setProjects(loadProjects(store)), [store]);

  const create = useCallback(async () => {
    const name = await askText({
      title: 'New project',
      message: 'A project holds the connections, queries, reports and scripts for one piece of work.',
      placeholder: 'e.g. Billing migration',
      confirmLabel: 'Create',
    });
    if (name == null) return;
    const project = createProject(store, name);
    if (!project) { toast?.('That project needs a name', 'error'); return; }
    refresh();
    setSelectedId(project.id);
    toast?.(`Project "${project.name}" created`, 'success');
  }, [store, refresh, toast]);

  const rename = useCallback(async (project) => {
    const name = await askText({
      title: 'Rename project', defaultValue: project.name, confirmLabel: 'Rename',
    });
    if (name == null) return;
    setProjects(renameProject(store, project.id, name));
  }, [store]);

  const remove = useCallback(async (project) => {
    const ok = await askConfirm({
      title: `Delete "${project.name}"?`,
      message: 'The project and its saved items go; the connections and tables themselves are untouched.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const next = deleteProject(store, project.id);
    setProjects(next);
    if (selectedId === project.id) setSelectedId(next[0]?.id ?? null);
    toast?.(`Project "${project.name}" deleted`, 'info');
  }, [store, selectedId, toast]);

  // The one item kind this panel can add on its own: everything else is added
  // from where it is authored (save a query, save a report).
  const addConnection = useCallback(() => {
    if (!selected || !activeConnection) return;
    const updated = addItem(store, selected.id, {
      kind: 'connection',
      name: activeConnection.name || `Connection ${activeConnection.id}`,
      // A reference, never the credentials — see utils/projects.js.
      payload: { connectionId: activeConnection.id },
    });
    if (!updated) { toast?.('Could not add that connection', 'error'); return; }
    refresh();
    toast?.(`Added "${updated.items[updated.items.length - 1].name}"`, 'success');
  }, [store, selected, activeConnection, refresh, toast]);

  const dropItem = useCallback((itemId) => {
    if (!selected) return;
    removeItem(store, selected.id, itemId);
    refresh();
  }, [store, selected, refresh]);

  const doExport = useCallback(() => {
    if (!selected) return;
    setTransfer(exportProject(selected));
    toast?.('Project exported below — copy it out', 'info');
  }, [selected, toast]);

  const doImport = useCallback(() => {
    const { project, errors } = importProject(store, transfer);
    // Errors are shown even when the import succeeded: a dropped item or a
    // stripped password is exactly what the user must not find out later.
    for (const e of errors) toast?.(e, project ? 'warning' : 'error');
    if (!project) return;
    refresh();
    setSelectedId(project.id);
    setTransfer('');
    toast?.(`Imported "${project.name}"`, 'success');
  }, [store, transfer, refresh, toast]);

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close?.(); }}>
      <div className={styles.modal} style={{ width: 720 }}>
        <div className={styles.header}>
          <span className={styles.title}>
            <Boxes size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} /> Projects
          </span>
          <button type="button" className={styles.closeBtn} onClick={() => close?.()} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className={styles.body}>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            A project groups what one piece of work owns: its datasources, saved queries, reports
            and scripts. Workspaces remember which tabs were open; projects remember the artefacts.
          </p>

          <button type="button" className="btn btn-primary" onClick={create}>
            <FolderPlus size={14} /> New project
          </button>

          <div style={{ display: 'flex', gap: 16, marginTop: 16, alignItems: 'flex-start' }}>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, flex: '0 0 230px' }}>
              {projects.length === 0 && (
                <li style={{ fontSize: 13, color: 'var(--text-dim)' }}>No projects yet.</li>
              )}
              {projects.map((p) => (
                <li
                  key={p.id}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, padding: '8px 0',
                    borderTop: '1px solid var(--border-color)',
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setSelectedId(p.id)}
                    aria-current={p.id === selectedId ? 'true' : undefined}
                    style={{ flex: 1, justifyContent: 'flex-start', fontWeight: p.id === selectedId ? 700 : 400 }}
                  >
                    {p.name}
                  </button>
                  <button
                    type="button" className="btn btn-ghost" onClick={() => rename(p)}
                    aria-label={`Rename ${p.name}`} title={`Rename ${p.name}`}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button" className="btn btn-ghost" onClick={() => remove(p)}
                    aria-label={`Delete ${p.name}`} title={`Delete ${p.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>

            <div style={{ flex: 1, minWidth: 0 }}>
              {!selected ? (
                <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: 0 }}>
                  Select a project to see what it owns.
                </p>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                    <strong style={{ fontSize: 13 }}>{selected.name}</strong>
                    <button
                      type="button" className="btn btn-ghost" onClick={addConnection}
                      disabled={!activeConnection}
                      title={activeConnection ? 'Add the open connection' : 'No connection is open'}
                    >
                      <Plug size={13} /> Add current connection
                    </button>
                  </div>
                  {groups.length === 0 ? (
                    <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: 0 }}>
                      This project is empty.
                    </p>
                  ) : groups.map(([kind, items]) => (
                    <div key={kind} style={{ marginBottom: 12 }}>
                      <div style={{
                        fontSize: 11, textTransform: 'uppercase', letterSpacing: '.04em',
                        color: 'var(--text-muted)', marginBottom: 4,
                      }}
                      >
                        {kind}
                        {items.length === 1 ? '' : 's'} ({items.length})
                      </div>
                      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                        {items.map((i) => (
                          <li key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                            <span style={{ flex: 1, fontSize: 13 }}>{i.name}</span>
                            <button
                              type="button" className="btn btn-ghost" onClick={() => dropItem(i.id)}
                              aria-label={`Remove ${i.name}`} title={`Remove ${i.name}`}
                            >
                              <Trash2 size={12} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          <div style={{ marginTop: 18, borderTop: '1px solid var(--border-color)', paddingTop: 14 }}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button type="button" className="btn btn-ghost" onClick={doExport} disabled={!selected}>
                <Download size={13} /> Export selected
              </button>
              <button type="button" className="btn btn-ghost" onClick={doImport} disabled={!transfer.trim()}>
                <Upload size={13} /> Import
              </button>
            </div>
            <textarea
              className={styles.input}
              aria-label="Project file"
              placeholder="Exported project JSON appears here; paste a project file to import it."
              value={transfer}
              onChange={(e) => setTransfer(e.target.value)}
              style={{ width: '100%', minHeight: 110, fontFamily: 'monospace', fontSize: 11 }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, Download, FolderPlus, Pencil, Play, Plug, Plus, Server, Trash2, Upload, X } from 'lucide-react';
import {
  PROJECT_KINDS, loadProjects, createProject, renameProject, deleteProject,
  addItem, removeItem, updateItem, exportProject, importProject,
} from '../utils/projects.js';
import { api } from '../utils/api.js';
import { dialog } from '../utils/dialog';
import { askText, askConfirm } from '../utils/dialogs.js';
import { parseForm, serializeForm } from '../utils/formModel.js';
import { openFormItem, runStartup } from '../utils/formHost.js';
import { parseReport } from '../utils/reportModel.js';
import { useSchema } from '../contexts/SchemaContext';
import styles from './EditTableModal.module.css';

const FormDesigner = React.lazy(() => import('./FormDesigner.jsx'));
const CodeEditor = React.lazy(() => import('./CodeEditor.jsx'));
const idOf = (p) => `${p.server ? 'server' : 'local'}/${p.id}`;

/** One stored script or query, being written. */
function ItemEditor({ item, onSave, onClose }) {
  const query = item.kind === 'query';
  const [name, setName] = useState(item.name);
  const [language, setLanguage] = useState(item.payload.language || 'js');
  const [code, setCode] = useState((query ? item.payload.sql : item.payload.code) || '');
  const [connection, setConnection] = useState(item.payload.connection || '');
  const [startup, setStartup] = useState(!!item.payload.startup);
  const save = () => onSave({ ...item, name: name.trim(), payload: query ? { sql: code, connection } : { language, code, startup } });
  const close = async () => {
    const was = item.payload;
    const changed = name !== item.name || code !== ((query ? was.sql : was.code) || '') || connection !== (was.connection || '')
      || language !== (was.language || 'js') || startup !== !!was.startup;
    if (changed && !await askConfirm({ title: 'Close without saving?', message: 'What was typed here has not been saved.', confirmLabel: 'Close', danger: true })) return;
    onClose();
  };
  return (
    <div className={[styles.overlay, 'u-z-index-1110'].filter(Boolean).join(' ')}>
      <div className={styles.modal} {...dialog} aria-label={query ? 'Query' : 'Script'}>
        <div className={styles.header}><span className={styles.title}>{query ? 'Query' : 'Script'}</span><button type="button" data-dialog-close className={styles.closeBtn} onClick={close} aria-label="Close editor"><X size={16} /></button></div>
        <div className={styles.body}>
          <label className={styles.fieldLabel} htmlFor="item-name">Name{query ? '' : ' (forms use it to load the script)'}</label>
          <input id="item-name" className={styles.input} value={name} onChange={(e) => setName(e.target.value)} />
          {query ? (
            <><label className={styles.fieldLabel} htmlFor="item-conn">Connection</label><input id="item-conn" className={styles.input} value={connection} placeholder="Its name; empty for the form’s own" onChange={(e) => setConnection(e.target.value)} /></>
          ) : (
            <>
              <label className={styles.fieldLabel} htmlFor="item-lang">Language</label>
              <select id="item-lang" className={styles.input} value={language} onChange={(e) => setLanguage(e.target.value)}><option value="js">JavaScript</option><option value="python">Python</option></select>
              <label className="u-display-flex u-gap-6px u-margin-bottom-12px u-font-size-13px"><input type="checkbox" checked={startup} onChange={(e) => setStartup(e.target.checked)} /> Run when the project is opened</label>
            </>
          )}
          <Suspense fallback={null}><CodeEditor language={query ? 'sql' : language} label={query ? 'SQL' : 'Script'} value={code} onChange={setCode} height="240px" /></Suspense>
          <button type="button" className="btn btn-primary u-margin-top-12px" disabled={!name.trim()} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}

/**
 * ProjectManager — the named projects a person works in, and what each owns:
 * connections, forms, reports, scripts and queries. Kept in this browser, or on
 * the server where everyone signed in to it can use them.
 *
 * Not the same thing as Workspaces: that remembers which tabs were open, this
 * remembers the pieces of one job. See utils/projects.js for where the line is.
 *
 * Prompts go through utils/dialogs.js rather than window.prompt, which throws
 * in the packaged Electron app.
 */
export default function ProjectManager({ close }) {
  const { toast, activeConnection } = useSchema();
  const store = typeof localStorage === 'undefined' ? null : localStorage;

  // Hooks first, in order: a useMemo reading a useState declared below it throws
  // on every render and takes the whole panel down with it.
  const [local, setLocal] = useState(() => loadProjects(store));
  const [shared, setShared] = useState([]);
  const [selectedId, setSelectedId] = useState(() => { const p = loadProjects(store)[0]; return p ? idOf(p) : null; });
  const [transfer, setTransfer] = useState('');
  const [editing, setEditing] = useState(null);     // { item, project } being designed or written

  const projects = useMemo(() => [...local, ...shared.map((p) => ({ ...p, server: true }))], [local, shared]);
  const selected = useMemo(() => projects.find((p) => idOf(p) === selectedId) || null, [projects, selectedId]);
  const groups = useMemo(() => PROJECT_KINDS
    .map((kind) => [kind, (selected?.items || []).filter((i) => i.kind === kind)])
    .filter(([, items]) => items.length), [selected]);

  const readShared = useCallback(() => api.listProjects().then((r) => { if (r?.success) setShared(r.projects || []); }).catch(() => { /* no server: local projects still work */ }), []);
  useEffect(() => { readShared(); }, [readShared]);
  const refresh = useCallback(() => setLocal(loadProjects(store)), [store]);

  /** Wait for a server call, say what went wrong, and show the result. */
  const onServer = useCallback(async (call) => {
    let r;
    try { r = await call; } catch (e) { r = { success: false, error: e.message }; }
    if (!r?.success) toast?.(r?.error || 'The server did not answer', 'error');
    else await readShared();
    return r?.success ? r : null;
  }, [readShared, toast]);

  const create = useCallback(async (server) => {
    const name = await askText({
      title: server ? 'New shared project' : 'New project',
      message: server ? 'Everyone who uses this server can open it.' : 'A project holds the forms, queries, reports and scripts for one piece of work.',
      placeholder: 'e.g. Billing migration',
      confirmLabel: 'Create',
    });
    if (name == null) return;
    const project = server ? (await onServer(api.createProject(name)))?.project : createProject(store, name);
    if (!project) { if (!server) toast?.('That project needs a name', 'error'); return; }
    refresh();
    setSelectedId(idOf({ ...project, server }));
    toast?.(`Project "${project.name}" created`, 'success');
  }, [store, refresh, toast, onServer]);

  const rename = useCallback(async (project) => {
    const name = await askText({ title: 'Rename project', defaultValue: project.name, confirmLabel: 'Rename' });
    if (name == null) return;
    if (project.server) await onServer(api.renameProject(project.id, name));
    else setLocal(renameProject(store, project.id, name));
  }, [store, onServer]);

  const remove = useCallback(async (project) => {
    const ok = await askConfirm({
      title: `Delete "${project.name}"?`,
      message: `The project and its saved items go${project.server ? ', for everyone who uses this server' : ''}; the connections and tables themselves are untouched.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    if (project.server) { if (!await onServer(api.deleteProject(project.id))) return; } else setLocal(deleteProject(store, project.id));
    if (selectedId === idOf(project)) setSelectedId(null);
    toast?.(`Project "${project.name}" deleted`, 'info');
  }, [store, selectedId, toast, onServer]);

  /** Store an item, new or changed, where its project lives. @returns the stored item, or null. */
  const saveItem = useCallback(async (project, item) => {
    if (project.server) {
      const send = (version) => (item.id ? api.updateProjectItem(project.id, item.id, { name: item.name, payload: item.payload, ...(version === undefined ? {} : { version }) }) : api.addProjectItem(project.id, item));
      let r = await send(item.version);
      if (r.code === 'CHANGED' && await askConfirm({ title: 'Replace the newer version?', message: 'Someone else has saved this since you opened it. Saving now replaces their version.', confirmLabel: 'Replace', danger: true })) r = await send();
      return (await onServer(r))?.item || null;
    }
    const p = item.id ? updateItem(store, project.id, item.id, item) : addItem(store, project.id, item);
    refresh();
    if (!p) { toast?.(`"${item.name}" was not saved. Browser storage may be full.`, 'error'); return null; }
    return item.id ? p.items.find((i) => i.id === item.id) : p.items.at(-1);
  }, [store, refresh, toast, onServer]);

  const addConnection = useCallback(async () => {
    if (!selected || !activeConnection) return;
    const item = await saveItem(selected, {
      kind: 'connection',
      name: activeConnection.name || `Connection ${activeConnection.id}`,
      // A reference, never the credentials — see utils/projects.js.
      payload: { connectionId: activeConnection.id },
    });
    if (item) toast?.(`Added "${item.name}"`, 'success');
  }, [selected, activeConnection, saveItem, toast]);

  const dropItem = useCallback(async (item) => {
    if (!selected) return;
    if (item.kind !== 'connection' && !await askConfirm({ title: `Remove "${item.name}"?`, message: 'It is deleted from the project and cannot be brought back.', confirmLabel: 'Remove', danger: true })) return;
    if (selected.server) await onServer(api.deleteProjectItem(selected.id, item.id));
    else { removeItem(store, selected.id, item.id); refresh(); }
  }, [store, selected, refresh, onServer]);

  const design = (item) => {
    const parsed = item.payload.text ? parseForm(item.payload.text) : { ok: true, def: undefined };
    if (parsed.ok) setEditing({ item, project: selected, def: parsed.def }); else toast?.(parsed.error, 'error');
  };
  const open = (item) => { const e = openFormItem(item, selected); if (e) toast?.(e, 'error'); else close?.(); };
  const openProject = () => { const n = runStartup(selected); toast?.(n ? `Started ${n} script${n === 1 ? '' : 's'}` : 'This project has no scripts that run when it opens', n ? 'success' : 'info'); };
  const saveForm = async (def) => {
    const item = await saveItem(editing.project, { ...editing.item, name: def.title, payload: { text: serializeForm(def) } });
    if (item) { setEditing((e) => ({ ...e, item })); toast?.(`Form "${item.name}" saved`, 'success'); }
    return !!item;
  };
  const addReport = async (file) => {
    if (!file) return;
    const text = await file.text();
    const { report, errors } = parseReport(text);
    if (!report) { toast?.(`Not a report: ${errors[0]}`, 'error'); return; }
    await saveItem(selected, { kind: 'report', name: report.title, payload: { text } });
  };

  const doExport = useCallback(() => {
    if (!selected) return;
    setTransfer(exportProject(selected));
    toast?.('Project exported below — copy it out', 'info');
  }, [selected, toast]);

  const doImport = useCallback(() => {
    const { project, errors } = importProject(store, transfer);
    // Errors are shown even when the import succeeded: a dropped item or a
    // stripped password is exactly what the user must not find out later.
    for (const e of errors) toast?.(e, project ? 'warn' : 'error');
    if (!project) return;
    refresh();
    setSelectedId(idOf(project));
    setTransfer('');
    toast?.(`Imported "${project.name}"`, 'success');
  }, [store, transfer, refresh, toast]);

  if (editing?.item.kind === 'form') {
    return <Suspense fallback={null}><FormDesigner initial={editing.def} project={editing.project} startConnection={activeConnection?.name || ''} onSave={saveForm} onClose={() => setEditing(null)} toast={toast} /></Suspense>;
  }
  const act = (label, Icon, onClick) => <button type="button" className="btn btn-ghost" onClick={onClick} aria-label={label} title={label}><Icon size={13} /></button>;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close?.(); }}>
      <div className={[styles.modal, 'u-width-760px'].filter(Boolean).join(' ')} {...dialog} aria-label="Projects">
        <div className={styles.header}>
          <span className={styles.title}>
            <Boxes size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} /> Projects
          </span>
          <button type="button" data-dialog-close className={styles.closeBtn} onClick={() => close?.()} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className={styles.body}>
          <p className="u-margin-0-0-14px u-font-size-13px u-color-text-dim u-line-height-1p5">
            A project groups what one piece of work owns: its datasources, forms, queries, reports
            and scripts. Workspaces remember which tabs were open; projects remember the artefacts.
          </p>

          <button type="button" className="btn btn-primary" onClick={() => create(false)}>
            <FolderPlus size={14} /> New project
          </button>{' '}
          <button type="button" className="btn" onClick={() => create(true)}>
            <Server size={14} /> New shared one
          </button>

          <div className="u-display-flex u-gap-16px u-margin-top-16px u-align-items-flex-start">
            <ul className="u-list-style-none u-padding-0 u-margin-0 u-flex-0-0-230px">
              {projects.length === 0 && (
                <li className="u-font-size-13px u-color-text-dim">No projects yet.</li>
              )}
              {projects.map((p) => (
                <li key={idOf(p)} className="u-display-flex u-align-items-center u-gap-6px u-padding-8px-0 u-border-top-1px-solid-border-color">
                  <button
                    type="button" className="btn btn-ghost" onClick={() => setSelectedId(idOf(p))}
                    aria-current={idOf(p) === selectedId ? 'true' : undefined}
                    style={{ flex: 1, justifyContent: 'flex-start', fontWeight: idOf(p) === selectedId ? 700 : 400 }}
                  >
                    {p.server && <Server size={12} aria-label="On the server" />} {p.name}
                  </button>
                  {act(`Rename ${p.name}`, Pencil, () => rename(p))}
                  {act(`Delete ${p.name}`, Trash2, () => remove(p))}
                </li>
              ))}
            </ul>

            <div className="u-flex-1 u-min-width-0">
              {!selected ? (
                <p className="u-font-size-13px u-color-text-dim u-margin-0">
                  Select a project to see what it owns.
                </p>
              ) : (
                <>
                  <div className="u-display-flex u-align-items-center u-flex-wrap-wrap u-gap-4px u-margin-bottom-10px">
                    <strong className="u-font-size-13px u-margin-right-4px">{selected.name}</strong>
                    <button type="button" className="btn btn-ghost" onClick={openProject} title="Run the scripts this project starts with"><Play size={13} /> Open project</button>
                    <button type="button" className="btn btn-ghost" onClick={() => design({ kind: 'form', name: '', payload: {} })}><Plus size={13} /> Form</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setEditing({ project: selected, item: { kind: 'script', name: '', payload: {} } })}><Plus size={13} /> Script</button>
                    <button type="button" className="btn btn-ghost" onClick={() => setEditing({ project: selected, item: { kind: 'query', name: '', payload: { connection: activeConnection?.name || '' } } })}><Plus size={13} /> Query</button>
                    <label className="btn btn-ghost" title="A report saved from the report designer"><Plus size={13} /> Report file<input type="file" accept=".json" aria-label="Report file" className="visually-hidden u-position-absolute u-width-1px u-height-1px u-opacity-0" onChange={(e) => { addReport(e.target.files[0]); e.target.value = ''; }} /></label>
                    <button
                      type="button" className="btn btn-ghost" onClick={addConnection}
                      disabled={!activeConnection}
                      title={activeConnection ? 'Add the open connection' : 'No connection is open'}
                    >
                      <Plug size={13} /> Add current connection
                    </button>
                  </div>
                  {groups.length === 0 ? (
                    <p className="u-font-size-13px u-color-text-dim u-margin-0">
                      This project is empty.
                    </p>
                  ) : groups.map(([kind, items]) => (
                    <div key={kind} className="u-margin-bottom-12px">
                      <div className="u-font-size-11px u-color-text-muted u-margin-bottom-4px">
                        {items.length === 1 ? kind : kind === 'query' ? 'queries' : `${kind}s`} ({items.length})
                      </div>
                      <ul className="u-list-style-none u-padding-0 u-margin-0">
                        {items.map((i) => (
                          <li key={i.id} className="u-display-flex u-align-items-center u-gap-4px u-padding-3px-0">
                            <span className="u-flex-1 u-font-size-13px">{i.name}{i.payload?.startup ? ' (runs when opened)' : ''}</span>
                            {kind === 'form' && act(`Open ${i.name}`, Play, () => open(i))}
                            {kind === 'form' && act(`Design ${i.name}`, Pencil, () => design(i))}
                            {(kind === 'script' || kind === 'query') && act(`Edit ${i.name}`, Pencil, () => setEditing({ project: selected, item: i }))}
                            {act(`Remove ${i.name}`, Trash2, () => dropItem(i))}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          <div className="u-margin-top-18px u-border-top-1px-solid-border-color u-padding-top-14px">
            <div className="u-display-flex u-gap-8px u-margin-bottom-8px">
              <button type="button" className="btn btn-ghost" onClick={doExport} disabled={!selected}>
                <Download size={13} /> Export selected
              </button>
              <button type="button" className="btn btn-ghost" onClick={doImport} disabled={!transfer.trim()}>
                <Upload size={13} /> Import
              </button>
            </div>
            <textarea
              className={[styles.input, 'u-width-100pct u-min-height-110px u-font-family-monospace u-font-size-11px'].filter(Boolean).join(' ')}
              aria-label="Project file"
              placeholder="Exported project JSON appears here; paste a project file to import it."
              value={transfer}
              onChange={(e) => setTransfer(e.target.value)}
            />
          </div>
        </div>
      </div>
      {editing && <ItemEditor item={editing.item} onClose={() => setEditing(null)} onSave={async (item) => { if (await saveItem(editing.project, item)) setEditing(null); }} />}
    </div>
  );
}

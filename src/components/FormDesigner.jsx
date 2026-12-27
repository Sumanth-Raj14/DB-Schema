import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, LayoutTemplate, Play, Redo2, Save, Trash2, Undo2, X } from 'lucide-react';
import { api } from '../utils/api.js';
import { askConfirm, askText } from '../utils/dialogs.js';
import { downloadBlob } from '../utils/exportUtils.js';
import {
  ACTIONS, CONTROL_TYPES, FORM_EVENTS, LINE_MODES, PARAM_TYPES,
  addControl, cleanSource, duplicateControls, formForTable, isName, itemsToText, normalizeForm, parseForm, placeIn, removeControls, serializeForm, textToItems, uniqueName, updateControls,
} from '../utils/formModel.js';
import { openForm } from '../utils/formHost.js';
import { findParams, bindParams } from '../utils/sqlParams.js';
import { ddlKind } from '../utils/objectDdl.js';
import CodeEditor from './CodeEditor.jsx';
import styles from './Forms.module.css';

const SNAP = 8;
const snap = (n) => Math.max(0, Math.round(n / SNAP) * SNAP);
const DRAG = 'application/x-form-control';
const EVENT_NAMES = {
  preCreate: 'Before the form opens', open: 'Form opened', recordChange: 'Record changed', beforeSave: 'Before saving', afterSave: 'After saving',
  filterAdded: 'Filter added', filterRemoved: 'Filter removed', error: 'A script failed', close: 'Form closing',
  change: 'Value changed', click: 'Clicked', create: 'Layout created', rowChange: 'Row or filter changed',
};
const ACTION_NAMES = { none: 'Nothing', first: 'First record', previous: 'Previous record', next: 'Next record', last: 'Last record', new: 'New record', save: 'Save record', cancel: 'Cancel changes', delete: 'Delete record', reload: 'Reload records', clearFilters: 'Clear filters', print: 'Print form', close: 'Close form' };
const isView = (t) => /view/i.test(t.type || '');

/** The control list being edited: the form's, or the one inside a subform. */
function listAt(def, inside) { return inside.reduce((d, id) => d.controls.find((c) => c.id === id) || { ...d, controls: [] }, def); }
function editAt(def, inside, fn) {
  if (!inside.length) return fn(def);
  const [id, ...rest] = inside;
  return { ...def, controls: def.controls.map((c) => (c.id === id ? editAt(c, rest, fn) : c)) };
}

const Field = ({ label, children }) => <label className={styles.field}><span>{label}</span>{children}</label>;
/** A text box that reports what was typed when you leave it, so each edit is one undo step. */
function Text({ label, value, onCommit, type = 'text', ...rest }) {
  const [typed, setTyped] = useState(null);
  const done = () => { if (typed !== null && typed !== String(value ?? '')) onCommit(typed); setTyped(null); };
  return <Field label={label}><input {...rest} type={type} value={typed ?? value ?? ''} onChange={(e) => setTyped(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done(); }} /></Field>;
}
const Num = ({ onCommit, ...p }) => <Text {...p} type="number" onCommit={(v) => onCommit(v === '' ? null : Number(v))} />;
const Check = ({ label, value, onChange }) => <label className={styles.check}><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
const Pick = ({ label, value, options, onChange }) => <Field label={label}><select value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => { const [v, n] = Array.isArray(o) ? o : [o, o]; return <option key={v} value={v}>{n}</option>; })}</select></Field>;

function Lines({ label, value, onCommit, hint }) {
  const [typed, setTyped] = useState(null);
  return <Field label={label}><textarea rows={4} placeholder={hint} value={typed ?? value} onChange={(e) => setTyped(e.target.value)} onBlur={() => { if (typed !== null && typed !== value) onCommit(typed); setTyped(null); }} /></Field>;
}

function SourceEditor({ source, onChange, connections, tables, fallback, names, nested }) {
  const set = (p) => onChange(cleanSource({ ...source, ...p }));
  const list = tables[source.connection || fallback]?.tables || [];
  const key = (t) => `${t.schema || ''}\u0000${t.name}`;
  const choose = (v) => {
    const t = list.find((x) => key(x) === v);
    set(t ? { table: t.name, schema: t.schema || '', keyColumns: (t.columns || []).filter((c) => c.isPk).map((c) => c.name), ...(source.kind === 'query' ? {} : { kind: isView(t) ? 'view' : 'table' }) } : { table: '', schema: '', keyColumns: [] });
  };
  const problem = tables[source.connection || fallback]?.error;
  return (
    <>
      <Pick label="Records come from" value={source.kind} onChange={(kind) => set({ kind })} options={[['none', nested ? 'The form’s own records' : 'Nowhere'], ['table', 'A table'], ['view', 'A view'], ['query', 'A query'], ['script', 'A script']]} />
      {source.kind !== 'none' && source.kind !== 'script' && (
        <Pick label="Connection" value={source.connection} onChange={(connection) => set({ connection, table: '', schema: '', keyColumns: [] })} options={[['', nested ? 'Same as the form' : 'Choose…'], ...connections.map((c) => c.name)]} />
      )}
      {problem && <p role="alert">{problem}</p>}
      {source.kind === 'query' && <CodeEditor language="sql" label="Query" height="110px" value={source.sql} onChange={(sql) => set({ sql })} />}
      {source.kind === 'query' && <p className={styles.hint}>Use :name for a parameter. To let people edit the records, choose the table they are saved to and its key.</p>}
      {source.kind === 'script' && (
        <>
          <Pick label="Script language" value={source.language} onChange={(language) => set({ language })} options={[['js', 'JavaScript'], ['python', 'Python']]} />
          <CodeEditor language={source.language} names={names} label="Script that makes the records" height="110px" value={source.code} onChange={(code) => set({ code })} />
          <p className={styles.hint}>{source.language === 'js' ? 'Return an array of objects.' : 'End with a list of dicts.'} Parameters are in <code>params</code>.</p>
        </>
      )}
      {['table', 'view', 'query'].includes(source.kind) && (
        <>
          <Pick
            label={source.kind === 'query' ? 'Saved to table' : source.kind === 'view' ? 'View' : 'Table'} value={source.table ? key({ schema: source.schema, name: source.table }) : ''} onChange={choose}
            options={[['', source.kind === 'query' ? 'Not editable' : 'Choose…'], ...list.filter((t) => source.kind === 'query' || isView(t) === (source.kind === 'view')).map((t) => [key(t), t.schema && t.schema !== 'main' ? `${t.schema}.${t.name}` : t.name]), ...(source.table && !list.some((t) => key(t) === key({ schema: source.schema, name: source.table })) ? [[key({ schema: source.schema, name: source.table }), source.table]] : [])]}
          />
          <Text label="Key columns" value={source.keyColumns.join(', ')} onCommit={(v) => set({ keyColumns: v.split(',').map((x) => x.trim()).filter(Boolean) })} placeholder="What identifies one record" />
        </>
      )}
      {source.kind !== 'none' && (
        <>
          <Text label="Sort by" value={source.orderBy} onCommit={(orderBy) => set({ orderBy })} />
          <Pick label="Order" value={source.orderDir} onChange={(orderDir) => set({ orderDir })} options={[['asc', 'Ascending'], ['desc', 'Descending']]} />
        </>
      )}
    </>
  );
}

/** Pairs like "order_id = id": a column here, and where its value comes from. */
const mapToText = (m) => m.map((x) => `${x.to} = ${x.from}`).join('\n');
const textToMap = (t) => t.split('\n').map((l) => l.split('=').map((x) => x.trim())).filter(([to, from]) => to && from).map(([to, from]) => ({ to, from }));

function ControlProps({ control: c, set, rename, def, container, connections, tables, fallback, names, onOpen }) {
  const t = CONTROL_TYPES[c.type];
  return (
    <>
      <Text label="Name" value={c.name} onCommit={rename} />
      {!['lineedit', 'textedit', 'spinbox', 'combobox', 'listview', 'imagefield', 'hbox', 'vbox', 'grid'].includes(c.type) && <Text label="Text" value={c.label} onCommit={(label) => set({ label })} />}
      {t.bound && <Text label="Field" value={c.field} list="form-fields" onCommit={(field) => set({ field })} placeholder="Not tied to a field" />}
      {c.type === 'lineedit' && <><Pick label="Input" value={c.mode} onChange={(mode) => set({ mode })} options={LINE_MODES} /><Text label="Placeholder" value={c.placeholder} onCommit={(placeholder) => set({ placeholder })} /></>}
      {c.type === 'textedit' && <Check label="Accept rich text" value={c.acceptRichText} onChange={(acceptRichText) => set({ acceptRichText })} />}
      {c.type === 'spinbox' && <><Num label="Smallest" value={c.min} onCommit={(min) => set({ min })} /><Num label="Largest" value={c.max} onCommit={(max) => set({ max })} /><Num label="Step" value={c.step} onCommit={(step) => set({ step: step > 0 ? step : 1 })} /></>}
      {(c.type === 'combobox' || c.type === 'listview') && (
        <>
          <Pick label="List" value={c.enumName} onChange={(enumName) => set({ enumName })} options={[['', 'Its own items or query'], ...def.enums.map((e) => e.name)]} />
          {!c.enumName && <Lines label="Items" hint={'1 = Small\n2 = Large'} value={itemsToText(c.items)} onCommit={(v) => set({ items: textToItems(v) })} />}
          {!c.enumName && <Lines label="Or a query" hint="SELECT id, name FROM customers" value={c.listSql} onCommit={(listSql) => set({ listSql })} />}
        </>
      )}
      {(c.type === 'button' || c.type === 'toolbutton') && <Pick label="When clicked" value={c.action} onChange={(action) => set({ action })} options={ACTIONS.map((a) => [a, ACTION_NAMES[a]])} />}
      {c.type === 'grid' && <Num label="Columns" value={c.columns} onCommit={(n) => set({ columns: Math.min(12, Math.max(1, Math.round(n) || 1)) })} />}
      {t.layout && <Num label="Gap" value={c.gap} onCommit={(gap) => set({ gap: Math.max(0, gap || 0) })} />}
      {t.bound && <><Check label="Required" value={c.required} onChange={(required) => set({ required })} /><Check label="Read only" value={c.readOnly} onChange={(readOnly) => set({ readOnly })} /></>}
      <Text label="Tooltip" value={c.tooltip} onCommit={(tooltip) => set({ tooltip })} />
      {!c.parent && <div className={styles.pair}><Num label="Left" value={c.x} onCommit={(x) => set({ x: Math.max(0, x || 0) })} /><Num label="Top" value={c.y} onCommit={(y) => set({ y: Math.max(0, y || 0) })} /></div>}
      <div className={styles.pair}><Num label="Width" value={c.w} onCommit={(w) => set({ w: Math.max(8, w || 8) })} /><Num label="Height" value={c.h} onCommit={(h) => set({ h: Math.max(8, h || 8) })} /></div>
      {t.sub && (
        <>
          {c.type === 'subform' && <button type="button" className="btn" onClick={onOpen}>Edit controls inside</button>}
          <h4>Records</h4>
          <SourceEditor nested source={c.source} onChange={(source) => set({ source })} connections={connections} tables={tables} fallback={container.source?.connection || fallback} names={names} />
          {c.source.kind !== 'none' && <Lines label="Related by field" hint="order_id = id" value={mapToText(c.fieldMap)} onCommit={(v) => set({ fieldMap: textToMap(v) })} />}
          {c.source.kind === 'query' && <Lines label="Related by parameter" hint="order = id" value={mapToText(c.parameterMap)} onCommit={(v) => set({ parameterMap: textToMap(v) })} />}
          {c.source.kind !== 'none' && <p className={styles.hint}>One pair per line: the name here = the field of the form’s record.</p>}
        </>
      )}
      {c.type === 'tableview' && <Lines label="Columns and titles" hint={'part = Part number\nqty = Quantity'} value={c.columns.map((k) => (k.title ? `${k.field} = ${k.title}` : k.field)).join('\n')} onCommit={(v) => set({ columns: v.split('\n').filter((l) => l.trim()).map((l) => { const [field, ...title] = l.split('='); return { field: field.trim(), title: title.join('=').trim(), width: c.columns.find((k) => k.field === field.trim())?.width || 120 }; }) })} />}
      {t.event && <><h4>{EVENT_NAMES[c.type === 'subform' ? 'recordChange' : t.event]}</h4><CodeEditor templates language={def.language} names={names} label={`${c.name}: ${EVENT_NAMES[t.event]}`} value={c.script} onChange={(script) => set({ script }, 'code')} /></>}
      {c.type === 'lineedit' && <><h4>Enter pressed</h4><CodeEditor templates language={def.language} names={names} label={`${c.name}: Enter pressed`} height="100px" value={c.pressScript} onChange={(pressScript) => set({ pressScript }, 'code')} /></>}
    </>
  );
}

/** Globals, lists, parameters and scripts that belong to the form as a whole. */
function Dictionary({ def, change }) {
  const [open, setOpen] = useState('');
  const add = async (kind, title, blank) => {
    const name = await askText({ title, message: 'Scripts use this name: letters, digits and _ only.', confirmLabel: 'Add' });
    if (name == null) return;
    if (!isName(name.trim())) { await askConfirm({ title: 'That name cannot be used', message: 'Start with a letter, then use letters, digits and _.' }); return; }
    const free = uniqueName(name.trim(), new Set(def[kind].map((x) => x.name)));
    change((d) => ({ ...d, [kind]: [...d[kind], { name: free, ...blank }] }));
    setOpen(`${kind}/${free}`);
  };
  const set = (kind, name, p, code) => change((d) => ({ ...d, [kind]: d[kind].map((x) => (x.name === name ? { ...x, ...p } : x)) }), code);
  const group = (kind, title, one, blank, body) => (
    <section key={kind} aria-label={title}>
      <h4>{title}<button type="button" onClick={() => add(kind, one, blank)} aria-label={one} title={one}>+</button></h4>
      {def[kind].map((x) => {
        const id = `${kind}/${x.name}`;
        return (
          <div key={x.name} className={styles.entry}>
            <button type="button" aria-expanded={open === id} onClick={() => setOpen(open === id ? '' : id)}>{x.name}</button>
            <button type="button" aria-label={`Remove ${x.name}`} onClick={() => change((d) => ({ ...d, [kind]: d[kind].filter((y) => y.name !== x.name) }))}><Trash2 size={12} /></button>
            {open === id && <div>{body(x)}</div>}
          </div>
        );
      })}
    </section>
  );
  const value = (v) => (v !== '' && String(Number(v)) === v ? Number(v) : v);
  return (
    <>
      {group('parameters', 'Parameters', 'Add a parameter', { type: 'string', value: null }, (x) => <><Pick label="Type" value={x.type} options={PARAM_TYPES} onChange={(type) => set('parameters', x.name, { type })} /><Text label="Value" value={x.value} onCommit={(v) => set('parameters', x.name, { value: v })} /></>)}
      {group('globals', 'Global values', 'Add a global value', { value: null }, (x) => <Text label="Value" value={x.value} onCommit={(v) => set('globals', x.name, { value: value(v) })} />)}
      {group('enums', 'Lists', 'Add a list', { items: [] }, (x) => <Lines label="Items" hint={'1 = Small\n2 = Large'} value={itemsToText(x.items)} onCommit={(v) => set('enums', x.name, { items: textToItems(v).map((i, n) => ({ name: isName(i.label) ? i.label : `item_${n + 1}`, value: i.value })) })} />)}
      {group('modules', 'Shared scripts', 'Add a shared script', { code: '' }, (x) => <CodeEditor language={def.language} label={`Script ${x.name}`} value={x.code} onChange={(code) => set('modules', x.name, { code }, 'code')} />)}
    </>
  );
}

/**
 * The form designer, over the whole window.
 *   onSave(def) → Promise<boolean>  stores it where it came from
 */
export default function FormDesigner({ initial, project, startConnection = '', onSave, onClose, toast }) {
  const [def, setDef] = useState(() => normalizeForm({ ...initial, source: { ...initial?.source, connection: initial?.source?.connection || startConnection } }));
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const [saved, setSaved] = useState(def);
  const [inside, setInside] = useState([]);
  const [selected, setSelected] = useState(() => new Set());
  const [tab, setTab] = useState('form');
  const [event, setEvent] = useState('open');
  const [connections, setConnections] = useState([]);
  const [tables, setTables] = useState({});
  const [fields, setFields] = useState([]);
  const [drag, setDrag] = useState(null);
  const canvas = useRef(null);
  const file = useRef(null);
  const typing = useRef(0);
  const latest = useRef(def);        // edits build on this, so several in one event add up

  const box = listAt(def, inside);
  const picked = box.controls.filter((c) => selected.has(c.id));
  const fallback = def.source.connection;

  const change = useCallback((fn, kind) => {
    const d = latest.current;
    const next = fn(d);
    if (next === d) return;
    const now = Date.now();
    // Typing code is one step per pause, not one per letter.
    if (kind !== 'code' || now - typing.current > 1000) setPast((p) => [...p.slice(-99), d]);
    typing.current = kind === 'code' ? now : 0;
    setFuture([]);
    latest.current = next;
    setDef(next);
  }, []);
  const edit = useCallback((fn, kind) => change((d) => editAt(d, inside, fn), kind), [change, inside]);
  const undo = () => { if (past.length) { setFuture([def, ...future]); setDef(latest.current = past.at(-1)); setPast(past.slice(0, -1)); } };
  const redo = () => { if (future.length) { setPast([...past, def]); setDef(latest.current = future[0]); setFuture(future.slice(1)); } };

  useEffect(() => { let live = true; api.getConnections().then((r) => { if (live) setConnections(r.connections || []); }).catch(() => {}); return () => { live = false; }; }, []);
  // Tables of every connection the form names, read once each.
  const wanted = useMemo(() => {
    const out = new Set();
    const walk = (d) => { if (d.source && ['table', 'view', 'query'].includes(d.source.kind)) out.add(d.source.connection || fallback); (d.controls || []).forEach(walk); };
    walk(def);
    if (fallback) out.add(fallback);
    return [...out].filter(Boolean).join('\u0000');
  }, [def, fallback]);
  const asked = useRef(new Set());
  useEffect(() => {
    for (const name of wanted.split('\u0000')) {
      const conn = connections.find((c) => c.name === name);
      if (!conn || asked.current.has(name)) continue;
      asked.current.add(name);
      api.introspectSchema(conn.id).then((r) => setTables((t) => ({ ...t, [name]: r.success ? { tables: r.tables || [] } : { tables: [], error: r.error } })));
    }
  }, [wanted, connections]);

  // The fields offered for the records being edited.
  const src = box.source || def.source;
  const known = useMemo(() => (tables[src.connection || fallback]?.tables || []).find((t) => t.name === src.table && (!src.schema || t.schema === src.schema))?.columns?.map((c) => c.name) || [], [tables, src, fallback]);
  useEffect(() => {
    if (src.kind !== 'query' || !src.sql.trim()) return undefined;
    const conn = connections.find((c) => c.name === (src.connection || fallback));
    if (!conn) return undefined;
    let live = true;
    const wait = setTimeout(() => {
      const values = Object.fromEntries(findParams(src.sql).map((p) => [p.name, def.parameters.find((x) => x.name === p.name)?.value ?? null]));
      const bound = bindParams(src.sql, values, ddlKind(conn.type));
      api.executeQuery(conn.id, bound.sql, { params: bound.params }).then((r) => { if (live && r.success) setFields((r.fields || Object.keys(r.rows?.[0] || {})).map((f) => f?.name || f)); });
    }, 800);
    return () => { live = false; clearTimeout(wait); };
  }, [src, connections, fallback, def.parameters]);
  const offered = src.kind === 'query' ? fields : known;

  const names = useMemo(() => ({
    fields: offered, controls: box.controls.map((c) => c.name), subforms: box.controls.filter((c) => CONTROL_TYPES[c.type].sub).map((c) => c.name), parameters: def.parameters.map((p) => p.name),
    forms: (project?.items || []).filter((i) => i.kind === 'form').map((i) => i.name), items: (project?.items || []).map((i) => i.name),
    scripts: [...def.modules.map((m) => m.name), ...(project?.items || []).filter((i) => i.kind === 'script').map((i) => i.name)],
  }), [offered, box.controls, def.parameters, def.modules, project]);

  const enter = (path) => { setInside(path); setSelected(new Set()); setTab('form'); };
  const select = (id, more) => { setSelected((s) => { if (!more) return new Set([id]); const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }); setTab('control'); };

  /** The form grows to hold what was put past its edge. */
  const fit = (d) => (inside.length ? d : { ...d, ...d.controls.filter((c) => !c.parent).reduce((m, c) => ({ width: Math.min(4000, Math.max(m.width, c.x + c.w + 16)), height: Math.min(4000, Math.max(m.height, c.y + c.h + 16)) }), { width: d.width, height: d.height }) });
  const add = (type, props = {}, at) => {
    let made;
    edit((d) => {
      const y = d.controls.filter((c) => !c.parent).reduce((m, c) => Math.max(m, c.y + c.h + SNAP), 16);
      const r = addControl(d, type, { x: 16, y: snap(y), label: ['label', 'button', 'checkbox', 'subform', 'tableview'].includes(type) ? CONTROL_TYPES[type].name : type === 'toolbutton' ? '★' : '', ...props, ...at });
      made = r.id;
      return at?.parent ? placeIn(r.def, r.id, at.parent, at.before) : fit(r.def);
    });
    select(made);
  };

  const drop = (e, parent = '', before = '') => {
    const type = e.dataTransfer.getData(DRAG);
    if (!type) return;
    e.preventDefault();
    e.stopPropagation();
    const r = canvas.current.getBoundingClientRect();
    const at = { x: snap(e.clientX - r.left), y: snap(e.clientY - r.top) };
    if (type.startsWith('#')) { const id = type.slice(1); edit((d) => { const p = placeIn(d, id, parent, before); return parent ? p : fit(updateControls(p, new Set([id]), at)); }); select(id); } else if (type.startsWith('=')) add('lineedit', { field: type.slice(1) }, { ...at, parent, before });
    else if (Object.hasOwn(CONTROL_TYPES, type)) add(type, {}, { ...at, parent, before });
  };
  const over = (e) => { if ([...e.dataTransfer.types].includes(DRAG)) { e.preventDefault(); e.stopPropagation(); } };

  /** Move the selection, or resize one control, following the pointer. */
  const grab = (e, c, resize) => {
    if (e.button) return;
    e.stopPropagation();
    const more = e.shiftKey || e.ctrlKey || e.metaKey;
    const ids = selected.has(c.id) && !more ? selected : new Set([c.id]);
    if (!selected.has(c.id) || more) select(c.id, more);
    else setTab('control');
    if (more || (c.parent && !resize)) return;
    const from = { x: e.clientX, y: e.clientY };
    let last = { dx: 0, dy: 0 };
    const move = (m) => { last = { dx: Math.round((m.clientX - from.x) / SNAP) * SNAP, dy: Math.round((m.clientY - from.y) / SNAP) * SNAP }; setDrag({ ids: resize ? new Set([c.id]) : ids, resize, ...last }); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      if (last.dx || last.dy) edit((d) => fit(updateControls(d, resize ? new Set([c.id]) : ids, (k) => moved(k, { resize, ...last }))));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const moved = (c, d) => (d.resize ? { w: Math.max(8, c.w + d.dx), h: Math.max(8, c.h + d.dy) } : { x: Math.max(0, c.x + d.dx), y: Math.max(0, c.y + d.dy) });

  const save = async () => { const d = latest.current; if (await onSave(d)) setSaved(d); };
  const saver = useRef(save);
  useEffect(() => { saver.current = save; });
  const close = async () => {
    if (def !== saved && !await askConfirm({ title: 'Close without saving?', message: 'Changes to this form have not been saved.', confirmLabel: 'Close', danger: true })) return;
    onClose();
  };
  const remove = () => { edit((d) => removeControls(d, selected)); setSelected(new Set()); };
  const duplicate = () => { let ids; edit((d) => { const r = duplicateControls(d, selected); ids = r.ids; return r.def; }); setSelected(ids); };

  const keys = (e) => {
    const cmd = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    // The app closes its open panel on Escape, and that would take the unsaved form with it.
    if (k === 'escape') e.stopPropagation();
    if (cmd && k === 's') { e.preventDefault(); e.stopPropagation(); if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur(); setTimeout(() => saver.current(), 0); return; }
    if (e.target.closest('input,select,textarea,.cm-editor')) return;
    const step = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
    const onCanvas = canvas.current?.contains(e.target);
    if (cmd && k === 'z') (e.shiftKey ? redo : undo)();
    else if (cmd && k === 'y') redo();
    else if (cmd && k === 'a') setSelected(new Set(box.controls.map((c) => c.id)));
    else if (cmd && k === 'd' && picked.length) duplicate();
    else if ((k === 'delete' || k === 'backspace') && picked.length) remove();
    else if (step && onCanvas && picked.length) {
      const by = e.shiftKey ? 1 : SNAP;
      edit((d) => updateControls(d, selected, (c) => (c.parent ? {} : { x: Math.max(0, c.x + step[0] * by), y: Math.max(0, c.y + step[1] * by) })));
    } else if (k === 'escape' && inside.length) enter(inside.slice(0, -1));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const load = async (f) => {
    const r = parseForm(await f.text());
    if (r.ok) { change(() => r.def); enter([]); } else toast?.(r.error, 'error');
  };
  const makeFromTable = (v) => {
    const t = (tables[fallback]?.tables || []).find((x) => `${x.schema || ''}.${x.name}` === v);
    if (t) { change((d) => ({ ...formForTable({ ...t, kind: isView(t) ? 'view' : 'table' }, { connection: fallback, keyColumns: (t.columns || []).filter((c) => c.isPk).map((c) => c.name) }), language: d.language })); setSelected(new Set()); }
  };

  const draw = (parent) => box.controls.filter((c) => c.parent === parent).map((c) => {
    const s = drag?.ids.has(c.id) ? { ...c, ...moved(c, drag) } : c;
    const t = CONTROL_TYPES[c.type];
    const layout = { hbox: { display: 'flex' }, vbox: { display: 'flex', flexDirection: 'column' }, grid: { display: 'grid', gridTemplateColumns: `repeat(${c.columns}, minmax(0, 1fr))` } }[c.type];
    return (
      <div
        key={c.id} role="button" tabIndex={0} aria-pressed={selected.has(c.id)} aria-label={`${t.name} ${c.name}`} data-kind={c.type} className={styles.piece}
        style={{ ...(parent ? { width: undefined, minHeight: s.h, flex: '1 1 0', minWidth: 0, position: 'relative' } : { position: 'absolute', left: s.x, top: s.y, width: s.w, height: s.h }), ...layout, gap: c.gap }}
        onPointerDown={(e) => grab(e, c)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(c.id, e.shiftKey); } }}
        onDoubleClick={(e) => { e.stopPropagation(); if (c.type === 'subform') enter([...inside, c.id]); }}
        draggable={!!parent} onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData(DRAG, `#${c.id}`); }}
        onDragOver={t.layout || parent ? over : undefined} onDrop={t.layout ? (e) => drop(e, c.id) : parent ? (e) => drop(e, parent, c.id) : undefined}
      >
        {t.layout ? draw(c.id) : <span>{c.type === 'label' || c.type === 'button' || c.type === 'toolbutton' || c.type === 'checkbox' ? c.label || c.name : c.field || `${t.name}: ${c.name}`}</span>}
        {selected.has(c.id) && selected.size === 1 && <i className={styles.handle} aria-hidden="true" onPointerDown={(e) => grab(e, c, true)} />}
      </div>
    );
  });

  // Reading order, layouts followed by what they hold, for the object list.
  const ordered = [];
  const walk = (parent, depth) => box.controls.filter((c) => c.parent === parent).forEach((c) => { ordered.push({ c, depth }); walk(c.id, depth + 1); });
  walk('', 0);
  const listKeys = (e) => {
    const i = ordered.findIndex(({ c }) => selected.has(c.id));
    const to = { ArrowDown: i + 1, ArrowUp: Math.max(0, i - 1), Home: 0, End: ordered.length - 1 }[e.key];
    if (to === undefined || !ordered[to]) return;
    e.preventDefault(); e.stopPropagation();
    select(ordered[to].c.id, e.shiftKey);
    e.currentTarget.querySelectorAll('[role=option]')[to]?.focus();
  };
  const layouts = box.controls.filter((c) => CONTROL_TYPES[c.type].layout && !selected.has(c.id));
  const title = inside.map((id, i) => ({ id, name: listAt(def, inside.slice(0, i + 1)).name }));

  return (
    <div className={styles.designer} role="dialog" aria-modal="true" aria-label="Form designer" onKeyDown={keys}>
      <header>
        <LayoutTemplate size={16} /><strong>Form designer</strong>
        <input aria-label="Form title" value={def.title} onChange={(e) => change((d) => ({ ...d, title: e.target.value.slice(0, 200) }), 'code')} />
        <button type="button" onClick={undo} disabled={!past.length} aria-label="Undo" title="Undo"><Undo2 size={15} /></button>
        <button type="button" onClick={redo} disabled={!future.length} aria-label="Redo" title="Redo"><Redo2 size={15} /></button>
        <button type="button" onClick={duplicate} disabled={!picked.length} aria-label="Duplicate" title="Duplicate"><Copy size={15} /></button>
        <button type="button" onClick={remove} disabled={!picked.length} aria-label="Delete control" title="Delete control"><Trash2 size={15} /></button>
        <span />
        <button type="button" className="btn" onClick={() => file.current.click()}><FolderOpen size={14} /> Open file</button>
        <button type="button" className="btn" onClick={() => downloadBlob(new Blob([serializeForm(def)], { type: 'application/json' }), `${def.title.replace(/[\\/:*?"<>|]/g, '_')}.form.json`)}><Download size={14} /> Save as file</button>
        <button type="button" className="btn" onClick={() => openForm({ def: normalizeForm(def), project })}><Play size={14} /> Run</button>
        <button type="button" className="btn btn-primary" onClick={save} disabled={def === saved && !!initial?.title}><Save size={14} /> Save</button>
        <button type="button" onClick={close} aria-label="Close form designer"><X size={16} /></button>
        <input ref={file} type="file" accept=".json" hidden onChange={(e) => { if (e.target.files[0]) load(e.target.files[0]); e.target.value = ''; }} />
      </header>
      <div className={styles.columns}>
        <aside aria-label="Controls">
          <h4>Controls</h4>
          <div className={styles.palette}>{Object.entries(CONTROL_TYPES).map(([type, t]) => (
            <button type="button" key={type} draggable onDragStart={(e) => e.dataTransfer.setData(DRAG, type)} onClick={() => add(type)}>{t.name}</button>
          ))}</div>
          <h4>Fields</h4>
          {offered.length ? <div className={styles.palette}>{offered.map((f) => <button type="button" key={f} draggable onDragStart={(e) => e.dataTransfer.setData(DRAG, `=${f}`)} onClick={() => add('lineedit', { field: f })}>{f}</button>)}</div> : <p className={styles.hint}>Choose where the records come from to see their fields.</p>}
          <datalist id="form-fields">{offered.map((f) => <option key={f} value={f} />)}</datalist>
          <h4>Objects</h4>
          <div role="listbox" aria-label="Objects" aria-multiselectable="true" onKeyDown={listKeys} className={styles.objects}>
            {ordered.map(({ c, depth }, i) => <div key={c.id} role="option" aria-selected={selected.has(c.id)} tabIndex={selected.has(c.id) || (!picked.length && i === 0) ? 0 : -1} style={{ paddingLeft: 6 + depth * 14 }} onClick={(e) => select(c.id, e.shiftKey || e.ctrlKey || e.metaKey)}>{c.name} <small>{CONTROL_TYPES[c.type].name}</small></div>)}
          </div>
          <Dictionary def={def} change={change} />
        </aside>
        <main onDragOver={over} onDrop={(e) => drop(e)}>
          {title.length > 0 && <nav aria-label="Where you are"><button type="button" onClick={() => enter([])}>{def.title}</button>{title.map((t, i) => <button type="button" key={t.id} onClick={() => enter(inside.slice(0, i + 1))}>› {t.name}</button>)}</nav>}
          <div ref={canvas} className={styles.page} role="group" aria-label="Form canvas" style={{ width: inside.length ? box.w : def.width, height: inside.length ? box.h : def.height }} onDragOver={over} onDrop={(e) => drop(e)} onPointerDown={() => { setSelected(new Set()); setTab('form'); }}>
            {draw('')}
            {!box.controls.length && <p className={styles.empty}>Drag controls here, or click one to add it.{!inside.length && !known.length && !tables[fallback]?.tables.length ? ' To start from a table, choose a connection on the right.' : ''}</p>}
          </div>
        </main>
        <aside aria-label="Properties">
          {tab === 'control' && picked.length === 1 && (
            <>
              <h4>{CONTROL_TYPES[picked[0].type].name}</h4>
              <ControlProps
                key={picked[0].id} control={picked[0]} container={inside.length ? box : def} def={def} connections={connections} tables={tables} fallback={fallback} names={names} onOpen={() => enter([...inside, picked[0].id])}
                set={(p, kind) => edit((d) => updateControls(d, selected, p), kind)}
                rename={(name) => { if (!isName(name)) { toast?.('A name starts with a letter and has only letters, digits and _.', 'error'); return; } edit((d) => updateControls(d, selected, { name: uniqueName(name, new Set(d.controls.filter((c) => !selected.has(c.id)).map((c) => c.name))) })); }}
              />
            </>
          )}
          {tab === 'control' && picked.length > 1 && (
            <>
              <h4>{picked.length} controls</h4>
              <p className={styles.hint}>A change here applies to all of them.</p>
              <Num label="Left" value={same(picked, 'x')} onCommit={(x) => edit((d) => updateControls(d, selected, { x: Math.max(0, x || 0) }))} />
              <Num label="Top" value={same(picked, 'y')} onCommit={(y) => edit((d) => updateControls(d, selected, { y: Math.max(0, y || 0) }))} />
              <Num label="Width" value={same(picked, 'w')} onCommit={(w) => edit((d) => updateControls(d, selected, { w: Math.max(8, w || 8) }))} />
              <Num label="Height" value={same(picked, 'h')} onCommit={(h) => edit((d) => updateControls(d, selected, { h: Math.max(8, h || 8) }))} />
              {picked.every((c) => CONTROL_TYPES[c.type].bound) && <><Check label="Required" value={picked.every((c) => c.required)} onChange={(required) => edit((d) => updateControls(d, selected, { required }))} /><Check label="Read only" value={picked.every((c) => c.readOnly)} onChange={(readOnly) => edit((d) => updateControls(d, selected, { readOnly }))} /></>}
            </>
          )}
          {picked.length > 0 && tab === 'control' && layouts.length + picked.filter((c) => c.parent).length > 0 && (
            <Pick label="Inside layout" value={same(picked, 'parent') || ''} onChange={(p) => edit((d) => picked.reduce((r, c) => placeIn(r, c.id, p), d))} options={[['', 'None'], ...layouts.map((l) => [l.id, l.name])]} />
          )}
          {(tab === 'form' || !picked.length) && !inside.length && (
            <>
              <h4>Records</h4>
              <SourceEditor source={def.source} onChange={(source) => change((d) => ({ ...d, source }))} connections={connections} tables={tables} fallback="" names={names} />
              {def.source.kind === 'none' && <Pick label="Connection" value={fallback} onChange={(connection) => change((d) => ({ ...d, source: { ...d.source, connection } }))} options={[['', 'Choose…'], ...connections.map((c) => c.name)]} />}
              {fallback && tables[fallback]?.tables.length > 0 && !def.controls.length && <Pick label="Make the form from" value="" onChange={makeFromTable} options={[['', 'Choose a table…'], ...tables[fallback].tables.map((t) => [`${t.schema || ''}.${t.name}`, t.name])]} />}
              <h4>Size</h4>
              <div className={styles.pair}><Num label="Width" value={def.width} onCommit={(w) => change((d) => ({ ...d, width: Math.min(4000, Math.max(200, w || 200)) }))} /><Num label="Height" value={def.height} onCommit={(h) => change((d) => ({ ...d, height: Math.min(4000, Math.max(120, h || 120)) }))} /></div>
              <h4>Scripts</h4>
              <Pick label="Script language" value={def.language} onChange={(language) => change((d) => ({ ...d, language }))} options={[['js', 'JavaScript'], ['python', 'Python']]} />
              <Pick label="When" value={event} onChange={setEvent} options={FORM_EVENTS.map((e) => [e, `${EVENT_NAMES[e]}${def.events[e].trim() ? ' •' : ''}`])} />
              <CodeEditor key={event} templates language={def.language} names={names} label={`Form: ${EVENT_NAMES[event]}`} value={def.events[event]} onChange={(code) => change((d) => ({ ...d, events: { ...d.events, [event]: code } }), 'code')} />
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
const same = (list, key) => (list.every((c) => c[key] === list[0][key]) ? list[0][key] : '');

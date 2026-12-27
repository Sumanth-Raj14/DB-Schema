import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Filter, ImagePlus, Loader2, ScrollText, X } from 'lucide-react';
import { api } from '../utils/api.js';
import { FormController } from '../utils/formController.js';
import { FILTER_OPS } from '../utils/formSession.js';
import { cleanRichText, makeEnv, registerFormHost } from '../utils/formHost.js';
import { listModules } from '../utils/pythonScript.js';
import { cellText } from '../utils/reportBuild.js';
import { isImageSrc } from '../utils/reportModel.js';
import { askConfirm } from '../utils/dialogs.js';
import { useSchema } from '../contexts/SchemaContext';
import styles from './Forms.module.css';

const asText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** Date inputs accept only their own spelling of a value. */
function inputText(mode, v) {
  const s = asText(v);
  if (mode === 'date') return s.slice(0, 10);
  if (mode === 'datetime-local') return s.replace(' ', 'T').slice(0, 16);
  if (mode === 'color') return /^#[0-9a-f]{6}$/i.test(s) ? s : '#000000';
  return s;
}

function RichText({ value, readOnly, disabled, label, onChange }) {
  const ref = useRef(null);
  const shown = useRef(null);
  useEffect(() => {
    // Writing back what was just typed would move the caret to the start.
    if (shown.current !== value) { ref.current.innerHTML = cleanRichText(value); shown.current = value; }
  }, [value]);
  const commit = () => {
    const html = cleanRichText(ref.current.innerHTML);
    if (html !== shown.current) { shown.current = html; onChange(html); }
  };
  return (
    <div
      ref={ref} className={styles.input} style={{ overflow: 'auto' }} role="textbox" aria-multiline="true" aria-label={label} tabIndex={0}
      contentEditable={!readOnly && !disabled} suppressContentEditableWarning onBlur={commit}
      onPaste={(e) => { e.preventDefault(); document.execCommand('insertHTML', false, cleanRichText(e.clipboardData.getData('text/html') || e.clipboardData.getData('text/plain').replace(/[&<]/g, (c) => (c === '&' ? '&amp;' : '&lt;')))); }}
    />
  );
}

function Choices({ controller, session, control, view, label }) {
  const [items, setItems] = useState(null);
  const list = controller.choices(session, control);
  useEffect(() => { let live = true; list.then((r) => { if (live) setItems(r); }); return () => { live = false; }; }, [list]);
  const all = items || [];
  const at = all.findIndex((i) => asText(i.value) === asText(view.value));
  const pick = (n) => controller.input(session, control, n === '' ? null : all[n].value);
  return (
    <select
      className={styles.input} aria-label={label} title={view.tooltip || undefined} size={control.type === 'listview' ? Math.max(2, Math.floor(control.h / 20)) : undefined}
      disabled={!view.enabled || view.readOnly} value={at < 0 ? '' : String(at)} onChange={(e) => pick(e.target.value)}
    >
      {/* A stored value that is not in the list is shown, not silently replaced. */}
      {control.type === 'combobox' && <option value="">{at < 0 && view.value != null ? asText(view.value) : ''}</option>}
      {all.map((i, n) => <option key={n} value={String(n)}>{i.label}</option>)}
    </select>
  );
}

function ImageField({ controller, session, control, view, label }) {
  const file = useRef(null);
  const load = (f) => {
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { controller.log({ level: 'error', text: `${f.name} is larger than 5 MB.` }); return; }
    const r = new FileReader();
    r.onload = () => controller.input(session, control, r.result);
    r.readAsDataURL(f);
  };
  const off = !view.enabled || view.readOnly;
  return (
    <div className={styles.image} title={view.tooltip || undefined}>
      {isImageSrc(view.value) && view.value ? <img src={view.value} alt={label} /> : <span>{view.value ? 'Not a picture' : 'No picture'}</span>}
      {!off && (
        <span className={styles.imageTools}>
          <button type="button" aria-label={`Choose a picture for ${label}`} onClick={() => file.current.click()}><ImagePlus size={14} /></button>
          {view.value && <button type="button" aria-label={`Remove the picture from ${label}`} onClick={() => controller.input(session, control, null)}><X size={14} /></button>}
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { load(e.target.files[0]); e.target.value = ''; }} />
        </span>
      )}
    </div>
  );
}

function TableView({ session, control, label }) {
  const columns = control.columns.length ? control.columns : session.columns.map((f) => ({ field: f, title: '', width: 120 }));
  return (
    <div className={styles.table}>
      <table aria-label={label}>
        <thead><tr>{columns.map((c) => (
          <th key={c.field} style={{ width: c.width }} aria-sort={session.sort.col === c.field ? (session.sort.dir === 'desc' ? 'descending' : 'ascending') : undefined}>
            <button type="button" onClick={() => session.setSort(c.field, session.sort.col === c.field && session.sort.dir === 'asc' ? 'desc' : 'asc')}>{c.title || c.field}</button>
          </th>
        ))}</tr></thead>
        <tbody>{session.rows.map((r, i) => (
          <tr key={session.offset + i} aria-current={i === session.index ? 'true' : undefined}>
            {columns.map((c) => (
              <td key={c.field}><button type="button" data-current={i === session.index && session.column === c.field ? '' : undefined} onClick={() => { session.column = c.field; if (i === session.index) session.changed(); else session.go(session.offset + i); }}>{cellText(r[c.field]) || '\u00a0'}</button></td>
            ))}
          </tr>
        ))}</tbody>
      </table>
      {session.error ? <p role="alert">{session.error}</p> : !session.rows.length && !session.busy && <p>No records</p>}
    </div>
  );
}

/** Move, add, save and delete, for a form or one of its subforms. */
export function RecordBar({ controller, session, name }) {
  const total = session.total ?? session.offset + session.rows.length;
  const at = session.position;
  const go = (action, title, Icon, off) => <button type="button" title={title} aria-label={`${title}, ${name}`} disabled={off || session.busy} onClick={() => controller.act(session, action)}><Icon size={14} /></button>;
  return (
    <div className={styles.bar} role="toolbar" aria-label={`Records of ${name}`}>
      {go('first', 'First record', ChevronFirst, at <= 0)}{go('previous', 'Previous record', ChevronLeft, at <= 0)}
      <span>{session.adding ? 'New record' : total ? `${at + 1} of ${total}` : 'No records'}</span>
      {go('next', 'Next record', ChevronRight, at >= total - 1)}{go('last', 'Last record', ChevronLast, at >= total - 1)}
      {session.editable && !session.dirty && <button type="button" onClick={() => controller.act(session, 'new')}>New</button>}
      {session.dirty && <><button type="button" onClick={() => controller.act(session, 'save')} disabled={session.busy}>Save</button><button type="button" onClick={() => controller.act(session, 'cancel')}>Cancel</button></>}
      {session.editable && !session.dirty && session.record && <button type="button" onClick={() => controller.act(session, 'delete')}>Delete</button>}
      {session.busy && <Loader2 size={13} className="spin" aria-label="Working" />}
    </div>
  );
}

function Control({ controller, session, control: c, flow }) {
  const view = controller.view(session, c);
  const box = useRef(null);
  const label = c.label || c.field || c.name;
  useEffect(() => { if (view.focus) box.current?.querySelector('input,select,textarea,button,[tabindex]')?.focus(); }, [view.focus]);
  if (!view.visible) return null;
  const common = { 'aria-label': label, title: view.tooltip || undefined, disabled: !view.enabled };
  const set = (v) => controller.input(session, c, v);
  let body;
  switch (c.type) {
    case 'label': body = <span className={styles.label} title={common.title}>{view.text}</span>; break;
    case 'lineedit': body = (
      <input
        {...common} className={styles.input} type={c.mode} readOnly={view.readOnly} required={c.required} placeholder={view.placeholder || undefined} step={c.mode === 'number' ? 'any' : undefined}
        autoComplete={c.mode === 'password' ? 'new-password' : 'off'} value={inputText(c.mode, view.value)} onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') controller.enter(session, c); }}
      />); break;
    case 'textedit': body = c.acceptRichText
      ? <RichText value={asText(view.value)} readOnly={view.readOnly} disabled={!view.enabled} label={label} onChange={set} />
      : <textarea {...common} className={styles.input} readOnly={view.readOnly} required={c.required} value={asText(view.value)} onChange={(e) => set(e.target.value)} />; break;
    case 'checkbox': body = <label className={styles.check} title={common.title}><input type="checkbox" disabled={!view.enabled || view.readOnly} checked={/^(1|t|true|y|yes)$/i.test(asText(view.value))} onChange={(e) => set(e.target.checked)} /> {view.text}</label>; break;
    case 'spinbox': body = <input {...common} className={styles.input} type="number" readOnly={view.readOnly} required={c.required} min={c.min ?? undefined} max={c.max ?? undefined} step={c.step} value={asText(view.value)} onChange={(e) => set(e.target.value)} />; break;
    case 'combobox': case 'listview': body = <Choices controller={controller} session={session} control={c} view={view} label={label} />; break;
    case 'imagefield': body = <ImageField controller={controller} session={session} control={c} view={view} label={label} />; break;
    case 'button': case 'toolbutton': body = <button type="button" className={c.type === 'button' ? 'btn' : styles.tool} title={common.title} disabled={!view.enabled} onClick={() => controller.click(session, c)}>{view.text || c.name}</button>; break;
    case 'tableview': {
      const own = session.subs.get(c.name);
      body = <TableView session={own.source.kind === 'none' && !own.rows.length ? session : own} control={c} label={label} />; break;
    }
    case 'subform': {
      const own = session.subs.get(c.name);
      body = <fieldset className={styles.sub}><legend>{view.text || c.name}</legend><div className={styles.canvas}><Controls controller={controller} session={own} parent="" /></div>{own.error && <p role="alert">{own.error}</p>}<RecordBar controller={controller} session={own} name={label} /></fieldset>; break;
    }
    default: body = <Controls controller={controller} session={session} parent={c.id} flow />;
  }
  const layout = { hbox: { display: 'flex', gap: c.gap }, vbox: { display: 'flex', flexDirection: 'column', gap: c.gap }, grid: { display: 'grid', gap: c.gap, gridTemplateColumns: `repeat(${c.columns}, minmax(0, 1fr))` } }[c.type];
  const size = flow ? { minHeight: c.h, flex: c.type === 'label' ? '0 0 auto' : '1 1 0', minWidth: 0 } : { position: 'absolute', left: c.x, top: c.y, width: c.w, height: c.h };
  return <div ref={box} className={styles.control} data-control={c.name} style={{ ...size, ...layout }}>{body}</div>;
}
function Controls({ controller, session, parent, flow = false }) {
  return (session.def.controls || []).filter((c) => c.parent === parent).map((c) => <Control key={c.id} controller={controller} session={session} control={c} flow={flow} />);
}

function FilterBar({ session }) {
  const [col, setCol] = useState('');
  const [op, setOp] = useState('=');
  const [value, setValue] = useState('');
  const add = (e) => { e.preventDefault(); if (col || session.columns[0]) session.addFilter({ col: col || session.columns[0], op, value }); };
  return (
    <form className={styles.bar} onSubmit={add} aria-label="Filter">
      <select aria-label="Filter column" value={col || session.columns[0] || ''} onChange={(e) => setCol(e.target.value)}>{session.columns.map((c) => <option key={c}>{c}</option>)}</select>
      <select aria-label="Filter comparison" value={op} onChange={(e) => setOp(e.target.value)}>{FILTER_OPS.map((o) => <option key={o}>{o}</option>)}</select>
      {!op.startsWith('is') && <input aria-label="Filter value" value={value} onChange={(e) => setValue(e.target.value)} />}
      <button type="submit">Add filter</button>
      {session.filters.map((f, i) => <button type="button" key={i} aria-label={`Remove filter ${f.col}`} onClick={() => session.removeFilter(i)}>{f.col} {f.op} {f.op.startsWith('is') ? '' : asText(f.value)} <X size={11} /></button>)}
      {session.filters.length > 1 && <button type="button" onClick={() => session.clearFilters()}>Clear all</button>}
    </form>
  );
}

/** One open form. */
export default function FormWindow({ def, project = null, parameters, modal = false, hidden = false, place = 0, front = 0, onFront, onClose }) {
  const { toast } = useSchema();
  const [controller, setController] = useState(null);
  const [failed, setFailed] = useState('');
  const latest = useRef({});
  useEffect(() => { latest.current = { onClose, toast }; });

  useEffect(() => {
    let live = true;
    let made = null;
    (async () => {
      const [r, packages] = await Promise.all([api.getConnections(), def.language === 'python' ? listModules() : []]);
      if (!live) return;
      made = new FormController({ def, api, connections: r.connections || [], project, packages, parameters, env: makeEnv({ toast: (m, k) => latest.current.toast?.(m, k), close: () => latest.current.onClose() }) });
      setController(made);
      await made.start();
      if (hidden) {
        const bad = made.logs.find((l) => l.level === 'error');
        if (bad) latest.current.toast?.(`${def.title}: ${bad.text}`, 'error');
      }
    })().catch((e) => { if (live) { setFailed(e.message); if (hidden) latest.current.toast?.(`${def.title}: ${e.message}`, 'error'); } });
    return () => { live = false; made?.close(); };
  }, [def, project, parameters, hidden]);

  if (hidden) return null;
  return <Frame {...{ def, controller, failed, modal, place, front, onFront, onClose }} />;
}

const nothing = () => () => {};
function Frame({ def, controller, failed, modal, place, front, onFront, onClose }) {
  useSyncExternalStore(useMemo(() => (controller ? (f) => controller.subscribe(f) : nothing), [controller]), () => controller?.version ?? 0);
  const [at, setAt] = useState(() => ({ x: 60 + (place % 8) * 28, y: 60 + (place % 8) * 28 }));
  const [filtering, setFiltering] = useState(false);
  const [logging, setLogging] = useState(false);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const root = controller?.root;
  const errors = controller?.logs.filter((l) => l.level === 'error').length || 0;

  const close = async () => {
    const dirty = controller && [controller.root, ...[...controller.allControls()].map((x) => x.session)].some((s) => s.dirty);
    if (dirty && !await askConfirm({ title: 'Close without saving?', message: 'Changes to this record have not been saved.', confirmLabel: 'Close', danger: true })) return;
    onClose();
  };
  const drag = (e) => {
    if (e.button || e.target.closest('button')) return;
    const from = { x: e.clientX - at.x, y: e.clientY - at.y };
    const move = (m) => setAt({ x: Math.max(0, Math.min(window.innerWidth - 80, m.clientX - from.x)), y: Math.max(0, Math.min(window.innerHeight - 40, m.clientY - from.y)) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const win = (
    <section
      ref={ref} tabIndex={-1} role="dialog" aria-modal={modal || undefined} aria-label={def.title} className={styles.window}
      style={{ left: at.x, top: at.y, zIndex: 1050 + front }} onPointerDownCapture={onFront}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}
    >
      <header onPointerDown={drag}>
        <strong>{def.title}</strong>
        <button type="button" aria-label="Filter records" title="Filter records" aria-pressed={filtering} onClick={() => setFiltering(!filtering)}><Filter size={14} /></button>
        <button type="button" aria-label="Script log" title="Script log" aria-pressed={logging} onClick={() => setLogging(!logging)} data-bad={errors ? '' : undefined}><ScrollText size={14} />{errors || ''}</button>
        <button type="button" aria-label={`Close ${def.title}`} onClick={close}><X size={15} /></button>
      </header>
      {failed && <p role="alert">The form could not be opened: {failed}</p>}
      {!failed && !controller?.ready && <p className={styles.starting}><Loader2 size={13} className="spin" /> {def.language === 'python' ? 'Starting Python…' : 'Opening…'}</p>}
      {root && (
        <>
          {controller.def.parameters.length > 0 && (
            <div className={styles.bar}>{controller.def.parameters.map((p) => (
              <label key={p.name}>{p.name} <input
                type={p.type === 'boolean' ? 'checkbox' : p.type === 'string' ? 'text' : p.type}
                {...(p.type === 'boolean' ? { checked: root.parameters[p.name] === true || root.parameters[p.name] === 'true' } : { defaultValue: asText(root.parameters[p.name]) })}
                onChange={p.type === 'boolean' ? (e) => root.setParameter(p.name, e.target.checked) : undefined}
                onBlur={p.type === 'boolean' ? undefined : (e) => { if (e.target.value !== asText(root.parameters[p.name])) root.setParameter(p.name, e.target.value); }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
              /></label>
            ))}</div>
          )}
          {filtering && <FilterBar session={root} />}
          <div className={styles.scroll}><div className={styles.canvas} style={{ width: controller.def.width, height: controller.def.height }}><Controls controller={controller} session={root} parent="" /></div></div>
          {root.error && <p role="alert">{root.error}</p>}
          {root.source.kind !== 'none' && <RecordBar controller={controller} session={root} name={def.title} />}
          {logging && (
            <div className={styles.log} role="log" aria-label="Script log">
              {controller.logs.length ? controller.logs.map((l, i) => <div key={i} data-level={l.level}><time>{l.at}</time> {l.text}</div>) : 'Nothing logged yet.'}
            </div>
          )}
        </>
      )}
    </section>
  );
  return modal ? <div className={styles.shade} style={{ zIndex: 1050 + front }}>{win}</div> : win;
}

/** Every open form. Mounted once by the app, so forms stay open while you work elsewhere. */
export function FormWindows() {
  const [open, setOpen] = useState([]);
  const seq = useRef(0);
  useEffect(() => registerFormHost((o) => { seq.current += 1; const n = seq.current; setOpen((w) => [...w, { ...o, id: n, front: n }]); }), []);
  return open.map((w) => (
    <FormWindow
      key={w.id} {...w} place={w.id - 1}
      onFront={() => { if (open.some((x) => x.front > w.front)) { seq.current += 1; const n = seq.current; setOpen((all) => all.map((x) => (x.id === w.id ? { ...x, front: n } : x))); } }}
      onClose={() => setOpen((all) => all.filter((x) => x.id !== w.id))}
    />
  ));
}

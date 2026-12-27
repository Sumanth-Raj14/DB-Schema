/**
 * formModel.js — the definition of a data-entry form: a plain JSON document that
 * the designer edits, a project or the server stores, and a FormSession runs.
 *
 * A form opened from a file or a colleague is untrusted, so parseForm rebuilds
 * it field by field from the tables below and drops everything it does not know.
 */
import { humanLabel, inferControl } from './formLayout.js';

export const FORM_FORMAT = 'dbwb-form';
export const FORM_VERSION = 1;
export const LIMITS = { controls: 500, code: 200000, text: 5000, json: 5e6, items: 2000, depth: 3 };

export const CONTROL_TYPES = {
  label: { name: 'Label', w: 120, h: 24 },
  lineedit: { name: 'Line edit', w: 200, h: 28, bound: true, event: 'change' },
  textedit: { name: 'Text edit', w: 260, h: 90, bound: true, event: 'change' },
  checkbox: { name: 'Checkbox', w: 160, h: 24, bound: true, event: 'change' },
  combobox: { name: 'Combo box', w: 200, h: 28, bound: true, event: 'change' },
  listview: { name: 'List view', w: 200, h: 120, bound: true, event: 'change' },
  spinbox: { name: 'Spin box', w: 120, h: 28, bound: true, event: 'change' },
  imagefield: { name: 'Image field', w: 160, h: 120, bound: true, event: 'change' },
  button: { name: 'Button', w: 110, h: 30, event: 'click' },
  toolbutton: { name: 'Tool button', w: 34, h: 30, event: 'click' },
  hbox: { name: 'Row layout', w: 320, h: 50, layout: true, event: 'create' },
  vbox: { name: 'Column layout', w: 240, h: 160, layout: true, event: 'create' },
  grid: { name: 'Grid layout', w: 360, h: 160, layout: true, event: 'create' },
  tableview: { name: 'Table view', w: 420, h: 180, sub: true, event: 'rowChange' },
  subform: { name: 'Subform', w: 420, h: 200, sub: true, event: 'recordChange' },
};
export const LINE_MODES = ['text', 'password', 'email', 'number', 'tel', 'url', 'search', 'date', 'datetime-local', 'time', 'color'];
export const ACTIONS = ['none', 'first', 'previous', 'next', 'last', 'new', 'save', 'cancel', 'delete', 'reload', 'clearFilters', 'print', 'close'];
export const PARAM_TYPES = ['string', 'number', 'date', 'boolean'];
export const LANGUAGES = ['js', 'python'];
export const FORM_EVENTS = ['preCreate', 'open', 'recordChange', 'beforeSave', 'afterSave', 'filterAdded', 'filterRemoved', 'error', 'close'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, d = '', max = LIMITS.text) => (typeof v === 'string' ? v.slice(0, max) : d);
const num = (v, d, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const one = (v, list, d) => (list.includes(v) ? v : d);
const scalar = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? v : null);
const list = (v, max, f) => (Array.isArray(v) ? v : []).slice(0, max).filter(isObj).map(f);

export const newId = () => `c${Math.random().toString(36).slice(2, 10)}`;
/** A name scripts can use: `save`, `customer_2`. */
export const isName = (v) => typeof v === 'string' && /^[A-Za-z_]\w{0,63}$/.test(v);

export const emptySource = () => cleanSource({});
export function cleanSource(s) {
  s = isObj(s) ? s : {};
  return {
    connection: str(s.connection, '', 200),        // by name, so a form works on another computer
    database: str(s.database, '', 200), schema: str(s.schema, '', 200),
    kind: one(s.kind, ['none', 'table', 'view', 'query', 'script'], 'none'),
    table: str(s.table, '', 200), sql: str(s.sql, '', LIMITS.code),
    language: one(s.language, LANGUAGES, 'js'), code: str(s.code, '', LIMITS.code),   // kind 'script': rows made by a script
    // What identifies one row. A query is editable when it also names a table.
    keyColumns: (Array.isArray(s.keyColumns) ? s.keyColumns : []).filter((k) => typeof k === 'string' && k).slice(0, 32),
    orderBy: str(s.orderBy, '', 200), orderDir: one(s.orderDir, ['asc', 'desc'], 'asc'),
    pageSize: num(s.pageSize, 200, 1, 1000),
  };
}

function cleanControl(c, depth) {
  const type = Object.hasOwn(CONTROL_TYPES, c.type) ? c.type : 'label';
  const t = CONTROL_TYPES[type];
  const out = {
    id: typeof c.id === 'string' && /^[\w-]{1,40}$/.test(c.id) ? c.id : newId(),
    type, name: isName(c.name) ? c.name : '',
    x: num(c.x, 0, 0, 10000), y: num(c.y, 0, 0, 10000), w: num(c.w, t.w, 8, 10000), h: num(c.h, t.h, 8, 10000),
    parent: str(c.parent, '', 40),                 // the layout this control sits in
    label: str(c.label), tooltip: str(c.tooltip, '', 500),
    script: str(c.script, '', LIMITS.code),
  };
  if (t.bound) Object.assign(out, { field: str(c.field, '', 200), readOnly: c.readOnly === true, required: c.required === true });
  if (type === 'lineedit') Object.assign(out, { mode: one(c.mode, LINE_MODES, 'text'), placeholder: str(c.placeholder, '', 500), pressScript: str(c.pressScript, '', LIMITS.code) });
  if (type === 'textedit') out.acceptRichText = c.acceptRichText === true;
  if (type === 'spinbox') Object.assign(out, { min: num(c.min, null, -1e15, 1e15), max: num(c.max, null, -1e15, 1e15), step: num(c.step, 1, 1e-9, 1e15) });
  if (type === 'combobox' || type === 'listview') {
    Object.assign(out, {
      items: list(c.items, LIMITS.items, (i) => ({ value: scalar(i.value), label: str(i.label, String(i.value ?? ''), 500) })),
      enumName: str(c.enumName, '', 64), listSql: str(c.listSql, '', LIMITS.code),   // first column value, second label
    });
  }
  if (type === 'button' || type === 'toolbutton') Object.assign(out, { action: one(c.action, ACTIONS, 'none') });
  if (type === 'grid') out.columns = num(c.columns, 2, 1, 12);
  if (t.layout) out.gap = num(c.gap, 8, 0, 100);
  if (t.sub) {
    out.source = cleanSource(c.source);
    // Each entry ties a column (or a query parameter) here to a field of the parent record.
    out.fieldMap = list(c.fieldMap, 32, (m) => ({ to: str(m.to, '', 200), from: str(m.from, '', 200) }));
    out.parameterMap = list(c.parameterMap, 32, (m) => ({ to: str(m.to, '', 64), from: str(m.from, '', 200) }));
  }
  if (type === 'tableview') out.columns = list(c.columns, 200, (k) => ({ field: str(k.field, '', 200), title: str(k.title, '', 500), width: num(k.width, 120, 20, 2000) }));
  if (type === 'subform') out.controls = depth >= LIMITS.depth ? [] : cleanControls(c.controls, depth + 1);
  return out;
}

function cleanControls(controls, depth = 0) {
  const out = list(controls, LIMITS.controls, (c) => cleanControl(c, depth));
  const byId = new Map();
  const names = new Set();
  for (const c of out) {
    while (byId.has(c.id)) c.id = newId();
    byId.set(c.id, c);
    c.name = uniqueName(c.name || c.type, names);
    names.add(c.name);
  }
  for (const c of out) {
    // A parent must be a layout, and must not lead back to the control itself.
    const seen = new Set([c.id]);
    for (let p = c.parent; p; p = byId.get(p)?.parent) {
      if (seen.has(p) || !CONTROL_TYPES[byId.get(p)?.type]?.layout) { c.parent = ''; break; }
      seen.add(p);
    }
  }
  return out;
}

export function uniqueName(wanted, taken) {
  const base = isName(wanted) ? wanted : 'control';
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

export function normalizeForm(d) {
  d = isObj(d) ? d : {};
  const entry = (e) => ({ name: isName(e.name) ? e.name : 'item', value: scalar(e.value) });
  return {
    format: FORM_FORMAT, version: FORM_VERSION,
    title: str(d.title, 'Form', 200) || 'Form',
    width: num(d.width, 640, 200, 4000), height: num(d.height, 420, 120, 4000),
    source: cleanSource(d.source),
    parameters: list(d.parameters, 64, (p) => ({ name: isName(p.name) ? p.name : 'parameter', type: one(p.type, PARAM_TYPES, 'string'), value: scalar(p.value) })),
    // The object dictionary: values and lists scripts and controls share.
    globals: list(d.globals, 200, entry),
    enums: list(d.enums, 100, (e) => ({ name: isName(e.name) ? e.name : 'List', items: list(e.items, LIMITS.items, entry) })),
    language: one(d.language, LANGUAGES, 'js'),
    events: Object.fromEntries(FORM_EVENTS.map((e) => [e, str(isObj(d.events) ? d.events[e] : '', '', LIMITS.code)])),
    modules: list(d.modules, 50, (m) => ({ name: isName(m.name) ? m.name : 'module', code: str(m.code, '', LIMITS.code) })),
    controls: cleanControls(d.controls),
  };
}

export const createForm = (title = 'New form') => normalizeForm({ title });
export const serializeForm = (def) => JSON.stringify(normalizeForm(def), null, 2);

/** @returns {{ ok, def, error }} */
export function parseForm(text) {
  if (typeof text === 'string' && text.length > LIMITS.json) return { ok: false, def: null, error: 'That file is too large to be a form.' };
  let d;
  try { d = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { return { ok: false, def: null, error: `That is not a form file: ${e.message}` }; }
  if (d?.format !== FORM_FORMAT) return { ok: false, def: null, error: 'That file is not a form from this app.' };
  if (Number(d.version) > FORM_VERSION) return { ok: false, def: null, error: 'That form was made by a newer version of this app.' };
  return { ok: true, def: normalizeForm(d), error: '' };
}

/* ── editing: every function returns a new definition ──────────────────── */

const namesIn = (def) => new Set(def.controls.map((c) => c.name));

export function addControl(def, type, props = {}) {
  const control = cleanControl({ type, ...props, id: newId() }, 0);
  const base = isName(props.name) ? props.name : isName(props.field) && CONTROL_TYPES[type].bound ? props.field : type;
  control.name = uniqueName(base, namesIn(def));
  return { def: { ...def, controls: [...def.controls, control] }, id: control.id };
}

export const updateControls = (def, ids, props) => ({ ...def, controls: def.controls.map((c) => (ids.has(c.id) ? { ...c, ...(typeof props === 'function' ? props(c) : props) } : c)) });

/** Remove controls; what sat inside a removed layout stays, on the canvas. */
export const removeControls = (def, ids) => ({ ...def, controls: def.controls.filter((c) => !ids.has(c.id)).map((c) => (ids.has(c.parent) ? { ...c, parent: '' } : c)) });

/** Put a control into a layout ('' = the canvas), before `beforeId` or last. */
export function placeIn(def, id, parent, beforeId = '') {
  const moving = def.controls.find((c) => c.id === id);
  for (let p = parent; p; p = def.controls.find((c) => c.id === p)?.parent) if (p === id) return def;
  if (!moving) return def;
  const rest = def.controls.filter((c) => c.id !== id);
  const at = beforeId ? rest.findIndex((c) => c.id === beforeId) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, { ...moving, parent });
  return { ...def, controls: rest };
}

export function duplicateControls(def, ids) {
  const names = namesIn(def);
  const map = new Map();
  const copies = def.controls.filter((c) => ids.has(c.id)).map((c) => {
    const copy = { ...structuredClone(c), id: newId(), x: c.x + 16, y: c.y + 16, name: uniqueName(c.name, names) };
    names.add(copy.name);
    map.set(c.id, copy.id);
    return copy;
  });
  for (const c of copies) if (map.has(c.parent)) c.parent = map.get(c.parent);
  return { def: { ...def, controls: [...def.controls, ...copies] }, ids: new Set(map.values()) };
}

/** A working form for a table: a label and a fitting control per column, and the usual buttons. */
export function formForTable(table, source) {
  const kinds = { text: ['lineedit'], number: ['lineedit', { mode: 'number' }], date: ['lineedit', { mode: 'date' }], datetime: ['lineedit', { mode: 'datetime-local' }], checkbox: ['checkbox'], textarea: ['textedit'], select: ['lineedit'] };
  let def = normalizeForm({ title: humanLabel(table.name), source: { kind: table.kind === 'table' ? 'table' : 'view', table: table.name, schema: table.schema || '', ...source } });
  let y = 16;
  for (const col of table.columns || []) {
    const [type, props] = kinds[inferControl(col)] || kinds.text;
    const label = humanLabel(col.name);
    if (type !== 'checkbox') def = addControl(def, 'label', { x: 16, y: y + 3, w: 150, label, name: `${isName(col.name) ? col.name : 'field'}_label` }).def;
    def = addControl(def, type, { x: 176, y, field: col.name, label: type === 'checkbox' ? label : '', ...props }).def;
    y += CONTROL_TYPES[type].h + 10;
  }
  ['previous', 'next', 'new', 'save', 'delete'].forEach((action, i) => {
    def = addControl(def, 'button', { x: 16 + i * 100, y: y + 8, w: 92, action, name: action, label: action[0].toUpperCase() + action.slice(1) }).def;
  });
  return { ...def, width: 540, height: y + 60 };
}

/** "value = label" per line; numbers stay numbers. */
export const itemsToText = (items) => items.map((i) => (String(i.value ?? '') === (i.label ?? i.name) ? String(i.value ?? '') : `${i.value ?? ''} = ${i.label ?? i.name}`)).join('\n');
export function textToItems(text) {
  return text.split('\n').filter((l) => l.trim()).map((l) => {
    const at = l.indexOf('=');
    const raw = (at < 0 ? l : l.slice(0, at)).trim();
    return { value: raw !== '' && String(Number(raw)) === raw ? Number(raw) : raw, label: (at < 0 ? l : l.slice(at + 1)).trim() };
  });
}

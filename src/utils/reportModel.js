/**
 * reportModel.js — the report DEFINITION: a plain, JSON-serialisable description
 * of a banded report. reportRender.js turns one into paged HTML; the visual
 * designer edits one.
 *
 * Every mutator is pure and returns a new definition without touching its
 * input, so the designer can keep undo history as a list of definitions and
 * React can compare by reference.
 *
 * Lengths are CSS px (96 per inch) because the designer draws in px and the
 * renderer emits px; the one exception is page.margin, in mm, because that is
 * how paper margins are written down everywhere else.
 *
 * A definition read from a file is untrusted. parseReport is the only way in:
 * it rebuilds the object from known keys (so `__proto__` and friends never
 * survive), migrates older shapes, and runs validateReport, which REJECTS a
 * wrong shape instead of coercing it — a coerced report is a different report
 * from the one the author saved, and nobody would notice until it printed.
 */
import { AGGREGATES, PAGE_SIZES } from './reportBuild.js';
import { SYMBOLOGIES } from './barcode.js';

export const REPORT_VERSION = 1;
export const PART_KINDS = ['header', 'detail', 'footer', 'lastPageFooter', 'section', 'columnHeader', 'columnFooter', 'subHeader', 'sub', 'subFooter'];
/** A sub-report: its rows print under each report row they link to; the n-th header and footer go with the n-th sub-report. */
export const SUB_KINDS = ['subHeader', 'sub', 'subFooter'];
const SINGLE_KINDS = ['header', 'footer', 'lastPageFooter', 'columnHeader', 'columnFooter'];
export const CONTROL_TYPES = ['text', 'field', 'image', 'line', 'rect', 'barcode'];
export const ALIGNS = ['left', 'center', 'right', 'justify'];
export const CONDITION_OPS = ['eq', 'ne', 'lt', 'gt', 'lte', 'gte'];
export const PARAM_TYPES = ['string', 'number', 'date', 'boolean'];
export const LABEL_ORDERS = ['across', 'down'];
// QR is asynchronous (see barcode.js) and the renderer is synchronous so a
// preview can re-render on every keystroke, so QR stays out until that changes.
export const BARCODE_TYPES = SYMBOLOGIES.map((s) => s.value).filter((v) => v !== 'QR');

/** Size caps for anything read from a file: big enough for real reports, small enough that a hostile file cannot stall the app. */
// The per-list caps multiply (100 parts x 1000 controls x 50 conditions), so the
// totals cap the whole definition; depth bounds nesting, which a real report
// never takes past ten and a recursive read would overflow the stack on.
export const LIMITS = {
  json: 20e6, parts: 100, controls: 1000, parameters: 500, conditions: 50,
  totalControls: 5000, totalConditions: 5000, depth: 64,
  text: 100000, src: 5e6, script: 20000, errors: 200,
};
const MAX_LEN = 10000;   // px; no paper is ten thousand pixels across

const PAGE_MM = { A4: [210, 297], Letter: [215.9, 279.4], A5: [148, 210] };
const PX_PER_MM = 96 / 25.4;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Hex, rgb()/rgba() with plain numbers, or a bare word (named colour). None of
// those can carry ; : / or a quote, which is what CSS injection needs.
const COLOR_RE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]{3,20}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(?:,\s*[\d.]{1,5}\s*)?\))$/i;
// Images are embedded, never fetched: a printed report that needs the network
// prints blank on the day it matters, and a remote URL is a tracking beacon.
const IMAGE_RE = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const ID_RE = /^[\w-]{1,64}$/;
const PARAM_NAME_RE = /^[A-Za-z_]\w{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?$/;

/** True for a non-empty colour that is safe to drop into a style attribute. */
export function isColor(v) {
  return typeof v === 'string' && COLOR_RE.test(v);
}

/** True for an embedded data:image URL that is safe as an <img src>. */
export function isImageSrc(v) {
  return typeof v === 'string' && v.length <= LIMITS.src && IMAGE_RE.test(v);
}

/** Paper geometry in px. Floored: a page a fraction of a px taller than the paper prints a blank sheet after it. */
export function pageBox(page) {
  const p = isObj(page) ? page : {};
  const [w, h] = PAGE_MM[p.size] || PAGE_MM.A4;
  const land = p.orientation === 'landscape';
  const mm = typeof p.margin === 'number' && Number.isFinite(p.margin) ? Math.min(100, Math.max(0, p.margin)) : 10;
  return {
    width: Math.floor((land ? h : w) * PX_PER_MM),
    height: Math.floor((land ? w : h) * PX_PER_MM),
    margin: Math.round(mm * PX_PER_MM),
  };
}

// ── schema ─────────────────────────────────────────────────────────────
// Each entry is [default, checker]. A checker returns '' when the value is
// fine, else what is wrong. A null checker marks a nested value its owner
// checks. One table drives both normalising and validating so they cannot
// drift apart — the drift is what would make a round trip lossy.

const str = (max) => (v) => (typeof v === 'string' && v.length <= max ? '' : `must be text of at most ${max} characters`);
const numIn = (min, max) => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? '' : `must be a number from ${min} to ${max}`);
const intIn = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? '' : `must be a whole number from ${min} to ${max}`);
const flag = (v) => (typeof v === 'boolean' ? '' : 'must be true or false');
const oneOf = (list) => (v) => (list.includes(v) ? '' : `must be one of ${list.map((x) => JSON.stringify(x)).join(', ')}`);
const colour = (v) => (v === '' || isColor(v) ? '' : 'must be a colour (#rgb, #rrggbb, rgb(), a colour name) or empty');
const ident = (v) => (typeof v === 'string' && ID_RE.test(v) ? '' : 'must be 1-64 letters, digits, _ or -');
const fillChar = (v) => (typeof v === 'string' && v.length <= 2 && [...v].length <= 1 ? '' : 'must be empty or one character');
const imageSrc = (v) => (v === '' || isImageSrc(v) ? '' : 'must be empty or an embedded data:image/...;base64 URL');
const scalar = (v) => (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
  || (typeof v === 'string' && v.length <= 1000) ? '' : 'must be text, a number, true/false or null');

const REPORT = {
  version: [REPORT_VERSION, (v) => (v === REPORT_VERSION ? '' : `must be ${REPORT_VERSION}`)],
  title: ['Untitled report', str(500)],
  page: [() => ({}), null],
  parts: [() => [], null],
  parameters: [() => [], null],
  watermark: [null, null],
  labels: [null, null],
  columns: [null, null],
};
const PAGE = {
  size: ['A4', oneOf(PAGE_SIZES)],
  orientation: ['portrait', oneOf(['portrait', 'landscape'])],
  margin: [10, numIn(0, 100)],
};
const PART = {
  id: ['', ident],
  kind: [undefined, oneOf(PART_KINDS)],
  name: ['', str(100)],
  height: [24, numIn(0, 5000)],
  keepTogether: [true, flag],
  script: ['', str(LIMITS.script)],
  controls: [() => [], null],
};
// Only a sub-report carries its link, so every other part keeps the shape it had.
const partSchema = (kind) => (kind === 'sub' ? { ...PART, masterField: ['', str(200)], childField: ['', str(200)] } : PART);
const COMMON = {
  id: ['', ident],
  type: [undefined, oneOf(CONTROL_TYPES)],
  x: [0, numIn(-MAX_LEN, MAX_LEN)],
  y: [0, numIn(-MAX_LEN, MAX_LEN)],
  w: [120, numIn(0, MAX_LEN)],
  h: [20, numIn(0, MAX_LEN)],
  rotation: [0, numIn(-360, 360)],
  foreground: ['#000000', colour],
  background: ['', colour],
  borderColor: ['#000000', colour],
  borderWidth: [0, numIn(0, 100)],
  textOpacity: [1, numIn(0, 1)],
  borderOpacity: [1, numIn(0, 1)],
  align: ['left', oneOf(ALIGNS)],
  fontSize: [12, numIn(1, 400)],
  bold: [false, flag],
  script: ['', str(LIMITS.script)],
  conditions: [() => [], null],
};
const TYPE_PROPS = {
  text: { text: ['', str(LIMITS.text)], fillIn: ['', fillChar] },
  field: { field: ['', str(200)], aggregate: ['', oneOf(AGGREGATES)], fillIn: ['', fillChar] },
  image: { src: ['', imageSrc] },
  line: {},
  rect: {},
  barcode: { field: ['', str(200)], symbology: ['CODE128', oneOf(BARCODE_TYPES)] },
};
const COND = {
  field: ['', str(200)],
  op: ['eq', oneOf(CONDITION_OPS)],
  value: [null, scalar],
  style: [() => ({}), null],
};
// Partial by nature: a key that is absent means "leave the control's own value".
const STYLE = { foreground: [undefined, colour], background: [undefined, colour], bold: [undefined, flag] };
const PARAM = {
  name: ['', (v) => (typeof v === 'string' && PARAM_NAME_RE.test(v) ? '' : 'must be a letter or _ then letters, digits or _ (64 max)')],
  type: ['string', oneOf(PARAM_TYPES)],
  default: [null, null],
};
const WATERMARK = { text: ['DRAFT', str(200)], opacity: [0.15, numIn(0, 1)], angle: [-45, numIn(-360, 360)] };
const LABELS = {
  rows: [8, intIn(1, 50)], columns: [3, intIn(1, 20)],
  hGap: [8, numIn(0, 500)], vGap: [0, numIn(0, 500)],
  order: ['across', oneOf(LABEL_ORDERS)], doubleSided: [false, flag],
};

const COLUMNS = { count: [2, intIn(1, 12)], gap: [16, numIn(0, 500)], order: ['down', oneOf(LABEL_ORDERS)] };

// typeof first: hasOwn turns any other value into a key, and a file's
// { "toString": 1 } throws doing it.
const controlSchema = (type) => ({ ...COMMON, ...(typeof type === 'string' && Object.hasOwn(TYPE_PROPS, type) ? TYPE_PROPS[type] : {}) });

/** Defaults overlaid with the source's own known keys. Unknown keys — `__proto__` included — never get copied. */
function pick(src, schema) {
  const out = {};
  for (const [k, [d]] of Object.entries(schema)) {
    out[k] = Object.hasOwn(src, k) ? src[k] : typeof d === 'function' ? d() : d;
  }
  return out;
}
const pickPresent = (src, schema) =>
  Object.fromEntries(Object.keys(schema).filter((k) => Object.hasOwn(src, k)).map((k) => [k, src[k]]));

let seq = 0;
const newId = (prefix) =>
  `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ── builders ───────────────────────────────────────────────────────────

const PART_NAMES = {
  header: 'Page header', detail: 'Detail', footer: 'Page footer',
  lastPageFooter: 'Last page footer', section: 'Section',
  columnHeader: 'Column header', columnFooter: 'Column footer',
  subHeader: 'Sub-report header', sub: 'Sub-report', subFooter: 'Sub-report footer',
};

export function createReport({ title } = {}) {
  return {
    version: REPORT_VERSION,
    title: typeof title === 'string' && title ? title : 'Untitled report',
    page: pick({}, PAGE),
    parts: [createPart('header'), createPart('detail'), createPart('footer')],
    parameters: [],
    watermark: null,
    labels: null,
    columns: null,
  };
}

export function createPart(kind, name) {
  if (!PART_KINDS.includes(kind)) throw new Error(`Unknown part kind "${kind}"`);
  return {
    id: newId('p'),
    kind,
    name: typeof name === 'string' && name ? name.slice(0, 100) : PART_NAMES[kind],
    height: kind === 'detail' || kind === 'sub' ? 24 : 40,
    keepTogether: true,
    script: '',
    controls: [],
    ...(kind === 'sub' ? { masterField: '', childField: '' } : {}),
  };
}

/** A complete control of `type`; known keys in `props` override the defaults, others are ignored. */
export function createControl(type, props = {}) {
  if (!CONTROL_TYPES.includes(type)) throw new Error(`Unknown control type "${type}"`);
  const schema = controlSchema(type);
  const base = pick({}, schema);
  // A line or box with no stroke is invisible on the canvas the moment it is dropped.
  if (type === 'line' || type === 'rect') base.borderWidth = 1;
  const out = { ...base, ...pickPresent(isObj(props) ? props : {}, schema), type };
  if (!out.id) out.id = newId('c');
  return out;
}

/** Defaults for labels mode, for the designer's "Labels" switch. */
export const createLabels = () => pick({}, LABELS);
/** Defaults for a multi-column layout, for the designer's "Columns" switch. */
export const createColumns = () => pick({}, COLUMNS);
/** Defaults for a watermark, for the designer's "Watermark" switch. */
export const createWatermark = () => pick({}, WATERMARK);

// ── parts ──────────────────────────────────────────────────────────────

/** Append a part. All kinds but detail and section are one-per-report: adding a second returns `def` unchanged. */
export function addPart(def, kind, name) {
  if (SINGLE_KINDS.includes(kind) && def.parts.some((p) => p.kind === kind)) return def;
  return { ...def, parts: [...def.parts, createPart(kind, name)] };
}

export function removePart(def, index) {
  if (!Number.isInteger(index) || index < 0 || index >= def.parts.length) return def;
  return { ...def, parts: def.parts.filter((_, i) => i !== index) };
}

/** Move the part at `from` to `to` — the designer's tab drag. Out-of-range indexes return `def` unchanged. */
export function movePart(def, from, to) {
  const n = def.parts.length;
  const ok = (i) => Number.isInteger(i) && i >= 0 && i < n;
  if (!ok(from) || !ok(to) || from === to) return def;
  const parts = [...def.parts];
  parts.splice(to, 0, ...parts.splice(from, 1));
  return { ...def, parts };
}

// ── controls ───────────────────────────────────────────────────────────

/**
 * Change a control's type keeping its id, geometry, style and conditions.
 * `dropped` names every key of the old control the new type cannot hold, so
 * the designer can say what a conversion threw away instead of losing it
 * silently. It lists the keys whether or not they held a non-default value;
 * filter against the old control if only non-empty losses matter.
 */
export function convertControl(control, newType) {
  const src = isObj(control) ? control : {};
  const next = createControl(newType, src);
  const keep = controlSchema(newType);
  const dropped = Object.keys(src).filter((k) => !Object.hasOwn(keep, k));
  return { control: next, dropped };
}

// ── parameters ─────────────────────────────────────────────────────────

function uniqueName(base, taken) {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

function defaultOk(type, v) {
  if (v === null) return true;
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (type === 'boolean') return typeof v === 'boolean';
  if (type === 'date') return typeof v === 'string' && DATE_RE.test(v);
  return typeof v === 'string' && v.length <= 1000;
}

/**
 * Append a parameter. The name is made valid (non-word characters become _)
 * and unique (a taken name gets 2, 3, ...), an unknown type becomes 'string',
 * and a default that does not fit the type becomes null — so the result always
 * validates and the designer never has to handle a throw mid-edit.
 */
export function addParameter(def, param = {}) {
  const p = isObj(param) ? param : {};
  const type = PARAM_TYPES.includes(p.type) ? p.type : 'string';
  // 60, not 64: room for a leading _ and a uniqueness suffix inside the 64-character limit.
  let name = String(p.name ?? '').replace(/\W+/g, '_').slice(0, 60) || 'param';
  if (/^\d/.test(name)) name = `_${name}`;
  name = uniqueName(name, new Set(def.parameters.map((x) => x.name)));
  return { ...def, parameters: [...def.parameters, { name, type, default: defaultOk(type, p.default) ? p.default : null }] };
}

export function removeParameters(def, names) {
  const drop = new Set(names);
  return { ...def, parameters: def.parameters.filter((p) => !drop.has(p.name)) };
}

/** Paste: each named parameter gets a copy right after it, named `<name>_copy`, then `<name>_copy2`, ... */
export function duplicateParameters(def, names) {
  const want = new Set(names);
  const taken = new Set(def.parameters.map((p) => p.name));
  const parameters = [];
  for (const p of def.parameters) {
    parameters.push(p);
    if (!want.has(p.name)) continue;
    const name = uniqueName(`${p.name.slice(0, 56)}_copy`, taken);
    taken.add(name);
    parameters.push({ ...p, name });
  }
  return { ...def, parameters };
}

// ── validation ─────────────────────────────────────────────────────────

function check(obj, schema, path, err) {
  if (!isObj(obj)) { err(path, 'must be an object'); return false; }
  for (const k of Object.keys(obj)) if (!Object.hasOwn(schema, k)) err(`${path}.${k}`, 'is not a known property');
  for (const [k, [, test]] of Object.entries(schema)) {
    if (!Object.hasOwn(obj, k)) err(`${path}.${k}`, 'is missing');
    else if (test) { const m = test(obj[k]); if (m) err(`${path}.${k}`, m); }
  }
  return true;
}

function list(v, max, path, err) {
  if (!Array.isArray(v)) { if (v !== undefined) err(path, 'must be a list'); return []; }
  if (v.length > max) { err(path, `has ${v.length} entries; at most ${max} are allowed`); return []; }
  return v;
}

/**
 * Check a definition's complete shape. Strict on purpose: every key present,
 * no unknown keys, every value in range. That strictness is what makes
 * parseReport(serializeReport(def)) deep-equal `def` for any def that passes.
 * @returns {{ ok: boolean, errors: string[] }}  errors read "report.parts[0].height: must be ..."
 */
export function validateReport(def) {
  const errors = [];
  let capped = false;
  const err = (path, msg) => {
    if (errors.length < LIMITS.errors) errors.push(`${path}: ${msg}`);
    else capped = true;
  };
  if (check(def, REPORT, 'report', err)) {
    if (def.page !== undefined) check(def.page, PAGE, 'report.page', err);
    if (def.watermark != null) check(def.watermark, WATERMARK, 'report.watermark', err);
    if (def.labels != null) check(def.labels, LABELS, 'report.labels', err);
    if (def.columns != null) check(def.columns, COLUMNS, 'report.columns', err);

    const ids = new Set();
    const unique = (id, path) => {
      if (typeof id !== 'string') return;
      if (ids.has(id)) err(`${path}.id`, `"${id}" is used twice`);
      ids.add(id);
    };
    const kinds = new Set();
    const parts = list(def.parts, LIMITS.parts, 'report.parts', err);
    const ctls = parts.flatMap((p) => (isObj(p) && Array.isArray(p.controls) ? p.controls : []));
    const conds = ctls.reduce((n, c) => n + (isObj(c) && Array.isArray(c.conditions) ? c.conditions.length : 0), 0);
    if (ctls.length > LIMITS.totalControls) err('report.parts', `hold ${ctls.length} controls in all; at most ${LIMITS.totalControls} are allowed`);
    if (conds > LIMITS.totalConditions) err('report.parts', `hold ${conds} conditions in all; at most ${LIMITS.totalConditions} are allowed`);
    // Over a total the file is refused anyway; walking every entry would only
    // spend the time the cap exists to save.
    const over = ctls.length > LIMITS.totalControls || conds > LIMITS.totalConditions;
    (over ? [] : parts).forEach((part, i) => {
      const at = `report.parts[${i}]`;
      if (!check(part, partSchema(part?.kind), at, err)) return;
      unique(part.id, at);
      if (SINGLE_KINDS.includes(part.kind)) {
        if (kinds.has(part.kind)) err(`${at}.kind`, `only one ${part.kind} part is allowed`);
        kinds.add(part.kind);
      }
      list(part.controls, LIMITS.controls, `${at}.controls`, err).forEach((c, j) => {
        const cat = `${at}.controls[${j}]`;
        if (!check(c, controlSchema(c?.type), cat, err)) return;
        unique(c.id, cat);
        list(c.conditions, LIMITS.conditions, `${cat}.conditions`, err).forEach((k, n) => {
          const kat = `${cat}.conditions[${n}]`;
          if (!check(k, COND, kat, err) || k.style === undefined) return;
          if (!isObj(k.style)) return err(`${kat}.style`, 'must be an object');
          for (const key of Object.keys(k.style)) {
            const m = Object.hasOwn(STYLE, key) ? STYLE[key][1](k.style[key]) : 'is not a known property';
            if (m) err(`${kat}.style.${key}`, m);
          }
        });
      });
    });

    const names = new Set();
    list(def.parameters, LIMITS.parameters, 'report.parameters', err).forEach((p, i) => {
      const at = `report.parameters[${i}]`;
      if (!check(p, PARAM, at, err)) return;
      if (names.has(p.name)) err(`${at}.name`, `"${p.name}" is used twice`);
      names.add(p.name);
      if (Object.hasOwn(p, 'default') && !defaultOk(p.type, p.default)) {
        err(`${at}.default`, `does not fit type "${p.type}" (null means no default)`);
      }
    });
  }
  if (capped) errors.push(`… stopped after ${LIMITS.errors} problems`);
  return { ok: errors.length === 0, errors };
}

// ── files ──────────────────────────────────────────────────────────────

export function serializeReport(def) {
  return JSON.stringify(def, null, 2);
}

const mapList = (v, max, fn) => (Array.isArray(v) && v.length <= max ? v.map(fn) : v);
const withId = (out, src, prefix) => (Object.hasOwn(src, 'id') ? out : { ...out, id: newId(prefix) });

// Rebuild from known keys, filling only what is MISSING. A present value of the
// wrong type is kept as-is so validateReport rejects it rather than this
// quietly replacing it.
function normalize(raw) {
  const r = pick(raw, REPORT);
  if (isObj(r.page)) r.page = pick(r.page, PAGE);
  if (isObj(r.watermark)) r.watermark = pick(r.watermark, WATERMARK);
  if (isObj(r.labels)) r.labels = pick(r.labels, LABELS);
  if (isObj(r.columns)) r.columns = pick(r.columns, COLUMNS);
  r.parameters = mapList(r.parameters, LIMITS.parameters, (p) => (isObj(p) ? pick(p, PARAM) : p));
  r.parts = mapList(r.parts, LIMITS.parts, (p) => {
    if (!isObj(p)) return p;
    const part = withId(pick(p, partSchema(p.kind)), p, 'p');
    part.controls = mapList(part.controls, LIMITS.controls, (c) => {
      if (!isObj(c)) return c;
      const ctl = withId(pick(c, controlSchema(c.type)), c, 'c');
      ctl.conditions = mapList(ctl.conditions, LIMITS.conditions, (k) => {
        if (!isObj(k)) return k;
        const cond = pick(k, COND);
        if (isObj(cond.style)) cond.style = pickPresent(cond.style, STYLE);
        return cond;
      });
      return ctl;
    });
    return part;
  });
  return r;
}

/**
 * Version 0 is the flat spec ReportModal builds for buildReportHtml
 * ({ title, notes, columns, layout, aggregates, page }) — the only report shape
 * that existed before this one. It becomes: column captions in the page
 * header (they repeated on every printed page before, as a table head), a
 * title section, one field per column in the detail, and a totals section.
 */
function fromLegacy(spec, warnings) {
  const def = createReport();
  if (Object.hasOwn(spec, 'title')) def.title = spec.title;   // a non-text title survives so validation rejects it
  if (isObj(spec.page)) def.page = { ...def.page, ...pickPresent(spec.page, { size: 0, orientation: 0 }) };
  const cols = spec.columns.filter((c) => typeof c === 'string' && c).slice(0, LIMITS.controls);
  const { width, margin } = pageBox(def.page);
  const colW = Math.floor((width - 2 * margin) / Math.max(1, cols.length));
  const [header, detail, footer] = def.parts;

  const intro = createPart('section', 'Title');
  intro.controls.push(createControl('text', {
    text: typeof spec.title === 'string' ? spec.title.slice(0, LIMITS.text) : '', w: colW * cols.length || 400, h: 30, fontSize: 18, bold: true,
  }));
  if (typeof spec.notes === 'string' && spec.notes.trim()) {
    intro.controls.push(createControl('text', { text: spec.notes.slice(0, LIMITS.text), y: 34, w: colW * cols.length || 400, h: 40 }));
    intro.height = 80;
  }
  const parts = [header, intro, detail];

  if (spec.layout === 'labels') {
    def.labels = createLabels();
    detail.height = 18 * cols.length;
    // Each legacy label printed every value under its column name; without the
    // caption a label is a stack of unexplained numbers.
    detail.controls = cols.flatMap((c, i) => [
      createControl('text', { text: c, y: i * 18, w: 80, h: 18, fontSize: 9, foreground: '#64748b' }),
      createControl('field', { field: c, x: 84, y: i * 18, w: 116, h: 18 }),
    ]);
    // Labels mode draws only the label. The title section is kept, so turning
    // labels off gives it back, but the person has to know it will not print.
    const titled = [spec.title, spec.notes].some((s) => typeof s === 'string' && s.trim());
    if (titled) warnings.push('Labels mode prints only the labels, so the title and notes were kept in a "Title" section that does not print until labels mode is turned off.');
  } else {
    header.height = 24;
    header.controls = cols.map((c, i) => createControl('text', { text: c, x: i * colW, w: colW, h: 24, bold: true }));
    detail.controls = cols.map((c, i) => createControl('field', { field: c, x: i * colW, w: colW, h: 24 }));
    const aggs = isObj(spec.aggregates) ? spec.aggregates : {};
    const totals = cols.map((c, i) => [c, i]).filter(([c]) => Object.hasOwn(aggs, c) && aggs[c] && AGGREGATES.includes(aggs[c]));
    if (totals.length) {
      const sec = createPart('section', 'Totals');
      sec.height = 24;
      sec.controls = totals.map(([c, i]) => createControl('field', { field: c, aggregate: aggs[c], x: i * colW, w: colW, h: 24, bold: true }));
      parts.push(sec);
    }
  }
  def.parts = [...parts, footer];

  const gb = spec.groupBy;
  if (Array.isArray(gb) ? gb.some(Boolean) : gb) warnings.push('Grouping (groupBy) is not part of a report definition yet, so it was left out.');
  if (spec.barcode) warnings.push('The barcode column was left out; add a barcode control in the designer.');
  return def;
}

/**
 * Read a report file. Never throws.
 * @param {string} json
 * @returns {{ report: object|null, errors: string[], warnings: string[] }}
 *   report is null whenever errors is non-empty; warnings name anything a
 *   migration could not carry forward.
 */
export function parseReport(json) {
  const fail = (msg) => ({ report: null, errors: [msg], warnings: [] });
  if (typeof json !== 'string') return fail('A report file must be text.');
  if (json.length > LIMITS.json) return fail(`The file is larger than ${LIMITS.json / 1e6} MB.`);
  // Valid JSON can still nest deep enough that turning one value into text
  // (an array used as a type name, say) overflows the stack, so refuse it unread.
  if (tooDeep(json, LIMITS.depth)) return fail(`The file nests more than ${LIMITS.depth} levels deep.`);
  let raw;
  try { raw = JSON.parse(json); }
  catch (e) { return fail(`The file is not valid JSON (${e.message}).`); }
  if (!isObj(raw)) return fail('The file does not contain a report.');

  try {
    const warnings = [];
    if (!Object.hasOwn(raw, 'version')) {
      if (!Array.isArray(raw.columns)) return fail('The file has no report version, so it is not a report definition.');
      raw = fromLegacy(raw, warnings);
    } else if (typeof raw.version === 'number' && raw.version > REPORT_VERSION) {
      return fail(`The report was saved by a newer version of the app (format ${raw.version}; this one reads up to ${REPORT_VERSION}).`);
    }
    const report = normalize(raw);
    const { ok, errors } = validateReport(report);
    return ok ? { report, errors: [], warnings } : { report: null, errors, warnings };
  } catch (e) {
    // The open dialog has no catch of its own; whatever slipped past the checks
    // above is a file it cannot read, not a crash.
    return fail(`The file could not be read as a report (${e?.message || e}).`);
  }
}

/** True when `json` opens more than `max` arrays/objects at once. Brackets inside strings do not count. */
function tooDeep(json, max) {
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    if (inStr) {
      if (ch === 92) i++;                     // backslash: skip the escaped character
      else if (ch === 34) inStr = false;      // closing quote
    } else if (ch === 34) inStr = true;
    else if (ch === 91 || ch === 123) { if (++depth > max) return true; }   // [ {
    else if (ch === 93 || ch === 125) depth--;                               // ] }
  }
  return false;
}

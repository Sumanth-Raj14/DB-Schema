import { useCallback, useState, useMemo, useEffect, useRef, useDeferredValue } from 'react';
import {
  X, Save, FolderOpen, Printer, Undo2, Trash2, Plus, Copy, ClipboardPaste, Play,
  Type, Hash, Image as ImageIcon, Minus, Square, Barcode, LayoutTemplate,
} from 'lucide-react';
import {
  CONTROL_TYPES, PART_KINDS, ALIGNS, CONDITION_OPS, PARAM_TYPES, LABEL_ORDERS, BARCODE_TYPES, LIMITS, SUB_KINDS,
  createReport, createControl, createLabels, createColumns, createWatermark, addPart, removePart, movePart, convertControl,
  addParameter, duplicateParameters, validateReport, serializeReport, parseReport,
  pageBox, isColor, isImageSrc,
} from '../utils/reportModel.js';
import { renderReport } from '../utils/reportRender.js';
import { dialog } from '../utils/dialog';
import { AGGREGATES, PAGE_SIZES, reportFileName } from '../utils/reportBuild.js';
import { downloadBlob } from '../utils/exportUtils.js';
import { runReportSource, createScriptLog, evaluateObjectScripts, scriptedObjects } from '../utils/reportScripts.js';
import { addModule, listModules, removeModule, runPythonScript } from '../utils/pythonScript.js';
import { api } from '../utils/api.js';
import { CATALOG_BY_TYPE } from '../utils/engineCatalog.js';
import styles from './ReportDesigner.module.css';

/**
 * ReportDesigner — the visual editor for a report definition (reportModel.js).
 *
 * Every edit goes through the model's pure mutators (or a plain object spread)
 * and lands in `commit`, so undo is just the list of previous definitions.
 * Invalid values are KEPT while someone types — a half-typed colour is normal
 * mid-edit — and validateReport lists them; only Save refuses, because a file
 * that does not validate could never be opened again.
 *
 * Everything that can be dragged can also be done from the keyboard: palette
 * and field entries are buttons (click adds), part tabs move with Alt+←/→,
 * controls nudge with the arrow keys, and a control's type can be changed from
 * its properties as well as from the right-click menu.
 *
 * Props:
 *   initial        {object}    definition to start from (validated by the caller)
 *   initialNotice  {string}    shown in the status line on open (migration warnings)
 *   columns/rows               the result set the report binds to, until a data source run replaces it
 *   onClose(def)               the caller keeps the definition, so reopening resumes
 *   onSaved(def)               this definition is now in a file (saved, or just opened)
 *   onPrint(html, options, title)  prints and logs; the designer only renders
 *   printerSlot    {node}      the caller's printer picker, shown beside Print
 */

const MIME = {
  control: 'application/x-report-control',
  field: 'application/x-report-field',
  move: 'application/x-report-move',
  part: 'application/x-report-part',
};
const PALETTE = [
  ['text', 'Text', <Type size={13} />], ['field', 'Field', <Hash size={13} />], ['image', 'Image', <ImageIcon size={13} />],
  ['line', 'Line', <Minus size={13} />], ['rect', 'Box', <Square size={13} />], ['barcode', 'Barcode', <Barcode size={13} />],
];
const TYPE_NAMES = Object.fromEntries(PALETTE.map(([t, n]) => [t, n]));
const KIND_NAMES = {
  header: 'Page header', detail: 'Detail', footer: 'Page footer', lastPageFooter: 'Last page footer', section: 'Section',
  columnHeader: 'Column header', columnFooter: 'Column footer',
  subHeader: 'Sub-report header', sub: 'Sub-report', subFooter: 'Sub-report footer',
};
const SUB_HINTS = {
  sub: 'Its rows print under each report row where the two fields match. Give it rows in Data source.',
  subHeader: 'Prints once above a sub-report’s rows. The first header goes with the first sub-report.',
  subFooter: 'Prints once below a sub-report’s rows, and totals only those. The first footer goes with the first sub-report.',
};
const COLUMN_KINDS = ['detail', 'columnHeader', 'columnFooter'];
const OP_NAMES = { eq: '=', ne: '≠', lt: '<', gt: '>', lte: '≤', gte: '≥' };
// The preview re-renders on every edit; past this many rows it would lag the
// typing. Print renders every row.
const PREVIEW_ROWS = 500;
const UNDO_MAX = 100;

const hasType = (e, mime) => [...(e.dataTransfer?.types || [])].includes(mime);
const mapPart = (def, id, fn) => ({ ...def, parts: def.parts.map((p) => (p.id === id ? fn(p) : p)) });
const mapControls = (def, partId, fn) => mapPart(def, partId, (p) => ({ ...p, controls: fn(p.controls) }));
const patchControl = (def, partId, id, patch) =>
  mapControls(def, partId, (cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
// An emptied number box is NaN, not 0: it stays visibly wrong (and flagged)
// instead of silently becoming a zero-width control.
const numOrNaN = (s) => (s === '' ? NaN : Number(s));
const shownNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : '');
const shownText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const fin = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const describeDrop = (k, v) => (v === '' || v == null ? k : `${k} (was ${JSON.stringify(v).slice(0, 40)})`);

function readFile(file, as) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    if (as === 'url') r.readAsDataURL(file); else r.readAsText(file);
  });
}

/** Canvas size for a part: the page's printable width, one column, or one label cell in labels mode. */
function canvasSize(def, part, isTemplate) {
  const box = pageBox(def.page);
  const inner = box.width - 2 * box.margin;
  const L = def.labels;
  if (L && isTemplate) {
    const cols = Math.max(1, Math.round(fin(L.columns, 3)));
    const rows = Math.max(1, Math.round(fin(L.rows, 8)));
    return {
      w: Math.max(8, (inner - (cols - 1) * fin(L.hGap, 0)) / cols),
      h: Math.max(8, (box.height - 2 * box.margin - (rows - 1) * fin(L.vGap, 0)) / rows),
    };
  }
  const h = Math.max(8, fin(part?.height, 24));
  if (!L && def.columns && COLUMN_KINDS.includes(part?.kind)) {
    const n = Math.max(1, Math.round(fin(def.columns.count, 2)));
    return { w: Math.max(8, (inner - (n - 1) * fin(def.columns.gap, 0)) / n), h };
  }
  return { w: inner, h };
}

function controlLabel(c) {
  if (c.type === 'text') return c.text || 'Text';
  if (c.type === 'field') return c.aggregate ? `${c.aggregate}(${c.field || '?'})` : `[${c.field || '?'}]`;
  if (c.type === 'barcode') return `▮▯▮ ${c.field || '?'}`;
  if (c.type === 'image' && !c.src) return 'Image';
  return '';
}

/** A control drawn on the canvas. An approximation of the render, not the render — the preview is the real thing. */
function controlStyle(c) {
  const s = {
    left: fin(c.x, 0), top: fin(c.y, 0), width: fin(c.w, 0), height: fin(c.h, 0),
    fontSize: fin(c.fontSize, 12), fontWeight: c.bold ? 700 : 400,
    textAlign: ALIGNS.includes(c.align) ? c.align : 'left',
  };
  if (c.align === 'justify') s.textAlignLast = 'justify';
  if (fin(c.rotation, 0)) s.transform = `rotate(${c.rotation}deg)`;
  if (isColor(c.foreground)) s.color = c.foreground;
  if (isColor(c.background)) s.background = c.background;
  const bw = fin(c.borderWidth, 0);
  if (bw && isColor(c.borderColor)) {
    const side = c.type === 'line' ? (s.width >= s.height ? 'borderTop' : 'borderLeft') : 'border';
    s[side] = `${bw}px solid ${c.borderColor}`;
  }
  return s;
}

// ── small form fields ───────────────────────────────────────────────────

function Num({ label, value, onChange, min, max, step = 1, disabled }) {
  return (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        className="input" type="number" value={shownNum(value)} min={min} max={max} step={step} disabled={disabled}
        onChange={(e) => onChange(numOrNaN(e.target.value))}
      />
    </label>
  );
}

function Txt({ label, value, onChange, placeholder, list, maxLength, wide }) {
  return (
    <label className={`${styles.field} ${wide ? styles.wide : ''}`}>
      <span>{label}</span>
      <input
        className="input" value={shownText(value)} placeholder={placeholder} list={list} maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function Pick({ label, value, onChange, options, wide }) {
  return (
    <label className={`${styles.field} ${wide ? styles.wide : ''}`}>
      <span>{label}</span>
      <select className="select" value={shownText(value)} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}

function Check({ label, checked, onChange }) {
  return (
    <label className={styles.check}>
      <input type="checkbox" checked={checked === true} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function ScriptBox({ value, onChange, hint }) {
  return (
    <>
      <div className={styles.subHead}>Script</div>
      <textarea
        className="input u-width-100pct u-resize-vertical u-font-family-font-mono" aria-label="Script" rows={3} spellCheck={false} maxLength={LIMITS.script} value={shownText(value)}
        placeholder="row.qty * row.price" onChange={(e) => onChange(e.target.value)}
      />
      <div className={styles.hint}>{hint}</div>
    </>
  );
}

const opts = (list, names = {}) => list.map((v) => [v, names[v] ?? (v || '—')]);

// ── panels ──────────────────────────────────────────────────────────────

function ControlProps({ ctl, set, onConvert, onDelete, onImage, noScript }) {
  const setConds = (fn) => set({ conditions: fn(ctl.conditions) });
  const patchCond = (n, patch) => setConds((cs) => cs.map((k, j) => (j === n ? { ...k, ...patch } : k)));
  // Style is partial: an empty box means "keep the control's own value", so the key goes away.
  const setStyle = (n, key, v) => setConds((cs) => cs.map((k, j) => {
    if (j !== n) return k;
    const { [key]: _old, ...rest } = k.style || {};
    return { ...k, style: v === '' ? rest : { ...rest, [key]: v } };
  }));
  const textual = ctl.type === 'text' || ctl.type === 'field';

  return (
    <section className={styles.panel} aria-label="Control properties">
      <div className={styles.panelHead}>
        {TYPE_NAMES[ctl.type] || ctl.type} control
        <button className={styles.linkBtn} onClick={onDelete}><Trash2 size={12} /> Delete</button>
      </div>
      <div className={styles.grid}>
        <Pick label="Type" value={ctl.type} onChange={onConvert} options={CONTROL_TYPES.map((t) => [t, TYPE_NAMES[t]])} wide />
        <Num label="X" value={ctl.x} onChange={(x) => set({ x })} />
        <Num label="Y" value={ctl.y} onChange={(y) => set({ y })} />
        <Num label="Width" value={ctl.w} min={0} onChange={(w) => set({ w })} />
        <Num label="Height" value={ctl.h} min={0} onChange={(h) => set({ h })} />
        <Num label="Rotation°" value={ctl.rotation} min={-360} max={360} onChange={(rotation) => set({ rotation })} />
        <Num label="Font size" value={ctl.fontSize} min={1} max={400} onChange={(fontSize) => set({ fontSize })} />
        <Txt label="Text colour" value={ctl.foreground} placeholder="none" onChange={(foreground) => set({ foreground })} />
        <Txt label="Background" value={ctl.background} placeholder="none" onChange={(background) => set({ background })} />
        <Txt label="Border colour" value={ctl.borderColor} placeholder="none" onChange={(borderColor) => set({ borderColor })} />
        <Num label="Border width" value={ctl.borderWidth} min={0} max={100} onChange={(borderWidth) => set({ borderWidth })} />
        <Num label="Text opacity" value={ctl.textOpacity} min={0} max={1} step={0.05} onChange={(textOpacity) => set({ textOpacity })} />
        <Num label="Border opacity" value={ctl.borderOpacity} min={0} max={1} step={0.05} onChange={(borderOpacity) => set({ borderOpacity })} />
        <Pick label="Align" value={ctl.align} onChange={(align) => set({ align })} options={opts(ALIGNS)} />
        <Check label="Bold" checked={ctl.bold} onChange={(bold) => set({ bold })} />

        {ctl.type === 'text' && (
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Text</span>
            <textarea className="input" rows={2} value={shownText(ctl.text)} onChange={(e) => set({ text: e.target.value })} />
          </label>
        )}
        {(ctl.type === 'field' || ctl.type === 'barcode') && (
          <Txt label="Field (column, :param, @page, @pages)" value={ctl.field} list="rd-refs" onChange={(field) => set({ field })} wide />
        )}
        {ctl.type === 'field' && (
          <Pick label="Total" value={ctl.aggregate} onChange={(aggregate) => set({ aggregate })} options={opts(AGGREGATES, { '': 'none' })} />
        )}
        {textual && (
          <Txt label="Fill-in character" value={ctl.fillIn} maxLength={2} placeholder="e.g. ." onChange={(fillIn) => set({ fillIn })} />
        )}
        {ctl.type === 'barcode' && (
          <Pick label="Symbology" value={ctl.symbology} onChange={(symbology) => set({ symbology })} options={opts(BARCODE_TYPES)} />
        )}
        {ctl.type === 'image' && (
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Image file (embedded in the report)</span>
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" onChange={onImage} />
          </label>
        )}
      </div>

      {!noScript && (
        <ScriptBox
          value={ctl.script} onChange={(script) => set({ script })}
          hint="JavaScript over row, params, index and rows. Its result is printed here; return { value, visible, foreground, background, bold } to restyle too."
        />
      )}

      <div className={styles.subHead}>Conditional styles</div>
      {ctl.conditions.length === 0 && <div className={styles.hint}>None. A condition restyles this control on the rows it matches; a later match wins.</div>}
      {ctl.conditions.map((k, n) => (
        <fieldset key={n} className={styles.cond}>
          <legend>If</legend>
          <div className={styles.grid}>
            <Txt label="Field" value={k.field} list="rd-refs" onChange={(field) => patchCond(n, { field })} />
            <Pick label="Is" value={k.op} onChange={(op) => patchCond(n, { op })} options={opts(CONDITION_OPS, OP_NAMES)} />
            <Txt label="Value" value={k.value} onChange={(value) => patchCond(n, { value })} />
            <Txt label="Then text colour" value={k.style?.foreground} placeholder="keep" onChange={(v) => setStyle(n, 'foreground', v)} />
            <Txt label="Then background" value={k.style?.background} placeholder="keep" onChange={(v) => setStyle(n, 'background', v)} />
            <Pick
              label="Then bold" value={k.style && 'bold' in k.style ? String(k.style.bold) : ''}
              onChange={(v) => setStyle(n, 'bold', v === '' ? '' : v === 'true')}
              options={[['', 'keep'], ['true', 'bold'], ['false', 'not bold']]}
            />
          </div>
          <button className={styles.linkBtn} onClick={() => setConds((cs) => cs.filter((_, j) => j !== n))}>Remove condition</button>
        </fieldset>
      ))}
      <button
        className={styles.addBtn}
        disabled={ctl.conditions.length >= LIMITS.conditions}
        onClick={() => setConds((cs) => [...cs, { field: '', op: 'eq', value: '', style: { foreground: '#dc2626' } }])}
      ><Plus size={12} /> Add condition</button>
    </section>
  );
}

function PartProps({ part, set, onRemove, labelsNote }) {
  const isSub = SUB_KINDS.includes(part.kind);
  return (
    <section className={styles.panel} aria-label="Part properties">
      <div className={styles.panelHead}>
        {KIND_NAMES[part.kind] || part.kind}
        <button className={styles.linkBtn} onClick={onRemove}><Trash2 size={12} /> Remove part</button>
      </div>
      <div className={styles.grid}>
        <Txt label="Name" value={part.name} onChange={(name) => set({ name })} wide />
        <Num label="Height (px)" value={part.height} min={0} max={5000} onChange={(height) => set({ height })} />
        <Check label="Keep together" checked={part.keepTogether} onChange={(keepTogether) => set({ keepTogether })} />
      </div>
      {part.kind === 'sub' && (
        <div className={styles.grid}>
          <Txt label="Report field" value={part.masterField} list="rd-master" onChange={(masterField) => set({ masterField })} />
          <Txt label="Matching sub-report field" value={part.childField} list="rd-refs" onChange={(childField) => set({ childField })} />
        </div>
      )}
      {isSub ? <div className={styles.hint}>{SUB_HINTS[part.kind]}</div> : (
        <ScriptBox
          value={part.script} onChange={(script) => set({ script })}
          hint="JavaScript over row, params, index and rows. Return false to leave this part out, for example row.qty > 0."
        />
      )}
      {labelsNote && <div className={styles.hint}>{labelsNote}</div>}
      <div className={styles.hint}>Click a control to edit it; right-click it to change its type.</div>
    </section>
  );
}

function ReportProps({ def, setReport }) {
  const setPage = (patch) => setReport({ page: { ...def.page, ...patch } });
  const wm = def.watermark;
  const lb = def.labels;
  const cl = def.columns;
  return (
    <section className={styles.panel} aria-label="Report settings">
      <div className={styles.panelHead}>Page</div>
      <div className={styles.grid}>
        <Pick label="Size" value={def.page.size} onChange={(size) => setPage({ size })} options={opts(PAGE_SIZES)} />
        <Pick label="Orientation" value={def.page.orientation} onChange={(orientation) => setPage({ orientation })} options={opts(['portrait', 'landscape'])} />
        <Num label="Margin (mm)" value={def.page.margin} min={0} max={100} onChange={(margin) => setPage({ margin })} />
      </div>

      <div className={styles.subHead}>
        <Check label="Watermark" checked={!!wm} onChange={(on) => setReport({ watermark: on ? createWatermark() : null })} />
      </div>
      {wm && (
        <div className={styles.grid}>
          <Txt label="Watermark text" value={wm.text} onChange={(text) => setReport({ watermark: { ...wm, text } })} wide />
          <Num label="Opacity" value={wm.opacity} min={0} max={1} step={0.05} onChange={(opacity) => setReport({ watermark: { ...wm, opacity } })} />
          <Num label="Angle°" value={wm.angle} min={-360} max={360} onChange={(angle) => setReport({ watermark: { ...wm, angle } })} />
        </div>
      )}

      <div className={styles.subHead}>
        <Check label="Multi-column layout" checked={!!cl} onChange={(on) => setReport({ columns: on ? createColumns() : null })} />
      </div>
      {cl && (
        <div className={styles.grid}>
          <Num label="Column count" value={cl.count} min={1} max={12} onChange={(count) => setReport({ columns: { ...cl, count } })} />
          <Num label="Gap between" value={cl.gap} min={0} max={500} onChange={(gap) => setReport({ columns: { ...cl, gap } })} />
          <Pick label="Fill columns" value={cl.order} onChange={(order) => setReport({ columns: { ...cl, order } })} options={opts(LABEL_ORDERS)} />
          {lb && <div className={styles.hint}>Labels mode is on, so its own grid is used instead.</div>}
        </div>
      )}

      <div className={styles.subHead}>
        <Check label="Labels mode" checked={!!lb} onChange={(on) => setReport({ labels: on ? createLabels() : null })} />
      </div>
      {lb && (
        <div className={styles.grid}>
          <Num label="Rows per sheet" value={lb.rows} min={1} max={50} onChange={(rows) => setReport({ labels: { ...lb, rows } })} />
          <Num label="Columns" value={lb.columns} min={1} max={20} onChange={(columns) => setReport({ labels: { ...lb, columns } })} />
          <Num label="Gap across" value={lb.hGap} min={0} max={500} onChange={(hGap) => setReport({ labels: { ...lb, hGap } })} />
          <Num label="Gap down" value={lb.vGap} min={0} max={500} onChange={(vGap) => setReport({ labels: { ...lb, vGap } })} />
          <Pick label="Fill order" value={lb.order} onChange={(order) => setReport({ labels: { ...lb, order } })} options={opts(LABEL_ORDERS)} />
          <Check label="Double-sided" checked={lb.doubleSided} onChange={(doubleSided) => setReport({ labels: { ...lb, doubleSided } })} />
        </div>
      )}
    </section>
  );
}

function ParamDefault({ p, onChange }) {
  if (p.type === 'boolean') {
    return (
      <select
        className="select" aria-label={`Default for ${p.name}`} value={p.default == null ? '' : String(p.default)}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')}
      >
        <option value="">no default</option><option value="true">true</option><option value="false">false</option>
      </select>
    );
  }
  return (
    <input
      className="input" aria-label={`Default for ${p.name}`} placeholder="no default"
      type={p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : 'text'}
      value={shownText(p.default)}
      onChange={(e) => {
        const s = e.target.value;
        onChange(s === '' ? null : p.type === 'number' ? Number(s) : s);
      }}
    />
  );
}

/**
 * The values a render and a script see: what was typed for each parameter,
 * converted to its type, else its default. An entry that does not convert (a
 * half-typed number) falls back to the default rather than reaching the report
 * as text. Object.fromEntries, not assignment: a parameter may legally be
 * named __proto__.
 */
function paramValues(parameters, typed) {
  return Object.fromEntries(parameters.map((p) => {
    const s = Object.hasOwn(typed, p.name) ? typed[p.name] : '';
    if (s === '') return [p.name, p.default];
    if (p.type === 'number') return [p.name, Number.isFinite(Number(s)) ? Number(s) : p.default];
    if (p.type === 'boolean') return [p.name, s === 'true'];
    return [p.name, s];
  }));
}

function ParamValue({ p, value, onChange }) {
  const label = `Value of ${p.name}`;
  if (p.type === 'boolean') {
    return (
      <Pick label={label} value={value} onChange={onChange} options={[['', 'default'], ['true', 'true'], ['false', 'false']]} wide />
    );
  }
  return (
    <label className={`${styles.field} ${styles.wide}`}>
      <span>{label}</span>
      <input
        className="input" type={p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : 'text'}
        placeholder={p.default == null ? '' : `default ${p.default}`} value={value} onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

const SOURCE_KINDS = [['js', 'JavaScript'], ['python', 'Python'], ['sql', 'SQL'], ['mongo', 'MongoDB'], ['json', 'JSON']];
const SOURCE_HINTS = {
  js: 'A function body over `rows` and `params` that returns the report rows. Runs sandboxed, with a time limit.',
  python: 'Python over `rows` (a list of dicts) and `params`. End with the report rows, or set `result`. Standard modules work, and any you add here. Runs sandboxed in your browser, with no network.',
  sql: 'Read-only: every statement is checked first and runs in a read-only session.',
  json: 'An array of objects, one per row, or an object holding one such array. Paste it or open a file.',
  mongo: 'A filter {…} or a pipeline […] as JSON, or JavaScript that returns one. Runs as a read-only aggregate.',
};

/** B42, B45: where the render spent its time, and which rows a page break cut through. */
function RenderProfile({ profile }) {
  const names = Object.fromEntries(profile.parts.map((p) => [p.id, p.name || KIND_NAMES[p.kind] || p.kind]));
  return (
    <section className={[styles.panel, 'u-max-height-160px u-overflow-auto'].filter(Boolean).join(' ')} aria-label="Render profile">
      <div className={styles.panelHead}>Render profile</div>
      <table className={[styles.meta, 'u-font-size-11px u-width-100pct'].filter(Boolean).join(' ')}>
        <thead><tr><th align="left">Part</th><th align="right">Time</th><th align="right">Drawn</th></tr></thead>
        <tbody>
          {profile.parts.map((p) => (
            <tr key={p.id}><td>{names[p.id]}</td><td align="right">{p.ms.toFixed(2)} ms</td><td align="right">{p.renders}×</td></tr>
          ))}
        </tbody>
      </table>
      {profile.splits.length === 0 ? (
        <div className={styles.hint}>No region splits across a page.</div>
      ) : (
        <ul className={[styles.hint, 'u-padding-left-16px'].filter(Boolean).join(' ')} aria-label="Page splits">
          {profile.splits.map((s, i) => (
            <li key={i}>
              {names[s.part] || s.part}{s.row == null ? '' : `, row ${s.row + 1}`}: split across a page break, starting on page {s.page}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── the designer ────────────────────────────────────────────────────────

export default function ReportDesigner({
  initial, initialNotice = '', columns = [], rows = [], onClose, onSaved, onPrint, printerSlot = null,
}) {
  const [def, setDef] = useState(() => initial || createReport());
  const [past, setPast] = useState([]);
  const [partId, setPartId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [menu, setMenu] = useState(null);                 // { id, x, y } — the right-click menu
  // Selected parameter ROWS (the parameter objects), not names: mid-edit two
  // rows can share a name, and ticking one must not tick, or delete, the other.
  const [paramSel, setParamSel] = useState(() => new Set());
  const [clip, setClip] = useState([]);                   // copied parameter names
  const [typedParams, setTypedParams] = useState({});     // name → what was typed in "Value of"
  const [notice, setNotice] = useState(initialNotice);
  const [loadErrors, setLoadErrors] = useState(null);
  const [showProblems, setShowProblems] = useState(false);
  const [showPreview, setShowPreview] = useState(true);
  const [newKind, setNewKind] = useState('section');
  const [pendingPrint, setPendingPrint] = useState(null); // a truncated render waiting for a yes
  // ── data source (B40) ──
  const [srcKind, setSrcKind] = useState('js');
  const [srcCode, setSrcCode] = useState('return rows;');
  const [srcConn, setSrcConn] = useState('');
  const [srcCollection, setSrcCollection] = useState('');
  const [srcResult, setSrcResult] = useState(null);       // { rows, columns } of the last good run
  const [srcBusy, setSrcBusy] = useState(false);
  const [srcTarget, setSrcTarget] = useState('');         // '' = the report's rows, else a sub-report's part id
  const [subData, setSubData] = useState({});             // part id → { rows, columns }
  const [connections, setConnections] = useState(null);   // null until asked for
  const [scriptLog] = useState(() => createScriptLog({ limit: 50 }));
  const [runs, setRuns] = useState([]);
  const [modules, setModules] = useState([]);             // the user's own Python modules
  const fileRef = useRef(null);
  const tabsRef = useRef(null);
  const focusTab = useRef(null);
  const shellRef = useRef(null);
  const setShell = useCallback((node) => { shellRef.current = node; return dialog.ref(node); }, []);

  // A data source run replaces the rows the designer was opened with.
  const data = srcResult ? srcResult.rows : rows;
  const dataColumns = srcResult ? srcResult.columns : columns;
  const params = useMemo(() => paramValues(def.parameters, typedParams), [def.parameters, typedParams]);

  const part = def.parts.find((p) => p.id === partId) || def.parts[0] || null;
  const ctl = part?.controls.find((c) => c.id === selId) || null;
  // A sub-report's bands read its rows, so its columns are the fields on offer there.
  const subParts = def.parts.filter((p) => p.kind === 'sub');
  const inSub = SUB_KINDS.includes(part?.kind);
  const ownSub = inSub ? subParts[def.parts.filter((p) => p.kind === part.kind).indexOf(part)] : null;
  const fieldColumns = inSub ? subData[ownSub?.id]?.columns || [] : dataColumns;
  const capped = !!srcResult?.capped || subParts.some((p) => subData[p.id]?.capped);
  const target = subParts.some((p) => p.id === srcTarget) ? srcTarget : '';
  const subRows = useMemo(() => Object.fromEntries(Object.entries(subData).map(([id, d]) => [id, d.rows])), [subData]);
  // In labels mode the first detail part is the label; every other part is not drawn.
  const isTemplate = !!def.labels && part === def.parts.find((p) => p.kind === 'detail');
  const size = canvasSize(def, part, isTemplate);
  const { errors } = useMemo(() => validateReport(def), [def]);
  // Deferred so a keystroke repaints the form first and the preview catches up.
  const lazyDef = useDeferredValue(def);
  // Scripts on report objects run in the sandboxed worker, so their results
  // arrive after the design changes; until then the preview keeps the last ones.
  const [scripted, setScripted] = useState(null);
  const hasScripts = useMemo(() => scriptedObjects(def).length > 0, [def]);
  useEffect(() => {
    if (!showPreview || !scriptedObjects(lazyDef).length) return undefined;
    let live = true;
    const timer = setTimeout(async () => {
      const r = await evaluateObjectScripts(lazyDef, data.slice(0, PREVIEW_ROWS), params);
      if (live) setScripted(r);
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [lazyDef, data, params, showPreview]);
  const preview = useMemo(
    () => (showPreview ? renderReport(lazyDef, data.slice(0, PREVIEW_ROWS), params, hasScripts ? scripted : null, subRows) : null),
    [lazyDef, data, params, showPreview, scripted, hasScripts, subRows],
  );


  // The connection list is fetched the first time a source that needs one is picked.
  const needsConnection = srcKind === 'sql' || srcKind === 'mongo';
  useEffect(() => {
    if (!needsConnection || connections !== null) return undefined;
    let live = true;
    Promise.resolve()
      .then(() => api.getConnections())
      .then((r) => { if (live) setConnections(Array.isArray(r?.connections) ? r.connections : []); })
      .catch(() => { if (live) setConnections([]); });
    return () => { live = false; };
  }, [needsConnection, connections]);

  // A tab moved with the keyboard is a DOM node React re-inserted, which drops
  // focus; put it back so Alt+→ can be pressed again.
  useEffect(() => {
    if (!focusTab.current) return;
    const el = [...(tabsRef.current?.children || [])].find((n) => n.dataset.partId === focusTab.current);
    focusTab.current = null;
    el?.focus();
  });

  const commit = (next) => {
    if (next === def) return false;
    setPast((p) => [...p.slice(-(UNDO_MAX - 1)), def]);
    setDef(next);
    return true;
  };
  const undo = () => {
    if (!past.length) return;
    setDef(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setNotice('Undone.');
  };

  const setReport = (patch) => commit({ ...def, ...patch });
  const setPartProps = (patch) => commit(mapPart(def, part.id, (p) => ({ ...p, ...patch })));
  const setCtl = (patch) => commit(patchControl(def, part.id, ctl.id, patch));

  // ── controls ──
  const addControl = (type, props) => {
    if (!part) { setNotice('Add a part first.'); return; }
    if (part.controls.length >= LIMITS.controls) { setNotice(`A part holds at most ${LIMITS.controls} controls.`); return; }
    // A fresh text control with no text would be invisible in print.
    const c = createControl(type, { ...(type === 'text' ? { text: 'Text' } : null), ...props });
    commit(mapControls(def, part.id, (cs) => [...cs, c]));
    setSelId(c.id);
  };
  // Keyboard path for the palette: no drop point, so stagger new controls instead of stacking them.
  const addAtNext = (type, props) => {
    const n = part ? part.controls.length : 0;
    addControl(type, { x: 8 + (n % 10) * 12, y: 4 + (n % 10) * 4, ...props });
  };
  const deleteControl = (id) => {
    commit(mapControls(def, part.id, (cs) => cs.filter((c) => c.id !== id)));
    setSelId(null);
    setNotice('Control deleted. Undo brings it back.');
  };
  const convert = (id, type) => {
    setMenu(null);
    const old = part?.controls.find((c) => c.id === id);
    if (!old || old.type === type || !CONTROL_TYPES.includes(type)) return;
    const { control, dropped } = convertControl(old, type);
    commit(mapControls(def, part.id, (cs) => cs.map((c) => (c.id === id ? control : c))));
    setNotice(dropped.length
      ? `Converted to ${TYPE_NAMES[type]}. Dropped: ${dropped.map((k) => describeDrop(k, old[k])).join(', ')}.`
      : `Converted to ${TYPE_NAMES[type]}; nothing was dropped.`);
  };
  const onImage = async (e) => {
    const file = e.target.files?.[0];
    // Cleared at once, so picking the same file again (after an undo, say) still fires a change.
    e.target.value = '';
    if (!file || !ctl) return;
    const src = await readFile(file, 'url').catch(() => '');
    if (!isImageSrc(src)) { setNotice('That file is not a PNG, JPEG, GIF, WebP or SVG image under 5 MB.'); return; }
    setCtl({ src });
  };

  const onCanvasDragOver = (e) => {
    if (!hasType(e, MIME.control) && !hasType(e, MIME.field) && !hasType(e, MIME.move)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = hasType(e, MIME.move) ? 'move' : 'copy';
  };
  const onCanvasDrop = (e) => {
    const dt = e.dataTransfer;
    const type = dt.getData(MIME.control);
    const field = dt.getData(MIME.field);
    const move = dt.getData(MIME.move);
    if (!part || (!type && !field && !move)) return;   // someone else's drag: leave it to the browser
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    if (move) {
      let m;
      try { m = JSON.parse(move); } catch { return; }
      // Only within this part: a control dragged from another canvas is not here to move.
      if (!part.controls.some((c) => c.id === m?.id)) return;
      commit(patchControl(def, part.id, m.id, { x: x - fin(m.dx, 0), y: y - fin(m.dy, 0) }));
      setSelId(m.id);
    } else if (field) {
      addControl('field', { field: field.slice(0, 200), x, y });
    } else if (CONTROL_TYPES.includes(type)) {
      addControl(type, { x, y });
    }
  };
  const onControlKey = (e, c) => {
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (d) {
      e.preventDefault();
      commit(patchControl(def, part.id, c.id, { x: fin(c.x, 0) + d[0], y: fin(c.y, 0) + d[1] }));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteControl(c.id);
    }
  };

  // ── parts ──
  const movePartTo = (from, to) => {
    if (!commit(movePart(def, from, to))) return;
    focusTab.current = def.parts[from].id;
    setNotice(`Moved "${def.parts[from].name}" to position ${to + 1} of ${def.parts.length}.`);
  };
  const onTabKey = (e, i) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    movePartTo(i, i + (e.key === 'ArrowLeft' ? -1 : 1));
  };
  const addNewPart = () => {
    if (def.parts.length >= LIMITS.parts) { setNotice(`A report holds at most ${LIMITS.parts} parts.`); return; }
    const next = addPart(def, newKind);
    if (next === def) { setNotice(`A report has only one ${KIND_NAMES[newKind].toLowerCase()}.`); return; }
    commit(next);
    setPartId(next.parts[next.parts.length - 1].id);
    setSelId(null);
  };
  const removeActivePart = () => {
    commit(removePart(def, def.parts.indexOf(part)));
    setPartId(null);
    setSelId(null);
    setNotice(`Removed "${part.name}". Undo brings it back.`);
  };

  // ── parameters ──
  // Rows that left the definition (undo, open, delete) simply stop counting.
  const selectedRows = def.parameters.filter((p) => paramSel.has(p));
  const toggleParam = (row) => setParamSel((prev) => {
    const next = new Set(prev);
    if (next.has(row)) next.delete(row); else next.add(row);
    return next;
  });
  const setParam = (i, patch) => {
    const old = def.parameters[i];
    const row = { ...old, ...patch };
    commit({ ...def, parameters: def.parameters.map((p, j) => (j === i ? row : p)) });
    // An edit makes a new object for the row; the selection follows it.
    if (paramSel.has(old)) setParamSel((prev) => new Set([...prev].map((p) => (p === old ? row : p))));
  };
  const copyParams = () => {
    setClip(selectedRows.map((p) => p.name));
    setNotice(`Copied ${selectedRows.length} parameter${selectedRows.length === 1 ? '' : 's'}.`);
  };
  const pasteParams = () => {
    const next = duplicateParameters(def, clip);
    const added = next.parameters.length - def.parameters.length;
    if (!added) { setNotice('Nothing to paste: the copied parameters no longer exist.'); return; }
    if (next.parameters.length > LIMITS.parameters) { setNotice(`A report holds at most ${LIMITS.parameters} parameters.`); return; }
    commit(next);
    setNotice(`Pasted ${added} parameter${added === 1 ? '' : 's'}.`);
  };
  const deleteParams = () => {
    // By row, not by name: removeParameters would also take a same-named row nobody ticked.
    commit({ ...def, parameters: def.parameters.filter((p) => !paramSel.has(p)) });
    setParamSel(new Set());
    setNotice(`Deleted ${selectedRows.length} parameter${selectedRows.length === 1 ? '' : 's'}. Undo brings them back.`);
  };

  // ── data source (B40) ──
  const runSource = async () => {
    setSrcBusy(true);
    if (srcKind === 'python') setNotice('Running. The first Python run takes a few seconds to start.');
    // The id as the server gave it: <select> values are always strings.
    const conn = connections?.find((c) => String(c.id) === srcConn);
    const connId = conn?.id;
    // SQL and Mongo go through the api, never straight to a driver; executeQuery
    // receives runSqlScript's own read-only options untouched.
    const r = await runReportSource(srcKind, srcCode, {
      // The rows the designer was opened with, so a second run does not compound the first.
      rows,
      params,
      execute: connId != null ? (sql, o) => api.executeQuery(connId, sql, o) : undefined,
      // The kind the server resolves the same way, so both check with one lexing.
      engineKind: CATALOG_BY_TYPE[conn?.type]?.kind || conn?.type,
      python: (code, ctx) => runPythonScript(code, { ...ctx, modules }),
      aggregate: connId != null && srcCollection.trim()
        ? (stages) => api.mongoOp({ connectionId: connId, collection: srcCollection.trim(), op: 'aggregate', stages })
        : undefined,
    });
    scriptLog.record({ kind: srcKind, code: srcCode, ok: r.ok, ms: r.ms, error: r.error, timedOut: r.timedOut, output: r.output });
    setRuns(scriptLog.entries());
    setSrcBusy(false);
    if (!r.ok) { setNotice(`The ${srcKind.toUpperCase()} run failed: ${r.error}`); return; }
    const got = { rows: r.rows, columns: r.columns, capped: r.capped };
    if (target) {
      setSubData((m) => ({ ...m, [target]: got }));
      setNotice(r.capped ? 'A query stopped at the most rows its source gives, so rows and totals may be short.' : `The sub-report now uses ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} from the ${srcKind.toUpperCase()} run.`);
      return;
    }
    setSrcResult(got);
    setNotice(r.capped ? 'A query stopped at the most rows its source gives, so rows and totals may be short.' : `The report now uses ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} from the ${srcKind.toUpperCase()} run.`);
  };

  const openJson = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 4 * LIMITS.json) { setNotice(`${file.name} is too large to open here.`); return; }
    try { setSrcCode(await readFile(file, 'text')); setNotice(`Opened ${file.name}. Choose Run to use its rows.`); }
    catch { setNotice(`Could not read ${file.name}.`); }
  };
  // The starting script is not JSON, and JSON is not a script.
  const pickSource = (kind) => {
    setSrcKind(kind);
    if (kind === 'json' && srcCode === 'return rows;') setSrcCode('');
    if (kind === 'python' && (!srcCode || srcCode === 'return rows;')) setSrcCode('rows');
    if (kind === 'js' && (!srcCode || srcCode === 'rows')) setSrcCode('return rows;');
    if (kind === 'python') listModules().then(setModules).catch((e) => setNotice(`Your Python modules could not be read: ${e.message}`));
  };
  const changeModules = async (work) => {
    try { await work(); setModules(await listModules()); } catch (e) { setNotice(e.message); }
  };

  // ── files ──
  const save = () => {
    if (errors.length) {
      setShowProblems(true);
      setNotice(`Fix the ${errors.length} problem${errors.length === 1 ? '' : 's'} first: a file that does not validate could not be opened again.`);
      return;
    }
    const text = serializeReport(def);
    // The same measure and the same limit parseReport applies on Open: a file
    // saved past it is one this app can never open again.
    if (text.length > LIMITS.json) {
      setNotice(`Not saved: this design is ${(text.length / 1e6).toFixed(1)} MB as a file, and a report file over ${LIMITS.json / 1e6} MB cannot be opened again. Shrink or remove embedded images or long texts.`);
      return;
    }
    const name = reportFileName(def.title).replace(/\.html$/, '.report.json');
    downloadBlob(new Blob([text], { type: 'application/json' }), name);
    onSaved?.(def);
    setNotice(`Saved ${name}.`);
  };
  const openFile = async (e) => {
    const file = e.target.files?.[0];
    // Cleared at once, so choosing the same file again (after editing it on disk) still fires a change.
    e.target.value = '';
    if (!file) return;
    // Rough byte guard so a huge file is refused before it is read; parseReport does the exact check.
    if (file.size > 4 * LIMITS.json) { setLoadErrors([`${file.name} is too large to be a report definition.`]); return; }
    let text;
    try { text = await readFile(file, 'text'); }
    catch { const message = `Could not read ${file.name}.`; setLoadErrors([message]); return; }
    const { report, errors: errs, warnings } = parseReport(text);
    if (!report) { setLoadErrors(errs); return; }   // the current design stays exactly as it was
    setLoadErrors(null);
    commit(report);
    onSaved?.(report);
    setPartId(null);
    setSelId(null);
    setParamSel(new Set());
    setNotice([`Opened "${report.title}".`, ...warnings].join(' '));
  };

  const sendToPrinter = ({ html, profile }) => {
    setPendingPrint(null);
    onPrint?.(html, {
      source: 'designer', pageSize: def.page.size, orientation: def.page.orientation, marginMm: def.page.margin,
      labels: !!def.labels, doubleSided: !!def.labels?.doubleSided, watermark: !!def.watermark, rows: data.length,
      pages: profile.pages, truncated: profile.truncated, skippedTotals: profile.skippedTotals,
    }, def.title);
  };
  const print = async () => {
    let out;
    try { out = renderReport(def, data, params, hasScripts ? await evaluateObjectScripts(def, data, params) : null, subRows); }
    catch (err) { setNotice(`Not printed: the report could not be rendered (${err?.message || err}).`); return; }
    // A render that hit the page or size cap stops part-way. Printing that
    // silently would hand someone a report that looks complete and is not, so
    // it waits for an explicit yes — asked inside the designer, because the
    // app's prompt host sits beneath this full-screen overlay.
    if (out.profile.truncated || out.profile.skippedTotals || out.profile.scriptErrors.length || out.profile.emptySubs.length || capped) setPendingPrint(out); else sendToPrinter(out);
  };

  const onShellKey = (e) => {
    if (e.key === 'Escape' && menu) {
      e.preventDefault();
      setMenu(null);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest?.('input,textarea,select')) {
      // Inside a text box Ctrl+Z belongs to the box.
      e.preventDefault();
      undo();
    }
  };

  const menuCtl = menu && part?.controls.find((c) => c.id === menu.id);
  const labelsNote = def.columns && !def.labels && subParts.length ? 'Multi-column layout is not used while the report has a sub-report.' : def.labels
    ? (isTemplate ? 'Labels mode: this part is the label; its height is set by the sheet grid.'
      : 'Labels mode: only the first Detail part prints (as the label). This part is not drawn.')
    : !def.columns && COLUMN_KINDS.includes(part?.kind) && part.kind !== 'detail'
      ? 'This part prints only when Multi-column layout is switched on in the report settings.' : '';

  return (
    <div className={styles.overlay}>
      <div className={styles.shell} {...dialog} ref={setShell} aria-label="Report designer" onKeyDown={onShellKey}>
        <datalist id="rd-master">
          {dataColumns.map((c) => <option key={c} value={c} />)}
        </datalist>
        <datalist id="rd-refs">
          {fieldColumns.map((c) => <option key={`c:${c}`} value={c} />)}
          {def.parameters.map((p) => <option key={`p:${p.name}`} value={`:${p.name}`} />)}
          <option value="@page" /><option value="@pages" />
        </datalist>

        <div className={styles.toolbar}>
          <LayoutTemplate size={15} className={styles.icon} />
          <span className={styles.heading}>Report designer</span>
          <input
            className={`input ${styles.titleInput}`} aria-label="Report title" value={shownText(def.title)}
            onChange={(e) => setReport({ title: e.target.value })}
          />
          <div className={styles.spacer} />
          <button className="btn" onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)"><Undo2 size={14} /> Undo</button>
          <button className="btn" onClick={() => fileRef.current?.click()} title="Open a saved report definition"><FolderOpen size={14} /> Open…</button>
          <input ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="Report definition file" onChange={openFile} />
          <button className="btn" onClick={save} title="Save the definition as JSON"><Save size={14} /> Save</button>
          {printerSlot}
          <button className="btn btn-primary" onClick={print} disabled={!onPrint}><Printer size={14} /> Print</button>
          <button data-dialog-close className={styles.iconBtn} onClick={() => onClose?.(def)} aria-label="Close designer" title="Close (Esc)"><X size={16} /></button>
        </div>

        {loadErrors && (
          <div className={styles.loadErrors} role="alert">
            <strong>The file was not opened; the current design is unchanged.</strong>
            <ul>{loadErrors.map((m, i) => <li key={i}>{m}</li>)}</ul>
            <button className={styles.linkBtn} onClick={() => setLoadErrors(null)}>Dismiss</button>
          </div>
        )}

        {pendingPrint && (
          <div className={styles.loadErrors} {...dialog} role="alertdialog" aria-modal={undefined} aria-label="Print a partial report?">
            <strong>Only part of this report would print.</strong>
            {pendingPrint.profile.truncated && ` The render stopped at its size limit after ${pendingPrint.profile.pages} page${pendingPrint.profile.pages === 1 ? '' : 's'}, so rows past that point are missing.`}
            {pendingPrint.profile.scriptErrors.length > 0 && ` ${pendingPrint.profile.scriptErrors.length} script${pendingPrint.profile.scriptErrors.length === 1 ? '' : 's'} failed, so those items print as designed or blank.`}
            {pendingPrint.profile.skippedTotals > 0 && ` ${pendingPrint.profile.skippedTotals} total${pendingPrint.profile.skippedTotals === 1 ? ' is' : 's are'} left blank: too many different totals over this many rows.`}
            {capped && ' A query stopped at the most rows its source gives, so rows and totals may be short.'}
            {pendingPrint.profile.emptySubs.length > 0 && ` No sub-report rows would print for: ${pendingPrint.profile.emptySubs.join(', ')}. Give it rows in Data source and check its two link fields.`}
            {(pendingPrint.profile.truncated || pendingPrint.profile.skippedTotals > 0) && ' Fewer rows, shorter bands or fewer totals print in full.'}
            <div className="u-display-flex u-gap-8px u-margin-top-6px">
              <button className="btn" onClick={() => sendToPrinter(pendingPrint)}>Print partial report</button>
              <button data-dialog-close className="btn" onClick={() => { setPendingPrint(null); setNotice('Not printed: the report would have printed incomplete.'); }}>Cancel</button>
            </div>
          </div>
        )}

        <div className={styles.body}>
          <aside className={styles.side}>
            <section className={styles.panel} aria-label="Controls palette">
              <div className={styles.panelHead}>Controls</div>
              <div className={styles.palette}>
                {PALETTE.map(([t, name, icon]) => (
                  <button
                    key={t} className={styles.paletteItem} draggable title={`Drag onto the canvas, or click to add a ${name.toLowerCase()}`}
                    onDragStart={(e) => { e.dataTransfer.setData(MIME.control, t); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={() => addAtNext(t)}
                  >{icon} {name}</button>
                ))}
              </div>
            </section>
            <section className={styles.panel} aria-label="Result fields">
              <div className={styles.panelHead}>Fields</div>
              {fieldColumns.length === 0 && <div className={styles.hint}>The result has no columns.</div>}
              <div className={styles.fieldList}>
                {fieldColumns.map((c) => (
                  <button
                    key={c} className={styles.fieldItem} draggable title="Drag onto the canvas, or click to add"
                    onDragStart={(e) => { e.dataTransfer.setData(MIME.field, c); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={() => addAtNext('field', { field: c })}
                  >{c}</button>
                ))}
              </div>
            </section>
            <section className={styles.panel} aria-label="Parameters">
              <div className={styles.panelHead}>
                Parameters
                <span className={styles.tools}>
                  <button className={styles.toolBtn} onClick={() => commit(addParameter(def, { name: 'param' }))} disabled={def.parameters.length >= LIMITS.parameters} title="Add parameter" aria-label="Add parameter"><Plus size={12} /></button>
                  <button className={styles.toolBtn} onClick={copyParams} disabled={!selectedRows.length} title="Copy selected" aria-label="Copy parameters"><Copy size={12} /></button>
                  <button className={styles.toolBtn} onClick={pasteParams} disabled={!clip.length} title="Paste copies" aria-label="Paste parameters"><ClipboardPaste size={12} /></button>
                  <button className={styles.toolBtn} onClick={deleteParams} disabled={!selectedRows.length} title="Delete selected" aria-label="Delete parameters"><Trash2 size={12} /></button>
                </span>
              </div>
              {def.parameters.length === 0 && <div className={styles.hint}>None. Reference one in a field as :name.</div>}
              {def.parameters.map((p, i) => (
                <div key={i} className={styles.paramRow}>
                  <input type="checkbox" aria-label={`Select ${p.name}`} checked={paramSel.has(p)} onChange={() => toggleParam(p)} />
                  <input className="input" aria-label={`Name of parameter ${i + 1}`} value={shownText(p.name)} onChange={(e) => setParam(i, { name: e.target.value })} />
                  <select
                    className="select" aria-label={`Type of ${p.name}`} value={p.type}
                    // A default that fitted the old type rarely fits the new one, so it resets.
                    onChange={(e) => setParam(i, { type: e.target.value, default: null })}
                  >
                    {PARAM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <ParamDefault p={p} onChange={(v) => setParam(i, { default: v })} />
                </div>
              ))}
              {def.parameters.length > 0 && (
                <>
                  <div className={styles.subHead}>Values for preview and print</div>
                  <div className={styles.grid}>
                    {def.parameters.map((p, i) => (
                      <ParamValue
                        key={i} p={p} value={Object.hasOwn(typedParams, p.name) ? typedParams[p.name] : ''}
                        onChange={(v) => setTypedParams((t) => ({ ...t, [p.name]: v }))}
                      />
                    ))}
                  </div>
                </>
              )}
            </section>
            <section className={styles.panel} aria-label="Data source">
              <div className={styles.panelHead}>Data source</div>
              <div className={styles.grid}>
                {subParts.length > 0 && (
                  <Pick
                    label="Rows go to" value={target} onChange={setSrcTarget} wide
                    options={[['', 'The report'], ...subParts.map((p, i) => [p.id, `${i + 1}. ${p.name}`])]}
                  />
                )}
                <Pick label="Kind" value={srcKind} onChange={pickSource} options={SOURCE_KINDS} wide />
                {needsConnection && (
                  <Pick
                    label="Connection" value={srcConn} onChange={setSrcConn} wide
                    options={[['', connections === null ? 'Loading…' : 'Choose a connection'],
                      ...(connections || []).map((c) => [String(c.id), c.type ? `${c.name} (${c.type})` : c.name])]}
                  />
                )}
                {srcKind === 'mongo' && <Txt label="Collection" value={srcCollection} onChange={setSrcCollection} wide />}
                <label className={`${styles.field} ${styles.wide}`}>
                  <span>{srcKind === 'json' ? 'JSON' : 'Script'}</span>
                  <textarea className="input" rows={4} spellCheck={false} value={srcCode} onChange={(e) => setSrcCode(e.target.value)} />
                </label>
                {srcKind === 'python' && (
                  <div className={`${styles.field} ${styles.wide}`}>
                    {modules.map((m) => (
                      <span key={m.name}>
                        {m.name}{' '}
                        <button className={styles.linkBtn} onClick={() => changeModules(() => removeModule(m.name))} aria-label={`Remove ${m.name}`}>Remove</button>
                      </span>
                    ))}
                    <label>
                      <span>Add a module (.py or .whl)</span>
                      <input
                        type="file" accept=".py,.whl" multiple
                        onChange={(e) => {
                          const files = [...e.target.files];
                          e.target.value = '';
                          changeModules(async () => { for (const f of files) await addModule(f); });
                        }}
                      />
                    </label>
                  </div>
                )}
                {srcKind === 'json' && (
                  <label className={`${styles.field} ${styles.wide}`}>
                    <span>JSON file</span>
                    <input type="file" accept=".json,application/json" onChange={openJson} />
                  </label>
                )}
              </div>
              <div className={styles.hint}>{SOURCE_HINTS[srcKind]}</div>
              <button className="btn" onClick={runSource} disabled={srcBusy}><Play size={13} /> {srcBusy ? 'Running…' : 'Run'}</button>
              <div className={styles.hint}>
                {target ? `This sub-report has ${subData[target]?.rows.length ?? 0} rows.` : (
                  <>
                    {srcResult ? `Using ${data.length} row${data.length === 1 ? '' : 's'} from the last run. ` : `Using the ${rows.length} rows the report was opened with.`}
                    {srcResult && <button className={styles.linkBtn} onClick={() => setSrcResult(null)}>Use the original rows</button>}
                  </>
                )}
              </div>
            </section>
            <section className={styles.panel} aria-label="Script runs">
              <div className={styles.panelHead}>Script runs</div>
              {runs.length === 0 ? (
                <div className={styles.hint}>No runs yet.</div>
              ) : (
                <ul className={[styles.hint, 'u-padding-left-16px u-max-height-160px u-overflow-auto'].filter(Boolean).join(' ')}>
                  {runs.slice().reverse().map((r, i) => (
                    <li key={runs.length - i} title={r.code}>
                      {new Date(r.at).toLocaleTimeString()} · {r.kind.toUpperCase()} · {r.ok ? 'ok' : r.timedOut ? 'timed out' : 'failed'} · {r.ms} ms
                      {r.error && <> · {r.error}</>}
                      {r.output && <pre className={styles.runOutput}>{r.output}</pre>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>

          <main className={styles.center}>
            <div className={styles.tabBar}>
              <div className={styles.tabs} role="tablist" aria-label="Report parts" ref={tabsRef}>
                {def.parts.map((p, i) => (
                  <button
                    key={p.id} data-part-id={p.id} role="tab" aria-selected={p === part}
                    className={`${styles.tab} ${p === part ? styles.tabOn : ''}`}
                    draggable title="Drag, or Alt+← / Alt+→, to reorder"
                    onClick={() => { setPartId(p.id); setSelId(null); }}
                    onKeyDown={(e) => onTabKey(e, i)}
                    onDragStart={(e) => { e.dataTransfer.setData(MIME.part, String(i)); e.dataTransfer.effectAllowed = 'move'; }}
                    onDragOver={(e) => { if (hasType(e, MIME.part)) e.preventDefault(); }}
                    onDrop={(e) => {
                      const from = Number.parseInt(e.dataTransfer.getData(MIME.part), 10);
                      if (!Number.isInteger(from)) return;
                      e.preventDefault();
                      movePartTo(from, i);
                    }}
                  >
                    {p.name || KIND_NAMES[p.kind]}
                    <span className={styles.tabKind}>{KIND_NAMES[p.kind] === p.name ? '' : KIND_NAMES[p.kind]}</span>
                  </button>
                ))}
              </div>
              <select className={`select ${styles.kindSel}`} aria-label="New part kind" value={newKind} onChange={(e) => setNewKind(e.target.value)}>
                {PART_KINDS.map((k) => <option key={k} value={k}>{KIND_NAMES[k]}</option>)}
              </select>
              <button className="btn" onClick={addNewPart}><Plus size={13} /> Add part</button>
            </div>

            <div className={styles.canvasWrap} onClick={() => setSelId(null)}>
              {!part ? (
                <div className={styles.empty}>No parts. Add one above.</div>
              ) : (
                <div
                  className={`${styles.canvas} ${def.labels && !isTemplate ? styles.canvasOff : ''}`}
                  data-testid="report-canvas" aria-label={`Canvas for ${part.name}`}
                  style={{ width: size.w, height: size.h }}
                  onDragOver={onCanvasDragOver} onDrop={onCanvasDrop}
                >
                  {part.controls.map((c) => (
                    <div
                      key={c.id} data-control-id={c.id} role="button" tabIndex={0}
                      aria-label={`${TYPE_NAMES[c.type] || c.type} ${controlLabel(c)}`.trim()} aria-pressed={c.id === selId}
                      className={`${styles.ctl} ${c.id === selId ? styles.ctlOn : ''}`}
                      style={controlStyle(c)}
                      draggable
                      onDragStart={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        e.dataTransfer.setData(MIME.move, JSON.stringify({ id: c.id, dx: e.clientX - r.left, dy: e.clientY - r.top }));
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={(e) => { e.stopPropagation(); setSelId(c.id); }}
                      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelId(c.id); setMenu({ id: c.id, x: e.clientX, y: e.clientY }); }}
                      onKeyDown={(e) => onControlKey(e, c)}
                    >
                      {c.type === 'image' && isImageSrc(c.src)
                        ? <img src={c.src} alt="" className={styles.ctlImg} />
                        : <span className={styles.ctlText}>{controlLabel(c)}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {preview && (
              <div className={styles.preview}>
                <div className={styles.previewHead}>
                  Preview
                  <span className={styles.meta}>
                    {preview.profile.pages} page{preview.profile.pages === 1 ? '' : 's'}
                    {' · '}{Math.round(preview.profile.totalMs)} ms
                    {data.length > PREVIEW_ROWS && ` · first ${PREVIEW_ROWS} of ${data.length} rows (print uses all)`}
                    {preview.profile.truncated && ' · stopped at the page limit'}
                    {preview.profile.skippedTotals > 0 && ` · ${preview.profile.skippedTotals} total${preview.profile.skippedTotals === 1 ? '' : 's'} left blank (too many over this many rows)`}
                  </span>
                </div>
                <iframe className={styles.previewFrame} title="Designed report preview" sandbox="" srcDoc={preview.html} />
                {preview.profile.scriptErrors.length > 0 && (
                  <ul className={styles.problems} aria-label="Script errors">
                    {preview.profile.scriptErrors.map((x, i) => (
                      <li key={i}>{x.name}{x.row == null ? '' : `, row ${x.row + 1}`}: {x.message}</li>
                    ))}
                  </ul>
                )}
                <RenderProfile profile={preview.profile} />
              </div>
            )}
          </main>

          <aside className={`${styles.side} ${styles.right}`}>
            {ctl ? (
              <ControlProps
                key={ctl.id} ctl={ctl} set={setCtl} noScript={inSub}
                onConvert={(t) => convert(ctl.id, t)} onDelete={() => deleteControl(ctl.id)} onImage={onImage}
              />
            ) : part ? (
              <PartProps part={part} set={setPartProps} onRemove={removeActivePart} labelsNote={labelsNote} />
            ) : null}
            <ReportProps def={def} setReport={setReport} />
          </aside>
        </div>

        {showProblems && errors.length > 0 && (
          <ul className={styles.problems} aria-label="Problems">
            {errors.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        )}
        <div className={styles.status}>
          <span role="status" aria-live="polite" className={styles.notice}>{notice}</span>
          <div className={styles.spacer} />
          <button
            className={`${styles.linkBtn} ${errors.length ? styles.bad : ''}`}
            onClick={() => setShowProblems((v) => !v)} disabled={!errors.length} aria-expanded={showProblems}
          >{errors.length ? `${errors.length} problem${errors.length === 1 ? '' : 's'}` : 'No problems'}</button>
          <Check label="Live preview" checked={showPreview} onChange={setShowPreview} />
        </div>

        {menu && (
          <div className={styles.menuBackdrop} onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}>
            <div
              className={styles.menu} role="menu" aria-label="Control menu" style={{ left: menu.x, top: menu.y }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className={styles.menuHead}>Convert to</div>
              {CONTROL_TYPES.filter((t) => t !== menuCtl?.type).map((t, i) => (
                <button key={t} role="menuitem" className={styles.menuItem} autoFocus={i === 0} onClick={() => convert(menu.id, t)}>
                  {TYPE_NAMES[t]}
                </button>
              ))}
              <div className={styles.menuSep} />
              <button role="menuitem" className={styles.menuItem} onClick={() => { setMenu(null); deleteControl(menu.id); }}>Delete</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

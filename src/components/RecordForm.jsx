import { useMemo, useState } from 'react';
import {
  ChevronFirst, ChevronLast, ChevronLeft, ChevronRight,
  Save, Plus, Trash2, X, ArrowUp, ArrowDown, LayoutGrid, Loader2, Key,
} from 'lucide-react';
import {
  CONTROLS, WIDTHS, defaultForm, reconcileForm, moveField, patchField,
  coerceValue, displayValue, loadForms, saveForm, deleteForm,
} from '../utils/formLayout';
import styles from './RecordForm.module.css';
import { askText } from '../utils/dialogs';

/**
 * RecordForm — one record at a time, in a designed form.
 *
 * The grid answers "what is in this table"; a form answers "what is this
 * record", which is the shape data entry actually takes. The layout is a spec
 * (see formLayout.js) that can be redesigned and saved by name, so a table can
 * have an "Entry" form and a "Review" form without touching the schema.
 *
 * Props:
 *   columns    real table columns (every one — hiding is a form decision)
 *   rows       the loaded buffer; the form walks it
 *   index      which row is showing
 *   onIndex    (i) => void
 *   onSave     (changes) => Promise<boolean>   changed columns only
 *   onInsert   (values) => Promise<boolean>
 *   onDelete   () => void
 *   canEdit    false when the table has no primary key
 *   fkOptions  { [colName]: [{ value, label }] } for select controls
 *   scope      storage key for saved forms (per connection+schema+table)
 *   busy       a write is in flight
 */
export default function RecordForm({
  columns, rows, index, onIndex, onSave, onInsert, onDelete,
  canEdit, fkOptions = {}, scope, busy, toast,
}) {
  // The working form: null means "the default derived from the table".
  const [formPick, setFormPick] = useState(null);   // { scope, form }
  const stored = formPick?.scope === scope ? formPick.form : null;
  const form = useMemo(
    () => (stored ? reconcileForm(stored, columns) : defaultForm(columns)),
    [stored, columns],
  );
  const setForm = (next) => setFormPick({ scope, form: next });

  const [savedForms, setSavedForms] = useState(() => ({ scope, list: loadForms(scope) }));
  const formList = savedForms.scope === scope ? savedForms.list : loadForms(scope);

  const [designing, setDesigning] = useState(false);
  const [draft, setDraft] = useState(null);     // { [col]: value } — unsaved edits
  const [adding, setAdding] = useState(false);  // the draft is a NEW record

  const colByName = useMemo(() => Object.fromEntries(columns.map((c) => [c.name, c])), [columns]);
  const row = rows[index] || null;
  const visible = form.fields.filter((f) => !f.hidden);

  // What the controls show: the unsaved draft where one exists, else the record.
  const valueOf = (field) => {
    if (draft && field.col in draft) return draft[field.col];
    return displayValue(field, adding ? '' : row?.[field.col]);
  };
  const setValue = (col, v) => setDraft((d) => ({ ...(d || {}), [col]: v }));
  const dirty = draft && Object.keys(draft).length > 0;

  const go = (i) => {
    if (dirty && !window.confirm('Discard the unsaved changes to this record?')) return;
    setDraft(null); setAdding(false);
    onIndex(Math.max(0, Math.min(rows.length - 1, i)));
  };

  const startAdd = () => {
    if (dirty && !window.confirm('Discard the unsaved changes to this record?')) return;
    setDraft({}); setAdding(true);
  };

  const cancel = () => { setDraft(null); setAdding(false); };

  const submit = async () => {
    if (!draft) return;
    // Only the columns the form actually shows can be written from it, and only
    // those the user touched — an untouched column keeps whatever it holds.
    const payload = {};
    for (const f of visible) {
      if (!(f.col in draft)) continue;
      payload[f.col] = coerceValue(f, draft[f.col], colByName[f.col]);
    }
    if (!Object.keys(payload).length) { cancel(); return; }
    const ok = adding ? await onInsert(payload) : await onSave(payload);
    if (ok) cancel();
  };

  // ── Designer actions ──────────────────────────────────────────────────────
  const saveCurrentForm = async () => {
    const name = await askText({ title: 'Name this form', placeholder: 'e.g. Quick entry', confirmLabel: 'Save' });
    if (name == null) return;
    setSavedForms({ scope, list: saveForm(scope, name, form) });
    toast?.(`Saved form "${name.trim()}"`, 'success');
  };
  const removeForm = (name) => setSavedForms({ scope, list: deleteForm(scope, name) });

  const field = (f) => {
    const col = colByName[f.col];
    const v = valueOf(f);
    const locked = !canEdit || (col?.isPk && !adding);   // a PK identifies the row being updated
    const common = {
      id: `rf-${f.col}`,
      disabled: locked || busy,
      onChange: (e) => setValue(f.col, f.control === 'checkbox' ? e.target.checked : e.target.value),
    };
    if (f.control === 'checkbox') {
      return <input type="checkbox" className={styles.check} checked={!!v} {...common} />;
    }
    if (f.control === 'textarea') {
      return <textarea className={`input ${styles.area}`} value={v} rows={4} {...common} />;
    }
    if (f.control === 'select') {
      const opts = fkOptions[f.col] || [];
      return (
        <>
          <input className={`input ${styles.input}`} list={`rf-list-${f.col}`} value={v} {...common} />
          <datalist id={`rf-list-${f.col}`}>
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </datalist>
        </>
      );
    }
    const type = f.control === 'number' ? 'number'
      : f.control === 'date' ? 'date'
        : f.control === 'datetime' ? 'datetime-local' : 'text';
    return <input type={type} className={`input ${styles.input}`} value={v} {...common} />;
  };

  const total = rows.length;
  const empty = total === 0 && !adding;

  return (
    <div className={styles.wrap}>
      <div className={styles.bar}>
        <div className={styles.nav}>
          <button className={styles.navBtn} onClick={() => go(0)} disabled={empty || index === 0} title="First record"><ChevronFirst size={14} /></button>
          <button className={styles.navBtn} onClick={() => go(index - 1)} disabled={empty || index === 0} title="Previous record"><ChevronLeft size={14} /></button>
          <span className={styles.counter}>{empty ? '—' : `${index + 1} of ${total}`}{adding ? ' · new' : ''}</span>
          <button className={styles.navBtn} onClick={() => go(index + 1)} disabled={empty || index >= total - 1} title="Next record"><ChevronRight size={14} /></button>
          <button className={styles.navBtn} onClick={() => go(total - 1)} disabled={empty || index >= total - 1} title="Last record"><ChevronLast size={14} /></button>
        </div>
        <div className={styles.spacer} />
        {dirty && (
          <>
            <button className={`btn btn-primary ${styles.act}`} onClick={submit} disabled={busy}>
              {busy ? <Loader2 size={13} className={styles.spin} /> : <Save size={13} />} {adding ? 'Insert' : 'Save'}
            </button>
            <button className={`btn ${styles.act}`} onClick={cancel} disabled={busy}>Cancel</button>
          </>
        )}
        {!dirty && canEdit && (
          <>
            <button className={`btn ${styles.act}`} onClick={startAdd}><Plus size={13} /> New</button>
            <button className={`btn btn-r ${styles.act}`} onClick={onDelete} disabled={empty}><Trash2 size={13} /> Delete</button>
          </>
        )}
        <button
          className={`btn ${styles.act} ${designing ? styles.actOn : ''}`}
          onClick={() => setDesigning((d) => !d)}
          title="Design this form: choose fields, labels, controls and widths"
        >
          <LayoutGrid size={13} /> Design
        </button>
      </div>

      {!canEdit && (
        <div className={styles.notice}>
          <Key size={12} /> This table has no primary key — records are read-only.
        </div>
      )}

      <div className={styles.body}>
        <div className={styles.fields}>
          {empty && <div className={styles.empty}>No records. Use <strong>New</strong> to add the first one.</div>}
          {!empty && visible.map((f) => (
            <div key={f.col} className={`${styles.field} ${f.width === 'full' ? styles.full : ''}`}>
              <label className={styles.label} htmlFor={`rf-${f.col}`}>
                {f.label || f.col}
                {colByName[f.col]?.isPk && <span className={styles.tag}>PK</span>}
                {colByName[f.col]?.nullable === false && <span className={styles.req} title="Required">*</span>}
              </label>
              {field(f)}
            </div>
          ))}
        </div>

        {designing && (
          <div className={styles.designer}>
            <div className={styles.designHead}>
              Form design
              <button className={styles.navBtn} onClick={() => setDesigning(false)} title="Close"><X size={13} /></button>
            </div>
            <div className={styles.designList}>
              {form.fields.map((f, i, arr) => (
                <div key={f.col} className={styles.designRow}>
                  <input
                    type="checkbox"
                    checked={!f.hidden}
                    onChange={() => setForm(patchField(form, f.col, { hidden: !f.hidden }))}
                    title={f.hidden ? 'Show this field' : 'Hide this field'}
                  />
                  <input
                    className={`input ${styles.designLabel}`}
                    value={f.label}
                    placeholder={f.col}
                    onChange={(e) => setForm(patchField(form, f.col, { label: e.target.value }))}
                    aria-label={`Label for ${f.col}`}
                  />
                  <select
                    className={`select ${styles.designSel}`}
                    value={f.control}
                    onChange={(e) => setForm(patchField(form, f.col, { control: e.target.value }))}
                    aria-label={`Control for ${f.col}`}
                  >
                    {CONTROLS.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <select
                    className={`select ${styles.designSel}`}
                    value={f.width}
                    onChange={(e) => setForm(patchField(form, f.col, { width: e.target.value }))}
                    aria-label={`Width for ${f.col}`}
                  >
                    {WIDTHS.map((w) => <option key={w} value={w}>{w}</option>)}
                  </select>
                  <button className={styles.navBtn} disabled={i === 0} onClick={() => setForm(moveField(form, f.col, -1))} title="Move up"><ArrowUp size={12} /></button>
                  <button className={styles.navBtn} disabled={i === arr.length - 1} onClick={() => setForm(moveField(form, f.col, 1))} title="Move down"><ArrowDown size={12} /></button>
                </div>
              ))}
            </div>
            <div className={styles.designFoot}>
              <button className={`btn ${styles.act}`} onClick={saveCurrentForm}>Save as…</button>
              <button className={`btn ${styles.act}`} onClick={() => setForm(defaultForm(columns))} disabled={!stored}>Reset</button>
            </div>
            {formList.length > 0 && (
              <div className={styles.designList}>
                {formList.map((sf) => (
                  <div key={sf.name} className={styles.designRow}>
                    <button className={styles.apply} onClick={() => setForm(reconcileForm(sf, columns))}>{sf.name}</button>
                    <button className={styles.navBtn} onClick={() => removeForm(sf.name)} title={`Delete form ${sf.name}`}><Trash2 size={12} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

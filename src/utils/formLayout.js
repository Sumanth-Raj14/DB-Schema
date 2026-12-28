/**
 * formLayout.js — data-entry form specs for a table (Valentina's Forms Editor).
 *
 * A form is a list of fields: which column, what it is called on screen, what
 * control edits it, and how wide it sits. The default form is derived from the
 * table itself, so every table has a usable form before anyone designs one —
 * designing is then an edit of that default, not a blank page.
 *
 * Pure except for the storage calls, which reuse gridPrefs' named store.
 */

import { namedStore } from './gridPrefs.js';

export const CONTROLS = ['text', 'textarea', 'number', 'checkbox', 'date', 'datetime', 'select'];
export const WIDTHS = ['half', 'full'];

/**
 * Pick the control that fits a column's SQL type. Longest concept first —
 * "timestamp" must not be read as "time", and "smallint" is still an int.
 */
export function inferControl(column) {
  // Without the labels: enum('print','update') is neither a number nor a date.
  const t = String(column?.type || column?.rawType || '').toLowerCase().replace(/\(\s*'.*/s, '');
  if (column?.isFk) return 'select';              // an FK is a choice, not free text
  if (/bool|bit\b/.test(t)) return 'checkbox';
  if (/timestamp|datetime/.test(t)) return 'datetime';
  if (/date/.test(t)) return 'date';
  if (/int|serial|decimal|numeric|real|double|float|money/.test(t)) return 'number';
  if (/json|xml|clob|blob/.test(t)) return 'textarea';
  // A long varchar is a paragraph in practice; a short one is a line.
  if (/char|varying/.test(t) && Number(column?.maxLength ?? /\((\d+)\)/.exec(t)?.[1]) > 255) return 'textarea';
  // Bare TEXT is NOT assumed to be prose: SQLite declares every string column
  // TEXT, so assuming a paragraph would turn a whole form into text areas. The
  // designer switches a genuinely long column over in one click.
  if (/text/.test(t)) return 'text';
  return 'text';
}

/**
 * "customer_id" / "customerId" → "Customer id" — a label, not an identifier.
 * Sentence case, like every other label in the app; an all-caps word is left
 * alone because it is almost always an acronym (ISBN, VAT, URL).
 */
export function humanLabel(name) {
  const words = String(name || '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w === w.toUpperCase() && w.length > 1 ? w : w.toLowerCase()));
  if (!words.length) return '';
  words[0] = words[0].replace(/^./, (c) => c.toUpperCase());
  return words.join(' ');
}

/** The form a table gets before anyone designs one. */
export function defaultForm(columns) {
  return {
    fields: (columns || []).map((c) => ({
      col: c.name,
      label: humanLabel(c.name),
      control: inferControl(c),
      // A paragraph needs the whole row; everything else pairs up.
      width: inferControl(c) === 'textarea' ? 'full' : 'half',
      hidden: false,
    })),
  };
}

/**
 * Reconcile a saved form against the table as it is NOW: fields for dropped
 * columns disappear, and columns added since are appended with their defaults
 * rather than being silently uneditable.
 */
export function reconcileForm(form, columns) {
  const cols = columns || [];
  if (!form?.fields?.length) return defaultForm(cols);
  const byName = new Map(cols.map((c) => [c.name, c]));
  const kept = form.fields.filter((f) => byName.has(f.col));
  const seen = new Set(kept.map((f) => f.col));
  const added = cols.filter((c) => !seen.has(c.name)).map((c) => defaultForm([c]).fields[0]);
  const fields = [...kept, ...added];
  return { fields: fields.length ? fields : defaultForm(cols).fields };
}

/** Move one field by `delta` positions. Returns a new form; out-of-range is a no-op. */
export function moveField(form, col, delta) {
  const fields = form.fields.slice();
  const i = fields.findIndex((f) => f.col === col);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= fields.length) return form;
  [fields[i], fields[j]] = [fields[j], fields[i]];
  return { ...form, fields };
}

/** Patch one field (label, control, width, hidden). */
export function patchField(form, col, patch) {
  return { ...form, fields: form.fields.map((f) => (f.col === col ? { ...f, ...patch } : f)) };
}

/**
 * Coerce what a control produced back into a value the database will accept.
 * A checkbox yields a real boolean, a number field yields a number (never the
 * string "12"), and a blank in a nullable column means NULL, not empty text.
 */
export function coerceValue(field, raw, column) {
  if (field.control === 'checkbox') return !!raw;
  const s = raw == null ? '' : String(raw);
  if (s === '') return column?.nullable ? null : '';
  if (field.control === 'number') {
    const n = Number(s);
    return Number.isFinite(n) ? n : s;   // leave a non-number alone; the DB will say why
  }
  return s;
}

/** Render a stored value for its control. Checkboxes want a boolean, the rest text. */
export function displayValue(field, value) {
  if (field.control === 'checkbox') {
    if (typeof value === 'boolean') return value;
    return /^(1|t|true|y|yes)$/i.test(String(value ?? ''));
  }
  if (value == null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  const s = String(value);
  // <input type=date/datetime-local> only accept their own formats.
  if (field.control === 'date') return s.slice(0, 10);
  if (field.control === 'datetime') return s.replace(' ', 'T').slice(0, 16);
  return s;
}

const store = namedStore('bbf_form_layouts', (name, form) => ({
  name,
  fields: (form?.fields || []).map((f) => ({
    col: String(f.col),
    label: String(f.label ?? ''),
    control: CONTROLS.includes(f.control) ? f.control : 'text',
    width: WIDTHS.includes(f.width) ? f.width : 'half',
    hidden: !!f.hidden,
  })),
}));

export const loadForms = store.load;
export const saveForm = store.save;
export const deleteForm = store.remove;

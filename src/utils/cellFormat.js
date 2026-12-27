/**
 * cellFormat.js — per-column display formatting for the data grid.
 *
 * A money column shown as `1234.5` is readable; a column of them is not, and
 * comparing two of them by eye is guesswork. This is the formatting layer every
 * workbench has and this one did not: thousands separators, fixed decimals,
 * currency and percent, chosen per column and remembered.
 *
 * Display only. The stored value never changes, editing still works on the raw
 * value, and export writes the raw value — a formatted number in a CSV is a
 * number another tool cannot read.
 */

export const FORMATS = [
  { id: 'auto', label: 'Automatic' },
  { id: 'plain', label: 'Plain number' },
  { id: 'thousands', label: 'Thousands separator' },
  { id: 'decimal2', label: '2 decimal places' },
  { id: 'currency', label: 'Currency' },
  { id: 'percent', label: 'Percent' },
  { id: 'bytes', label: 'File size' },
];

const FORMAT_IDS = new Set(FORMATS.map((f) => f.id));

/** True when a value can be formatted as a number at all. */
export function isNumeric(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'bigint') return true;
  if (typeof v === 'string' && v.trim() !== '') return Number.isFinite(Number(v));
  return false;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function formatBytes(n, locale) {
  const neg = n < 0;
  let value = Math.abs(n);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1; }
  const text = `${value.toLocaleString(locale, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${UNITS[unit]}`;
  return neg ? `-${text}` : text;
}

/**
 * Format one value for display.
 *
 * Anything that is not a finite number comes back as-is: a format chosen for a
 * column must never blank out the rows that hold text, which is how a mis-set
 * format turns into apparent data loss.
 */
export function formatCell(value, spec, { locale = undefined } = {}) {
  if (value == null) return '';
  const id = typeof spec === 'string' ? spec : spec?.id;
  if (!id || id === 'auto' || !FORMAT_IDS.has(id)) return null;   // null = "no opinion, render as usual"
  if (!isNumeric(value)) return null;

  const n = typeof value === 'bigint' ? Number(value) : Number(value);
  const currency = (typeof spec === 'object' && spec?.currency) || 'USD';
  const decimals = typeof spec === 'object' && Number.isInteger(spec?.decimals) ? spec.decimals : null;

  switch (id) {
    case 'plain':
      return n.toLocaleString(locale, { useGrouping: false, maximumFractionDigits: decimals ?? 20 });
    case 'thousands':
      return n.toLocaleString(locale, { maximumFractionDigits: decimals ?? 20 });
    case 'decimal2':
      return n.toLocaleString(locale, { minimumFractionDigits: decimals ?? 2, maximumFractionDigits: decimals ?? 2 });
    case 'currency':
      try {
        return n.toLocaleString(locale, { style: 'currency', currency });
      } catch {
        // An unknown currency code throws rather than falling back, and an
        // exception here would blank the whole grid.
        return n.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
    case 'percent':
      return n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: decimals ?? 2 });
    case 'bytes':
      return formatBytes(n, locale);
    default:
      return null;
  }
}

/** Right-aligning numbers is what makes a column comparable by eye. */
export function alignsRight(spec) {
  const id = typeof spec === 'string' ? spec : spec?.id;
  return !!id && id !== 'auto' && FORMAT_IDS.has(id);
}

/* ── Per-table storage ─────────────────────────────────────────────────────── */

const KEY = 'bbf_cell_formats';

function read(storage) {
  try { return JSON.parse(storage.getItem(KEY)) || {}; } catch { return {}; }
}

/** Formats for one table: { columnName: spec }. */
export function loadFormats(storage, scope) {
  const all = read(storage);
  const one = all[scope];
  return one && typeof one === 'object' ? one : {};
}

/** Set or clear one column's format. Clearing the last one drops the table's entry. */
export function saveFormat(storage, scope, column, spec) {
  const all = read(storage);
  const one = { ...(all[scope] || {}) };
  const id = typeof spec === 'string' ? spec : spec?.id;
  if (!id || id === 'auto') delete one[column];
  else one[column] = typeof spec === 'string' ? { id } : spec;

  if (Object.keys(one).length) all[scope] = one; else delete all[scope];
  try { storage.setItem(KEY, JSON.stringify(all)); } catch { /* quota / unavailable */ }
  return one;
}

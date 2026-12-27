/**
 * printLog.js — which printer each report went to, and with what options.
 *
 * Pure over an injected Storage (localStorage in the app, a Map-backed stub in
 * tests), so the capping and the failure handling are testable without a DOM.
 *
 * Capped, newest first: a print log that grows forever eventually fills the
 * storage quota, and then every OTHER feature that persists to localStorage
 * starts failing too — a worse outcome than forgetting the oldest prints.
 *
 * Logging never throws. A blocked or full storage must not stop a print: the
 * print is what the person asked for, the log is bookkeeping.
 */

export const PRINT_LOG_KEY = 'report_print_log';
export const PRINT_LOG_MAX = 200;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const SCALAR = new Set(['string', 'number', 'boolean']);

// Only flat scalar options are kept: the log is read back as data, so nothing
// nested (or a function, or a cycle) can ride into it from a caller's object.
function flatOptions(o) {
  if (!isObj(o)) return {};
  return Object.fromEntries(Object.entries(o)
    .filter(([, v]) => v === null || SCALAR.has(typeof v))
    .slice(0, 50)
    .map(([k, v]) => [k.slice(0, 100), typeof v === 'string' ? v.slice(0, 500) : v]));
}

function isoTime(at) {
  const d = at instanceof Date ? at : new Date(at ?? Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/**
 * @param {Storage|null} storage  anything with getItem/setItem; null logs nothing
 * @param {{ key?: string, max?: number }} [opts]
 */
export function createPrintLog(storage, { key = PRINT_LOG_KEY, max = PRINT_LOG_MAX } = {}) {
  const list = () => {
    try {
      const v = JSON.parse(storage?.getItem(key) ?? '[]');
      return Array.isArray(v) ? v.filter(isObj) : [];
    } catch {
      return [];   // a corrupt entry reads as an empty log rather than breaking the print button
    }
  };

  /**
   * Add one print. `printer` null means the browser's own dialog chose it, so
   * the app does not know which — recorded as null rather than guessed.
   * @returns {boolean} whether the entry was stored
   */
  const record = ({ printer = null, options = {}, at, report = '' } = {}) => {
    const entry = {
      at: isoTime(at),
      report: String(report ?? '').slice(0, 500),
      printer: typeof printer === 'string' && printer ? printer.slice(0, 500) : null,
      options: flatOptions(options),
    };
    try {
      storage.setItem(key, JSON.stringify([entry, ...list()].slice(0, max)));
      return true;
    } catch {
      return false;
    }
  };

  return { record, list };
}

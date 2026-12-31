/** The CSV export choices (separator, quoting, NULL text), remembered in this browser. */
import { csvOptionsError } from './delimitedText.js';

const KEY = 'bbf_csv_options';
export const CSV_DEFAULTS = { delimiter: ',', quote: '"', alwaysQuote: false, nullLiteral: '' };

export function loadCsvOptions() {
  try {
    const o = { ...CSV_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
    return csvOptionsError(o) ? CSV_DEFAULTS : o;
  } catch {
    return CSV_DEFAULTS;
  }
}

export function saveCsvOptions(o) {
  try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* storage unavailable: not remembered */ }
}

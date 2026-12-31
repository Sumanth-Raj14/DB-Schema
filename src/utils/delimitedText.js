/**
 * delimitedText.js — read and write delimited text, with the options real files need.
 *
 * The import parser hardcoded a comma and a double quote (`if (ch === ',')`),
 * which is fine until someone hands you a European semicolon-delimited export,
 * a tab-separated dump, or a pipe-delimited extract from a mainframe. Every
 * commercial tool asks for the delimiter; this is that, plus the writer, so
 * copying a grid selection as TSV and exporting as CSV share one implementation.
 *
 * Pure string in, rows out. No DOM, no file APIs — those live in the callers.
 */

/** The delimiters worth offering by name. `auto` is handled by sniffDelimiter. */
export const DELIMITERS = [
  { id: 'comma', label: 'Comma  ,', char: ',' },
  { id: 'semicolon', label: 'Semicolon  ;', char: ';' },
  { id: 'tab', label: 'Tab', char: '\t' },
  { id: 'pipe', label: 'Pipe  |', char: '|' },
  { id: 'space', label: 'Space', char: ' ' },
];

export const DELIMITER_BY_ID = Object.fromEntries(DELIMITERS.map((d) => [d.id, d.char]));

export const DEFAULT_OPTIONS = {
  delimiter: ',',
  quote: '"',
  // Most dialects escape a quote by doubling it. Backslash-escaping exists too
  // (MySQL's default), so it is selectable rather than assumed.
  escape: 'double',      // 'double' | 'backslash'
  comment: '',           // e.g. '#' — a line starting with this is skipped
  trimFields: false,
  skipBlankLines: true,
  nullLiteral: '',       // text that means SQL NULL, e.g. '\\N' or 'NULL'
};

/**
 * Guess the delimiter from the first few lines.
 *
 * Counts candidates OUTSIDE quotes and prefers the one whose count is most
 * consistent across lines — a comma that appears 12 times on one line and once
 * on the next is probably inside prose, not a delimiter.
 */
export function sniffDelimiter(text, candidates = [',', ';', '\t', '|']) {
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  if (!lines.length) return ',';

  let best = candidates[0];
  let bestScore = 0;
  for (const d of candidates) {
    // Count over EVERY line, zeros included. Scoring only the lines where a
    // character appears rewards the wrong candidate: in "name;note" followed by
    // rows of prose containing four commas each, the comma looks both frequent
    // and consistent, because the header line it is missing from is ignored.
    const counts = lines.map((l) => countOutsideQuotes(l, d, '"'));
    const present = counts.filter((c) => c > 0).length;
    if (!present) continue;

    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const variance = counts.reduce((a, b) => a + (b - mean) ** 2, 0) / counts.length;
    // A real delimiter appears on nearly every line and the same number of
    // times each: coverage is squared so a partial appearance is punished hard,
    // and variance divides so an erratic count cannot win on frequency alone.
    const coverage = present / counts.length;
    const score = (coverage ** 2 * mean) / (1 + variance);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

function countOutsideQuotes(line, needle, quote) {
  let n = 0;
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === quote) {
      if (inQ && line[i + 1] === quote) { i++; continue; }
      inQ = !inQ;
      continue;
    }
    if (!inQ && ch === needle) n++;
  }
  return n;
}

/**
 * Parse delimited text into rows of strings (or null for the null literal).
 *
 * A state machine rather than a split, because a field may contain the
 * delimiter, a newline, or a quote — splitting handles none of those.
 */
export function parseDelimited(text, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const src = String(text ?? '');
  const delim = o.delimiter || ',';
  const quote = o.quote || '';
  const backslash = o.escape === 'backslash';

  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;      // this FIELD was quoted (so "" is an empty string, not null)
  let inQuotes = false;
  let started = false;

  const pushField = () => {
    let v = o.trimFields && !quoted ? field.trim() : field;
    // A quoted empty field is an empty string; an unquoted one can be NULL.
    if (!quoted && o.nullLiteral !== '' && v === o.nullLiteral) v = null;
    row.push(v);
    field = '';
    quoted = false;
    started = true;
  };

  const pushRow = () => {
    if (started || field !== '') pushField();
    // An empty row still has to be emitted when the caller asked to keep blank
    // lines — discarding it here made skipBlankLines:false silently identical
    // to the default, because the filter below never saw it.
    if (row.length || !o.skipBlankLines) rows.push(row);
    row = [];
    started = false;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (inQuotes) {
      if (backslash && ch === '\\' && i + 1 < src.length) { field += src[i + 1]; i++; continue; }
      if (quote && ch === quote) {
        if (!backslash && src[i + 1] === quote) { field += quote; i++; continue; }
        inQuotes = false;
        continue;
      }
      field += ch;
      continue;
    }

    // A comment marker only counts at the very start of a line.
    if (o.comment && ch === o.comment && !started && field === '') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }

    if (quote && ch === quote && field === '') { inQuotes = true; quoted = true; started = true; continue; }
    if (ch === delim) { pushField(); continue; }
    if (ch === '\r') continue;   // CRLF and LF parse identically
    if (ch === '\n') { pushRow(); continue; }

    field += ch;
    started = true;
  }
  pushRow();

  return o.skipBlankLines
    ? rows.filter((r) => !(r.length === 1 && (r[0] === '' || r[0] === null)))
    : rows;
}

/**
 * Write rows as delimited text.
 *
 * A value is quoted only when it has to be — quoting everything is valid but
 * makes a diff of two exports unreadable.
 */
export function formatDelimited(rows, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const delim = o.delimiter || ',';
  const quote = o.quote || '';
  const alwaysQuote = !!o.alwaysQuote;

  const cell = (v) => {
    if (v === null || v === undefined) return o.nullLiteral ?? '';
    let s = v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString()
      : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (!quote) return s;
    const mustQuote = alwaysQuote
      || s.includes(delim) || s.includes(quote) || s.includes('\n') || s.includes('\r')
      // A leading or trailing space survives only inside quotes in most readers.
      || s !== s.trim()
      // A real value that spells the NULL marker must not read back as NULL.
      || (!!o.nullLiteral && s === o.nullLiteral);
    if (!mustQuote) return s;
    s = o.escape === 'backslash'
      ? s.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), `\\${quote}`)
      : s.split(quote).join(quote + quote);
    return quote + s + quote;
  };

  const eol = o.eol || '\n';
  return (rows || []).map((r) => (r || []).map(cell).join(delim)).join(eol);
}

/** A header line and one line per row object, written as the CSV options say. */
export function rowsToCsv(columns, rows, options) {
  return formatDelimited([columns, ...rows.map((r) => columns.map((c) => r[c]))], options);
}

/** Why these choices cannot make a file that reads back, or null when they can. */
export function csvOptionsError({ delimiter = ',', quote = '"', nullLiteral = '' } = {}) {
  if (quote !== '"' && quote !== "'") return 'The quote character must be a single or a double quote.';
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || [quote, '\r', '\n'].includes(delimiter)) return 'The separator must be one character.';
  if (typeof nullLiteral !== 'string' || nullLiteral.length > 20 || [delimiter, quote, '\r', '\n'].some((c) => nullLiteral.includes(c))) {
    return 'The text for an empty value is too long, or holds the separator, the quote or a line break.';
  }
  return null;
}

/**
 * Format rows for the clipboard as TSV — what a spreadsheet expects on paste.
 *
 * Tabs and newlines inside a value would break the row/column structure, so
 * they are replaced rather than quoted: Excel does not honour quoting on a
 * clipboard paste the way it does in a file.
 */
export function toClipboardTsv(rows, headers = null) {
  const clean = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return s.replace(/\t/g, '    ').replace(/\r?\n/g, ' ');
  };
  const body = (rows || []).map((r) => (r || []).map(clean).join('\t'));
  return (headers?.length ? [headers.map(clean).join('\t'), ...body] : body).join('\n');
}

/**
 * Extract a rectangle from a grid.
 * @param {Array<object>} rows      row objects
 * @param {string[]} columns        column order
 * @param {object} sel              { top, left, bottom, right } inclusive indices
 */
export function selectionToRows(rows, columns, sel) {
  if (!sel) return { headers: [], rows: [] };
  const top = Math.max(0, Math.min(sel.top, sel.bottom));
  const bottom = Math.min(rows.length - 1, Math.max(sel.top, sel.bottom));
  const left = Math.max(0, Math.min(sel.left, sel.right));
  const right = Math.min(columns.length - 1, Math.max(sel.left, sel.right));
  const cols = columns.slice(left, right + 1);
  const out = [];
  for (let r = top; r <= bottom; r++) {
    if (!rows[r]) continue;
    out.push(cols.map((c) => rows[r][c]));
  }
  return { headers: cols, rows: out };
}

/** A short description of the options, for a preview line in the UI. */
export function describeOptions(o = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...o };
  const name = DELIMITERS.find((d) => d.char === opts.delimiter)?.label
    || `"${opts.delimiter}"`;
  const bits = [name.replace(/\s+/g, ' ')];
  if (opts.quote) bits.push(`quote ${opts.quote}`);
  if (opts.escape === 'backslash') bits.push('backslash escapes');
  if (opts.comment) bits.push(`skip lines starting ${opts.comment}`);
  if (opts.trimFields) bits.push('trim');
  if (opts.nullLiteral) bits.push(`${opts.nullLiteral} = NULL`);
  return bits.join(' · ');
}

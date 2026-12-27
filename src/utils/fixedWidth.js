/**
 * fixedWidth.js — read a fixed-width (column-aligned) text file.
 *
 * The third shape of flat file, after delimited and XML. Mainframe extracts,
 * COBOL reports and banking feeds all arrive this way, and there is no
 * delimiter to find — the columns are defined by character positions.
 *
 * The useful part is guessing those positions. A person can see the columns
 * instantly; the rule that reproduces that is simple and worth stating: a
 * boundary is a character position that is blank on EVERY line. A position
 * blank on most lines is inside a column that happens to hold short values.
 */

/** Split a line into fields at the given [start, end) boundaries. */
export function sliceLine(line, spans, { trim = true } = {}) {
  const s = String(line ?? '');
  return spans.map(([from, to]) => {
    const cut = to === null || to === undefined ? s.slice(from) : s.slice(from, to);
    return trim ? cut.trim() : cut;
  });
}

/**
 * Guess column boundaries from the sample lines.
 *
 * @param {string[]} lines
 * @param {{minGap:number}} opts  a run of blank columns shorter than this is
 *   treated as padding inside one field rather than a separator. Two is the
 *   right floor: a single blank column occurs constantly inside text fields.
 * @returns {Array<[number, number|null]>} spans; the last runs to end of line.
 */
export function detectSpans(lines, { minGap = 2 } = {}) {
  const rows = (lines || []).filter((l) => String(l).trim() !== '');
  if (!rows.length) return [];

  // reduce, not Math.max(...spread): a 120k+ line file overflows the stack.
  const width = rows.reduce((w, l) => Math.max(w, l.length), 0);
  // A position is a separator only if EVERY line is blank there. Using "most
  // lines" instead splits a text column at whatever position happens to be
  // short in the sample.
  const blank = [];
  for (let i = 0; i < width; i++) {
    blank[i] = rows.every((l) => {
      const ch = l[i];
      return ch === undefined || ch === ' ' || ch === '\t';
    });
  }

  const spans = [];
  let start = null;
  let gap = 0;
  for (let i = 0; i < width; i++) {
    if (blank[i]) {
      gap++;
      continue;
    }
    // A wide enough run of blanks before this character ends the previous field.
    if (start !== null && gap >= minGap) {
      spans.push([start, i - gap]);
      start = i;
    } else if (start === null) {
      start = i;
    }
    gap = 0;
  }
  if (start !== null) spans.push([start, null]);   // the last field runs on
  return spans;
}

/**
 * Parse a fixed-width document.
 *
 * @param {string} text
 * @param {{spans, headerRow, trim, skipLines}} opts
 *   `spans` omitted → they are detected from the content.
 */
export function fixedWidthToRows(text, {
  spans = null, headerRow = true, trim = true, skipLines = 0,
} = {}) {
  const all = String(text ?? '').split(/\r?\n/);
  const lines = all.slice(skipLines).filter((l) => l.trim() !== '');
  if (!lines.length) return { columns: [], rows: [], spans: [] };

  const use = spans?.length ? spans : detectSpans(lines);
  if (!use.length) return { columns: [], rows: [], spans: [] };

  const header = headerRow ? sliceLine(lines[0], use, { trim: true }) : [];
  const columns = [];
  const seen = new Map();
  for (let i = 0; i < use.length; i++) {
    let name = headerRow ? String(header[i] || '').trim() : '';
    if (!name) name = `column_${i + 1}`;
    // A repeated header would collapse two columns into one key and lose data.
    if (seen.has(name)) {
      const n = seen.get(name) + 1;
      seen.set(name, n);
      name = `${name}_${n}`;
    } else {
      seen.set(name, 1);
    }
    columns.push(name);
  }

  const rows = lines.slice(headerRow ? 1 : 0).map((line) => {
    const values = sliceLine(line, use, { trim });
    const obj = {};
    for (let i = 0; i < columns.length; i++) obj[columns[i]] = values[i] ?? '';
    return obj;
  });

  return { columns, rows, spans: use };
}

/** Render spans the way a person writes them: "1-10,11-20,21-". */
export function formatSpans(spans) {
  return (spans || [])
    .map(([a, b]) => `${a + 1}-${b === null || b === undefined ? '' : b}`)
    .join(',');
}

/** Parse "1-10,11-20,21-" back into spans. Positions are 1-based to the user. */
export function parseSpans(text) {
  const out = [];
  for (const part of String(text ?? '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = /^(\d+)\s*-\s*(\d*)$/.exec(t);
    if (!m) throw new Error(`"${t}" is not a column range like 1-10.`);
    const from = Number(m[1]) - 1;
    const to = m[2] === '' ? null : Number(m[2]);
    if (from < 0) throw new Error('Column positions start at 1.');
    if (to !== null && to <= from) throw new Error(`"${t}" ends before it starts.`);
    out.push([from, to]);
  }
  return out;
}

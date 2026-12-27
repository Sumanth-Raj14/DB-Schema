/**
 * xlsxRead.js — read an .xlsx workbook with no dependency.
 *
 * Excel is the format people actually have. Import took CSV and JSON, so every
 * spreadsheet had to be exported to CSV first — which is where the delimiter,
 * encoding and date-format problems all come from in the first place.
 *
 * An .xlsx is a ZIP of XML parts, and both halves are available natively:
 * `DecompressionStream('deflate-raw')` inflates, and the XML parser next door
 * reads the parts. That is the whole reason no library is pulled in — not
 * minimalism for its own sake, but that the platform already does the hard bit.
 *
 * Requires DecompressionStream: Chromium 80+, Firefox 113+, Safari 16.4+, and
 * Node 18+. The Electron shell is Chromium, so it is always available there.
 * `xlsxSupported()` reports it rather than failing obscurely.
 *
 * Deliberately not supported: formulas are read as their CACHED VALUE (what
 * Excel last calculated), because evaluating them would mean implementing
 * Excel. Charts, images, pivot tables and macros are ignored — none of them is
 * a table of rows.
 */
import { parseXml } from './xmlParse.js';

/** Is the platform capable of reading .xlsx? */
export function xlsxSupported() {
  return typeof DecompressionStream === 'function';
}

/* ── the ZIP container ─────────────────────────────────────────────────── */

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;

/**
 * List the entries in a ZIP by walking its central directory.
 *
 * The central directory is read rather than scanning for local file headers,
 * because a local header may declare sizes of 0 and defer them to a data
 * descriptor after the payload — in which case scanning cannot know where the
 * entry ends. The central directory always has the real sizes.
 */
export function readZipEntries(buffer) {
  const view = new DataView(buffer);
  const len = buffer.byteLength;

  // The end-of-central-directory record is last, but a trailing comment can push
  // it up to 64KB earlier, so it has to be searched for backwards.
  let eocd = -1;
  const floor = Math.max(0, len - 0xffff - 22);
  for (let i = len - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('That file is not a valid .xlsx (no ZIP directory found).');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const entries = [];

  for (let n = 0; n < count; n++) {
    if (p + 46 > len || view.getUint32(p, true) !== CD_SIG) {
      throw new Error('That .xlsx has a damaged directory entry.');
    }
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, p + 46, nameLen));

    entries.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Inflate one entry's bytes to text. */
export async function readZipEntry(buffer, entry) {
  const view = new DataView(buffer);
  // The local header's own name/extra lengths decide where the payload starts;
  // they can differ from the central directory's, so they must be read here.
  const nameLen = view.getUint16(entry.localOffset + 26, true);
  const extraLen = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  const bytes = new Uint8Array(buffer, start, entry.compressedSize);

  if (entry.method === 0) return new TextDecoder().decode(bytes);      // stored
  if (entry.method !== 8) throw new Error(`Unsupported compression in ${entry.name}.`);

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

/* ── the spreadsheet ───────────────────────────────────────────────────── */

/** Column letters → a 0-based index. "A"→0, "Z"→25, "AA"→26. */
export function colIndex(ref) {
  const letters = String(ref).match(/^[A-Z]+/i)?.[0] || '';
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Every string in the workbook's shared table, in order. */
export function parseSharedStrings(xml) {
  if (!xml) return [];
  const root = parseXml(xml);
  const sst = root.children.find((c) => c.name === 'sst');
  if (!sst) return [];
  // A shared string is <si> holding either one <t>, or several <r><t> runs when
  // the cell has mixed formatting. Concatenating the runs is the plain value.
  return sst.children.filter((c) => c.name === 'si').map((si) => textOf(si));
}

/** All <t> text under a node, in document order. */
function textOf(node) {
  if (node.name === 't') return node.text;
  let out = '';
  for (const c of node.children) out += textOf(c);
  return out;
}

/**
 * Read one worksheet into a grid of strings.
 *
 * `t="s"` means the value is an index into the shared-string table; `t="inlineStr"`
 * carries the text in the cell; anything else is a literal in <v>. Treating a
 * shared-string INDEX as the value is the classic mistake here — every text cell
 * would import as a small integer.
 */
export function parseSheet(xml, sharedStrings = []) {
  const root = parseXml(xml);
  const ws = root.children.find((c) => c.name === 'worksheet');
  const data = ws?.children.find((c) => c.name === 'sheetData');
  if (!data) return [];

  const grid = [];
  for (const row of data.children.filter((c) => c.name === 'row')) {
    const cells = [];
    let maxCol = -1;
    for (const c of row.children.filter((x) => x.name === 'c')) {
      // A missing `r` means the cell is at the next position; blank cells are
      // often omitted entirely, so position must come from `r` when present or
      // the columns shift left.
      const idx = c.attrs.r ? colIndex(c.attrs.r) : maxCol + 1;
      cells[idx] = cellValue(c, sharedStrings);
      maxCol = Math.max(maxCol, idx);
    }
    // Fill the holes so every row is the same shape.
    for (let i = 0; i <= maxCol; i++) if (cells[i] === undefined) cells[i] = '';
    grid.push(cells);
  }
  return grid;
}

function cellValue(c, sharedStrings) {
  const type = c.attrs.t || 'n';
  if (type === 'inlineStr') {
    const is = c.children.find((x) => x.name === 'is');
    return is ? textOf(is) : '';
  }
  const v = c.children.find((x) => x.name === 'v');
  const raw = v ? v.text : '';
  if (type === 's') {
    const i = Number(raw);
    // An index outside the table means a corrupt file; the raw index is a worse
    // answer than an empty cell, because it looks like real data.
    return Number.isInteger(i) && sharedStrings[i] !== undefined ? sharedStrings[i] : '';
  }
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  // 'str' is a formula's cached string result; 'e' is an error like #DIV/0!.
  return raw;
}

/**
 * Read a workbook.
 *
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{sheets: Array<{name, grid}>}>}
 */
export async function readWorkbook(buffer) {
  if (!xlsxSupported()) {
    throw new Error('Reading .xlsx needs a newer browser. Save the file as CSV and import that instead.');
  }
  const entries = readZipEntries(buffer);
  const byName = new Map(entries.map((e) => [e.name, e]));

  const sharedEntry = byName.get('xl/sharedStrings.xml');
  const shared = sharedEntry ? parseSharedStrings(await readZipEntry(buffer, sharedEntry)) : [];

  // Sheet names live in workbook.xml; the parts themselves are sheet1.xml,
  // sheet2.xml… in the order the workbook lists them.
  const names = [];
  const wbEntry = byName.get('xl/workbook.xml');
  if (wbEntry) {
    const wb = parseXml(await readZipEntry(buffer, wbEntry));
    const book = wb.children.find((c) => c.name === 'workbook');
    const sheetsEl = book?.children.find((c) => c.name === 'sheets');
    for (const s of sheetsEl?.children || []) names.push(s.attrs.name || '');
  }

  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(a.name.match(/(\d+)/)[1]) - Number(b.name.match(/(\d+)/)[1]));

  const sheets = [];
  for (let i = 0; i < sheetEntries.length; i++) {
    // Sequential on purpose: inflating one sheet at a time keeps peak memory to
    // a single sheet rather than the whole workbook at once.
    const xml = await readZipEntry(buffer, sheetEntries[i]);
    sheets.push({ name: names[i] || `Sheet${i + 1}`, grid: parseSheet(xml, shared) });
  }
  if (!sheets.length) throw new Error('That workbook has no worksheets.');
  return { sheets };
}

/**
 * A grid → { columns, rows }, the shape the import pipeline already takes.
 * The first non-empty row is the header.
 */
export function gridToRows(grid, { headerRow = true } = {}) {
  const used = (grid || []).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (!used.length) return { columns: [], rows: [] };

  // reduce, not Math.max(...spread): a 120k+ row sheet overflows the stack.
  const width = used.reduce((w, r) => Math.max(w, r.length), 0);
  const header = headerRow ? used[0] : [];
  const columns = [];
  const seen = new Map();
  for (let i = 0; i < width; i++) {
    let name = headerRow ? String(header[i] ?? '').trim() : '';
    if (!name) name = `column_${i + 1}`;
    // Two columns headed the same would silently overwrite each other in the
    // row object, so the duplicate is suffixed rather than lost.
    if (seen.has(name)) {
      const n = seen.get(name) + 1;
      seen.set(name, n);
      name = `${name}_${n}`;
    } else {
      seen.set(name, 1);
    }
    columns.push(name);
  }

  const rows = used.slice(headerRow ? 1 : 0).map((r) => {
    const obj = {};
    for (let i = 0; i < width; i++) obj[columns[i]] = r[i] ?? '';
    return obj;
  });
  return { columns, rows };
}

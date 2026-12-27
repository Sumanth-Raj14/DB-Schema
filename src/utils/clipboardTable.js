/**
 * clipboardTable.js — paste a block of spreadsheet cells into the data grid.
 *
 * Copying from Excel, LibreOffice or Google Sheets puts tab-separated text on
 * the clipboard, with a quirk that matters: a cell containing a tab, a newline
 * or a quote is wrapped in double quotes, and a literal quote inside it is
 * doubled. Splitting on `\t` and `\n` therefore works right up until someone
 * copies an address, and then it silently shears the row.
 *
 * So this is a real parser over the two-dimensional format, not a split.
 * Both functions are pure: the grid decides what to do with the plan.
 */

/**
 * Parse clipboard text into a grid of strings.
 *
 * @param text    clipboard contents
 * @param delim   '\t' for spreadsheets (the default), ',' for CSV
 * @returns string[][] — ragged rows are returned as-is; the caller clips.
 */
export function parseClipboardTable(text, delim = '\t') {
  const src = String(text ?? '');
  if (!src) return [];

  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;

  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); rows.push(row); row = []; };

  while (i < src.length) {
    const ch = src[i];

    if (quoted) {
      if (ch === '"') {
        // "" inside a quoted cell is one literal quote, not the end of it.
        if (src[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }

    if (ch === '"' && cell === '') { quoted = true; i += 1; continue; }
    if (ch === delim) { endCell(); i += 1; continue; }
    if (ch === '\r') { i += 1; continue; }                 // CRLF → LF
    if (ch === '\n') { endRow(); i += 1; continue; }
    cell += ch; i += 1;
  }

  // A trailing newline ends the last row; anything else leaves a partial one.
  if (cell !== '' || row.length) endRow();

  // Excel always ends its payload with a newline, which would otherwise read as
  // a final empty row and try to blank a row of the grid.
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

/** True when the text looks like more than one cell — worth intercepting a paste for. */
export function looksLikeTable(text, delim = '\t') {
  const grid = parseClipboardTable(text, delim);
  return grid.length > 1 || (grid[0]?.length ?? 0) > 1;
}

/**
 * Work out which cells a paste would actually change.
 *
 * Clipped to the grid that exists: a paste never creates rows or columns, so
 * dragging a 500-row block onto the last 3 rows writes 3 rows and says so.
 * Read-only and generated columns are skipped rather than attempted, because a
 * failed UPDATE halfway through a block leaves the grid half-pasted.
 *
 * @returns { updates: [{ rowIndex, changes }], cells, skippedRows, skippedCols }
 */
export function planPaste(grid, { startRow, startCol, columns, rowCount, isEditable = () => true }) {
  const updates = [];
  const skippedCols = new Set();
  let cells = 0;

  const usableRows = Math.max(0, rowCount - startRow);
  const skippedRows = Math.max(0, grid.length - usableRows);

  for (let r = 0; r < grid.length && startRow + r < rowCount; r += 1) {
    const changes = {};
    for (let c = 0; c < grid[r].length && startCol + c < columns.length; c += 1) {
      const col = columns[startCol + c];
      if (!col) continue;
      if (!isEditable(col)) { skippedCols.add(col.name); continue; }
      // An empty cell means NULL where the column allows it, and empty string
      // where it does not — pasting "" into a NOT NULL column should not fail.
      const raw = grid[r][c];
      changes[col.name] = raw === '' && col.nullable ? null : raw;
      cells += 1;
    }
    if (Object.keys(changes).length) updates.push({ rowIndex: startRow + r, changes });
  }

  return { updates, cells, skippedRows, skippedCols: [...skippedCols] };
}

/** One sentence describing what a plan did, for the toast. */
export function describePaste(plan) {
  if (!plan.cells) return 'Nothing to paste here.';
  const parts = [`Pasted ${plan.cells} cell${plan.cells === 1 ? '' : 's'} into ${plan.updates.length} row${plan.updates.length === 1 ? '' : 's'}`];
  if (plan.skippedRows) parts.push(`${plan.skippedRows} row${plan.skippedRows === 1 ? '' : 's'} past the end were ignored`);
  if (plan.skippedCols.length) parts.push(`skipped read-only ${plan.skippedCols.join(', ')}`);
  return `${parts.join(' — ')}.`;
}

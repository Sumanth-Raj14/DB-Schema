/**
 * scriptTemplates.js — starting points for the script editor.
 *
 * Every one of these is a runnable function body taking `rows` and returning a
 * value; none of them touches anything outside that, which is the whole point
 * of the feature. They exist because a blank editor with "rows is in scope"
 * teaches nobody the shape of the data, and the first thing people reach for
 * after a query is one of these six.
 *
 * Deliberately written in the plain style a user would edit, not the terse one:
 * these get copied and changed far more often than they get run as-is.
 */

export const SCRIPT_TEMPLATES = Object.freeze([
  {
    id: 'filter',
    label: 'Filter rows',
    description: 'Keep only the rows that match a condition.',
    code: [
      "// Change the column name and the test to suit your data.",
      "var column = Object.keys(rows[0] || {})[0];",
      "return rows.filter(function (row) {",
      "  return row[column] !== null && row[column] !== '';",
      "});",
    ].join('\n'),
  },
  {
    id: 'group-count',
    label: 'Group and count',
    description: 'Count how many rows share each value of one column.',
    code: [
      "var column = Object.keys(rows[0] || {})[0];",
      "var counts = new Map();",
      "rows.forEach(function (row) {",
      "  var key = String(row[column]);",
      "  counts.set(key, (counts.get(key) || 0) + 1);",
      "});",
      "return Array.from(counts, function (pair) {",
      "  return { value: pair[0], count: pair[1] };",
      "}).sort(function (a, b) { return b.count - a.count; });",
    ].join('\n'),
  },
  {
    id: 'to-csv',
    label: 'Reshape to CSV',
    description: 'Turn the rows into CSV text you can copy out.',
    code: [
      "var columns = Object.keys(rows[0] || {});",
      "function cell(v) {",
      "  if (v === null || v === undefined) return '';",
      "  var s = String(v);",
      "  // Quote only when needed, and double any quote inside - the two rules",
      "  // that stop a comma in a value from inventing an extra column.",
      "  return /[\",\\n]/.test(s) ? '\"' + s.replace(/\"/g, '\"\"') + '\"' : s;",
      "}",
      "var lines = [columns.map(cell).join(',')];",
      "rows.forEach(function (row) {",
      "  lines.push(columns.map(function (c) { return cell(row[c]); }).join(','));",
      "});",
      "return lines.join('\\n');",
    ].join('\n'),
  },
  {
    id: 'pivot',
    label: 'Pivot',
    description: 'One row per value of A, one column per value of B, counts in the cells.',
    code: [
      "var columns = Object.keys(rows[0] || {});",
      "var rowKey = columns[0];",
      "var colKey = columns[1] || columns[0];",
      "var out = new Map();",
      "rows.forEach(function (row) {",
      "  var r = String(row[rowKey]);",
      "  if (!out.has(r)) out.set(r, { _: r });",
      "  var bucket = out.get(r);",
      "  var c = String(row[colKey]);",
      "  bucket[c] = (bucket[c] || 0) + 1;",
      "});",
      "return Array.from(out.values());",
    ].join('\n'),
  },
  {
    id: 'duplicates',
    label: 'Find duplicates',
    description: 'Show the rows whose chosen columns are not unique.',
    code: [
      "// Columns that should have been unique together.",
      "var keyColumns = Object.keys(rows[0] || {}).slice(0, 1);",
      "var seen = new Map();",
      "rows.forEach(function (row) {",
      "  var key = keyColumns.map(function (c) { return String(row[c]); }).join('\\u0000');",
      "  if (!seen.has(key)) seen.set(key, []);",
      "  seen.get(key).push(row);",
      "});",
      "var dupes = [];",
      "seen.forEach(function (group) {",
      "  if (group.length > 1) dupes = dupes.concat(group);",
      "});",
      "return dupes;",
    ].join('\n'),
  },
  {
    id: 'computed-column',
    label: 'Compute a column',
    description: 'Add a derived column without changing the database.',
    code: [
      "var column = Object.keys(rows[0] || {})[0];",
      "return rows.map(function (row) {",
      "  // Object.assign keeps the original row untouched - the grid behind this",
      "  // dialog is still showing it.",
      "  return Object.assign({}, row, {",
      "    length: String(row[column] == null ? '' : row[column]).length,",
      "  });",
      "});",
    ].join('\n'),
  },
]);

/** A template by id, or null. */
export function templateById(id) {
  return SCRIPT_TEMPLATES.find((t) => t.id === id) || null;
}

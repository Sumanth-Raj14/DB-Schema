/**
 * sqlFunctions.js — the function reference, per dialect.
 *
 * Autocomplete already offers function names, but only once you know enough to
 * start typing one. The question this answers is the other one: "what is this
 * engine's version of GROUP_CONCAT / this string thing / a date difference?" —
 * which is the question you actually have when you move between engines.
 *
 * `dialects` is which engines have the function under that exact name. A
 * function listed for several dialects has the same meaning in each; where the
 * engines differ, they get separate entries, because the whole value here is
 * not being told that MySQL has `string_agg`.
 */

const F = (name, args, returns, summary, dialects, group) =>
  ({ name, args, returns, summary, dialects, group });

const ALL = ['postgresql', 'mysql', 'sqlite', 'mssql', 'oracle'];

export const SQL_FUNCTIONS = [
  // ── Aggregate ──────────────────────────────────────────────────────────────
  F('COUNT', '(expr | *)', 'integer', 'Number of rows. COUNT(col) skips NULLs; COUNT(*) does not.', ALL, 'Aggregate'),
  F('SUM', '(expr)', 'numeric', 'Total of the non-NULL values.', ALL, 'Aggregate'),
  F('AVG', '(expr)', 'numeric', 'Mean of the non-NULL values.', ALL, 'Aggregate'),
  F('MIN', '(expr)', 'same as input', 'Smallest non-NULL value.', ALL, 'Aggregate'),
  F('MAX', '(expr)', 'same as input', 'Largest non-NULL value.', ALL, 'Aggregate'),
  F('STRING_AGG', '(expr, delimiter)', 'text', 'Join values into one string. Postgres/SQL Server spelling.', ['postgresql', 'mssql'], 'Aggregate'),
  F('GROUP_CONCAT', '(expr [, sep])', 'text', 'Join values into one string. MySQL/SQLite spelling of STRING_AGG.', ['mysql', 'sqlite'], 'Aggregate'),
  F('LISTAGG', '(expr, delimiter) WITHIN GROUP (ORDER BY …)', 'text', 'Join values into one string. Oracle spelling.', ['oracle'], 'Aggregate'),
  F('ARRAY_AGG', '(expr)', 'array', 'Collect values into an array.', ['postgresql'], 'Aggregate'),

  // ── Window ─────────────────────────────────────────────────────────────────
  F('ROW_NUMBER', '() OVER (PARTITION BY … ORDER BY …)', 'integer', 'Sequential number within the partition; no ties.', ALL, 'Window'),
  F('RANK', '() OVER (…)', 'integer', 'Rank with gaps after ties.', ALL, 'Window'),
  F('DENSE_RANK', '() OVER (…)', 'integer', 'Rank with no gaps after ties.', ALL, 'Window'),
  F('LAG', '(expr [, offset [, default]]) OVER (…)', 'same as input', 'Value from an earlier row in the partition.', ALL, 'Window'),
  F('LEAD', '(expr [, offset [, default]]) OVER (…)', 'same as input', 'Value from a later row in the partition.', ALL, 'Window'),
  F('NTILE', '(n) OVER (…)', 'integer', 'Split the partition into n buckets.', ALL, 'Window'),
  F('FIRST_VALUE', '(expr) OVER (…)', 'same as input', 'First value in the window frame.', ALL, 'Window'),

  // ── String ─────────────────────────────────────────────────────────────────
  F('LENGTH', '(string)', 'integer', 'Number of characters.', ['postgresql', 'mysql', 'sqlite', 'oracle'], 'String'),
  F('LEN', '(string)', 'integer', 'Number of characters. SQL Server spelling of LENGTH, and it ignores trailing spaces.', ['mssql'], 'String'),
  F('SUBSTRING', '(string FROM start FOR count)', 'text', 'Part of a string. SQL Server and MySQL also accept (string, start, count).', ['postgresql', 'mysql', 'mssql'], 'String'),
  F('SUBSTR', '(string, start [, count])', 'text', 'Part of a string.', ['sqlite', 'oracle', 'mysql'], 'String'),
  F('UPPER', '(string)', 'text', 'Upper case.', ALL, 'String'),
  F('LOWER', '(string)', 'text', 'Lower case.', ALL, 'String'),
  F('TRIM', '(string)', 'text', 'Remove leading and trailing spaces.', ALL, 'String'),
  F('REPLACE', '(string, from, to)', 'text', 'Replace every occurrence.', ALL, 'String'),
  F('CONCAT', '(a, b, …)', 'text', 'Join strings. Postgres and Oracle also use ||.', ['postgresql', 'mysql', 'mssql', 'oracle'], 'String'),
  F('SPLIT_PART', '(string, delimiter, n)', 'text', 'The nth field of a delimited string.', ['postgresql'], 'String'),
  F('POSITION', '(needle IN haystack)', 'integer', 'Index of a substring, 1-based, 0 if absent.', ['postgresql', 'mysql'], 'String'),
  F('CHARINDEX', '(needle, haystack)', 'integer', 'Index of a substring. SQL Server spelling of POSITION.', ['mssql'], 'String'),
  F('INSTR', '(haystack, needle)', 'integer', 'Index of a substring. SQLite/Oracle/MySQL spelling.', ['sqlite', 'oracle', 'mysql'], 'String'),

  // ── Date and time ──────────────────────────────────────────────────────────
  F('NOW', '()', 'timestamp', 'Current date and time.', ['postgresql', 'mysql'], 'Date & time'),
  F('CURRENT_TIMESTAMP', '', 'timestamp', 'Current date and time. The standard spelling, and the most portable.', ALL, 'Date & time'),
  F('GETDATE', '()', 'datetime', 'Current date and time. SQL Server spelling.', ['mssql'], 'Date & time'),
  F('SYSDATE', '', 'date', 'Current date and time. Oracle spelling.', ['oracle'], 'Date & time'),
  F('DATE_TRUNC', "('month', ts)", 'timestamp', 'Round a timestamp down to a unit.', ['postgresql'], 'Date & time'),
  F('EXTRACT', '(YEAR FROM ts)', 'numeric', 'One field out of a date or timestamp.', ['postgresql', 'mysql', 'oracle'], 'Date & time'),
  F('DATEPART', '(year, date)', 'integer', 'One field out of a date. SQL Server spelling of EXTRACT.', ['mssql'], 'Date & time'),
  F('DATEDIFF', '(unit, start, end)', 'integer', 'Difference between two dates. Argument order differs between MySQL and SQL Server — check before porting.', ['mysql', 'mssql'], 'Date & time'),
  F('DATEADD', '(unit, n, date)', 'datetime', 'Shift a date by n units.', ['mssql'], 'Date & time'),
  F('STRFTIME', "('%Y-%m', ts)", 'text', 'Format a date. SQLite does date maths through this.', ['sqlite'], 'Date & time'),
  F('AGE', '(a, b)', 'interval', 'Difference between two timestamps, as an interval.', ['postgresql'], 'Date & time'),

  // ── Null handling and conditionals ────────────────────────────────────────
  F('COALESCE', '(a, b, …)', 'same as input', 'First argument that is not NULL. The portable one.', ALL, 'Conditional'),
  F('NULLIF', '(a, b)', 'same as input', 'NULL when a = b, else a. Useful to avoid divide-by-zero.', ALL, 'Conditional'),
  F('IFNULL', '(a, b)', 'same as input', 'Two-argument COALESCE.', ['mysql', 'sqlite'], 'Conditional'),
  F('ISNULL', '(a, b)', 'same as input', 'Two-argument COALESCE. SQL Server spelling.', ['mssql'], 'Conditional'),
  F('NVL', '(a, b)', 'same as input', 'Two-argument COALESCE. Oracle spelling.', ['oracle'], 'Conditional'),
  F('CASE', 'WHEN cond THEN a ELSE b END', 'same as branches', 'Branching inside an expression. Works everywhere.', ALL, 'Conditional'),

  // ── Type conversion ────────────────────────────────────────────────────────
  F('CAST', '(expr AS type)', 'the named type', 'Convert a value. The portable conversion.', ALL, 'Conversion'),
  F('TO_CHAR', '(value, format)', 'text', 'Format a number or date as text.', ['postgresql', 'oracle'], 'Conversion'),
  F('CONVERT', '(type, expr)', 'the named type', 'Convert a value. SQL Server spelling, with style codes.', ['mssql'], 'Conversion'),

  // ── JSON ───────────────────────────────────────────────────────────────────
  F('JSON_EXTRACT', '(doc, path)', 'json', 'Pull a value out of a JSON document.', ['mysql', 'sqlite'], 'JSON'),
  F('JSON_VALUE', '(doc, path)', 'text', 'Pull a scalar out of a JSON document.', ['mssql', 'oracle'], 'JSON'),
  F('JSONB_BUILD_OBJECT', '(key, value, …)', 'jsonb', 'Build a JSON object from pairs.', ['postgresql'], 'JSON'),

  // ── Maths ──────────────────────────────────────────────────────────────────
  F('ROUND', '(number [, places])', 'numeric', 'Round to a number of decimal places.', ALL, 'Maths'),
  F('FLOOR', '(number)', 'numeric', 'Round down.', ALL, 'Maths'),
  F('CEIL', '(number)', 'numeric', 'Round up. SQL Server spells it CEILING.', ['postgresql', 'mysql', 'sqlite', 'oracle'], 'Maths'),
  F('ABS', '(number)', 'numeric', 'Absolute value.', ALL, 'Maths'),
  F('MOD', '(a, b)', 'numeric', 'Remainder. Most engines also accept %.', ['postgresql', 'mysql', 'oracle'], 'Maths'),
];

/** The dialect a connection type maps to for this reference. */
export function dialectOf(engineKind) {
  const k = String(engineKind || '').toLowerCase();
  if (['postgres', 'postgresql'].includes(k)) return 'postgresql';
  if (['mysql', 'mariadb'].includes(k)) return 'mysql';
  if (['mssql', 'tds'].includes(k)) return 'mssql';
  if (k === 'oracle') return 'oracle';
  if (['sqlite', 'file'].includes(k)) return 'sqlite';
  return null;                       // unknown engine → show everything
}

/**
 * Functions for one dialect, optionally filtered by a search term.
 * A null dialect shows all of them: better to show a Postgres function against
 * an unrecognised engine than to show an empty panel.
 */
export function functionsFor(dialect, query = '') {
  const q = String(query || '').trim().toLowerCase();
  return SQL_FUNCTIONS.filter((f) => {
    if (dialect && !f.dialects.includes(dialect)) return false;
    if (!q) return true;
    return f.name.toLowerCase().includes(q)
      || f.summary.toLowerCase().includes(q)
      || f.group.toLowerCase().includes(q);
  });
}

/** Group the list for rendering, preserving the order groups first appear in. */
export function groupFunctions(list) {
  const out = new Map();
  for (const f of list) {
    if (!out.has(f.group)) out.set(f.group, []);
    out.get(f.group).push(f);
  }
  return [...out.entries()].map(([group, items]) => ({ group, items }));
}

/** What to drop into the editor when one is picked. */
export function snippetFor(fn) {
  if (!fn) return '';
  if (!fn.args) return fn.name;
  if (fn.args.startsWith('WHEN')) return `CASE ${fn.args}`;
  return `${fn.name}${fn.args.startsWith('(') ? fn.args : ` ${fn.args}`}`;
}

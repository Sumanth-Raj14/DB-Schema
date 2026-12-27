// Auto-generate graded, READ-ONLY practice tasks from an introspected schema.
// Pure and dependency-free. Input tables = [{ name, columns:[{name,type}], rowCount }].
// Every solutionSql starts with SELECT and touches exactly one table.

const PER_TABLE_CAP = 3;
const TOTAL_CAP = 12;

// Double-quote an identifier and escape embedded " as "" so any table/column
// name (spaces, reserved words, embedded quotes) is safe in SQL.
export function quoteId(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

const isNumeric = (type) => /(int|real|num|dec|float|double)/i.test(type || '');
// SQLite affinity: an empty/undeclared type is text-usable. BLOB is skipped.
const isTextish = (type) => /(char|text|clob)/i.test(type || '') || (type || '') === '';
const isBlob = (type) => /blob/i.test(type || '');

export function generatePracticeTasks(tables) {
  if (!Array.isArray(tables)) return [];
  const out = [];

  for (const t of tables) {
    if (!t || !t.name) continue;
    const cols = Array.isArray(t.columns) ? t.columns : [];
    const rowCount = Number(t.rowCount) || 0;
    const qt = quoteId(t.name);
    const tasks = [];

    // Always: show all, and count.
    tasks.push({
      id: `${t.name}:all`,
      prompt: `Show every column and row of ${t.name}.`,
      solutionSql: `SELECT * FROM ${qt}`,
      orderMatters: false,
      table: t.name,
    });
    tasks.push({
      id: `${t.name}:count`,
      prompt: `How many rows are in ${t.name}?`,
      solutionSql: `SELECT COUNT(*) AS count FROM ${qt}`,
      orderMatters: false,
      table: t.name,
    });

    const firstText = cols.find((c) => c && isTextish(c.type) && !isBlob(c.type));
    const firstNumeric = cols.find((c) => c && isNumeric(c.type));

    if (firstText) {
      const qc = quoteId(firstText.name);
      tasks.push({
        id: `${t.name}:distinct`,
        prompt: `List the distinct values of ${firstText.name} in ${t.name}.`,
        solutionSql: `SELECT DISTINCT ${qc} FROM ${qt}`,
        orderMatters: false,
        table: t.name,
      });
    }

    if (firstNumeric) {
      const qc = quoteId(firstNumeric.name);
      if (rowCount > 0) {
        tasks.push({
          id: `${t.name}:highest`,
          prompt: `Show the 5 rows of ${t.name} with the highest ${firstNumeric.name}.`,
          solutionSql: `SELECT * FROM ${qt} ORDER BY ${qc} DESC LIMIT 5`,
          orderMatters: true,
          table: t.name,
        });
      }
      tasks.push({
        id: `${t.name}:sum`,
        prompt: `What is the total of ${firstNumeric.name} across ${t.name}?`,
        solutionSql: `SELECT SUM(${qc}) AS total FROM ${qt}`,
        orderMatters: false,
        table: t.name,
      });
    }

    for (const task of tasks.slice(0, PER_TABLE_CAP)) {
      if (out.length >= TOTAL_CAP) return out;
      out.push(task);
    }
  }

  return out;
}

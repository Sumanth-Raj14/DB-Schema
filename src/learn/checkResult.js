// Pure result comparison for grading SQL lessons. Dependency-free.

// Canonical string for one cell: null/undefined -> '', numeric-looking values
// collapse to their Number form so "10", 10, "10.0" all match; otherwise raw string.
function canonValue(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  const n = Number(s);
  if (s.trim() !== '' && Number.isFinite(n)) return String(n);
  return s;
}

function keysOf(row) {
  return row && typeof row === 'object' ? Object.keys(row) : [];
}

function canonRow(row, keys) {
  const obj = row && typeof row === 'object' ? row : {};
  return JSON.stringify(keys.map((k) => canonValue(obj[k])));
}

export function compareResults(userRows, expectedRows, opts = {}) {
  const orderMatters = !!opts.orderMatters;
  const u = Array.isArray(userRows) ? userRows : [];
  const e = Array.isArray(expectedRows) ? expectedRows : [];

  if (u.length !== e.length) {
    return { correct: false, reason: `Expected ${e.length} rows but got ${u.length}` };
  }
  if (e.length === 0) {
    return { correct: true, reason: 'Correct!' };
  }

  // Columns must match exactly (order-independent), using the first row of each.
  const eKeys = keysOf(e[0]);
  const uKeys = keysOf(u[0]);
  const uSet = new Set(uKeys);
  const eSet = new Set(eKeys);
  for (const k of eKeys) {
    if (!uSet.has(k)) return { correct: false, reason: `Missing column: ${k}` };
  }
  for (const k of uKeys) {
    if (!eSet.has(k)) return { correct: false, reason: `Unexpected column: ${k}` };
  }

  const sortedKeys = [...eKeys].sort();
  const uSer = u.map((r) => canonRow(r, sortedKeys));
  const eSer = e.map((r) => canonRow(r, sortedKeys));

  if (!orderMatters) {
    uSer.sort();
    eSer.sort();
  }
  for (let i = 0; i < eSer.length; i++) {
    if (uSer[i] !== eSer[i]) return { correct: false, reason: 'Row values differ' };
  }
  return { correct: true, reason: 'Correct!' };
}

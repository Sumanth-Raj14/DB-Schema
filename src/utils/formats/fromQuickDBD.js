// ─────────────────────────────────────────────────────────────
//  QuickDBD plain-text shorthand import.
//  fromQuickDBD(text) -> { measurements, rows, notes }
//  Mirrors fromDBML's return shape (dbml.js): measurements.id === rows.sub,
//  both LOWERCASED; pk/nn/uq always present, def/fk/ai only when set;
//  fk format "table(col)". Never throws — malformed input yields what
//  parsed plus human-readable notes.
//
//  Dialect:
//    TableName            <- header: single identifier on its own line…
//    ----                 <- …underlined by 3+ dashes
//    name type modifiers  <- columns until the next header
//  Modifiers (case-insensitive): PK, FK, UNIQUE, NULLABLE, AUTOINCREMENT,
//  INDEX, default=<value>, and relationships `>-` (many-to-one, FK here),
//  `-<` (one-to-many, FK on the other side), `-` (one-to-one, FK here),
//  `>-<` (many-to-many, noted and skipped — junction tables are the user's
//  job). QuickDBD columns are nullable by default: nn is true only for PK.
//  `# …` comments (whole-line or inline tails) are ignored.
// ─────────────────────────────────────────────────────────────

// Reverse type map (consistent w/ fromDBML/fromPrisma/moreImporters).
// Deliberately lossy: the model is register-centric, so non-numeric types
// collapse to {i32, integer}.
function modelType(t) {
  const k = String(t ?? '').toLowerCase().replace(/\(.*/, '').trim();
  if (['int', 'integer', 'int32', 'smallint', 'tinyint', 'serial'].includes(k)) return { dtype: 'i32', itype: 'integer' };
  if (['bigint', 'long', 'int64'].includes(k)) return { dtype: 'u32', itype: 'integer' };
  if (['float', 'double', 'decimal', 'number', 'numeric', 'real', 'money'].includes(k)) return { dtype: 'i32', itype: 'float' };
  if (['boolean', 'bool', 'bit'].includes(k)) return { dtype: 'bit', itype: 'integer' };
  return { dtype: 'i32', itype: 'integer' }; // varchar/text/datetime/other -> i32 (best-effort)
}

const FLAG = /^(pk|fk|unique|nullable|auto_?increment|index)$/i;

// Strip surrounding quotes/backticks from a default value.
const unquote = (v) => String(v).trim().replace(/^[`'"]|[`'"]$/g, '').trim();

/** QuickDBD shorthand text -> { measurements, rows, notes }. */
export function fromQuickDBD(text) {
  const measurements = [];
  const rows = [];
  const notes = [];
  const rowIndex = new Map(); // `${sub} ${key}` -> row
  const pendingFk = []; // `-<` targets, resolved after all tables parse

  try {
    // Strip whole-line and inline `# …` comments, keep line structure.
    const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trimEnd());

    let table = null; // current table id (lowercased) or null

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l) continue;
      if (/^-{3,}$/.test(l)) continue; // underline of a header handled below

      // Table header: bare identifier (optionally `as alias`) underlined by dashes.
      const hm = l.match(/^([A-Za-z_]\w*)(?:\s+as\s+\w+)?$/i);
      if (hm && /^-{3,}$/.test((lines[i + 1] || '').trim())) {
        table = hm[1].toLowerCase();
        if (!measurements.find((m) => m.id === table)) measurements.push({ id: table, objType: 'table' });
        i++; // consume the dashed underline
        continue;
      }

      if (!table) continue; // column-ish text before any header -> ignore

      // Column: name [type] [modifiers…]
      const cm = l.match(/^([A-Za-z_]\w*)(?:\s+([A-Za-z_]\w*(?:\([^)]*\))?))?\s*(.*)$/);
      if (!cm) continue;
      const key = cm[1];
      let type = cm[2] || '';
      let mods = cm[3] || '';
      if (FLAG.test(type)) { mods = `${type} ${mods}`; type = ''; } // `id PK` — no type given

      const pk = /\bpk\b/i.test(mods);
      const row = {
        sub: table,
        key,
        srcType: type,
        ...modelType(type),
        pk,
        nn: pk, // QuickDBD default is nullable; NOT NULL only via PK
        uq: /\bunique\b/i.test(mods),
      };
      if (/\bauto_?increment\b/i.test(mods)) row.ai = true;
      const dm = mods.match(/default\s*=\s*(`[^`]*`|'[^']*'|"[^"]*"|\S+)/i);
      if (dm) row.def = unquote(dm[1]);

      // Relationship shorthand: rel Table.column (order matters: >-< first).
      const rm = mods.match(/(?:^|\s)(>-<|>-|-<|-)\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)/);
      if (rm) {
        const [, rel, rt, rc] = rm;
        const refTable = rt.toLowerCase();
        if (rel === '>-<') {
          notes.push(`Skipped many-to-many ${table}.${key} >-< ${refTable}.${rc} — add a junction table manually`);
        } else if (rel === '-<') {
          pendingFk.push({ table: refTable, col: rc, fk: `${table}(${key})` }); // the MANY side gets the FK
        } else {
          row.fk = `${refTable}(${rc})`; // '>-' many-to-one and '-' one-to-one: FK on this side
        }
      }

      rows.push(row);
      rowIndex.set(`${table} ${key}`, row);
    }

    for (const { table: t, col, fk } of pendingFk) {
      const row = rowIndex.get(`${t} ${col}`);
      if (row) row.fk = fk;
      else notes.push(`Relationship target ${t}.${col} not found — FK skipped`);
    }

    // Drop tables that ended up with no columns.
    for (let i = measurements.length - 1; i >= 0; i--) {
      const id = measurements[i].id;
      if (!rows.some((r) => r.sub === id)) {
        notes.push(`Table "${id}" has no columns — skipped`);
        measurements.splice(i, 1);
      }
    }
  } catch (e) {
    notes.push(`Parse error: ${e && e.message ? e.message : e}`); // never throw; return what parsed
  }

  return { measurements, rows, notes };
}

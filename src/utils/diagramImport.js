// ─────────────────────────────────────────────────────────────
//  DBML import (dbdiagram.io). Parses a DBML document into the
//  SQL-importer's table shape: [{ name, columns: [{ key, dtype,
//  itype, w, pk, nn, uq, ai, def, fk, sqlType }] }] so it reuses
//  the existing import pipeline. Round-trips exportDBML output.
// ─────────────────────────────────────────────────────────────

// Map a DBML/readable type back to the model's numeric type fields (inverse of
// readableType in diagramExport — type *class* is preserved, not exact width).
function mapDbmlType(type) {
  const t = String(type || '').toLowerCase();
  if (/^(float|double|real|decimal|numeric|money)/.test(t)) return { dtype: 'f32', itype: 'float', w: '2W' };
  if (/^(bool|boolean|bit)/.test(t)) return { dtype: 'bit0', itype: 'integer', w: '1W' };
  if (/^bigint/.test(t)) return { dtype: 'u32', itype: 'integer', w: '2W' };
  if (/^smallint/.test(t)) return { dtype: 'u16', itype: 'integer', w: '1W' };
  if (/^(int|integer)/.test(t)) return { dtype: 'i32', itype: 'integer', w: '2W' };
  return { dtype: 'u16', itype: 'integer', w: '1W', nonNumeric: true };
}

const unquote = (s) => String(s || '').replace(/^["'`[]+|["'`\]]+$/g, '');

export function parseDBML(text) {
  const src = String(text || '').replace(/\/\/.*$/gm, ''); // strip line comments
  const tables = [];
  const byName = new Map();

  // Table <name> { ...body... }  — column bodies contain no '}', so [^}]* is safe.
  const tableRe = /Table\s+("?[\w.]+"?)\s*(?:as\s+\w+\s*)?\{([^}]*)\}/gi;
  let m;
  while ((m = tableRe.exec(src)) !== null) {
    const name = unquote(m[1]).replace(/^.*\./, '');
    const columns = [];
    for (const raw of m[2].split('\n')) {
      const line = raw.trim();
      if (!line || /^(indexes|note)\b/i.test(line)) continue;
      // colname  type[(args)]  [settings]
      const cm = line.match(/^("?[\w]+"?)\s+([A-Za-z0-9_]+(?:\s*\([^)]*\))?)\s*(\[[^\]]*\])?/);
      if (!cm) continue;
      const key = unquote(cm[1]).toLowerCase();
      const type = cm[2].trim();
      const settings = (cm[3] || '').toLowerCase();
      const defMatch = (cm[3] || '').match(/default:\s*`?([^,`\]]+)`?/i);
      columns.push({
        key,
        ...mapDbmlType(type),
        pk: /\bpk\b|\bprimary key\b/.test(settings),
        nn: /\bnot null\b/.test(settings),
        uq: /\bunique\b/.test(settings),
        ai: /\bincrement\b/.test(settings),
        def: defMatch ? defMatch[1].trim().replace(/^['"]|['"]$/g, '') : '',
        fk: '',
        sqlType: type,
      });
    }
    if (columns.length) {
      const t = { name, columns };
      tables.push(t);
      byName.set(name, t);
    }
  }

  // Relationships: `Ref: A.a > B.b` (child > parent), `<` (reverse), `-` (1:1).
  const refRe = /Ref\s*:?\s*("?[\w.]+"?)\.("?[\w]+"?)\s*([<>-])\s*("?[\w.]+"?)\.("?[\w]+"?)/gi;
  while ((m = refRe.exec(src)) !== null) {
    const lt = unquote(m[1]).replace(/^.*\./, ''), lc = unquote(m[2]);
    const op = m[3];
    const rt = unquote(m[4]).replace(/^.*\./, ''), rc = unquote(m[5]);
    // For '>' and '-', the left column is the FK referencing the right; '<' is reversed.
    const [childT, childC, parentT, parentC] = op === '<' ? [rt, rc, lt, lc] : [lt, lc, rt, rc];
    const tbl = byName.get(childT);
    const col = tbl && tbl.columns.find(c => c.key === childC.toLowerCase());
    if (col) col.fk = `${parentT}.${parentC}`;
  }

  return tables;
}

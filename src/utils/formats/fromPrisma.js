// ─────────────────────────────────────────────────────────────
//  Prisma schema import.
//  fromPrisma(text) -> { measurements, rows }
//  Mirrors fromDBML's return shape (dbml.js): measurements.id === rows.sub,
//  both the lowercased table name; pk/nn/uq always present, def/fk only when set.
// ─────────────────────────────────────────────────────────────

// Reverse type map (Prisma scalar -> model dtype/itype). Deliberately lossy:
// the model is register-centric, so non-numeric types collapse to {i32,integer}.
function modelType(t) {
  const k = String(t).toLowerCase();
  if (['integer', 'int', 'serial'].includes(k)) return { dtype: 'i32', itype: 'integer' };
  if (k === 'bigint') return { dtype: 'u32', itype: 'integer' };
  if (['float', 'double', 'decimal', 'numeric', 'real'].includes(k)) return { dtype: 'i32', itype: 'float' };
  if (['boolean', 'bool', 'bit'].includes(k)) return { dtype: 'bit', itype: 'integer' };
  return { dtype: 'i32', itype: 'integer' }; // string/text/varchar/char/datetime/date/uuid/json/other
}

// Content inside @default( ... ), balancing nested parens so autoincrement()/
// now()/uuid() survive whole. Surrounding quotes on literals are stripped.
function extractDefault(attrs) {
  const at = attrs.indexOf('@default');
  if (at < 0 || attrs[at + 8] !== '(') return null;
  let depth = 0;
  const start = at + 9;
  let j = at + 8;
  for (; j < attrs.length; j++) {
    if (attrs[j] === '(') depth++;
    else if (attrs[j] === ')' && --depth === 0) break;
  }
  return attrs.slice(start, j).trim().replace(/^["']|["']$/g, '');
}

const listInBrackets = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Prisma schema text -> { measurements, rows }. */
export function fromPrisma(text) {
  const src = String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
    .replace(/\/\/[^\n]*/g, ''); // line + /// doc comments

  const blocks = [];
  const blockRe = /model\s+(\w+)\s*\{([\s\S]*?)\}/g; // field lines carry no `}`, so lazy is safe
  let m;
  while ((m = blockRe.exec(src)) !== null) blocks.push({ name: m[1], body: m[2] });
  const modelNames = new Set(blocks.map((b) => b.name));

  const measurements = [];
  const rows = [];
  const rowIndex = new Map(); // `${table} ${col}` -> row (table lowercased)
  const pendingFk = []; // scalar FK columns named in @relation(fields:[…])
  const pendingPk = []; // columns named in @@id([…])

  for (const { name, body } of blocks) {
    const table = name.toLowerCase();
    measurements.push({ id: table, objType: 'table' });

    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line) continue;

      if (line.startsWith('@@')) {
        const idm = line.match(/@@id\(\s*\[([^\]]*)\]/);
        if (idm) pendingPk.push({ table, cols: listInBrackets(idm[1]) });
        continue;
      }

      const fm = line.match(/^(\w+)\s+(\w+)(\[\]|\?)?\s*(.*)$/);
      if (!fm) continue;
      const [, fname, baseType, mod, attrs] = fm;
      const isList = mod === '[]';
      const optional = mod === '?';

      // Relation navigation field (type is another model, a list, or has @relation):
      // record the scalar FK column it points at, then skip — it is not a column.
      if (modelNames.has(baseType) || isList || /@relation\b/.test(attrs)) {
        const relFields = attrs.match(/fields:\s*\[([^\]]*)\]/);
        const relRefs = attrs.match(/references:\s*\[([^\]]*)\]/);
        if (relFields && relRefs) {
          const fcols = listInBrackets(relFields[1]);
          const rcols = listInBrackets(relRefs[1]);
          fcols.forEach((fc, i) => {
            const rc = rcols[i] || rcols[0] || 'id';
            pendingFk.push({ table, col: fc, fk: `${baseType.toLowerCase()}(${rc})` });
          });
        }
        continue;
      }

      const row = {
        sub: table,
        key: fname,
        srcType: baseType,
        ...modelType(baseType),
        pk: /@id\b/.test(attrs),
        nn: !optional,
        uq: /@unique\b/.test(attrs),
      };
      const def = extractDefault(attrs);
      if (def != null) row.def = def;
      rows.push(row);
      rowIndex.set(`${table} ${fname}`, row);
    }
  }

  for (const { table, col, fk } of pendingFk) {
    const row = rowIndex.get(`${table} ${col}`);
    if (row) row.fk = fk;
  }
  for (const { table, cols } of pendingPk) {
    for (const c of cols) {
      const row = rowIndex.get(`${table} ${c}`);
      if (row) row.pk = true;
    }
  }

  return { measurements, rows };
}

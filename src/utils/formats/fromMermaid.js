// ─────────────────────────────────────────────────────────────
//  fromMermaid — parse a Mermaid `erDiagram` into the app's
//  { measurements, rows } model (reverse of toMermaidERD).
//  Entity blocks give columns (type + PK marker); relationship
//  lines `A ||--o{ B : "col"` give B.col a FK referencing A.
//  Invariant kept: measurements.id === rows.sub (both lowercased).
// ─────────────────────────────────────────────────────────────

// Mermaid short type label → model (dtype, itype). Mirrors fromDBML/fromJSONSchema.
const TYPE_MAP = {
  int: { dtype: 'i32', itype: 'integer' },
  bigint: { dtype: 'u32', itype: 'integer' },
  float: { dtype: 'i32', itype: 'float' },
  boolean: { dtype: 'bit', itype: 'integer' },
  bool: { dtype: 'bit', itype: 'integer' },
};
const mapType = (t) => TYPE_MAP[String(t || '').toLowerCase()] || { dtype: 'i32', itype: 'integer' };

// A relationship line: `A <cardinality> B : "label"` (cardinality token contains `--`).
const REL = /^(\S+)\s+\S*--\S*\s+(\S+)(?:\s*:\s*"?([^"]*)"?)?\s*$/;

export function fromMermaid(text) {
  const measurements = [];
  const rows = [];
  const seen = new Set();
  const addTable = (name) => {
    const id = String(name).toLowerCase();
    if (!seen.has(id)) { seen.add(id); measurements.push({ id, objType: 'table' }); }
    return id;
  };

  const rels = []; // { from, to, col }
  let current = null; // id of the entity block we're inside

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('%%') || line === 'erDiagram') continue;

    const open = line.match(/^(\S+)\s*\{$/);
    if (open) { current = addTable(open[1]); continue; }
    if (line === '}') { current = null; continue; }

    if (current) {
      // column line: `<type> <name> [PK][, FK]`
      const col = line.match(/^(\S+)\s+(\S+)\s*(.*)$/);
      if (col) {
        const pk = /\bPK\b/i.test(col[3] || '');
        const { dtype, itype } = mapType(col[1]);
        rows.push({ sub: current, key: col[2], srcType: col[1], dtype, itype, pk, nn: pk, uq: false, fk: '' });
      }
    } else {
      const rel = line.match(REL);
      if (rel) rels.push({ from: rel[1], to: rel[2], col: (rel[3] || '').trim() });
    }
  }

  // Apply relationships: B.col references A → fk = "a(id)" (ids are lowercased).
  rels.forEach((rl) => {
    if (!rl.col) return;
    const toId = String(rl.to).toLowerCase();
    const row = rows.find((r) => r.sub === toId && r.key === rl.col);
    if (row) row.fk = `${String(rl.from).toLowerCase()}(id)`;
  });

  return { measurements, rows };
}

export default fromMermaid;

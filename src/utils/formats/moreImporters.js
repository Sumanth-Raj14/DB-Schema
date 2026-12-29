// ─────────────────────────────────────────────────────────────
//  moreImporters — reverse parsers for GraphQL SDL, proto3, and Avro.
//  Each: (text) -> { measurements, rows }, the same model fromDBML produces
//  (dbml.js). INVARIANT: measurements.id === rows.sub, both LOWERCASED.
//  Malformed input never throws — it yields the empty model {measurements:[],rows:[]}.
//
//  Design calls (documented per spec):
//    GraphQL: an object-typed field (`author: User`) is KEPT as a column and
//             given fk = "user(id)". List/scalar `!` sets nn. Our own toGraphQL
//             emits scalar fields only, so a round-trip through it recovers
//             columns but no FK — the FK path is exercised by hand-written SDL.
//    Proto3:  top-level messages only (lazy `}` match won't descend into nested
//             messages); `repeated` fields are skipped; proto3 has no nullability
//             so nn is always false; proto carries no FK.
//    Avro:    a single record, an array of records, or our toAvro output. A
//             ["null", T] union => nullable (nn:false); Avro carries no FK.
// ─────────────────────────────────────────────────────────────

// Reverse type map shared by all three formats (consistent w/ fromDBML/fromJSONSchema).
// Deliberately lossy: the model is register-centric, so non-numeric types
// collapse to {i32, integer}.
function modelType(t) {
  const k = String(t ?? '').toLowerCase().replace(/\(.*/, '').trim();
  if (['int', 'integer', 'int32', 'smallint', 'serial'].includes(k)) return { dtype: 'i32', itype: 'integer' };
  if (['bigint', 'long', 'int64'].includes(k)) return { dtype: 'u32', itype: 'integer' };
  if (['float', 'double', 'decimal', 'number', 'numeric', 'real'].includes(k)) return { dtype: 'i32', itype: 'float' };
  if (['boolean', 'bool', 'bit'].includes(k)) return { dtype: 'bit', itype: 'integer' };
  return { dtype: 'i32', itype: 'integer' }; // string/text/id/other -> i32 (best-effort)
}

const EMPTY = () => ({ measurements: [], rows: [] });

// ── GraphQL SDL ──────────────────────────────────────────────
export function fromGraphQL(text) {
  try {
    const src = String(text ?? '')
      .replace(/"""[\s\S]*?"""/g, '') // block descriptions
      .replace(/#[^\n]*/g, ''); // line comments

    // Only `type` blocks become tables; input/enum/interface/scalar/union are ignored.
    const definedTypes = new Set();
    let d;
    const nameRe = /\btype\s+(\w+)/g;
    while ((d = nameRe.exec(src)) !== null) definedTypes.add(d[1]);

    const measurements = [];
    const rows = [];
    const seen = new Set();

    const blockRe = /\btype\s+(\w+)[^{}]*\{([\s\S]*?)\}/g;
    let b;
    while ((b = blockRe.exec(src)) !== null) {
      const id = b[1].toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      measurements.push({ id, objType: 'table' });

      // GraphQL is whitespace-insensitive, so scan `field(args): Type[!]`
      // globally rather than per line. Args (with their own `x: Int`) are
      // consumed by the optional group, so they aren't mistaken for fields.
      const fieldRe = /(\w+)\s*(?:\([^)]*\))?\s*:\s*([[\]\w!]+)/g;
      let f;
      while ((f = fieldRe.exec(b[2])) !== null) {
        const key = f[1];
        const tok = f[2];
        const nn = /!$/.test(tok);
        const base = tok.replace(/[[\]!]/g, '');
        if (definedTypes.has(base)) {
          rows.push({ sub: id, key, srcType: base, dtype: 'i32', itype: 'integer', nn, fk: `${base.toLowerCase()}(id)` });
        } else {
          rows.push({ sub: id, key, srcType: base, ...modelType(base), nn });
        }
      }
    }
    return { measurements, rows };
  } catch {
    return EMPTY();
  }
}

// ── Protocol Buffers (proto3) ────────────────────────────────
export function fromProtobuf(text) {
  try {
    const src = String(text ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
      .replace(/\/\/[^\n]*/g, ''); // line comments

    const measurements = [];
    const rows = [];
    const seen = new Set();

    // Top-level messages only; nested messages aren't descended into (see header).
    const blockRe = /\bmessage\s+(\w+)\s*\{([\s\S]*?)\}/g;
    let b;
    while ((b = blockRe.exec(src)) !== null) {
      const id = b[1].toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      measurements.push({ id, objType: 'table' });

      for (const raw of b[2].split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        // `[repeated] <type> <field> = <n>;` — reserved/option/oneof lines won't match.
        const fm = line.match(/^(repeated\s+)?([\w.]+)\s+(\w+)\s*=\s*\d+/);
        if (!fm) continue;
        if (fm[1]) continue; // skip `repeated` (documented)
        rows.push({ sub: id, key: fm[3], srcType: fm[2], ...modelType(fm[2]), nn: false }); // proto3: no nullability
      }
    }
    return { measurements, rows };
  } catch {
    return EMPTY();
  }
}

// ── Apache Avro ──────────────────────────────────────────────
// Resolve an Avro field type to { type, nn }. A ["null", T] union is nullable.
function avroType(t) {
  let real = t;
  let nn = true;
  if (Array.isArray(t)) {
    nn = !t.includes('null');
    real = t.find((x) => x !== 'null') ?? 'string';
  }
  if (real && typeof real === 'object') real = real.type; // logical/complex types
  return { type: real, nn };
}

export function fromAvro(text) {
  try {
    const doc = JSON.parse(String(text ?? ''));
    const records = Array.isArray(doc) ? doc : [doc];

    const measurements = [];
    const rows = [];
    const seen = new Set();

    for (const rec of records) {
      if (!rec || rec.type !== 'record' || !Array.isArray(rec.fields)) continue;
      const id = String(rec.name ?? '').toLowerCase();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      measurements.push({ id, objType: 'table' });

      for (const f of rec.fields) {
        if (!f || f.name == null) continue;
        const { type, nn } = avroType(f.type);
        rows.push({ sub: id, key: String(f.name), srcType: type, ...modelType(type), nn });
      }
    }
    return { measurements, rows };
  } catch {
    return EMPTY();
  }
}

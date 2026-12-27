// ─────────────────────────────────────────────────────────────
//  Schema validation + health score. Pure function over the model
//  ({ measurements, rows }). Returns categorized issues and a
//  0–100 score across Architecture / Performance / Security /
//  Maintainability dimensions.
// ─────────────────────────────────────────────────────────────

const DIMENSIONS = ['architecture', 'performance', 'security', 'maintainability'];
// Penalty applied to a dimension's score per issue of each severity.
const WEIGHT = { error: 10, warn: 4, info: 1 };
const PII_RE = /(password|passwd|ssn|social|credit|card|cvv|email|phone|dob|birth|salary|secret|token|api[_-]?key)/i;
const WIDE_TABLE = 40;

const fieldsOf = (rows, id) => (rows || []).filter(r => r.sub === id && r.key);
const isTable = (m) => !m.objType || m.objType === 'table';

// Find the table an "<entity>_id" column likely references, trying singular/plural forms.
function findEntityTable(measurements, base) {
  const b = String(base).toLowerCase();
  const candidates = [b, `${b}s`, `${b}es`, b.replace(/y$/, 'ies'), b.replace(/s$/, '')];
  return measurements.find(m => isTable(m) && candidates.includes(String(m.id).toLowerCase())) || null;
}

// Detect cycles in the FK graph (tables as nodes, FK refs as directed edges).
function findCycles(measurements, rows) {
  const edges = new Map();
  measurements.forEach(m => edges.set(m.id, new Set()));
  rows.forEach(r => {
    if (r.fk) {
      const tgt = String(r.fk).split('.')[0];
      if (edges.has(r.sub) && edges.has(tgt) && r.sub !== tgt) edges.get(r.sub).add(tgt);
    }
  });
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map([...edges.keys()].map(k => [k, WHITE]));
  const cycles = [];
  const stack = [];
  const dfs = (n) => {
    color.set(n, GRAY); stack.push(n);
    for (const nb of edges.get(n)) {
      if (color.get(nb) === GRAY) {
        const i = stack.indexOf(nb);
        cycles.push(stack.slice(i).concat(nb));
      } else if (color.get(nb) === WHITE) dfs(nb);
    }
    color.set(n, BLACK); stack.pop();
  };
  for (const n of edges.keys()) if (color.get(n) === WHITE) dfs(n);
  return cycles;
}

export function analyzeSchema(measurements = [], rows = []) {
  const issues = [];
  const add = (severity, dimension, msg, table) => issues.push({ severity, dimension, msg, table });

  const tables = measurements.filter(isTable);
  const keySeen = new Set();

  tables.forEach(m => {
    const fields = fieldsOf(rows, m.id);
    if (fields.length === 0) {
      add('warn', 'maintainability', `Table "${m.id}" has no columns`, m.id);
      return;
    }
    // Missing primary key.
    if (!fields.some(f => f.pk)) add('error', 'architecture', `Table "${m.id}" has no primary key`, m.id);

    fields.forEach(f => {
      const fk = `${m.id}.${f.key}`;
      if (keySeen.has(fk)) add('error', 'maintainability', `Duplicate column "${f.key}" in "${m.id}"`, m.id);
      keySeen.add(fk);

      // FK integrity.
      if (f.fk) {
        const [tgtT, tgtC] = String(f.fk).split('.');
        if (!measurements.some(x => x.id === tgtT)) {
          add('error', 'architecture', `FK "${fk}" references missing table "${tgtT}"`, m.id);
        } else if (tgtC && !rows.some(x => x.sub === tgtT && x.key === tgtC)) {
          add('warn', 'architecture', `FK "${fk}" references missing column "${tgtC}"`, m.id);
        }
        // Unindexed FK → performance.
        if (!f.tag && !f.pk) add('warn', 'performance', `FK column "${fk}" is not indexed`, m.id);
      }

      // Default value type sanity.
      if (f.def) {
        if (f.itype === 'integer' && isNaN(parseInt(f.def, 10))) add('warn', 'maintainability', `Default "${f.def}" on integer "${fk}" is not numeric`, m.id);
        if (f.itype === 'float' && isNaN(parseFloat(f.def))) add('warn', 'maintainability', `Default "${f.def}" on float "${fk}" is not numeric`, m.id);
      }
      if (f.pk && !f.nn) add('info', 'maintainability', `PK "${fk}" should be NOT NULL`, m.id);

      // PII heuristic → security.
      if (PII_RE.test(f.key)) add('info', 'security', `Column "${fk}" looks like sensitive data (PII) — consider masking/encryption`, m.id);
    });

    // Wide table → performance.
    if (fields.length > WIDE_TABLE) add('warn', 'performance', `Table "${m.id}" has ${fields.length} columns (wide table)`, m.id);
    // No constraints at all → maintainability/security.
    if (!fields.some(f => f.pk || f.uq || f.nn || f.fk)) add('warn', 'maintainability', `Table "${m.id}" has no keys or constraints`, m.id);
  });

  // Circular references → architecture.
  findCycles(measurements, rows).forEach(cyc => {
    add('warn', 'architecture', `Circular FK reference: ${cyc.join(' → ')}`);
  });

  // Advisory suggestions (normalization + indexing). Kept separate from issues so they
  // don't penalize the health score — they're recommendations, not defects.
  const suggestions = [];
  const DERIVED_RE = /(^|_)(total|subtotal|grand_total|sum|full_name|fullname|age|balance|line_total)($|_)/i;
  const INDEX_NAME_RE = /(_at|_date|_on|_ts)$|^(status|state|type|kind|category|slug|code)$|email/i;

  tables.forEach(m => {
    const fields = fieldsOf(rows, m.id);
    // 1NF: repeating-group columns (foo1/foo2 or foo_1/foo_2).
    const groups = {};
    fields.forEach(f => {
      const mm = f.key.match(/^(.*?)_?(\d+)$/);
      if (mm && mm[1] && mm[1].length > 1) (groups[mm[1]] ||= []).push(f.key);
    });
    Object.entries(groups).forEach(([base, keys]) => {
      if (keys.length >= 2) suggestions.push({ kind: 'normalization', msg: `1NF: "${m.id}" has a repeating group (${keys.join(', ')}) — extract a child table "${base}".`, table: m.id });
    });
    // 3NF: columns that look derived/computed (transitive dependency).
    fields.forEach(f => {
      if (DERIVED_RE.test(f.key)) suggestions.push({ kind: 'normalization', msg: `3NF: "${m.id}.${f.key}" looks derived — consider computing it instead of storing.`, table: m.id });
    });
    // Index advisor: unindexed FKs + commonly-filtered columns.
    fields.forEach(f => {
      const indexed = f.pk || f.uq || f.tag;
      if (f.fk && !indexed) suggestions.push({ kind: 'index', msg: `Index "${m.id}.${f.key}" — foreign keys are frequently joined/filtered.`, table: m.id });
      else if (!f.fk && !indexed && INDEX_NAME_RE.test(f.key)) suggestions.push({ kind: 'index', msg: `Consider indexing "${m.id}.${f.key}" — looks like a common filter/sort column.`, table: m.id });
    });
    // Relationship advisor: <entity>_id columns without an FK → suggest the likely target.
    fields.forEach(f => {
      if (f.fk || f.pk) return;
      const mm = f.key.match(/^(.+?)_?id$/i);
      const base = mm && mm[1];
      if (!base) return;
      const target = findEntityTable(measurements, base);
      if (!target) return;
      const pk = fieldsOf(rows, target.id).find(c => c.pk);
      suggestions.push({ kind: 'relationship', msg: `"${m.id}.${f.key}" looks like a foreign key — consider FK → ${target.id}.${pk ? pk.key : 'id'}.`, table: m.id });
    });
  });

  // Score per dimension: 100 minus weighted penalties, clamped.
  const score = {};
  for (const dim of DIMENSIONS) {
    const penalty = issues.filter(i => i.dimension === dim).reduce((n, i) => n + (WEIGHT[i.severity] || 0), 0);
    score[dim] = Math.max(0, 100 - penalty);
  }
  score.overall = Math.round(DIMENSIONS.reduce((n, d) => n + score[d], 0) / DIMENSIONS.length);

  const counts = {
    error: issues.filter(i => i.severity === 'error').length,
    warn: issues.filter(i => i.severity === 'warn').length,
    info: issues.filter(i => i.severity === 'info').length,
  };

  return { issues, score, counts, suggestions };
}

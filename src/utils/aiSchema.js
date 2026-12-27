// ─────────────────────────────────────────────────────────────
//  AI schema generation: prompt contract + response parser.
//  The LLM call itself goes through api.aiChat; this module builds
//  the messages and turns the model's JSON reply into the app's
//  { measurements, rows } model. Parsing is pure and unit-tested.
// ─────────────────────────────────────────────────────────────
import { mapSqlType } from './introspectNormalize.js';

// Strict-JSON contract so the reply is machine-parseable.
export const SCHEMA_GEN_SYSTEM =
`You are a senior database architect. Given a natural-language description of an application,
design a normalized relational schema and respond with STRICT JSON only — no prose, no markdown.

Shape:
{
  "tables": [
    {
      "name": "snake_case_table",
      "columns": [
        { "name": "id", "type": "integer", "pk": true },
        { "name": "email", "type": "varchar", "nn": true, "uq": true },
        { "name": "owner_id", "type": "integer", "fk": "users.id" }
      ]
    }
  ]
}

Rules: every table has an integer "id" primary key; use snake_case; express relationships
with "fk": "target_table.column"; common types: integer, bigint, varchar, text, boolean,
float, decimal, timestamp, date. Output ONLY the JSON object.`;

export function buildSchemaGenMessages(description) {
  return [{ role: 'user', content: `Design a schema for: ${String(description || '').trim()}` }];
}

// Pull a JSON object out of a model reply that may be fenced or prose-wrapped.
function extractJson(text) {
  const s = String(text || '');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : s;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) throw new Error('No JSON object found in response');
  return candidate.slice(start, end + 1);
}

const ident = (s, fallback) => {
  const v = String(s ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '');
  return v || fallback;
};
const SWATCHES = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

// Parse the model's JSON reply into a { measurements, rows } model.
export function parseSchemaResponse(text) {
  const data = JSON.parse(extractJson(text));
  const tables = data.tables || data.measurements || [];
  if (!Array.isArray(tables) || tables.length === 0) throw new Error('Response contained no tables');

  const measurements = [];
  const rows = [];
  tables.forEach((t, i) => {
    const id = ident(t.name || t.id, `table_${i}`);
    measurements.push({
      id,
      label: id.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
      color: SWATCHES[i % SWATCHES.length],
      regStart: '?', regEnd: '?',
    });
    const cols = t.columns || t.fields || [];
    cols.forEach((c) => {
      const key = ident(c.name || c.key, '');
      if (!key) return;
      const { dtype, itype } = mapSqlType(c.type || 'varchar');
      rows.push({
        sub: id, key, dtype, itype, w: '1W',
        pk: !!c.pk, nn: !!(c.nn || c.notNull || c.not_null), uq: !!(c.uq || c.unique),
        ai: !!(c.ai || c.autoincrement || c.increment),
        fk: typeof (c.fk || c.references) === 'string' ? (c.fk || c.references) : '',
        chk: '', def: c.default != null ? String(c.default) : '', tag: false,
        reg: '?', off: '', desc: c.type ? String(c.type) : '',
      });
    });
  });
  if (rows.length === 0) throw new Error('Response contained no columns');
  return { measurements, rows };
}

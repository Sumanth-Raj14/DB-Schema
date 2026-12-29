// The last step of every import: the tables that a reader or a database found,
// added to the designer's own { measurements, rows }.
import { isSystemSchema } from '../relationalModel.js';
import { dependencyOrder } from '../transferPlan.js';
import { relationalToModel } from './fromRelational.js';

/** The designer's register type that comes nearest to a database's own type. */
export function registerType(type) {
  const t = String(type || '').toUpperCase();
  if (/FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC|MONEY/.test(t)) return { dtype: 'f32', itype: 'float' };
  if (/BOOL|\bBIT\b/.test(t)) return { dtype: 'bit0', itype: 'integer' };
  if (/BIGINT|INT8|INT64|\bLONG\b/.test(t)) return { dtype: 'i32', itype: 'integer' };
  if (/SMALLINT|TINYINT|INT2/.test(t)) return { dtype: 'i16', itype: 'integer' };
  return { dtype: 'u16', itype: 'integer' };
}

/**
 * Every table and view of a relational model as { measurements, rows }. A name
 * that two schemas share gets its schema in front: the designer has no schemas.
 * A table comes after those it points at, as a script that creates them needs.
 */
export function flattenRelational(model) {
  const all = (model?.schemas || []).filter((s) => !isSystemSchema(s.name))
    .flatMap((s) => [...(s.tables || []), ...(s.views || [])].map((t) => ({ ...t, schema: s.name })));
  const { order, cyclic } = dependencyOrder(all);
  const place = new Map([...order, ...cyclic].map((t, i) => [t, i]));
  all.sort((a, b) => (place.get(a) ?? all.length) - (place.get(b) ?? all.length));
  const uses = new Map();
  for (const t of all) uses.set(t.name.toLowerCase(), (uses.get(t.name.toLowerCase()) || 0) + 1);
  const nameOf = (schema, name) => (uses.get(name.toLowerCase()) > 1 ? `${schema}_${name}` : name);
  const tables = all.map((t) => ({
    ...t,
    name: nameOf(t.schema, t.name),
    foreignKeys: (t.foreignKeys || []).map((fk) => ({ ...fk, refTable: nameOf(fk.refSchema || t.schema, String(fk.refTable || '')) })),
  }));
  const flat = relationalToModel({ schemas: [{ name: 'import', tables }] });
  return { ...flat, rows: flat.rows.map((r) => ({ ...r, srcType: r.sqlType, ...registerType(r.sqlType) })) };
}

/**
 * Add `model` to what the designer has. A column that is already there stays as
 * it is, so importing the same thing twice changes nothing. `model.desc` says
 * where the rest came from, in the description of each column.
 * ponytail: two tables whose names differ only in letter case become one.
 */
export function mergeImport(current, model, swatches) {
  // A link is written "table.column", so a table's own name cannot have a dot.
  const plain = (name) => String(name).toLowerCase().replaceAll('.', '_');
  const ids = new Map(current.measurements.map((m) => [plain(m.id), m.id]));
  const idOf = (name) => ids.get(plain(name)) ?? plain(name);
  const link = (fk) => {
    const m = /^(.+)\(([^)]*)\)$/.exec(fk) || /^(.+)\.([^.]+)$/.exec(fk);
    return m ? `${idOf(m[1])}.${m[2]}` : fk && idOf(fk);
  };

  const measurements = [...current.measurements];
  for (const t of model.measurements || []) {
    const id = plain(t.id);
    if (ids.has(id)) continue;
    ids.set(id, id);
    const name = String(t.label || t.id);
    measurements.push({
      id, label: name.charAt(0).toUpperCase() + name.slice(1), regStart: '?', regEnd: '?',
      color: swatches[measurements.length % swatches.length],
      objType: t.objType || 'table', ...(t.viewSql ? { viewSql: t.viewSql } : {}),
    });
  }

  const at = (sub, key) => JSON.stringify([sub, key]);
  const have = new Set(current.rows.map((r) => at(r.sub, r.key)));
  const rows = [...current.rows];
  let already = 0;
  for (const r of model.rows || []) {
    if (!r.key) continue;
    const sub = idOf(r.sub);
    if (have.has(at(sub, r.key))) { already++; continue; }
    have.add(at(sub, r.key));
    rows.push({
      id: Date.now() + Math.random(), sub, reg: '?', off: '', key: r.key,
      dtype: r.dtype || 'u16', itype: r.itype || 'integer', w: r.itype === 'float' ? '2W' : '1W',
      desc: `${model.desc || ''}${r.srcType ? ` (${r.srcType})` : ''}`,
      pk: !!r.pk, nn: !!r.nn, uq: !!r.uq, tag: !!r.tag, ai: !!r.ai, chk: '',
      def: r.def != null ? String(r.def) : '', fk: link(r.fk || ''),
    });
  }
  return { measurements, rows, tables: (model.measurements || []).length, added: rows.length - current.rows.length, already };
}

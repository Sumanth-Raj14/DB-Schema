/**
 * formSession.js — one open form: its records, filters, parameters, subforms and
 * events. No React and no DOM; the window draws whatever this says, and tests
 * drive it directly.
 *
 * Every write goes through the same server routes as the data grid, so the
 * read-only switch, roles and parameter binding apply to forms unchanged.
 */
import { bindParams, findParams } from './sqlParams.js';
import { confirmProduction } from './environment.js';
import { ddlKind } from './objectDdl.js';

export const FILTER_OPS = ['=', '!=', '<', '<=', '>', '>=', 'like', 'is null', 'is not null'];
const LIST_LIMIT = 1000;

const cmp = (a, b) => {
  if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
  const x = Number(a); const y = Number(b);
  if (String(a).trim() !== '' && String(b).trim() !== '' && !Number.isNaN(x) && !Number.isNaN(y)) return x - y;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
};
function matches(row, { col, op, value }) {
  const v = row[col];
  if (op === 'is null') return v == null;
  if (op === 'is not null') return v != null;
  if (v == null) return false;
  if (op === 'like') {
    const text = String(value).split(/(%|_)/).map((p) => (p === '%' ? '[\\s\\S]*' : p === '_' ? '[\\s\\S]' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
    return new RegExp(`^${text}$`, 'i').test(String(v));
  }
  const c = cmp(v, value);
  return { '=': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[op] ?? true;
}

/** A value as its parameter's type, for binding. */
export function typed(type, v) {
  if (v === '' || v === null || v === undefined) return null;
  if (type === 'number') { const n = Number(v); return Number.isFinite(n) ? n : null; }
  if (type === 'boolean') return v === true || v === 'true' || v === 1 || v === '1';
  return String(v);
}

export class FormSession {
  /**
   * @param {object} o
   *   def          the form, or a subform's/table view's control (it has `source` too)
   *   api          fetchRows, updateRow, insertRow, deleteRow, executeQuery
   *   connections  [{ id, name, type }]
   *   parent       the FormSession this one shows the related rows of
   *   runScript(source, params) → { ok, rows, columns, error }   for a source made by a script
   *   fire(event, data) → Promise: runs scripts; `false` from a "before" event cancels
   */
  constructor({ def, api, connections = [], parent = null, fire = async () => undefined, runScript = null }) {
    Object.assign(this, { def, api, connections, parent, fire, runScript });
    this.source = { ...def.source };
    this.parameterTypes = Object.fromEntries((def.parameters || []).map((p) => [p.name, p.type]));
    this.parameters = Object.fromEntries((def.parameters || []).map((p) => [p.name, p.value]));
    this.filters = [];
    this.sort = { col: this.source.orderBy, dir: this.source.orderDir };
    this.rows = []; this.columns = [];
    this.total = null;       // null when the server could not count
    this.offset = 0;         // where `rows` starts in the whole result
    this.index = -1; this.column = '';
    this.draft = {}; this.adding = false;
    this.busy = false; this.error = '';
    this.subs = new Map();   // control name → FormSession
    this.listeners = new Set();
    this.run = 0;
    this.closed = false;
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  changed() { this.version = (this.version || 0) + 1; for (const fn of this.listeners) fn(); }

  get connection() {
    const name = this.source.connection || this.parent?.source.connection;
    return this.connections.find((c) => c.name === name) || null;
  }
  get record() { return this.rows[this.index] || null; }
  get dirty() { return this.adding || Object.keys(this.draft).length > 0; }
  /** Records are saved to a table or view, and only when a key pins down one row. */
  get editable() { return !!this.source.table && this.source.keyColumns.length > 0; }

  value(field) { return Object.hasOwn(this.draft, field) ? this.draft[field] : this.record && !this.adding ? this.record[field] : null; }

  setValue(field, value) {
    if (!this.adding && !this.record) return;
    const next = { ...this.draft };
    if (!this.adding && Object.is(this.record[field] ?? null, value ?? null)) delete next[field]; else next[field] = value;
    this.draft = next;
    this.changed();
  }

  /** What the parent record ties this subform to, or null while it has none. */
  links() {
    if (!this.parent) return [];
    const parent = this.parent;
    if (!parent.record || parent.adding) return null;
    return (this.def.fieldMap || []).filter((m) => m.to && m.from).map((m) => ({ col: m.to, value: parent.record[m.from] ?? null }));
  }

  async load(offset = 0) {
    const run = ++this.run;
    const s = this.source;
    const links = this.links();
    const show = (rows, columns, total) => {
      Object.assign(this, { rows, columns: columns.length ? columns : this.columns, total, offset, index: rows.length ? 0 : -1, draft: {}, adding: false, busy: false, error: '' });
    };
    if (s.kind === 'none' || links === null) { show([], [], 0); this.changed(); return true; }
    const conn = this.connection;
    this.busy = true; this.error = '';
    this.changed();
    let r;
    if (s.kind === 'script') r = await this.scripted([...this.filters, ...links.map((l) => ({ col: l.col, op: l.value === null ? 'is null' : '=', value: l.value }))]);
    else if (!conn) r = { success: false, error: s.connection ? `There is no connection called "${s.connection}".` : 'Choose a connection for this form.' };
    else {
      const filters = [...this.filters, ...links.map((l) => (l.value === null ? { col: l.col, op: 'is null' } : { col: l.col, op: '=', value: l.value }))];
      try {
        r = s.kind === 'query' ? await this.query(conn, filters) : await this.api.fetchRows(conn.id, {
          database: s.database || undefined, schema: s.schema || undefined, table: s.table,
          page: Math.floor(offset / s.pageSize), pageSize: s.pageSize, filters,
          ...(this.sort.col ? { orderBy: this.sort.col, orderDir: this.sort.dir } : {}),
        });
      } catch (e) { r = { success: false, error: e.message }; }
    }
    if (run !== this.run || this.closed) return false;   // a newer load has started
    if (!r?.success) {
      Object.assign(this, { rows: [], index: -1, draft: {}, adding: false, total: null, busy: false, error: r?.error || 'The records could not be read.' });
      this.changed();
      return false;
    }
    const fields = (r.fields || []).map((f) => (typeof f === 'string' ? f : f?.name)).filter(Boolean);
    show(r.rows || [], fields.length ? fields : Object.keys(r.rows?.[0] || {}), r.total ?? (r.rows || []).length);
    await this.moved();
    return true;
  }

  /** A query cannot be paged or filtered on the server without rewriting it, so its rows are, here. */
  async query(conn, filters) {
    const values = { ...this.parameters };
    for (const m of this.def.parameterMap || []) if (m.to) values[m.to] = this.parent?.record?.[m.from] ?? null;
    const missing = findParams(this.source.sql).filter((p) => !Object.hasOwn(values, p.name));
    if (missing.length) return { success: false, error: `The query needs a value for :${missing[0].name}. Add it to the form's parameters.` };
    const bound = bindParams(this.source.sql, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typed(this.parameterTypes[k] || typeof v, v)])), ddlKind(conn.type));
    const r = await this.api.executeQuery(conn.id, bound.sql, { params: bound.params, database: this.source.database });
    return r?.success ? this.arranged(r.rows, r.fields, filters) : r;
  }
  async scripted(filters) {
    if (!this.runScript) return { success: false, error: 'Scripts are not available here.' };
    let r;
    try { r = await this.runScript(this.source, this.parameters); } catch (e) { r = { ok: false, error: e.message }; }
    return r.ok ? this.arranged(r.rows, r.columns, filters) : { success: false, error: r.error };
  }
  arranged(all, fields, filters) {
    let rows = (all || []).filter((row) => filters.every((f) => matches(row, f)));
    const { col, dir } = this.sort;
    if (col) rows = rows.slice().sort((a, b) => cmp(a[col], b[col]) * (dir === 'desc' ? -1 : 1));
    return { success: true, rows, fields, total: rows.length };
  }

  async moved() {
    this.changed();
    await Promise.all([...this.subs.values()].map((s) => s.load()));
    await this.fire('recordChange', { index: this.position });
  }

  /** 0-based place in the whole result, not just the page in memory. */
  get position() { return this.index < 0 ? -1 : this.offset + this.index; }

  async go(position) {
    if (this.dirty) { this.error = 'Save or cancel your changes first.'; this.changed(); return false; }
    const total = this.total ?? this.offset + this.rows.length;
    const to = Math.max(0, Math.min(total - 1, position));
    if (total <= 0 || to === this.position) return false;
    const size = this.source.pageSize;
    if (to < this.offset || to >= this.offset + this.rows.length) {
      if (!['table', 'view'].includes(this.source.kind) || !await this.load(Math.floor(to / size) * size)) return false;
      if (to === this.position) return true;
    }
    this.index = Math.min(to - this.offset, this.rows.length - 1);
    this.error = '';
    await this.moved();
    return true;
  }

  /** Read again, staying on the same record's place. */
  async reload() {
    const at = this.index;
    const ok = await this.load(this.offset);
    if (ok && at > 0 && at < this.rows.length) { this.index = at; await this.moved(); }
    return ok;
  }

  async setSort(col, dir = 'asc') { this.sort = { col, dir: dir === 'desc' ? 'desc' : 'asc' }; return this.load(); }
  async addFilter(filter) {
    const f = { col: String(filter?.col || ''), op: String(filter?.op || '=').toLowerCase(), value: filter?.value };
    if (!f.col || !FILTER_OPS.includes(f.op)) throw new Error('A filter needs a column and one of these: ' + FILTER_OPS.join(', '));
    this.filters = [...this.filters, f];
    const ok = await this.load();
    await this.fire('filterAdded', f);
    return ok;
  }
  async removeFilter(at) {
    const gone = this.filters[at];
    if (!gone) return false;
    this.filters = this.filters.filter((_, i) => i !== at);
    const ok = await this.load();
    await this.fire('filterRemoved', gone);
    return ok;
  }
  async clearFilters() {
    const gone = this.filters;
    if (!gone.length) return true;
    this.filters = [];
    const ok = await this.load();
    for (const f of gone) await this.fire('filterRemoved', f);
    return ok;
  }
  async setParameter(name, value) { this.parameters = { ...this.parameters, [name]: value }; return this.load(); }

  startNew() {
    if (!this.editable) { this.error = this.whyReadOnly(); this.changed(); return false; }
    if (this.dirty) { this.error = 'Save or cancel your changes first.'; this.changed(); return false; }
    const links = this.links();
    if (links === null) return false;
    this.adding = true;
    this.draft = Object.fromEntries(links.map((l) => [l.col, l.value]));   // a new child belongs to its parent
    this.error = '';
    this.changed();
    return true;
  }
  cancel() { this.adding = false; this.draft = {}; this.error = ''; this.changed(); }

  whyReadOnly() {
    return this.source.table ? 'These records have no key columns, so one row cannot be singled out to change.'
      : 'This form shows a query. To edit its records, name the table and key columns they belong to.';
  }

  target() { return { database: this.source.database || undefined, schema: this.source.schema || undefined, table: this.source.table }; }
  keyOf(row) {
    const key = Object.fromEntries(this.source.keyColumns.map((k) => [k, row?.[k]]));
    return Object.values(key).some((v) => v === undefined || v === null) ? null : key;
  }

  async write(work) {
    this.busy = true; this.error = '';
    this.changed();
    let r;
    try { r = await work(); } catch (e) { r = { success: false, error: e.message }; }
    this.busy = false;
    // A view's INSTEAD OF trigger does the work, and SQLite then counts no rows.
    if (r?.success && r.affected === 0 && this.source.kind !== 'view') r = { success: false, error: 'No row was changed. It may have been changed or deleted by someone else.' };
    if (!r?.success) this.error = r?.error || 'The change was not saved.';
    this.changed();
    return !!r?.success;
  }

  /** `required` lists the fields the form insists on. */
  async save(required = []) {
    if (!this.dirty) return true;
    const stop = (why) => { this.error = why; this.changed(); return false; };
    if (!this.editable) return stop(this.whyReadOnly());
    const empty = required.filter((f) => [null, undefined, ''].includes(this.value(f)));
    if (empty.length) return stop(`Fill in: ${empty.join(', ')}`);
    if (await this.fire('beforeSave', { values: { ...this.draft }, adding: this.adding }) === false) return stop(this.error || 'A script stopped this record from being saved.');
    const conn = this.connection;
    if (!conn) return stop('This form has no connection.');
    // A production connection asks for its name once for each open form.
    if (!this.confirmed && !await confirmProduction(conn, `edit records in ${this.target().table}`)) return false;
    this.confirmed = true;
    const adding = this.adding;
    const values = { ...this.draft };        // after beforeSave, which may have changed it
    const at = this.position;
    const key = adding ? {} : this.keyOf(this.record);
    if (!key) return stop('This record has no key value, so it cannot be singled out to change.');
    const ok = await this.write(() => (adding
      ? this.api.insertRow(conn.id, { ...this.target(), values })
      : this.api.updateRow(conn.id, { ...this.target(), pk: key, changes: values })));
    if (!ok) return false;
    this.draft = {}; this.adding = false;
    // Read again: the database may have filled in defaults, keys or computed columns.
    const page = adding ? 0 : Math.floor(Math.max(0, at) / this.source.pageSize) * this.source.pageSize;
    if (await this.load(page)) {
      const wanted = { ...key, ...Object.fromEntries(Object.entries(values).filter(([k]) => this.source.keyColumns.includes(k))) };
      const again = this.rows.findIndex((r) => this.source.keyColumns.every((k) => k in wanted && String(r[k]) === String(wanted[k])));
      if (again > 0) { this.index = again; await this.moved(); }
    }
    await this.fire('afterSave', { adding, values });
    return true;
  }

  async remove() {
    if (this.adding) { this.cancel(); return true; }
    const conn = this.connection;
    const key = this.editable && this.record ? this.keyOf(this.record) : null;
    if (!conn || !key) { this.error = this.record ? this.whyReadOnly() : 'There is no record to delete.'; this.changed(); return false; }
    if (!await confirmProduction(conn, `delete a record from ${this.target().table}`)) return false;
    const at = this.position;
    if (!await this.write(() => this.api.deleteRow(conn.id, { ...this.target(), pk: key }))) return false;
    this.draft = {};
    await this.load(Math.floor(at / this.source.pageSize) * this.source.pageSize);
    if (this.total && at > 0) await this.go(Math.min(at, this.total - 1));
    return true;
  }

  /** Records supplied by a script. They live here only; nothing is written to the database. */
  async setRecords(rows) {
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new Error('Records must be a list of objects.');
    this.run += 1;
    Object.assign(this, { rows, columns: [...new Set(rows.slice(0, 200).flatMap(Object.keys))], total: rows.length, offset: 0, index: rows.length ? 0 : -1, draft: {}, adding: false, busy: false, error: '' });
    await this.moved();
  }

  /** Point the form at other data; used by scripts that change it in code. */
  async setSource(source) { this.source = { ...this.source, ...source }; this.filters = []; this.columns = []; return this.load(); }

  /** Choices for a combo box or list view: its enum, its fixed items, or its query. */
  async choices(control, enums = []) {
    const list = enums.find((e) => e.name === control.enumName);
    if (list) return list.items.map((i) => ({ value: i.value, label: i.name }));
    if (!control.listSql?.trim()) return control.items || [];
    const conn = this.connection;
    if (!conn) throw new Error('This list needs a connection.');
    const values = { ...this.record, ...this.parameters };
    const bound = bindParams(control.listSql, values, ddlKind(conn.type));
    const r = await this.api.executeQuery(conn.id, bound.sql, { params: bound.params, database: this.source.database });
    if (!r.success) throw new Error(r.error);
    const rows = (r.rows || []).slice(0, LIST_LIMIT);
    const [value, label] = Object.keys(rows[0] || {});
    return rows.map((row) => ({ value: row[value], label: String(row[label ?? value] ?? '') }));
  }

  close() { this.closed = true; this.listeners.clear(); for (const s of this.subs.values()) s.close(); }
}

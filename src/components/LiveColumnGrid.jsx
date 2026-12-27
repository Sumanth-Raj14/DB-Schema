import { useMemo, useState } from 'react';
import { AlertTriangle, Key, Link2, Search, Undo2, Trash2, Eye } from 'lucide-react';
import styles from './LiveColumnGrid.module.css';

/**
 * LiveColumnGrid — every column in the database, in one flat editable grid.
 *
 * The PLC lane has always had this: one spreadsheet of every field across every
 * measurement, searchable, with a warning chip and a counts bar. The per-table
 * editor answers "what is in this table"; this answers "where is that column",
 * which is the question you actually have in a database with 200 tables.
 *
 * Editing writes through the SAME draft map as the per-table editor, so the DDL
 * generator, the pending badges and the apply flow are all unchanged — a column
 * edited here is applied from its own table, and the table cell jumps there.
 *
 * Props:
 *   tables      [{ id, label, schema, isNew, isView, draft, original }]
 *   onSetCol    (tableId, colIndex, key, value) => void
 *   onDropCol   (tableId, colIndex, dropped) => void
 *   onOpenTable (tableId) => void
 *   pending     { [tableId]: number }
 *   typeOptions string[]  — datalist suggestions
 *   fkLabel     (originalTable, columnName) => string | null
 */
export default function LiveColumnGrid({
  tables, onSetCol, onDropCol, onOpenTable, pending = {}, typeOptions = [], fkLabel,
  onSelect, selected, properties,
}) {
  const [query, setQuery] = useState('');
  const [conflictsOnly, setConflictsOnly] = useState(false);

  // One flat row per column, carrying enough to edit it in place.
  const rows = useMemo(() => {
    const out = [];
    for (const t of tables) {
      (t.draft?.columns || []).forEach((c, i) => {
        out.push({
          key: `${t.id}::${c.originalName || c.name || i}::${i}`,
          tableId: t.id,
          table: t.label,
          schema: t.schema,
          isView: t.isView,
          isNew: t.isNew,
          index: i,
          col: c,
          fk: t.original ? fkLabel(t.original, c.originalName || c.name) : null,
        });
      });
    }
    return out;
  }, [tables, fkLabel]);

  /**
   * The database equivalent of the PLC lane's register-overlap warning: one
   * column name carrying different types in different tables. It is almost
   * always either a modelling mistake or a join waiting to fail.
   */
  const conflicts = useMemo(() => {
    const byName = new Map();
    for (const r of rows) {
      const name = String(r.col.name || '').toLowerCase();
      if (!name || r.col.dropped) continue;
      const type = String(r.col.type || '').toLowerCase().replace(/\s*\(.*\)$/, '');
      if (!byName.has(name)) byName.set(name, new Map());
      const types = byName.get(name);
      if (!types.has(type)) types.set(type, []);
      types.get(type).push(r.table);
    }
    const out = new Map();
    for (const [name, types] of byName) {
      if (types.size > 1) out.set(name, [...types.keys()]);
    }
    return out;
  }, [rows]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (conflictsOnly && !conflicts.has(String(r.col.name || '').toLowerCase())) return false;
      if (!q) return true;
      return `${r.table} ${r.col.name} ${r.col.type} ${r.fk || ''}`.toLowerCase().includes(q);
    });
  }, [rows, query, conflictsOnly, conflicts]);

  const stats = useMemo(() => ({
    tables: new Set(rows.filter((r) => !r.isView).map((r) => r.tableId)).size,
    views: new Set(rows.filter((r) => r.isView).map((r) => r.tableId)).size,
    pk: rows.filter((r) => r.col.isPk).length,
    fk: rows.filter((r) => r.fk).length,
    nullable: rows.filter((r) => r.col.nullable !== false).length,
    pending: Object.values(pending).reduce((a, b) => a + b, 0),
  }), [rows, pending]);

  return (
    <div className={styles.split}>
    <div className={styles.wrap}>
      <div className={styles.bar}>
        <span className={styles.title}>All columns</span>
        {conflicts.size > 0 && (
          <button
            type="button"
            className={`${styles.warn} ${conflictsOnly ? styles.warnOn : ''}`}
            onClick={() => setConflictsOnly((v) => !v)}
            title="One column name used with different types in different tables — click to show only those"
          >
            <AlertTriangle size={12} /> {conflicts.size} type conflict{conflicts.size === 1 ? '' : 's'}
          </button>
        )}
        <div className={styles.spacer} />
        <div className={styles.searchRow}>
          <Search size={13} className={styles.searchIcon} />
          <input
            className={styles.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search table, column, type…"
            aria-label="Search columns"
          />
        </div>
      </div>

      <datalist id="lcg-types">
        {typeOptions.map((t) => <option key={t} value={t} />)}
      </datalist>

      <div className={styles.gridWrap}>
        <table className={styles.grid}>
          <thead>
            <tr>
              <th className={styles.thNum}>#</th>
              <th className={styles.thTable}>Table</th>
              <th className={styles.thName}>Column</th>
              <th className={styles.thType}>Type</th>
              <th className={styles.thFlag}>Null</th>
              <th className={styles.thDefault}>Default</th>
              <th className={styles.thFlag}>PK</th>
              <th className={styles.thFk}>References</th>
              <th className={styles.thAct} />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td className={styles.empty} colSpan={9}>No columns match.</td></tr>
            )}
            {shown.map((r, n) => {
              const c = r.col;
              const locked = r.isView || c.dropped;
              const conflict = conflicts.get(String(c.name || '').toLowerCase());
              return (
                <tr
                  key={r.key}
                  className={`${c.dropped ? styles.rowDropped : ''} ${selected?.tableId === r.tableId && selected?.index === r.index ? styles.rowSelected : ''}`}
                  onClick={() => onSelect?.(r.tableId, r.index)}
                >
                  <td className={styles.num}>{n + 1}</td>
                  <td className={styles.tdTable}>
                    <button
                      type="button"
                      className={styles.tableBtn}
                      onClick={() => onOpenTable(r.tableId)}
                      title={`Open ${r.table} in the table editor`}
                    >
                      {r.isView && <Eye size={11} className={styles.viewIcon} />}
                      {r.table}
                    </button>
                    {pending[r.tableId] > 0 && <span className={styles.dot} title={`${pending[r.tableId]} pending change(s)`} />}
                  </td>
                  <td>
                    <input
                      className={styles.cell}
                      value={c.name}
                      disabled={locked}
                      onChange={(e) => onSetCol(r.tableId, r.index, 'name', e.target.value)}
                      aria-label={`Name of ${r.table}.${c.name}`}
                    />
                  </td>
                  <td>
                    <input
                      className={`${styles.cell} ${styles.mono} ${conflict ? styles.cellWarn : ''}`}
                      list="lcg-types"
                      value={c.type}
                      disabled={locked}
                      title={conflict ? `"${c.name}" is also ${conflict.filter((t) => t !== String(c.type || '').toLowerCase()).join(', ')} elsewhere` : undefined}
                      onChange={(e) => onSetCol(r.tableId, r.index, 'type', e.target.value)}
                      aria-label={`Type of ${r.table}.${c.name}`}
                    />
                  </td>
                  <td className={styles.tdFlag}>
                    <input
                      type="checkbox"
                      className={styles.check}
                      checked={c.nullable !== false}
                      disabled={locked}
                      title="Nullable"
                      onChange={(e) => onSetCol(r.tableId, r.index, 'nullable', e.target.checked)}
                      aria-label={`${r.table}.${c.name} nullable`}
                    />
                  </td>
                  <td className={styles.tdDim}>{c.default || ''}</td>
                  <td className={styles.tdFlag}>
                    {c.isPk ? <Key size={12} className={styles.pk} title="Primary key" /> : null}
                  </td>
                  <td className={styles.tdDim}>
                    {r.fk ? <span className={styles.fk}><Link2 size={11} /> {r.fk}</span> : null}
                  </td>
                  <td className={styles.tdAct}>
                    {!r.isView && (
                      <button
                        type="button"
                        className={styles.rowBtn}
                        onClick={() => onDropCol(r.tableId, r.index, !c.dropped)}
                        title={c.dropped ? 'Keep this column' : 'Drop this column'}
                      >
                        {c.dropped ? <Undo2 size={12} /> : <Trash2 size={12} />}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className={styles.status}>
        <span>Shown: <strong>{shown.length}</strong> of {rows.length} columns</span>
        <span>Tables: <strong>{stats.tables}</strong></span>
        {stats.views > 0 && <span>Views: <strong>{stats.views}</strong></span>}
        <span>PK: <strong>{stats.pk}</strong></span>
        <span>FK: <strong>{stats.fk}</strong></span>
        <span>Nullable: <strong>{stats.nullable}</strong></span>
        <span className={stats.pending ? styles.statusPending : undefined}>
          Pending: <strong>{stats.pending}</strong>
        </span>
        {stats.pending > 0 && <span className={styles.hint}>Open a table to review its DDL and apply.</span>}
      </div>
    </div>
    {properties}
    </div>
  );
}

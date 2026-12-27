import { Info, Key, Link2, Hash, TableProperties, Eye } from 'lucide-react';
import styles from './LiveProperties.module.css';

/**
 * LiveProperties — the Database lane's properties rail.
 *
 * The PLC lane has always had one: select a field, see everything about it.
 * This is the same panel over real SQL metadata — a column's type, flags, its
 * foreign key and the indexes it participates in, or the table's own summary
 * when no column is selected.
 *
 * Read-only by design: editing happens in the grid, which owns the draft and
 * the DDL. A panel that also edited would be a second path to the same change.
 *
 * Props:
 *   table    the introspected table (relational model), or null
 *   column   the draft column object, or null
 *   onOpenTable (tableName) => void   — follow a foreign key
 */
/** One label/value line. Hoisted: a component created during render remounts. */
function Row({ label, children }) {
  return (
    <div className={styles.row}>
      <span className={styles.label}>{label}</span>
      <span className={styles.value}>{children}</span>
    </div>
  );
}

export default function LiveProperties({ table, column, onOpenTable }) {
  if (!table && !column) {
    return (
      <aside className={styles.panel}>
        <div className={styles.head}>Properties</div>
        <div className={styles.empty}>
          <Info size={22} strokeWidth={1.5} />
          <div className={styles.emptyTitle}>Nothing selected</div>
          <p className={styles.emptyText}>Select a table or column to view its properties.</p>
        </div>
      </aside>
    );
  }

  // Which indexes and unique constraints this column takes part in.
  const name = column?.originalName || column?.name;
  const inIndexes = (table?.indexes || []).filter((ix) => (ix.columns || []).includes(name));
  const inUniques = (table?.uniques || []).filter((u) => (u.columns || []).includes(name));
  const fk = (table?.foreignKeys || []).find((f) => (f.columns || []).includes(name));

  return (
    <aside className={styles.panel}>
      <div className={styles.head}>Properties</div>

      {column ? (
        <div className={styles.body}>
          <div className={styles.titleRow}>
            <Hash size={13} className={styles.titleIcon} />
            <span className={styles.title}>{column.name || '(unnamed)'}</span>
          </div>
          <div className={styles.subtitle}>{table ? `${table.schema}.${table.name}` : 'new table'}</div>

          <div className={styles.section}>Column</div>
          <Row label="Type"><code>{column.type || '—'}</code></Row>
          <Row label="Nullable">{column.nullable === false ? 'No — NOT NULL' : 'Yes'}</Row>
          <Row label="Default">{column.default ? <code>{column.default}</code> : <span className={styles.dim}>none</span>}</Row>
          {column.originalName && column.originalName !== column.name && (
            <Row label="Renamed from"><code>{column.originalName}</code></Row>
          )}
          {column.dropped && <Row label="Pending"><span className={styles.danger}>marked for DROP</span></Row>}

          <div className={styles.section}>Keys &amp; constraints</div>
          <div className={styles.flags}>
            {column.isPk && <span className={`${styles.flag} ${styles.flagPk}`}><Key size={10} /> PRIMARY KEY</span>}
            {fk && <span className={`${styles.flag} ${styles.flagFk}`}><Link2 size={10} /> FOREIGN KEY</span>}
            {inUniques.length > 0 && <span className={styles.flag}>UNIQUE</span>}
            {column.isAutoIncrement && <span className={styles.flag}>AUTO-INCREMENT</span>}
            {!column.isPk && !fk && !inUniques.length && !column.isAutoIncrement && (
              <span className={styles.dim}>No key or constraint on this column.</span>
            )}
          </div>

          {fk && (
            <Row label="References">
              <button type="button" className={styles.link} onClick={() => onOpenTable?.(fk.refTable)}>
                {fk.refTable}({(fk.refColumns || []).join(', ')})
              </button>
            </Row>
          )}
          {fk?.onDelete && <Row label="On delete">{fk.onDelete}</Row>}
          {fk?.onUpdate && <Row label="On update">{fk.onUpdate}</Row>}

          <div className={styles.section}>Indexes</div>
          {inIndexes.length === 0
            ? <div className={styles.dim}>Not indexed.</div>
            : inIndexes.map((ix) => (
              <Row key={ix.name} label={ix.unique ? 'Unique index' : 'Index'}>
                <code>{ix.name}</code>
                <span className={styles.dim}> ({(ix.columns || []).join(', ')})</span>
              </Row>
            ))}

          {column.comment && (
            <>
              <div className={styles.section}>Comment</div>
              <p className={styles.comment}>{column.comment}</p>
            </>
          )}
        </div>
      ) : (
        <div className={styles.body}>
          <div className={styles.titleRow}>
            {table.kind && table.kind !== 'table'
              ? <Eye size={13} className={styles.titleIcon} />
              : <TableProperties size={13} className={styles.titleIcon} />}
            <span className={styles.title}>{table.name}</span>
          </div>
          <div className={styles.subtitle}>{table.schema}</div>

          <div className={styles.section}>Table</div>
          <Row label="Kind">{table.kind && table.kind !== 'table' ? 'View (read-only)' : 'Table'}</Row>
          <Row label="Columns">{(table.columns || []).length}</Row>
          {table.rowCount != null && <Row label="Rows">{table.rowCount.toLocaleString()}</Row>}
          <Row label="Primary key">
            {(table.primaryKey || []).length
              ? <code>{table.primaryKey.join(', ')}</code>
              : <span className={styles.warn}>none — rows are read-only in the grid</span>}
          </Row>
          <Row label="Foreign keys">{(table.foreignKeys || []).length}</Row>
          <Row label="Indexes">{(table.indexes || []).length}</Row>
          <Row label="Unique">{(table.uniques || []).length}</Row>
          <Row label="Checks">{(table.checks || []).length}</Row>

          {(table.foreignKeys || []).length > 0 && (
            <>
              <div className={styles.section}>References</div>
              {table.foreignKeys.map((f, i) => (
                <Row key={i} label={(f.columns || []).join(', ')}>
                  <button type="button" className={styles.link} onClick={() => onOpenTable?.(f.refTable)}>
                    {f.refTable}({(f.refColumns || []).join(', ')})
                  </button>
                </Row>
              ))}
            </>
          )}

          {table.comment && (
            <>
              <div className={styles.section}>Comment</div>
              <p className={styles.comment}>{table.comment}</p>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

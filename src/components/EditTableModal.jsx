import React, { useState, useMemo, useEffect } from 'react';
import { X, Plus, Trash2, Copy, KeyRound, Play, Loader2, Link2 } from 'lucide-react';
import { diffTableToDDL, dropForeignKeyDDL, createTableDDL, createIndexDDL, canAlter, sqliteRebuildChange } from '../utils/ddlGenerate';
import { applyMigration, confirmTarget } from '../utils/applyMigration';
import { api } from '../utils/api';
import { backdrop } from '../utils/backdrop';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * EditTableModal — create or edit a table's structure in the diagram and preview
 * the resulting DDL (CREATE TABLE in create mode, ALTER … in edit mode). The
 * migration is shown for review; Apply runs it (requires server write mode).
 *
 * Props: table (relational Table), dialect (engine), connectionId, onClose, toast,
 *        create (boolean — CREATE TABLE instead of diff-to-ALTER)
 */
export default function EditTableModal({ table, dialect, connectionId, onClose, toast, create = false }) {
  const [confirmApply, setConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);
  const [name, setName] = useState(table.name);
  const [columns, setColumns] = useState(
    table.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable !== false, isPk: c.isPk, originalName: create ? undefined : c.name }))
  );
  const [droppedFks, setDroppedFks] = useState(() => new Set());
  const [indexes, setIndexes] = useState([]); // [{ name, columns:[colName], unique }]

  const before = useMemo(
    // With the schema: a bare name alters whichever table of that name the server finds first.
    // The key and the indexes (PostgreSQL drops a key by name) are what make a key change possible.
    () => ({ schema: table.schema, name: table.name, primaryKey: table.primaryKey || [], indexes: table.indexes, columns: table.columns.map((c) => ({ ...c, nullable: c.nullable !== false })) }),
    [table]
  );
  const altered = useMemo(() => {
    const stmts = [];
    if (create) {
      // Create mode: CREATE TABLE with an inline PRIMARY KEY from the PK toggles.
      if (!name.trim() || columns.length === 0) return [];
      const primaryKey = columns.filter((c) => c.isPk && c.name.trim()).map((c) => c.name);
      stmts.push(createTableDDL(
        { name, columns: columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, default: c.default })), primaryKey },
        dialect,
      ));
    } else {
      stmts.push(...diffTableToDDL(before, { name, columns }, dialect));
      (table.foreignKeys || []).forEach((fk) => {
        if (droppedFks.has(fk.name)) stmts.push(dropForeignKeyDDL({ fromSchema: before.schema, fromTable: name, name: fk.name }, dialect));
      });
    }
    // Index definitions apply in both modes (skipped when they have no columns).
    if (name.trim()) {
      indexes.forEach((ix) => {
        const s = createIndexDDL(name, { name: ix.name, columns: ix.columns, unique: ix.unique }, dialect, create ? '' : before.schema);
        if (s) stmts.push(s);
      });
    }
    return stmts;
  }, [create, before, name, columns, droppedFks, table, dialect, indexes]);

  // SQLite cannot ALTER a key: the server writes the table rebuild, shown before it runs.
  const rebuild = useMemo(
    () => (!create && dialect === 'sqlite' ? sqliteRebuildChange(before, { name, columns }) : null),
    [create, dialect, before, name, columns],
  );
  const mixed = !!rebuild && (rebuild.mixed || droppedFks.size > 0 || indexes.some((ix) => ix.columns.length));
  const rebuildKey = rebuild && !mixed && connectionId != null ? JSON.stringify(rebuild.change) : null;
  const [plan, setPlan] = useState(null); // { key, statements | error }
  useEffect(() => {
    if (!rebuildKey) return undefined;
    let off = false;
    api.sqliteRebuild({ connectionId, ...JSON.parse(rebuildKey) })
      .then((r) => { if (!off) setPlan({ key: rebuildKey, statements: r.success ? r.statements : null, error: r.error }); })
      .catch((err) => { if (!off) setPlan({ key: rebuildKey, error: err.message }); });
    return () => { off = true; };
  }, [rebuildKey, connectionId]);
  const planned = plan && plan.key === rebuildKey ? plan : null;

  const ddl = useMemo(() => {
    if (!rebuild) return altered;
    if (mixed) return ['-- On SQLite a default or primary key change rebuilds the table by itself. Apply the other changes first, or undo them.'];
    if (planned?.statements) return planned.statements.map((s) => `${s};`);
    return [planned?.error ? `-- ${planned.error}` : '-- Reading the table…'];
  }, [rebuild, mixed, altered, planned]);
  // Only comments, or a rebuild not read yet: nothing to run.
  const canApply = rebuild ? !!planned?.statements : ddl.length > 0;

  const update = (i, field, value) => setColumns((cols) => cols.map((c, j) => (j === i ? { ...c, [field]: value } : c)));
  // A key column cannot be empty, so ticking it also sets NN, where it can be seen.
  const togglePk = (i) => setColumns((cols) => cols.map((c, j) => (j === i ? { ...c, isPk: !c.isPk, ...(c.isPk ? {} : { nullable: false }) } : c)));
  const keyToggle = create || canAlter(dialect).key;
  const addColumn = () => setColumns((cols) => [...cols, { name: `column_${cols.length + 1}`, type: 'text', nullable: true }]);
  const removeColumn = (i) => setColumns((cols) => cols.filter((_, j) => j !== i));

  const addIndex = () => setIndexes((ix) => [...ix, { name: '', columns: [], unique: false }]);
  const removeIndex = (i) => setIndexes((ix) => ix.filter((_, j) => j !== i));
  const setIndexField = (i, field, value) => setIndexes((ix) => ix.map((x, j) => (j === i ? { ...x, [field]: value } : x)));
  const toggleIndexCol = (i, col) => setIndexes((ix) => ix.map((x, j) => {
    if (j !== i) return x;
    return { ...x, columns: x.columns.includes(col) ? x.columns.filter((c) => c !== col) : [...x.columns, col] };
  }));

  const copy = () => navigator.clipboard?.writeText(ddl.join('\n')).then(
    () => toast?.('Migration SQL copied', 'success'), () => toast?.('Clipboard unavailable', 'error'));

  const doApply = async () => {
    if (!confirmApply) { setConfirmApply(true); return; }
    setApplying(true);
    try {
      if (rebuild) {
        if (!await confirmTarget(connectionId, planned.statements.length, toast)) return;
        // One request, never split; the server refuses if the table no longer matches the preview.
        const res = await api.sqliteRebuild({ connectionId, ...rebuild.change, apply: true, expected: planned.statements });
        if (!res.success) { toast?.(res.error || 'Apply failed', res.code === 'READ_ONLY' ? 'warn' : 'error'); return; }
        toast?.(`Applied ${planned.statements.length} statement${planned.statements.length !== 1 ? 's' : ''}`, 'success');
        onClose();
        return;
      }
      const res = await applyMigration(connectionId, ddl.join('\n'), toast);
      if (res.ok) onClose();
    } catch (e) {
      toast?.(e.message, 'error');
    } finally {
      setApplying(false);
      setConfirmApply(false);
    }
  };
  // While it applies the window stays, or a failure goes unnoticed.
  const close = () => { if (!applying) onClose(); };

  return (
    <div className={styles.overlay} {...backdrop(close)}>
      <div className={styles.modal} {...dialog} aria-label={create ? 'New table' : 'Edit table'}>
        <div className={styles.header}>
          <span className={styles.title}>{create ? 'New table' : 'Edit table'}</span>
          <button data-dialog-close className={styles.closeBtn} onClick={close} disabled={applying} aria-label="Close"><X size={16} /></button>
        </div>

        <div className={styles.body}>
          <label className={styles.fieldLabel}>Table name</label>
          <input className={styles.input} value={name} onChange={(e) => setName(e.target.value)} />

          <div className={styles.colsHead}>
            <label className={styles.fieldLabel}>Columns</label>
            <button className={styles.addBtn} onClick={addColumn}><Plus size={13} /> Add column</button>
          </div>
          <div className={styles.cols}>
            {columns.map((c, i) => (
              <div key={i} className={styles.colRow}>
                {keyToggle ? (
                  <button
                    type="button"
                    className={styles.pkToggle}
                    onClick={() => togglePk(i)}
                    title={c.isPk ? 'Primary key — click to unset' : 'Set as primary key'}
                  >
                    <KeyRound size={12} className={c.isPk ? styles.pkIcon : styles.pkIconOff} />
                  </button>
                ) : (
                  c.isPk ? <KeyRound size={12} className={styles.pkIcon} /> : <span className={styles.pkSpace} />
                )}
                <input className={styles.colName} value={c.name} onChange={(e) => update(i, 'name', e.target.value)} placeholder="name" />
                <input className={styles.colType} value={c.type} onChange={(e) => update(i, 'type', e.target.value)} placeholder="type" />
                <label className={styles.nnLabel} title="Not null">
                  <input type="checkbox" checked={!c.nullable} onChange={(e) => update(i, 'nullable', !e.target.checked)} /> NN
                </label>
                <button className={styles.delBtn} onClick={() => removeColumn(i)} title="Drop column"><Trash2 size={13} /></button>
              </div>
            ))}
          </div>

          {(table.foreignKeys || []).length > 0 && (
            <>
              <label className={[styles.fieldLabel, 'u-margin-top-4px'].filter(Boolean).join(' ')}>Foreign keys</label>
              <div className={[styles.cols, 'u-margin-bottom-16px'].filter(Boolean).join(' ')}>
                {table.foreignKeys.map((fk) => {
                  const dropped = droppedFks.has(fk.name);
                  return (
                    <div key={fk.name} className={styles.colRow} style={{ opacity: dropped ? 0.5 : 1 }}>
                      <Link2 size={12} className={styles.pkIcon} style={{ color: '#f472b6' }} />
                      <span style={{ flex: 1, fontSize: 12, textDecoration: dropped ? 'line-through' : 'none' }}>
                        {fk.columns.join(', ')} → {fk.refTable}({fk.refColumns.join(', ')})
                      </span>
                      <button className={styles.delBtn} title={dropped ? 'Keep' : 'Drop foreign key'}
                        onClick={() => setDroppedFks((s) => { const n = new Set(s); n.has(fk.name) ? n.delete(fk.name) : n.add(fk.name); return n; })}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <div className={styles.colsHead}>
            <label className={styles.fieldLabel}>Indexes</label>
            <button className={styles.addBtn} onClick={addIndex} disabled={columns.length === 0}><Plus size={13} /> Add index</button>
          </div>
          <div className={[styles.cols, 'u-margin-bottom-16px'].filter(Boolean).join(' ')}>
            {indexes.length === 0 && <div className={[styles.fieldLabel, 'u-opacity-0p55'].filter(Boolean).join(' ')}>No indexes defined.</div>}
            {indexes.map((ix, i) => (
              <div key={i} className={[styles.colRow, 'u-flex-wrap-wrap u-align-items-center'].filter(Boolean).join(' ')}>
                <input
                  className={[styles.colName, 'u-flex-0-0-150px'].filter(Boolean).join(' ')}
                  value={ix.name}
                  onChange={(e) => setIndexField(i, 'name', e.target.value)}
                  placeholder={`idx_${name}_…`}
                />
                <label className={styles.nnLabel} title="Unique index">
                  <input type="checkbox" checked={ix.unique} onChange={(e) => setIndexField(i, 'unique', e.target.checked)} /> UQ
                </label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1 }}>
                  {columns.filter((c) => c.name.trim()).map((c) => (
                    <label key={c.name} className="u-font-size-11px u-display-inline-flex u-gap-3px u-align-items-center u-cursor-pointer">
                      <input type="checkbox" checked={ix.columns.includes(c.name)} onChange={() => toggleIndexCol(i, c.name)} /> {c.name}
                    </label>
                  ))}
                </div>
                <button className={styles.delBtn} onClick={() => removeIndex(i)} title="Remove index"><Trash2 size={13} /></button>
              </div>
            ))}
          </div>

          <div className={styles.ddlHead}>
            <label className={styles.fieldLabel}>Migration preview ({dialect})</label>
            <div className={styles.ddlActions}>
              <button className={styles.copyBtn} onClick={copy} disabled={ddl.length === 0}><Copy size={12} /> Copy</button>
              {connectionId != null && (
                <button className={`${styles.applyBtn} ${confirmApply ? styles.applyConfirm : ''}`} onClick={doApply} disabled={!canApply || applying}>
                  {applying ? <Loader2 size={12} className={styles.spin} /> : <Play size={12} />}
                  {applying ? 'Applying…' : confirmApply ? 'Confirm apply' : 'Apply'}
                </button>
              )}
            </div>
          </div>
          <pre className={styles.ddl}>{ddl.length ? ddl.join('\n') : '-- No changes yet. Edit the table above to generate ALTER statements.'}</pre>
          <div className={styles.note}>Applying runs this migration against the database (requires write mode). Otherwise copy and run it yourself.</div>
        </div>
      </div>
    </div>
  );
}

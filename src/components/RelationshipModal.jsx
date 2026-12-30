import React, { useState, useMemo } from 'react';
import { X, ArrowRight, Copy, Link2, Play, Loader2, Plus, Trash2 } from 'lucide-react';
import { foreignKeyDDL } from '../utils/ddlGenerate';
import { applyMigration } from '../utils/applyMigration';
import styles from './EditTableModal.module.css';

const ACTIONS = ['', 'CASCADE', 'SET NULL', 'SET DEFAULT', 'RESTRICT', 'NO ACTION'];

/**
 * RelationshipModal — confirm a new foreign key created by dragging between
 * tables in the ER diagram, and preview the ADD CONSTRAINT migration.
 * Never applies automatically (unless the user clicks Apply, task-gated).
 *
 * Props: fromTable (Table), toTable (Table), initialFromColumn, dialect, onClose, toast
 */
export default function RelationshipModal({ fromTable, toTable, initialFromColumn, dialect, connectionId, onClose, toast }) {
  const [pairs, setPairs] = useState([{
    from: initialFromColumn || fromTable.columns[0]?.name || '',
    to: toTable.primaryKey?.[0] || toTable.columns[0]?.name || '',
  }]);
  const [onDelete, setOnDelete] = useState('');
  const [onUpdate, setOnUpdate] = useState('');
  const [confirmApply, setConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);

  const setPair = (i, side, val) => setPairs((ps) => ps.map((p, j) => (j === i ? { ...p, [side]: val } : p)));
  const addPair = () => setPairs((ps) => [...ps, { from: fromTable.columns[0]?.name || '', to: toTable.columns[0]?.name || '' }]);
  const removePair = (i) => setPairs((ps) => (ps.length > 1 ? ps.filter((_, j) => j !== i) : ps));

  const sql = useMemo(() => foreignKeyDDL(
    // With their schemas: a bare name means whichever table of that name the server finds first.
    { fromSchema: fromTable.schema, fromTable: fromTable.name, fromColumns: pairs.map((p) => p.from), toSchema: toTable.schema, toTable: toTable.name, toColumns: pairs.map((p) => p.to), onDelete: onDelete || undefined, onUpdate: onUpdate || undefined },
    dialect
  ), [fromTable, toTable, pairs, onDelete, onUpdate, dialect]);

  const copy = () => navigator.clipboard?.writeText(sql).then(
    () => toast?.('Foreign key SQL copied', 'success'), () => toast?.('Clipboard unavailable', 'error'));

  const isComment = sql.trim().startsWith('--');
  const doApply = async () => {
    if (!confirmApply) { setConfirmApply(true); return; }
    setApplying(true);
    const res = await applyMigration(connectionId, sql, toast);
    setApplying(false); setConfirmApply(false);
    if (res.ok) onClose();
  };

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} style={{ width: 540 }}>
        <div className={styles.header}>
          <span className={styles.title}><Link2 size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />New relationship</span>
          <button className={styles.closeBtn} onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <div className={styles.relHead}>
            <label className={styles.fieldLabel} style={{ flex: 1 }}>{fromTable.name}</label>
            <span style={{ width: 18 }} />
            <label className={styles.fieldLabel} style={{ flex: 1 }}>{toTable.name}</label>
            <button className={styles.copyBtn} onClick={addPair} title="Add column pair (composite key)"><Plus size={12} /></button>
          </div>
          {pairs.map((pr, i) => (
            <div key={i} className={styles.relRow} style={{ marginBottom: 8 }}>
              <select className={styles.input} style={{ flex: 1, marginBottom: 0 }} value={pr.from} onChange={(e) => setPair(i, 'from', e.target.value)}>
                {fromTable.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
              <ArrowRight size={16} className={styles.relArrow} style={{ marginBottom: 0 }} />
              <select className={styles.input} style={{ flex: 1, marginBottom: 0 }} value={pr.to} onChange={(e) => setPair(i, 'to', e.target.value)}>
                {toTable.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
              <button className={styles.delBtn} onClick={() => removePair(i)} disabled={pairs.length === 1} title="Remove pair"><Trash2 size={12} /></button>
            </div>
          ))}

          <div className={styles.relRow}>
            <div className={styles.relCol}>
              <label className={styles.fieldLabel}>On delete</label>
              <select className={styles.input} value={onDelete} onChange={(e) => setOnDelete(e.target.value)}>
                {ACTIONS.map((a) => <option key={a} value={a}>{a || '(default)'}</option>)}
              </select>
            </div>
            <span style={{ width: 18 }} />
            <div className={styles.relCol}>
              <label className={styles.fieldLabel}>On update</label>
              <select className={styles.input} value={onUpdate} onChange={(e) => setOnUpdate(e.target.value)}>
                {ACTIONS.map((a) => <option key={a} value={a}>{a || '(default)'}</option>)}
              </select>
            </div>
          </div>

          <div className={styles.ddlHead}>
            <label className={styles.fieldLabel}>Migration preview ({dialect})</label>
            <div className={styles.ddlActions}>
              <button className={styles.copyBtn} onClick={copy}><Copy size={12} /> Copy</button>
              {connectionId != null && !isComment && (
                <button className={`${styles.applyBtn} ${confirmApply ? styles.applyConfirm : ''}`} onClick={doApply} disabled={applying}>
                  {applying ? <Loader2 size={12} className={styles.spin} /> : <Play size={12} />}
                  {applying ? 'Applying…' : confirmApply ? 'Confirm apply' : 'Apply'}
                </button>
              )}
            </div>
          </div>
          <pre className={styles.ddl}>{sql}</pre>
          <div className={styles.note}>Applying runs this against the database (requires write mode). Otherwise copy and run it yourself.</div>
        </div>
      </div>
    </div>
  );
}

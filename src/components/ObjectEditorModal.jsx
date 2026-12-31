import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X, Eye, FunctionSquare, Zap, Hash, Plus, Trash2, Play, Loader2, AlertTriangle, RefreshCw,
} from 'lucide-react';
import { api } from '../utils/api';
import { backdrop } from '../utils/backdrop';
import {
  replaceSql, dropSql, wrapView, supportedTypes, replaceMode, sourceSql, createSequenceSql,
  alterSequenceSql,
  ddlKind, objectsFromSchema, pickSource,
} from '../utils/objectDdl';
import DropImpact from './DropImpact';
import styles from './ObjectEditorModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

/**
 * ObjectEditorModal — edit the objects that are not tables.
 *
 * Tables had a full live editor. Views, functions, procedures, triggers and
 * sequences were visible and read-only: you could see a definition and could do
 * nothing with it. This closes that, and the one thing it must never do is hide
 * what it is about to run — replacing an object is a DROP on several engines,
 * and a DROP loses the privileges granted on it. So the statements are always
 * shown, and a destructive plan says so before you press the button.
 */

const ICONS = {
  view: Eye, function: FunctionSquare, procedure: FunctionSquare, trigger: Zap, sequence: Hash,
};

export default function ObjectEditorModal({ open, onClose, connection, database, schema, toast, onApplied }) {
  const kind = ddlKind(connection?.type);
  const objects = useMemo(() => objectsFromSchema(schema), [schema]);
  const types = useMemo(() => supportedTypes(kind), [kind]);

  const [selected, setSelected] = useState(null);   // the object being edited
  const [draft, setDraft] = useState('');
  const [loadingSrc, setLoadingSrc] = useState(false);
  const [plan, setPlan] = useState(null);           // { statements, destructive, warning }
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState([]);
  const [creating, setCreating] = useState(null);   // the type of a new object
  const [newName, setNewName] = useState('');
  const [triggerTable, setTriggerTable] = useState('');
  const [confirmDrop, setConfirmDrop] = useState('');
  const [seqStart, setSeqStart] = useState('');   // text of the two sequence boxes
  const [seqStep, setSeqStep] = useState('');

  const connId = connection?.id;
  const exec = useCallback(
    (sql, write) => api.executeQuery(connId, sql, { allowWrite: !!write, ...(database ? { database } : {}) }),
    [connId, database],
  );

  /** Pull the current source. Introspection's copy is often truncated or empty. */
  const openObject = useCallback(async (obj) => {
    setSelected(obj);
    setPlan(null); setResults([]); setConfirmDrop(''); setCreating(null);
    setTriggerTable(obj.table || '');
    setSeqStart(''); setSeqStep('');
    setDraft(obj.definition || '');

    const q = sourceSql(kind, obj);
    if (!q) return;
    setLoadingSrc(true);
    try {
      const r = await exec(q, false);
      if (r.success && r.rows?.length) {
        // Oracle splits a routine across one row per line; MySQL's SHOW CREATE
        // puts the statement in a column whose name varies by object type.
        const text = r.rows.length > 1 && r.rows[0].src !== undefined
          ? r.rows.map((x) => x.src).join('')
          : pickSource(r.rows[0]);
        if (text) setDraft(String(text));
      }
    } catch { /* fall back to the introspected copy already in the box */ } finally {
      setLoadingSrc(false);
    }
  }, [kind, exec]);

  useEffect(() => { if (!open) { setSelected(null); setPlan(null); setResults([]); } }, [open]);

  /** Build the plan without running it. */
  const review = () => {
    setResults([]);
    try {
      const obj = selected || { type: creating, name: newName.trim(), schema: null };
      if (!obj.name) throw new Error('Give the object a name.');

      let definition = draft;
      // A Postgres view comes back as a bare SELECT, so it needs the CREATE
      // clause built around it; wrapView leaves a complete statement alone.
      if (obj.type === 'view') {
        definition = wrapView(kind, { schema: obj.schema, name: obj.name, body: draft });
      }
      setPlan(replaceSql(kind, {
        type: obj.type, schema: obj.schema, name: obj.name,
        table: triggerTable || obj.table, definition,
      }));
    } catch (e) {
      toast?.(e.message, 'error');
      setPlan(null);
    }
  };

  const reviewDrop = async () => {
    setResults([]);
    try {
      const stmt = dropSql(kind, {
        type: selected.type, schema: selected.schema, name: selected.name, table: triggerTable || selected.table,
      });
      // Ask what else breaks BEFORE showing the confirm. "This removes the
      // object permanently" is true of a leaf view and of the table four other
      // views are built on, and those are not the same decision.
      let impact = null;
      try {
        impact = await api.objectDependencies(connId, {
          database, schema: selected.schema, name: selected.name,
        });
      } catch { /* the drop is still allowed; DropImpact says it was not checked */ }

      setPlan({
        statements: [stmt], destructive: true, isDrop: true,
        warning: 'This removes the object permanently.', impact,
      });
    } catch (e) { toast?.(e.message, 'error'); }
  };

  /** Run the plan, stopping at the first failure. */
  const runPlan = async () => {
    if (!plan) return;
    setRunning(true);
    const out = [];
    try {
      if (!await confirmTarget(connId, plan.statements.length, toast)) return;
      for (const sql of plan.statements) {
        // Sequential on purpose: the DROP must complete before the CREATE, and
        // a failure must stop everything after it.
        // A request that never answers is a failed statement too, not a silent one.
        const r = await exec(sql, true).catch((e) => ({ success: false, error: e.message }));
        out.push({ sql, ok: !!r.success, error: r.error || null });
        if (!r.success) break;
      }
      setResults(out);
      const failed = out.find((x) => !x.ok);
      if (failed) {
        toast?.(failed.error || 'The statement failed.', 'error');
      } else {
        toast?.(plan.isDrop ? `Dropped ${selected.name}` : `Applied to ${selected?.name || newName}`, 'success');
        setPlan(null);
        onApplied?.();
        if (plan.isDrop) { setSelected(null); setDraft(''); }
      }
    } finally {
      setRunning(false);
    }
  };

  const startNew = (type) => {
    setCreating(type); setSelected(null); setPlan(null); setResults([]); setNewName(''); setTriggerTable('');
    setSeqStart('1'); setSeqStep('1');
    setDraft(type === 'view' ? 'SELECT 1 AS example'
      : type === 'sequence' ? ''
        : `-- write the full CREATE ${type.toUpperCase()} statement here`);
  };

  const createSequence = () => {
    try {
      setPlan({
        statements: [createSequenceSql(kind, { name: newName.trim(), start: seqStart || 1, increment: seqStep || 1 })],
        destructive: false, warning: '',
      });
    } catch (e) { toast?.(e.message, 'error'); }
  };

  const alterSequence = () => {
    setResults([]);
    try {
      setPlan({
        statements: [alterSequenceSql(kind, {
          schema: selected.schema, name: selected.name, restartWith: seqStart, increment: seqStep,
        })],
        destructive: !!seqStart,
        warning: seqStart ? 'Restarting a sequence can hand out numbers that are already in use.' : '',
      });
    } catch (e) { toast?.(e.message, 'error'); setPlan(null); }
  };

  const needsTable = kind === 'postgres' && (selected?.type === 'trigger' || creating === 'trigger');
  const dropReady = !plan?.isDrop || confirmDrop === selected?.name;

  if (!open) return null;
  // While the statements run the window stays, or a failure goes unnoticed.
  const close = () => { if (!running) onClose(); };

  if (!types.length) {
    return (
      <div className={styles.backdrop} {...backdrop(onClose)}>
        <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Objects">
          <div className={styles.head}>
            <h2 className={styles.title}>Objects</h2>
            <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
          </div>
          <div className={styles.empty}>
            {connection?.type} has no views, routines, triggers or sequences to edit.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.backdrop} {...backdrop(close)}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Database objects">
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}>Views, routines &amp; sequences</h2>
            <p className={styles.sub}>
              {objects.length} object{objects.length === 1 ? '' : 's'} on <strong>{connection?.name}</strong>.
              Every change is shown as SQL before it runs.
            </p>
          </div>
          <button data-dialog-close className={styles.iconBtn} onClick={close} disabled={running} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={styles.body}>
          <div className={styles.side}>
            <div className={styles.newRow}>
              {types.map((t) => (
                <button key={t} className={styles.newBtn} onClick={() => startNew(t)} title={`New ${t}`}>
                  <Plus size={11} /> {t}
                </button>
              ))}
            </div>
            <div className={styles.list}>
              {objects.map((o) => {
                const Icon = ICONS[o.type] || Eye;
                const on = selected?.name === o.name && selected?.type === o.type;
                return (
                  <button
                    key={`${o.type}:${o.schema || ''}.${o.name}`}
                    className={`${styles.objRow} ${on ? styles.objOn : ''}`}
                    onClick={() => openObject(o)}
                  >
                    <Icon size={12} className={styles.objIcon} />
                    <span className={styles.objName}>{o.name}</span>
                    <span className={styles.objType}>{o.type}</span>
                  </button>
                );
              })}
              {!objects.length && <div className={styles.empty}>No editable objects found.</div>}
            </div>
          </div>

          <div className={styles.main}>
            {!selected && !creating && (
              <div className={styles.empty}>Pick an object to edit it, or create a new one.</div>
            )}

            {(selected || creating) && (
              <>
                <div className={styles.editHead}>
                  {creating ? (
                    <>
                      <span className={styles.badge}>new {creating}</span>
                      <input
                        className={styles.input}
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="name"
                        aria-label="Object name"
                      />
                    </>
                  ) : (
                    <>
                      <span className={styles.badge}>{selected.type}</span>
                      <code className={styles.objPath}>
                        {selected.schema ? `${selected.schema}.` : ''}{selected.name}
                      </code>
                      <span className={styles.mode}>
                        {replaceMode(kind, selected.type) === 'recreate'
                          ? 'drop + create'
                          : replaceMode(kind, selected.type) === 'alter' ? 'create or alter' : 'create or replace'}
                      </span>
                      {loadingSrc && <Loader2 size={13} className={styles.spin} />}
                    </>
                  )}
                </div>

                {needsTable && (
                  <input
                    className={styles.input}
                    value={triggerTable}
                    onChange={(e) => setTriggerTable(e.target.value)}
                    placeholder="table the trigger is on (required on PostgreSQL)"
                    aria-label="Trigger table"
                  />
                )}

                {(creating === 'sequence' || selected?.type === 'sequence') ? (
                  <div className={styles.seqNote}>
                    <div className={styles.confirmRow}>
                      {creating ? 'Start with' : 'Restart with'}
                      <input
                        type="number" step="1" className={styles.input} value={seqStart}
                        onChange={(e) => { setSeqStart(e.target.value); setPlan(null); }}
                        aria-label={creating ? 'Start with' : 'Restart with'}
                      />
                      Increment by
                      <input
                        type="number" step="1" className={styles.input} value={seqStep}
                        onChange={(e) => { setSeqStep(e.target.value); setPlan(null); }}
                        aria-label="Increment by"
                      />
                    </div>
                    {!creating && <p>Leave a box empty to keep what the sequence has now.</p>}
                  </div>
                ) : (
                  <textarea
                    className={styles.editor}
                    value={draft}
                    onChange={(e) => { setDraft(e.target.value); setPlan(null); }}
                    spellCheck={false}
                    aria-label="Object definition"
                  />
                )}

                <div className={styles.actions}>
                  {creating === 'sequence' ? (
                    <button className={styles.btn} disabled={!newName.trim()} onClick={createSequence}>
                      Review CREATE SEQUENCE
                    </button>
                  ) : (
                    <button
                      className={styles.btn}
                      disabled={selected?.type === 'sequence' && !seqStart && !seqStep}
                      onClick={selected?.type === 'sequence' ? alterSequence : review}
                    >
                      Review changes
                    </button>
                  )}
                  {selected && (
                    <button className={styles.btnDanger} onClick={reviewDrop}>
                      <Trash2 size={13} /> Drop
                    </button>
                  )}
                  {selected && (
                    <button className={styles.btnGhost} onClick={() => openObject(selected)} title="Reload the source">
                      <RefreshCw size={13} /> Revert
                    </button>
                  )}
                </div>

                {plan && (
                  <div className={styles.plan}>
                    {plan.destructive && (
                      <div className={styles.warn}>
                        <AlertTriangle size={14} /> {plan.warning}
                      </div>
                    )}
                    {plan.isDrop && <DropImpact impact={plan.impact} />}
                    {plan.statements.map((s, i) => (
                      <pre key={i} className={styles.sql}>{s}</pre>
                    ))}
                    {plan.isDrop && (
                      <div className={styles.confirmRow}>
                        Type <code>{selected.name}</code> to confirm:
                        <input
                          className={styles.input}
                          value={confirmDrop}
                          onChange={(e) => setConfirmDrop(e.target.value)}
                          aria-label="Confirm object name"
                        />
                      </div>
                    )}
                    <div className={styles.actions}>
                      <button
                        className={plan.destructive ? styles.btnDanger : styles.btn}
                        disabled={running || !dropReady}
                        onClick={runPlan}
                      >
                        {running ? <Loader2 size={13} className={styles.spin} /> : <Play size={13} />}
                        {running ? 'Running…' : `Run ${plan.statements.length} statement${plan.statements.length === 1 ? '' : 's'}`}
                      </button>
                      <button className={styles.btnGhost} onClick={() => setPlan(null)}>Cancel</button>
                    </div>
                  </div>
                )}

                {!!results.length && (
                  <div className={styles.results}>
                    {results.map((r, i) => (
                      <div key={i} className={r.ok ? styles.resOk : styles.resErr}>
                        {r.ok ? 'ok' : 'failed'} — <code>{r.sql.slice(0, 90)}</code>
                        {r.error && <div className={styles.resMsg}>{r.error}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  X, GitCompare, ArrowLeftRight, Loader2, Copy, Play,
  Plus, Minus, Pencil, ChevronRight, CheckCircle2, XCircle,
} from 'lucide-react';
import { api } from '../utils/api';
import { buildRelationalSchema, isSystemSchema } from '../utils/relationalModel';
import { compareSchemas, syncDDL } from '../utils/schemaCompare';
import { compareTints, compareSummary } from '../utils/erdCompare';
import { confirmProduction } from '../utils/environment';
import Diagnostics from './Diagnostics';
import styles from './SchemaCompareModal.module.css';

const fmtDef = (v) => (v === null || v === undefined || v === '' ? '∅' : String(v));

/** First non-system schema name (falls back to the first schema). */
const defaultSchemaName = (model) =>
  (model.schemas.find((s) => !isSystemSchema(s.name)) || model.schemas[0])?.name ?? null;

/** kind==='table' tables of the selected schema (views are excluded by the model). */
const tablesOf = (model, schemaName) =>
  model?.schemas.find((s) => s.name === schemaName)?.tables || [];

/** "old → new" text for one changed column (target is old; source is what it becomes). */
function changeText(c) {
  return c.changes.map((k) => {
    if (k === 'type') return `${c.target.type} → ${c.source.type}`;
    if (k === 'nullable') return `${c.target.nullable ? 'NULL' : 'NOT NULL'} → ${c.source.nullable ? 'NULL' : 'NOT NULL'}`;
    return `default ${fmtDef(c.target.default)} → ${fmtDef(c.source.default)}`;
  }).join(' · ');
}

/**
 * SchemaCompareModal — compare the schemas of two live connections and generate
 * the migration DDL that makes TARGET match SOURCE (DBeaver-style schema sync).
 */
export default function SchemaCompareModal({ open, onClose, connections, activeConnection, toast, onShowOnDiagram }) {
  if (!open) return null;
  return (
    <CompareDialog
      onClose={onClose}
      onShowOnDiagram={onShowOnDiagram}
      connections={connections || []}
      activeConnection={activeConnection}
      toast={toast}
    />
  );
}

function CompareDialog({ onClose, connections, activeConnection, toast, onShowOnDiagram }) {
  const [srcConnId, setSrcConnId] = useState(() => String(activeConnection?.id ?? connections[0]?.id ?? ''));
  const [srcDb, setSrcDb] = useState(activeConnection?.database || '');
  const [tgtConnId, setTgtConnId] = useState(() => {
    const other = connections.find((c) => String(c.id) !== String(activeConnection?.id ?? ''));
    return String(other?.id ?? activeConnection?.id ?? '');
  });
  const [tgtDb, setTgtDb] = useState('');

  const [phase, setPhase] = useState('idle'); // idle | loading | error | results
  const [error, setError] = useState(null);   // { side, message, diagnostics }
  const [srcModel, setSrcModel] = useState(null);
  const [tgtModel, setTgtModel] = useState(null);
  const [srcSchema, setSrcSchema] = useState(null);
  const [tgtSchema, setTgtSchema] = useState(null);
  const [includeDestructive, setIncludeDestructive] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());
  const [applying, setApplying] = useState(false);
  const [applyResults, setApplyResults] = useState(null); // [{sql, success, error?, diagnostics?}]

  const reqRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Esc closes, unless it was already used to cancel the production question on top.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const connOf = useCallback(
    (id) => connections.find((c) => String(c.id) === String(id)),
    [connections]
  );
  const tgtConn = connOf(tgtConnId);
  const dialect = tgtConn?.type || 'postgresql';

  const runCompare = useCallback(async () => {
    if (!srcConnId || !tgtConnId) return;
    const rid = ++reqRef.current;
    setPhase('loading'); setError(null);
    try {
      const [s, t] = await Promise.all([
        api.introspectSchema(Number(srcConnId), srcDb || undefined),
        api.introspectSchema(Number(tgtConnId), tgtDb || undefined),
      ]);
      if (!mounted.current || rid !== reqRef.current) return;
      const bad = !s.success ? { side: 'source', env: s } : !t.success ? { side: 'target', env: t } : null;
      if (bad) {
        setError({ side: bad.side, message: bad.env.error || 'Introspection failed', diagnostics: bad.env.diagnostics || null });
        setPhase('error');
        return;
      }
      const sm = buildRelationalSchema(s, { engine: connOf(srcConnId)?.type });
      const tm = buildRelationalSchema(t, { engine: connOf(tgtConnId)?.type });
      setSrcModel(sm); setTgtModel(tm);
      setSrcSchema((cur) => (cur && sm.schemas.some((x) => x.name === cur) ? cur : defaultSchemaName(sm)));
      setTgtSchema((cur) => (cur && tm.schemas.some((x) => x.name === cur) ? cur : defaultSchemaName(tm)));
      setExpanded(new Set());
      setPhase('results');
    } catch (e) {
      if (mounted.current && rid === reqRef.current) { setError({ message: e.message }); setPhase('error'); }
    }
  }, [srcConnId, tgtConnId, srcDb, tgtDb, connOf]);

  // Any endpoint edit voids the current results and any in-flight compare —
  // otherwise a stale diff (and its DDL, in the new target's dialect) stays
  // applicable against the newly selected connection.
  const invalidate = () => {
    reqRef.current++; // orphan in-flight introspections
    setSrcModel(null); setTgtModel(null);
    setError(null); setApplyResults(null);
    setPhase('idle');
  };

  const swap = () => {
    reqRef.current++; // orphan in-flight introspections so results can't land on swapped sides
    setSrcConnId(tgtConnId); setTgtConnId(srcConnId);
    setSrcDb(tgtDb); setTgtDb(srcDb);
    setSrcModel(tgtModel); setTgtModel(srcModel);
    setSrcSchema(tgtSchema); setTgtSchema(srcSchema);
    setApplyResults(null);
  };

  const diff = useMemo(() => {
    if (phase !== 'results' || !srcModel || !tgtModel) return null;
    return compareSchemas(tablesOf(srcModel, srcSchema), tablesOf(tgtModel, tgtSchema));
  }, [phase, srcModel, tgtModel, srcSchema, tgtSchema]);

  const ddl = useMemo(
    () => (diff ? syncDDL(diff, dialect, { includeDestructive, targetSchema: tgtSchema }) : null),
    [diff, dialect, includeDestructive, tgtSchema]
  );

  const inSync = diff && !diff.added.length && !diff.removed.length && !diff.changed.length;
  const hiddenDestructive = ddl && !includeDestructive ? ddl.statements.filter((st) => st.destructive).length : 0;
  const lineCount = ddl?.sql ? ddl.sql.split('\n').length : 0;

  // Executable statements for Apply: what the preview shows, minus comment-only notes.
  const execStatements = () =>
    (ddl?.statements || [])
      .filter((st) => (includeDestructive || !st.destructive) && !/^\s*--/.test(st.sql))
      .map((st) => st.sql);

  const copySql = () => {
    if (!ddl?.sql) return;
    navigator.clipboard?.writeText(ddl.sql).then(
      () => toast?.('Migration SQL copied', 'success'),
      () => toast?.('Clipboard unavailable', 'error'),
    );
  };

  const doApply = async () => {
    const stmts = execStatements();
    if (!stmts.length) { toast?.('Nothing to apply — target already matches source', 'info'); return; }
    // Without the connection the production guard would have nothing to check and would pass.
    if (!tgtConn) { toast?.('The target connection is no longer available', 'error'); return; }
    const ok = window.confirm(
      `Apply ${stmts.length} statement${stmts.length === 1 ? '' : 's'} to "${tgtConn.name || 'target'}"${tgtDb ? ` (database "${tgtDb}")` : ''}?\n\nThis modifies the target database and cannot be undone.`
    );
    if (!ok) return;
    if (!await confirmProduction(tgtConn, `apply ${stmts.length} DDL statement${stmts.length === 1 ? '' : 's'} to schema ${tgtSchema}`)) return;
    if (!mounted.current) return;
    setApplying(true); setApplyResults(null);
    try {
      // Same statement-by-statement flow as api.applyMigration, but threads the
      // target database through — the diff was introspected against tgtDb, so
      // the migration must run there too, not on the connection's default DB.
      const results = [];
      for (const sql of stmts) {
        // A denied write comes back as HTTP 403, which the api helper throws —
        // turn it into a visible per-statement failure row instead of only a toast.
        let r;
        try {
          r = await api.executeQuery(Number(tgtConnId), sql, { allowWrite: true, database: tgtDb || undefined });
        } catch (e) {
          r = { success: false, error: e.message };
        }
        results.push({ sql, ...r });
        if (!r.success) break;
      }
      if (!mounted.current) return;
      setApplyResults(results);
      const applied = results.filter((r) => r.success).length;
      const failed = results.find((r) => !r.success);
      toast?.(
        failed
          ? `Applied ${applied}/${stmts.length} — stopped: ${failed.diagnostics?.title || failed.error || 'error'}`
          : `Applied ${applied} statement${applied === 1 ? '' : 's'} to ${tgtConn?.name || 'target'}`,
        failed ? 'error' : 'success'
      );
      await runCompare(); // refetch + recompare so the diff shows convergence
    } catch (e) {
      toast?.(`Apply failed: ${e.message}`, 'error');
    } finally {
      if (mounted.current) setApplying(false);
    }
  };

  const toggle = (name) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });

  const endpoint = (side, connId, setConnId, db, setDb, model, schemaName, setSchemaName) => {
    const label = side === 'source' ? 'Source · truth' : 'Target';
    return (
    <div className={styles.endpoint}>
      <div className={styles.sectionLabel}>{label}</div>
      <select
        className={`select ${styles.connSelect}`}
        value={connId}
        onChange={(e) => { setConnId(e.target.value); invalidate(); }}
        aria-label={`${label} connection`}
      >
        {!connections.length && <option value="">No connections</option>}
        {connections.map((c) => (
          <option key={c.id} value={String(c.id)}>{c.name} ({c.type})</option>
        ))}
      </select>
      <div className={styles.endpointRow}>
        <input
          className={`input ${styles.dbField}`}
          placeholder="database (default)"
          value={db}
          onChange={(e) => { setDb(e.target.value); invalidate(); }}
          aria-label={`${label} database`}
        />
        {model && model.schemas.length > 1 && (
          <select
            className={`select ${styles.schemaSelect}`}
            value={schemaName || ''}
            onChange={(e) => setSchemaName(e.target.value)}
            aria-label={`${label} schema`}
            title={`${label} schema`}
          >
            {model.schemas.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
        )}
      </div>
    </div>
    );
  };

  const section = (title, cls, items, render) => items.length > 0 && (
    <div className={styles.section}>
      <div className={`${styles.sectionHead} ${cls}`}>{title} ({items.length})</div>
      {items.map(render)}
    </div>
  );

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Schema compare">
        {/* Header */}
        <div className={styles.header}>
          <GitCompare size={15} className={styles.icon} />
          <span className={styles.title}>Schema compare</span>
          <div className={styles.spacer} />
          <button type="button" className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Config: source → target */}
        <div className={styles.config}>
          {endpoint('source', srcConnId, setSrcConnId, srcDb, setSrcDb, phase === 'results' ? srcModel : null, srcSchema, setSrcSchema)}
          <button type="button" className={styles.swapBtn} onClick={swap} disabled={phase === 'loading'} title="Swap source and target">
            <ArrowLeftRight size={15} />
          </button>
          {endpoint('target', tgtConnId, setTgtConnId, tgtDb, setTgtDb, phase === 'results' ? tgtModel : null, tgtSchema, setTgtSchema)}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => { setApplyResults(null); runCompare(); }}
            disabled={phase === 'loading' || !srcConnId || !tgtConnId}
          >
            {phase === 'loading' ? <Loader2 size={13} className={styles.spin} /> : <GitCompare size={13} />}
            {phase === 'loading' ? 'Comparing…' : 'Compare'}
          </button>
        </div>

        <div className={styles.body}>
          {phase === 'idle' && (
            <div className={styles.center}>
              <GitCompare size={26} className={styles.muted} />
              <div>Pick a source and target, then run Compare.</div>
              <div className={styles.centerSub}>
                The source schema is the truth; the generated DDL makes the target schema match it.
              </div>
            </div>
          )}

          {phase === 'loading' && (
            <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Introspecting both schemas…</div>
          )}

          {phase === 'error' && (
            <div className={styles.errorWrap}>
              {error?.side && <div className={styles.errorSide}>Could not read the {error.side} schema:</div>}
              <Diagnostics diagnostics={error?.diagnostics} message={error?.message} />
            </div>
          )}

          {phase === 'results' && diff && (
            <div className={styles.split}>
              {/* Left: diff tree */}
              <div className={styles.diffPane}>
                {/* A list answers "what differs"; on a 60-table schema it does not
                    answer "where". Painting the diff onto the diagram does. */}
                {!inSync && onShowOnDiagram && (
                  <button
                    className={styles.showOnDiagram}
                    onClick={() => { onShowOnDiagram(compareTints(diff), compareSummary(diff), srcSchema); onClose(); }}
                    title="Tint the ER diagram by what changed"
                  >
                    Show these differences on the diagram
                  </button>
                )}
                {inSync && (
                  <div className={styles.inSync}><CheckCircle2 size={16} /> Schemas match — no differences found.</div>
                )}
                {section(
                  'New in source', styles.headAdded, diff.added,
                  (t) => (
                    <div key={t.name} className={styles.row}>
                      <Plus size={12} className={styles.tAdded} />
                      <span className={styles.mono}>{t.name}</span>
                      <span className={styles.rowNote}>{t.columns.length} col{t.columns.length === 1 ? '' : 's'}</span>
                    </div>
                  )
                )}
                {section(
                  'Missing from source', styles.headRemoved, diff.removed,
                  (t) => (
                    <div key={t.name} className={styles.row}>
                      <Minus size={12} className={styles.tRemoved} />
                      <span className={styles.mono}>{t.name}</span>
                      <span className={styles.rowNote}>only in target</span>
                    </div>
                  )
                )}
                {section(
                  'Changed', styles.headChanged, diff.changed,
                  (t) => {
                    const isOpen = expanded.has(t.name);
                    return (
                      <div key={t.name}>
                        <button type="button" className={styles.rowToggle} onClick={() => toggle(t.name)} aria-expanded={isOpen}>
                          <ChevronRight size={13} className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`} />
                          <Pencil size={12} className={styles.tChanged} />
                          <span className={styles.mono}>{t.name}</span>
                          <span className={styles.rowNote}>
                            {t.addedColumns.length + t.removedColumns.length + t.changedColumns.length +
                              t.addedIndexes.length + t.removedIndexes.length +
                              t.addedFks.length + t.removedFks.length} change(s)
                          </span>
                        </button>
                        {isOpen && (
                          <div className={styles.detail}>
                            {t.addedColumns.map((c) => (
                              <div key={`+c${c.name}`} className={styles.detailRow}>
                                <span className={styles.tAdded}>+ col</span>
                                <span className={styles.mono}>{c.name}</span>
                                <span className={styles.rowNote}>{c.type}{c.nullable === false ? ' NOT NULL' : ''}</span>
                              </div>
                            ))}
                            {t.removedColumns.map((c) => (
                              <div key={`-c${c.name}`} className={styles.detailRow}>
                                <span className={styles.tRemoved}>− col</span>
                                <span className={styles.mono}>{c.name}</span>
                                <span className={styles.rowNote}>only in target</span>
                              </div>
                            ))}
                            {t.changedColumns.map((c) => (
                              <div key={`~c${c.name}`} className={styles.detailRow}>
                                <span className={styles.tChanged}>~ col</span>
                                <span className={styles.mono}>{c.name}</span>
                                <span className={styles.rowNote}>{changeText(c)}</span>
                              </div>
                            ))}
                            {t.addedIndexes.map((ix, i) => (
                              <div key={`+i${ix.name || i}`} className={styles.detailRow}>
                                <span className={styles.tAdded}>+ idx</span>
                                <span className={styles.mono}>{ix.name || ix.columns.join('_')}</span>
                                <span className={styles.rowNote}>({ix.columns.join(', ')}){ix.unique ? ' UNIQUE' : ''}</span>
                              </div>
                            ))}
                            {t.removedIndexes.map((ix, i) => (
                              <div key={`-i${ix.name || i}`} className={styles.detailRow}>
                                <span className={styles.tRemoved}>− idx</span>
                                <span className={styles.mono}>{ix.name || ix.columns.join('_')}</span>
                                <span className={styles.rowNote}>only in target</span>
                              </div>
                            ))}
                            {t.addedFks.map((fk, i) => (
                              <div key={`+f${fk.name || i}`} className={styles.detailRow}>
                                <span className={styles.tAdded}>+ fk</span>
                                <span className={styles.mono}>({fk.columns.join(', ')})</span>
                                <span className={styles.rowNote}>→ {fk.refTable} ({fk.refColumns.join(', ')})</span>
                              </div>
                            ))}
                            {t.removedFks.map((fk, i) => (
                              <div key={`-f${fk.name || i}`} className={styles.detailRow}>
                                <span className={styles.tRemoved}>− fk</span>
                                <span className={styles.mono}>({fk.columns.join(', ')})</span>
                                <span className={styles.rowNote}>→ {fk.refTable} · only in target</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }
                )}
                {diff.identical.length > 0 && (
                  <div className={styles.identical}>Identical: {diff.identical.length} table{diff.identical.length === 1 ? '' : 's'}</div>
                )}
              </div>

              {/* Right: migration DDL */}
              <div className={styles.sqlPane}>
                <div className={styles.sqlHead}>
                  <span className={styles.sectionLabel}>Migration DDL · {dialect}</span>
                  <span className={styles.lineCount}>{lineCount} line{lineCount === 1 ? '' : 's'}</span>
                  <div className={styles.spacer} />
                  <button type="button" className="btn" onClick={copySql} disabled={!ddl?.sql} title="Copy SQL">
                    <Copy size={12} /> Copy
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={doApply}
                    disabled={applying || !execStatements().length}
                    title={`Apply the migration to ${tgtConn?.name || 'the target'} (requires server write mode)`}
                  >
                    {applying ? <Loader2 size={12} className={styles.spin} /> : <Play size={12} />}
                    {applying ? 'Applying…' : 'Apply to target'}
                  </button>
                </div>
                <label className={styles.destLabel}>
                  <input
                    type="checkbox"
                    checked={includeDestructive}
                    onChange={(e) => setIncludeDestructive(e.target.checked)}
                  />
                  Include destructive statements (DROP table / column / index / FK)
                  {hiddenDestructive > 0 && <span className={styles.destHidden}> — {hiddenDestructive} hidden</span>}
                </label>
                {applyResults && (
                  <div className={styles.applyResults}>
                    {applyResults.map((r, i) => (
                      <div key={i} className={styles.applyRow}>
                        {r.success
                          ? <CheckCircle2 size={12} className={styles.tAdded} />
                          : <XCircle size={12} className={styles.tRemoved} />}
                        <span className={styles.applySql}>{r.sql}</span>
                        {!r.success && <span className={styles.applyErr}>{r.diagnostics?.title || r.error || 'failed'}</span>}
                      </div>
                    ))}
                  </div>
                )}
                <pre className={styles.sql}>
                  {ddl?.sql || '-- No changes — target already matches source.'}
                </pre>
                <div className={styles.applyNote}>
                  Applying runs these statements against the target, in order, and requires the server to be in write mode.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

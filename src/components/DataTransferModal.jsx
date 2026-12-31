import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  X, ArrowRightLeft, ArrowRight, Key, Loader2, CheckCircle2, AlertTriangle, Database,
} from 'lucide-react';
import { api } from '../utils/api';
import { buildRelationalSchema, allTables } from '../utils/relationalModel';
import { confirmProduction } from '../utils/environment';
import { backdrop } from '../utils/backdrop';
import styles from './DataTransferModal.module.css';

/** Normalize a name for auto-matching source columns to target columns. */
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');

/**
 * DataTransferModal — copy rows from a source table into a target table on the
 * same or a different connection.
 *
 * Flow: pick a target connection → its database (via api.listDatabases) → its
 * table (via api.introspectSchema → buildRelationalSchema) → map source→target
 * columns (auto-matched by name) → optional truncate + row limit →
 * api.transferData → copied-count result.
 *
 * Props:
 *   connections        : Connection[] — all known connections ({id, name, type, ...}).
 *   sourceConnectionId : number|string
 *   sourceDatabase     : string|undefined
 *   sourceTable        : { name, schema } | string — the source table.
 *   sourceColumns      : Column[]|string[] — source columns (for the mapping).
 *   onClose            : () => void
 *   toast              : (msg, kind?) => void
 */
export default function DataTransferModal({
  connections, sourceConnectionId, sourceDatabase, sourceTable, sourceColumns, onClose, toast,
}) {
  const srcName = typeof sourceTable === 'object' && sourceTable ? sourceTable.name : sourceTable;
  const srcSchema = typeof sourceTable === 'object' && sourceTable ? sourceTable.schema : undefined;
  const srcCols = useMemo(() => {
    const list = (sourceColumns && sourceColumns.length ? sourceColumns
      : (typeof sourceTable === 'object' && sourceTable?.columns) || []);
    return list.map((c, i) => (typeof c === 'string' ? { name: c, type: '', ordinal: i } : c));
  }, [sourceColumns, sourceTable]);

  const connList = useMemo(() => connections || [], [connections]);

  const [targetConnId, setTargetConnId] = useState(() => String(sourceConnectionId ?? (connections || [])[0]?.id ?? ''));
  const [dbList, setDbList] = useState(null);          // string[] | null
  const [targetDb, setTargetDb] = useState('');
  const [loadingDbs, setLoadingDbs] = useState(false);

  const [tables, setTables] = useState([]);            // model Table[] on the target db
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [schemaError, setSchemaError] = useState('');
  const [targetKey, setTargetKey] = useState('');      // "schema\0name" of the picked target table

  const [overrides, setOverrides] = useState({});      // user-picked mapping tweaks, keyed by source col name
  const [truncate, setTruncate] = useState(false);
  const [limit, setLimit] = useState('');

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);          // { copied } | { error }

  const targetConn = useMemo(() => connList.find((c) => String(c.id) === String(targetConnId)), [connList, targetConnId]);
  const isSqlite = targetConn?.type === 'sqlite';

  const targetTable = useMemo(() => {
    if (!targetKey) return null;
    const [schema, name] = targetKey.split('\0');
    return tables.find((t) => t.schema === schema && t.name === name) || null;
  }, [targetKey, tables]);

  // ── Load databases when the target connection changes ──────────────────────
  useEffect(() => {
    let alive = true;
    if (!targetConnId) { setDbList(null); setTargetDb(''); return; }
    setLoadingDbs(true); setDbList(null); setTargetDb(''); setTables([]); setTargetKey(''); setSchemaError('');
    api.listDatabases(targetConnId)
      .then((res) => {
        if (!alive) return;
        if (res?.success && Array.isArray(res.databases) && res.databases.length) {
          setDbList(res.databases);
          const cur = res.current && res.databases.includes(res.current) ? res.current : res.databases[0];
          setTargetDb(cur || '');
        } else {
          setDbList([]);            // fall back to a free-text database field
          setTargetDb(res?.current || (String(targetConnId) === String(sourceConnectionId) ? (sourceDatabase || '') : ''));
        }
      })
      .catch(() => { if (alive) { setDbList([]); setTargetDb(''); } })
      .finally(() => { if (alive) setLoadingDbs(false); });
    return () => { alive = false; };
  }, [targetConnId, sourceConnectionId, sourceDatabase]);

  // ── Introspect the chosen database → target tables ─────────────────────────
  const latestLoad = useRef(0);   // an answer is used only if no later load or choice replaced it
  const loadTables = useCallback(async () => {
    if (!targetConnId) return;
    const mine = ++latestLoad.current;
    setLoadingSchema(true); setSchemaError(''); setTables([]); setTargetKey('');
    try {
      const res = await api.introspectSchema(targetConnId, targetDb || undefined);
      if (mine !== latestLoad.current) return;
      if (res?.success) {
        const model = buildRelationalSchema(res, { engine: targetConn?.type });
        setTables(allTables(model).filter((t) => t.kind === 'table'));
      } else {
        setSchemaError(res?.error || 'Could not read the target schema');
      }
    } catch (err) {
      if (mine === latestLoad.current) setSchemaError(err.message);
    } finally {
      if (mine === latestLoad.current) setLoadingSchema(false);
    }
  }, [targetConnId, targetDb, targetConn]);

  // Re-introspect whenever the connection or database settles.
  useEffect(() => {
    if (!targetConnId) return;
    // Not before the database list is back and one is picked: reading twice would clear the chosen table.
    if (dbList === null || (!isSqlite && dbList.length && !targetDb)) { latestLoad.current++; return; }
    loadTables();
  }, [targetConnId, targetDb, isSqlite, dbList, loadTables]);

  // ── Mapping (source col → target col) is derived, not stored: an auto-match
  // by name that the user can override per row. Deriving during render avoids
  // syncing state in an effect (single source of truth, no cascade renders). ──
  const autoMapping = useMemo(() => {
    if (!targetTable) return {};
    const byNorm = new Map();
    targetTable.columns.forEach((tc) => { if (!byNorm.has(norm(tc.name))) byNorm.set(norm(tc.name), tc.name); });
    const next = {};
    srcCols.forEach((sc) => { next[sc.name] = byNorm.get(norm(sc.name)) || ''; });
    return next;
  }, [targetTable, srcCols]);

  const mapping = useMemo(() => {
    const m = {};
    srcCols.forEach((sc) => {
      m[sc.name] = Object.prototype.hasOwnProperty.call(overrides, sc.name)
        ? overrides[sc.name] : (autoMapping[sc.name] ?? '');
    });
    return m;
  }, [srcCols, overrides, autoMapping]);

  // Escape closes (unless a transfer is in flight).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !running) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, running]);

  const columnMap = useMemo(() => {
    const m = {};
    Object.entries(mapping).forEach(([src, tgt]) => { if (tgt) m[src] = tgt; });
    return m;
  }, [mapping]);
  const mappedCount = Object.keys(columnMap).length;

  const canRun = !!targetTable && mappedCount > 0 && !running;

  // ── Run the transfer ────────────────────────────────────────────────────────
  const runTransfer = async () => {
    if (!targetTable) { toast?.('Pick a target table first', 'warn'); return; }
    if (!mappedCount) { toast?.('Map at least one column', 'warn'); return; }
    const lim = Number(limit);
    if (!await confirmProduction(targetConn, truncate ? `empty ${targetTable.name} and copy rows into it` : `copy rows into ${targetTable.name}`)) return;
    setRunning(true); setResult(null);
    try {
      const res = await api.transferData({
        sourceConnectionId,
        sourceDatabase,
        sourceSchema: srcSchema,
        sourceTable: srcName,
        targetConnectionId: targetConnId,
        targetDatabase: targetDb || undefined,
        targetSchema: targetTable.schema,
        targetTable: targetTable.name,
        columnMap,
        truncate,
        ...(limit !== '' && Number.isFinite(lim) && lim > 0 ? { limit: lim } : {}),
      });
      if (res?.success) {
        // The server caps the read and says so with `capped`. Ignoring that
        // flag is how a partial copy reads as a complete one — the same
        // silent-truncation shape the SQL dump had.
        setResult({ copied: res.copied ?? 0, capped: !!res.capped, atomic: res.atomic !== false });
        const n = (res.copied ?? 0).toLocaleString();
        if (res.capped) {
          toast?.(`Copied ${n} rows — stopped at the transfer cap, so this is NOT the whole table`, 'warn');
        } else {
          toast?.(`Copied ${n} row${res.copied === 1 ? '' : 's'}`, 'success');
        }
      } else {
        setResult({ error: res?.error || 'Transfer failed' });
        toast?.(`Transfer failed: ${res?.error || 'error'}`, 'error');
      }
    } catch (err) {
      setResult({ error: err.message });
      toast?.(`Transfer failed: ${err.message}`, 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={styles.overlay} {...backdrop(() => { if (!running) onClose(); })}>
      <div className={styles.modal} role="dialog" aria-label={`Transfer data from ${srcName}`}>
        {/* Header */}
        <div className={styles.header}>
          <ArrowRightLeft size={15} className={styles.icon} />
          <span className={styles.title}>Transfer data</span>
          <span className={styles.sub}>{srcSchema ? `${srcSchema}.${srcName}` : srcName}</span>
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={onClose} disabled={running} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Body */}
        <div className={styles.body}>
          {result ? (
            <div className={styles.section}>
              <div className={styles.result}>
                {result.error ? <AlertTriangle size={30} className={styles.errIcon} /> : <CheckCircle2 size={30} className={styles.okIcon} />}
                {result.error ? (
                  <>
                    <div className={styles.resultBig}>Failed</div>
                    <div className={styles.resultErr}>{result.error}</div>
                  </>
                ) : (
                  <>
                    <div className={styles.resultBig}>{result.copied.toLocaleString()}</div>
                    <div className={styles.resultSub}>
                      row{result.copied === 1 ? '' : 's'} copied into {targetTable ? `${targetTable.schema}.${targetTable.name}` : 'target'}
                    </div>
                    {result.capped && (
                      <div className={styles.resultErr}>
                        Stopped at the transfer cap &mdash; this is <strong>not</strong> the whole table.
                        Set a row limit and run it in parts.
                      </div>
                    )}
                    {result.atomic === false && (
                      <div className={styles.resultErr}>
                        This engine could not run the copy in one transaction, so a mid-copy failure
                        would have left the target partly written.
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Source */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>1</span> Source</div>
                <div className={styles.srcCard}>
                  <Database size={14} className={styles.icon} />
                  <span>{srcSchema ? `${srcSchema}.${srcName}` : srcName}</span>
                  <span className={styles.srcMeta}>
                    {(connList.find((c) => String(c.id) === String(sourceConnectionId))?.name) || `conn ${sourceConnectionId}`}
                    {sourceDatabase ? ` · ${sourceDatabase}` : ''} · {srcCols.length} cols
                  </span>
                </div>
              </div>

              {/* Target destination */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>2</span> Target destination</div>
                <div className={styles.fieldGrid}>
                  <div className={styles.field}>
                    <span className={styles.fieldLabel}>Connection</span>
                    <select
                      className={styles.select}
                      value={targetConnId}
                      onChange={(e) => setTargetConnId(e.target.value)}
                      disabled={running}
                    >
                      {connList.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.name}{String(c.id) === String(sourceConnectionId) ? ' (source)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.field}>
                    <span className={styles.fieldLabel}>Database</span>
                    {loadingDbs ? (
                      <span className={styles.loadingRow}><Loader2 size={12} className={styles.spin} /> loading…</span>
                    ) : dbList && dbList.length ? (
                      <select className={styles.select} value={targetDb} onChange={(e) => setTargetDb(e.target.value)} disabled={running}>
                        {dbList.map((d) => <option key={d} value={d}>{d}</option>)}
                      </select>
                    ) : isSqlite ? (
                      <input className={styles.input} value={targetDb || '(file)'} disabled />
                    ) : (
                      <input
                        className={styles.input}
                        value={targetDb}
                        placeholder="database name"
                        onChange={(e) => setTargetDb(e.target.value)}
                        onBlur={loadTables}
                        disabled={running}
                      />
                    )}
                  </div>
                </div>
                <div className={styles.field} style={{ marginTop: 10 }}>
                  <span className={styles.fieldLabel}>Table</span>
                  {loadingSchema ? (
                    <span className={styles.loadingRow}><Loader2 size={12} className={styles.spin} /> reading schema…</span>
                  ) : schemaError ? (
                    <span className={styles.hint} style={{ color: 'var(--tint-red-text)' }}>{schemaError}</span>
                  ) : (
                    <select
                      className={styles.select}
                      value={targetKey}
                      onChange={(e) => { setTargetKey(e.target.value); setOverrides({}); }}
                      disabled={running || !tables.length}
                    >
                      <option value="">{tables.length ? '— choose a table —' : 'no tables found'}</option>
                      {tables.map((t) => {
                        const k = `${t.schema}\0${t.name}`;
                        return <option key={k} value={k}>{t.schema ? `${t.schema}.${t.name}` : t.name}</option>;
                      })}
                    </select>
                  )}
                </div>
              </div>

              {/* Column mapping */}
              {targetTable && (
                <div className={styles.section}>
                  <div className={styles.sectionLabel}><span className={styles.stepNum}>3</span> Map columns (source&nbsp;→&nbsp;target)</div>
                  <div className={styles.mapGrid}>
                    {srcCols.map((sc) => (
                      <div key={sc.name} className={styles.mapRow}>
                        <span className={styles.mapSource}>
                          {sc.isPk && <Key size={11} className={styles.pkIcon} />}
                          <span className={styles.mapColName}>{sc.name}</span>
                          {sc.type && <span className={styles.mapType}>{sc.type}</span>}
                        </span>
                        <span className={styles.arrow}><ArrowRight size={13} /></span>
                        <select
                          className={`${styles.select} ${mapping[sc.name] === '' ? styles.selectSkip : ''}`}
                          value={mapping[sc.name] ?? ''}
                          onChange={(e) => setOverrides((o) => ({ ...o, [sc.name]: e.target.value }))}
                          disabled={running}
                        >
                          <option value="">— skip —</option>
                          {targetTable.columns.map((tc) => <option key={tc.name} value={tc.name}>{tc.name}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Options */}
              {targetTable && (
                <div className={styles.section}>
                  <div className={styles.sectionLabel}><span className={styles.stepNum}>4</span> Options</div>
                  <div className={styles.optsRow}>
                    <label className={styles.check}>
                      <input type="checkbox" checked={truncate} onChange={(e) => setTruncate(e.target.checked)} disabled={running} />
                      Truncate target first
                    </label>
                    {truncate && <span className={styles.warnText}><AlertTriangle size={12} /> deletes all existing rows in the target</span>}
                    <span className={styles.limitField}>
                      Row limit
                      <input
                        className={`${styles.input} ${styles.limitInput}`}
                        type="number" min="1" placeholder="all rows"
                        value={limit}
                        onChange={(e) => setLimit(e.target.value)}
                        disabled={running}
                      />
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          {result ? (
            <button className="btn btn-primary" onClick={onClose}>Done</button>
          ) : (
            <>
              <span className={styles.footInfo}>
                {targetTable ? `${mappedCount} of ${srcCols.length} columns mapped` : 'Pick a target table'}
              </span>
              <button className="btn" onClick={onClose} disabled={running}>Cancel</button>
              <button className="btn btn-primary" onClick={runTransfer} disabled={!canRun}>
                {running ? <><Loader2 size={14} className={styles.spin} /> Transferring…</> : <><ArrowRightLeft size={14} /> Transfer</>}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

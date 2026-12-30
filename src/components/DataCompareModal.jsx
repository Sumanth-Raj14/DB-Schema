import React, { useState, useEffect, useRef } from 'react';
import {
  X, GitCompare, Loader2, Copy, Play, Check, AlertTriangle,
  Database, ArrowRight, Plus, Minus, Pencil, Ban,
} from 'lucide-react';
import { api } from '../utils/api';
import { nPrefix, literal } from '../utils/rowSql';
import { readAllRows } from '../utils/sqlDumpExport';
import { confirmProduction } from '../utils/environment';
import { backdrop } from '../utils/backdrop';
import styles from './DataCompareModal.module.css';

/** Max rows read from each side. ponytail: held in the browser; a larger table is compared in part. */
const CAP = 50_000;
/** Cap the rendered diff list so a huge diff can't lock up the DOM. */
const LIST_CAP = 1000;

/** Collapse a connection engine string to one of the dialects we quote/format for. */
function dialectOf(type) {
  const t = String(type || '').toLowerCase();
  if (t.startsWith('mysql') || t.startsWith('maria') || t.includes('aurora-mysql')) return 'mysql';
  if (t.startsWith('mssql') || t.includes('sqlserver') || t === 'synapse') return 'mssql';
  if (t.startsWith('sqlite')) return 'sqlite';
  return 'postgres';
}

/** Dialect-aware identifier quoting (also escapes the quote char, cheap + safe). */
function quoteIdent(name, dialect) {
  const s = String(name);
  if (dialect === 'mysql') return '`' + s.replace(/`/g, '``') + '`';
  if (dialect === 'mssql') return '[' + s.replace(/]/g, ']]') + ']';
  return '"' + s.replace(/"/g, '""') + '"';
}

/**
 * sqlLiteral — turn a JS value into a safe SQL literal. NEVER string-concat a raw
 * value into SQL; route every value through here.
 *   - null / undefined            -> NULL
 *   - number (finite only)        -> bare (non-finite -> NULL)
 *   - boolean                     -> TRUE/FALSE (1/0 for mysql/sqlite/mssql)
 *   - object                      -> JSON string, then single-quoted
 *   - everything else             -> String(), single-quoted with '' doubling
 *
 * self-check (postgres dialect):
 *   sqlLiteral(42)         === "42"
 *   sqlLiteral(null)       === "NULL"
 *   sqlLiteral("O'Brien")  === "'O''Brien'"
 *   sqlLiteral(true)       === "TRUE"
 *   sqlLiteral(Infinity)   === "NULL"
 *   sqlLiteral("a\\", 'mysql') === "'a\\\\'"   // backslash doubled for mysql
 */
function sqlLiteral(v, dialect) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') {
    if (dialect === 'mysql' || dialect === 'sqlite' || dialect === 'mssql') return v ? '1' : '0';
    return v ? 'TRUE' : 'FALSE';
  }
  if (v?.type === 'Buffer' && Array.isArray(v.data)) return literal(dialect, v);
  const raw = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // MySQL/MariaDB treat backslash as an escape char inside string literals (unless
  // NO_BACKSLASH_ESCAPES is set), so a trailing `\` would escape our closing quote
  // and let the value break out. Double backslashes FIRST, then double single
  // quotes. Postgres (standard_conforming_strings), SQLite and MSSQL do not treat
  // backslash specially, so quote-doubling alone is correct there.
  const esc = dialect === 'mysql'
    ? raw.replace(/\\/g, '\\\\').replace(/'/g, "''")
    : raw.replace(/'/g, "''");
  return `${nPrefix(dialect, esc)}'${esc}'`;
}

/** null-safe stringy equality used for CHANGED detection. */
// Binary and JSON values arrive as objects, which String() would all turn into the same text.
const norm = (v) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
const eq = (a, b) => norm(a) === norm(b);

/** Short display for a pk value in the diff list. */
const fmtVal = (v) => (v === null || v === undefined ? '∅' : String(v));

/**
 * DataCompareModal — compare the current table (SOURCE = truth) against a chosen
 * TARGET table and generate the SYNC SQL that makes the target match the source.
 *
 * Props:
 *   sourceConnectionId {string|number}  live connection the source table lives on
 *   sourceDatabase     {string}         database name for the source fetch
 *   sourceTable        {{name, schema, columns:[{name,type,nullable,isPk}], primaryKey?:[]}}
 *   sourceColumns      {[{name,type,nullable,isPk}]}  same columns array
 *   connections        {[{id,name,type,...}]}  target picker options
 *   onClose            {() => void}      close (also Esc + backdrop)
 *   toast              {(msg, kind?) => void}
 */
export default function DataCompareModal({
  sourceConnectionId, sourceDatabase, sourceTable, sourceColumns, connections, onClose, toast,
}) {
  const columns = (sourceColumns && sourceColumns.length ? sourceColumns : sourceTable.columns) || [];
  const colNames = columns.map((c) => c.name);
  const pkCols = (sourceTable.primaryKey && sourceTable.primaryKey.length
    ? sourceTable.primaryKey
    : columns.filter((c) => c.isPk).map((c) => c.name));
  const nonPk = colNames.filter((c) => !pkCols.includes(c));
  const hasPk = pkCols.length > 0;

  const targetOptions = (connections || []);
  const [targetConnId, setTargetConnId] = useState(() => String(targetOptions[0]?.id ?? ''));
  const [targetTable, setTargetTable] = useState(sourceTable.name || '');
  const [targetSchema, setTargetSchema] = useState(sourceTable.schema || '');

  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);   // { added, removed, changed, srcTotal, tgtTotal, capped, statements, preview }
  const [confirmApply, setConfirmApply] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);

  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Esc closes.
  const close = () => { if (!applying) onClose(); };
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !applying) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, applying]);

  const targetConn = targetOptions.find((c) => String(c.id) === String(targetConnId));
  const dialect = dialectOf(targetConn?.type);
  const q = (n) => quoteIdent(n, dialect);

  // Fully-qualified target ref, schema optional.
  const targetRef = () => (targetSchema.trim() ? `${q(targetSchema.trim())}.${q(targetTable.trim())}` : q(targetTable.trim()));

  // As text: one engine sends a big number as a string where another sends a number.
  const pkKey = (row) => JSON.stringify(pkCols.map((c) => (row[c] === undefined || row[c] === null ? null : String(row[c]))));

  const whereClause = (row) =>
    pkCols.map((c) => (row[c] === null || row[c] === undefined
      ? `${q(c)} IS NULL`
      : `${q(c)} = ${sqlLiteral(row[c], dialect)}`)).join(' AND ');

  function buildStatements(added, removed, changed, ref) {
    const stmts = [];
    for (const r of added) {
      const cols = colNames.map(q).join(', ');
      const vals = colNames.map((c) => sqlLiteral(r[c], dialect)).join(', ');
      stmts.push(`INSERT INTO ${ref} (${cols}) VALUES (${vals})`);
    }
    for (const { row, cols } of changed) {
      const setSql = cols.map((c) => `${q(c)} = ${sqlLiteral(row[c], dialect)}`).join(', ');
      stmts.push(`UPDATE ${ref} SET ${setSql} WHERE ${whereClause(row)}`);
    }
    for (const r of removed) {
      stmts.push(`DELETE FROM ${ref} WHERE ${whereClause(r)}`);
    }
    return stmts;
  }

  const doCompare = async () => {
    setError(null); setResult(null); setConfirmApply(false); setApplied(false);
    if (!hasPk) { setError('This comparison needs a primary key — the source table has none.'); return; }
    if (!targetConnId) { setError('Pick a target connection.'); return; }
    if (!targetTable.trim()) { setError('Enter a target table name.'); return; }

    setComparing(true);
    try {
      // Every row, a page at a time (the server gives at most 1000), in key order.
      const read = (conn, args) => readAllRows((a) => api.fetchRows(conn, a), { ...args, tieBreak: pkCols, withCount: false }, CAP + 1);
      const [srcRes, tgtRes] = await Promise.all([
        read(sourceConnectionId, { database: sourceDatabase, schema: sourceTable.schema, table: sourceTable.name }),
        read(targetConnId, { schema: targetSchema.trim() || undefined, table: targetTable.trim() }),
      ]);
      if (!mounted.current) return;
      if (srcRes.error) { setError(`Source fetch failed: ${srcRes.error}`); return; }
      if (tgtRes.error) { setError(`Target fetch failed: ${tgtRes.error}`); return; }

      const srcRows = srcRes.rows.slice(0, CAP);
      const tgtRows = tgtRes.rows.slice(0, CAP);
      const lacking = tgtRows.length && pkCols.find((c) => !(c in tgtRows[0]));
      if (lacking) { setError(`The target table has no column ${lacking} to match rows by.`); return; }
      const srcMap = new Map(srcRows.map((r) => [pkKey(r), r]));
      const tgtMap = new Map(tgtRows.map((r) => [pkKey(r), r]));
      if (tgtMap.size < tgtRows.length) { setError('Several target rows have the same key, so they cannot be matched one to one.'); return; }

      const added = [];   // in source, not target
      const removed = []; // in target, not source
      const changed = []; // same pk, some non-pk column differs → { row: sourceRow, cols: [changedCols] }

      // A row is only known to be missing from a side that was read to its end.
      for (const [key, sRow] of srcMap) {
        const tRow = tgtMap.get(key);
        if (!tRow) { if (!tgtRes.capped) added.push(sRow); continue; }
        const diffCols = nonPk.filter((c) => !eq(sRow[c], tRow[c]));
        if (diffCols.length) changed.push({ row: sRow, cols: diffCols });
      }
      for (const [key, tRow] of tgtMap) {
        if (!srcRes.capped && !srcMap.has(key)) removed.push(tRow);
      }

      const ref = targetRef();
      const statements = buildStatements(added, removed, changed, ref);
      const preview = statements.length ? statements.map((s) => `${s};`).join('\n') : '';
      setResult({
        added, removed, changed,
        srcTotal: srcRes.capped ? `${CAP}+` : srcRows.length,
        tgtTotal: tgtRes.capped ? `${CAP}+` : tgtRows.length,
        capped: srcRes.capped || tgtRes.capped, statements, preview,
      });
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setComparing(false);
    }
  };

  const copySql = () => {
    if (!result?.preview) return;
    navigator.clipboard?.writeText(result.preview).then(
      () => toast?.('Sync SQL copied', 'success'),
      () => toast?.('Clipboard unavailable', 'error'),
    );
  };

  const doApply = async () => {
    if (!result?.statements?.length) return;
    if (!confirmApply) { setConfirmApply(true); return; }
    // Busy from here, so that Escape in the name prompt does not close this window too.
    setConfirmApply(false); setApplying(true);
    try {
      const n = result.statements.length;
      if (!targetConn || !(await confirmProduction(targetConn, `apply ${n} statement${n === 1 ? '' : 's'} to ${targetTable.trim()}`))) return;
      const results = await api.applyMigration(targetConnId, result.statements);
      const failed = results.find((r) => !r.success);
      const ok = results.filter((r) => r.success).length;
      if (failed) {
        toast?.(failed.diagnostics?.title || failed.error || `Apply failed after ${ok} statement(s)`, 'error');
      } else {
        toast?.(`Applied ${ok} statement${ok === 1 ? '' : 's'} to target`, 'success');
        if (mounted.current) setApplied(true);
      }
    } catch (e) {
      toast?.(`Apply failed: ${e.message}`, 'error');
    } finally {
      if (mounted.current) setApplying(false);
    }
  };

  // Diff list items (typed), capped for rendering.
  const listItems = result ? [
    ...result.added.map((r) => ({ kind: 'added', row: r, note: 'only in source' })),
    ...result.changed.map(({ row, cols }) => ({ kind: 'changed', row, note: cols.join(', ') })),
    ...result.removed.map((r) => ({ kind: 'removed', row: r, note: 'only in target' })),
  ] : [];
  const shown = listItems.slice(0, LIST_CAP);
  const inSync = result && !result.added.length && !result.changed.length && !result.removed.length;

  const badge = { added: styles.bAdded, removed: styles.bRemoved, changed: styles.bChanged };
  const BadgeIcon = { added: Plus, removed: Minus, changed: Pencil };

  return (
    <div className={styles.overlay} {...backdrop(close)}>
      <div className={styles.modal} role="dialog" aria-label="Data compare and sync">
        {/* Header */}
        <div className={styles.header}>
          <GitCompare size={15} className={styles.icon} />
          <span className={styles.title}>Data compare &amp; sync</span>
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={close} title="Close (Esc)"><X size={16} /></button>
        </div>

        <div className={styles.body}>
          {/* ── Config: source (truth) → target ── */}
          <div className={styles.config}>
            <div className={styles.endpoint}>
              <div className={styles.sectionLabel}>Source · truth</div>
              <div className={styles.srcCard}>
                <Database size={13} className={styles.muted} />
                <span className={styles.srcName}>
                  {sourceTable.schema ? `${sourceTable.schema}.` : ''}{sourceTable.name}
                </span>
              </div>
              <div className={styles.pkLine}>
                {hasPk
                  ? <>PK: <span className={styles.mono}>{pkCols.join(', ')}</span></>
                  : <span className={styles.pkMissing}><AlertTriangle size={11} /> no primary key</span>}
              </div>
            </div>

            <ArrowRight size={18} className={styles.flowArrow} />

            <div className={styles.endpoint}>
              <div className={styles.sectionLabel}>Target</div>
              <div className={styles.targetFields}>
                <select
                  className="select"
                  value={targetConnId}
                  onChange={(e) => { setTargetConnId(e.target.value); setResult(null); }}
                  aria-label="Target connection"
                >
                  {!targetOptions.length && <option value="">No connections</option>}
                  {targetOptions.map((c) => (
                    <option key={c.id} value={String(c.id)}>{c.name} ({c.type})</option>
                  ))}
                </select>
                <div className={styles.targetRow}>
                  <input
                    className="input" placeholder="schema (optional)"
                    value={targetSchema}
                    onChange={(e) => { setTargetSchema(e.target.value); setResult(null); }}
                    aria-label="Target schema"
                  />
                  <input
                    className="input" placeholder="table name"
                    value={targetTable}
                    onChange={(e) => { setTargetTable(e.target.value); setResult(null); }}
                    aria-label="Target table"
                  />
                </div>
              </div>
            </div>

            <button
              className="btn btn-primary"
              onClick={doCompare}
              disabled={comparing || !hasPk}
              title={hasPk ? 'Compare source and target' : 'A primary key is required to compare'}
            >
              {comparing ? <Loader2 size={13} className={styles.spin} /> : <GitCompare size={13} />}
              {comparing ? 'Comparing…' : 'Compare'}
            </button>
          </div>

          {error && <div className={styles.errWrap}><Ban size={13} /> {error}</div>}

          {result && (
            <>
              {/* Summary */}
              <div className={styles.summary}>
                <span className={`${styles.count} ${styles.cAdded}`}><Plus size={12} /> {result.added.length} added</span>
                <span className={`${styles.count} ${styles.cChanged}`}><Pencil size={12} /> {result.changed.length} changed</span>
                <span className={`${styles.count} ${styles.cRemoved}`}><Minus size={12} /> {result.removed.length} removed</span>
                <div className={styles.spacer} />
                <span className={styles.totals}>
                  source {result.srcTotal} · target {result.tgtTotal}
                </span>
              </div>
              {result.capped && (
                <div className={styles.capNote}>
                  <AlertTriangle size={12} /> A table has more than {CAP} rows, so only its first rows were read. Rows that may be further on are not listed as missing.
                </div>
              )}

              {/* Split: diff list + SQL preview */}
              <div className={styles.split}>
                <div className={styles.diffPane}>
                  <div className={styles.sectionLabel}>Differences</div>
                  <div className={styles.diffList}>
                    {inSync ? (
                      <div className={styles.center}><Check size={22} className={styles.okIcon} /><div>Tables are in sync.</div></div>
                    ) : shown.map((it, i) => {
                      const Icon = BadgeIcon[it.kind];
                      return (
                        <div key={i} className={styles.diffRow}>
                          <span className={`${styles.badge} ${badge[it.kind]}`}><Icon size={10} /> {it.kind}</span>
                          <span className={styles.diffPk}>{pkCols.map((c) => `${c}=${fmtVal(it.row[c])}`).join(', ')}</span>
                          <span className={styles.diffNote}>{it.note}</span>
                        </div>
                      );
                    })}
                    {listItems.length > LIST_CAP && (
                      <div className={styles.moreNote}>…and {listItems.length - LIST_CAP} more (all included in the SQL)</div>
                    )}
                  </div>
                </div>

                <div className={styles.sqlPane}>
                  <div className={styles.sqlHead}>
                    <span className={styles.sectionLabel}>Sync SQL · {dialect}</span>
                    <div className={styles.spacer} />
                    <button className="btn" onClick={copySql} disabled={!result.statements.length} title="Copy SQL">
                      <Copy size={12} /> Copy SQL
                    </button>
                    <button
                      className={`btn ${confirmApply ? 'btn-danger' : 'btn-primary'}`}
                      onClick={doApply}
                      disabled={applying || !result.statements.length || applied}
                      title="Apply the sync SQL to the target (requires server write mode)"
                    >
                      {applying ? <Loader2 size={12} className={styles.spin} /> : applied ? <Check size={12} /> : <Play size={12} />}
                      {applying ? 'Applying…' : applied ? 'Applied' : confirmApply ? `Confirm · ${result.statements.length} stmt` : 'Apply to target'}
                    </button>
                  </div>
                  <pre className={styles.sql}>
                    {result.statements.length ? result.preview : '-- No changes — target already matches source.'}
                  </pre>
                  <div className={styles.applyNote}>
                    Applying runs these statements against the target, in order, and requires the server to be in write mode.
                  </div>
                </div>
              </div>
            </>
          )}

          {!result && !error && (
            <div className={styles.center}>
              <GitCompare size={26} className={styles.muted} />
              <div>Pick a target and run Compare.</div>
              <div className={styles.centerSub}>
                The source table is the truth; the generated SQL makes the target match it (INSERT / UPDATE / DELETE by primary key).
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

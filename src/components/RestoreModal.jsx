import React, { useState, useMemo } from 'react';
import { X, Upload, AlertTriangle, FileText } from 'lucide-react';
import { api } from '../utils/api';
import { splitStatements } from '../utils/sqlInspect';
import styles from './RestoreModal.module.css';

/**
 * RestoreModal — load a .sql dump back into a connection.
 *
 * The backup side shipped first and left this half missing, which made backup
 * only half a feature. It is the most destructive thing the product can do, so
 * the dialog is built around telling the truth before anything runs: how many
 * statements, into which database, and what happens when one fails.
 *
 * The statement count comes from the same splitter the server uses, so the
 * number shown is the number that will run — not an estimate from counting
 * semicolons, which a semicolon inside a string literal would inflate.
 */
export default function RestoreModal({ open, onClose, connection, database, toast, onDone }) {
  const [sql, setSql] = useState('');
  const [fileName, setFileName] = useState('');
  const [confirm, setConfirm] = useState('');
  const [continueOnError, setContinueOnError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const stats = useMemo(() => {
    if (!sql) return null;
    const statements = splitStatements(sql).filter((st) => st.masked.trim());
    return { count: statements.length, bytes: sql.length };
  }, [sql]);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    setResult(null);
    setSql(await f.text());
  };

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.restoreDump({
        connectionId: connection.id, sql, database, confirm, continueOnError,
      });
      setResult(r);
      if (r.success) {
        toast?.(`Restored ${r.ran ?? stats?.count ?? 0} statements in ${r.ms}ms`, 'success');
        onDone?.();
      } else if (r.code === 'READ_ONLY') {
        toast?.('The server is read-only. Restart it with ALLOW_DB_WRITES=1 to restore.', 'error');
      } else {
        toast?.(r.error || 'The restore failed.', 'error');
      }
    } catch (e) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const target = database || connection?.database || connection?.name;
  const ready = !!sql && !!stats?.count && confirm === connection?.name && !busy;

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Restore a dump">
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><Upload size={17} /> Restore a SQL dump</h2>
            <p className={styles.sub}>
              Runs a .sql file against <strong>{target}</strong> on <strong>{connection?.name}</strong>.
              Existing objects with the same names will conflict — restore into an empty database
              unless the dump drops them itself.
            </p>
          </div>
          <button className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={styles.body}>
          <label className={styles.fileBtn}>
            <FileText size={14} /> {fileName || 'Choose a .sql file…'}
            <input type="file" accept=".sql,text/plain" onChange={pick} hidden />
          </label>

          {stats && (
            <div className={styles.stats}>
              <strong>{stats.count}</strong> statement{stats.count === 1 ? '' : 's'}
              {' · '}{(stats.bytes / 1024).toFixed(1)} KB
              {!stats.count && <span className={styles.warn}> — that file contains no SQL.</span>}
            </div>
          )}

          <label className={styles.check}>
            <input
              type="checkbox"
              checked={continueOnError}
              onChange={(e) => setContinueOnError(e.target.checked)}
            />
            Continue past errors
          </label>
          <p className={styles.hint}>
            {continueOnError
              ? 'Every statement is attempted and the ones that work are kept. A partly restored database is a real possibility — this cannot run in a transaction, because on PostgreSQL one failure aborts the whole transaction and nothing after it would apply.'
              : 'All or nothing: the restore runs in one transaction where the engine supports it, so a dump that fails half way leaves nothing behind.'}
          </p>

          <div className={styles.confirmRow}>
            <AlertTriangle size={14} className={styles.warnIcon} />
            <span>Type <code>{connection?.name}</code> to confirm:</span>
            <input
              className={styles.input}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              aria-label="Confirm connection name"
            />
          </div>

          {result && (
            <div className={result.success ? styles.okBox : styles.errBox}>
              {result.success
                ? `Applied ${result.ran} of ${result.statements} statements${result.transactional ? ' in one transaction' : ''}.`
                : (
                  <>
                    {/* failedAt is the 0-based index the server stopped at; a
                        statement number is what the user can find in the file. */}
                    Statement {(result.failedAt ?? 0) + 1} of {result.statements} failed: {result.error}
                    {' '}
                    {result.action === 'rollback'
                      ? 'Nothing was applied — the whole restore was rolled back.'
                      : result.note}
                  </>
                )}
            </div>
          )}
        </div>

        <div className={styles.foot}>
          <button className={styles.btnDanger} disabled={!ready} onClick={run}>
            {busy ? 'Restoring…' : 'Restore'}
          </button>
          <button className={styles.btnGhost} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

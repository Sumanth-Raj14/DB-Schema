import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { X, Upload, AlertTriangle, FileText, Trash2, Download, Save } from 'lucide-react';
import { api } from '../utils/api';
import { buildSqlDump, dumpMessage } from '../utils/sqlDumpExport';
import { downloadBlob } from '../utils/exportUtils';
import { askConfirm } from '../utils/dialogs';
import { backdrop } from '../utils/backdrop';
import { confirmProduction } from '../utils/environment';
import { splitScript } from '../utils/splitScript';
import { CATALOG_BY_TYPE } from '../utils/engines';
import styles from './RestoreModal.module.css';
import { dialog } from '../utils/dialog';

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
export default function RestoreModal({ open, onClose, connection, database, getModel, toast, onDone }) {
  const [sql, setSql] = useState('');
  const [fileName, setFileName] = useState('');
  const [confirm, setConfirm] = useState('');
  const [continueOnError, setContinueOnError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [dumpId, setDumpId] = useState(null);     // the stored dump chosen, if it came from the server
  const [dumps, setDumps] = useState(null);       // null until loaded
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [dumping, setDumping] = useState(false);
  const [dumpNote, setDumpNote] = useState(null);   // { bad, text } about the last native dump
  const engineKind = CATALOG_BY_TYPE[connection?.type]?.kind;
  const tool = engineKind === 'postgres' ? 'pg_dump' : engineKind === 'mysql' ? 'mysqldump' : null;

  const loadDumps = useCallback(async () => {
    const r = await api.listDumps(connection.id, filter).catch((e) => ({ success: false, error: e.message }));
    setDumps(r?.success ? r.dumps : []);
    if (!r?.success) toast?.(r?.error || 'Could not list the stored dumps.', 'error');
  }, [connection?.id, filter, toast]);
  useEffect(() => {
    if (!open || !connection?.id) return undefined;
    const t = setTimeout(loadDumps, filter ? 200 : 0);
    return () => clearTimeout(t);
  }, [open, connection?.id, filter, loadDumps]);

  const saveNow = async () => {
    setSaving(true);
    try {
      const model = await getModel();
      if (!model) return;
      const d = await buildSqlDump(connection.id, model, { engine: connection.type, database });
      const r = await api.saveDump({ connectionId: connection.id, database: database || '', name: d.filename, sql: d.sql, incomplete: d.incomplete.join(', ') });
      if (!r.success) throw new Error(r.error || 'The dump was not saved.');
      toast?.(...dumpMessage(d, 'Dump saved on the server'));
      await loadDumps();
    } catch (e) { toast?.(e.message, 'error'); } finally { setSaving(false); }
  };
  const nativeDump = async () => {
    setDumping(true);
    setDumpNote(null);
    try {
      const r = await api.nativeBackup(connection.id, database);
      if (!r.success) { setDumpNote({ bad: true, text: r.error || 'The dump was not made.' }); return; }
      downloadBlob(r.blob, `${database || connection.database || connection.name}_${new Date().toISOString().slice(0, 10)}.sql`);
      const [have, need] = String(r.older || '').split('/');
      setDumpNote(need
        ? { bad: true, text: `The dump was downloaded, but ${tool} here is version ${have}, older than the server (${need}). It may leave things out: check it, or install newer client tools.` }
        : { bad: false, text: 'The dump was downloaded.' });
    } catch (e) { setDumpNote({ bad: true, text: e.message }); } finally { setDumping(false); }
  };
  const readStored = async (d) => {
    const r = await api.readDump(d.id).catch((e) => ({ success: false, error: e.message }));
    if (!r.success) toast?.(r.error || 'Could not read that dump.', 'error');
    return r.success ? r.sql : null;
  };
  const choose = async (d) => {
    const text = await readStored(d);
    if (text === null) return;
    setSql(text); setDumpId(d.id); setFileName(d.name); setResult(null);
  };
  const download = async (d) => {
    const text = await readStored(d);
    if (text !== null) downloadBlob(new Blob([text], { type: 'application/sql' }), d.name.endsWith('.sql') ? d.name : `${d.name}.sql`);
  };
  const remove = async (d) => {
    if (!await askConfirm({ title: 'Delete this stored dump?', message: `"${d.name}" will be removed from the server. This cannot be undone.`, confirmLabel: 'Delete', danger: true })) return;
    const r = await api.deleteDump(d.id).catch((e) => ({ success: false, error: e.message }));
    if (!r.success) { toast?.(r.error || 'The dump was not deleted.', 'error'); return; }
    if (dumpId === d.id) { setDumpId(null); setSql(''); setFileName(''); }
    loadDumps();
  };

  const stats = useMemo(() => {
    if (!sql) return null;
    const statements = splitScript(sql, CATALOG_BY_TYPE[connection?.type]?.kind);
    return { count: statements.length, bytes: sql.length };
  }, [sql, connection?.type]);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    setDumpId(null);
    setResult(null);
    setSql(await f.text());
  };

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      // No connection, no way to know it is not production: nothing runs.
      if (!connection || !await confirmProduction(connection, `restore ${stats.count} statements into ${database || connection.database || connection.name}`)) return;
      const r = await api.restoreDump({
        connectionId: connection.id, sql, dumpId, database, confirm, continueOnError,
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
      setConfirm('');   // one typed name, one run
    }
  };

  if (!open) return null;
  // While it runs the window stays, or a failure goes unnoticed.
  const close = () => { if (!busy) onClose(); };

  const target = database || connection?.database || connection?.name;
  const ready = !!sql && !!stats?.count && confirm === connection?.name && !busy;

  return (
    <div className={styles.backdrop} {...backdrop(close)}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Restore a dump" data-busy={saving || dumping || undefined}>
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><Upload size={17} /> Stored dumps and restore</h2>
            <p className={styles.sub}>
              Runs a .sql file against <strong>{target}</strong> on <strong>{connection?.name}</strong>.
              Existing objects with the same names will conflict — restore into an empty database
              unless the dump drops them itself.
            </p>
          </div>
          <button data-dialog-close className={styles.iconBtn} onClick={close} disabled={busy} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={styles.body}>
          <section aria-label="Stored dumps">
            <div className={styles.dumpBar}>
              <input
                className={styles.input} type="search" placeholder="Filter dumps" aria-label="Filter dumps"
                value={filter} onChange={(e) => setFilter(e.target.value)}
              />
              <button className="btn" onClick={saveNow} disabled={saving || !getModel}>
                <Save size={14} /> {saving ? 'Saving…' : 'Save a dump on the server'}
              </button>
            </div>
            {tool && (
              <>
                <div className={styles.dumpBar}>
                  <button className="btn" onClick={nativeDump} disabled={dumping}>
                    <Download size={14} /> {dumping ? 'Dumping…' : `Download a ${tool} backup`}
                  </button>
                </div>
                <p className={styles.hint}>
                  The database&apos;s own dump program makes this file. It is not listed here; restore it with the database&apos;s own command-line program.
                </p>
                {dumpNote && <div className={dumpNote.bad ? styles.errBox : styles.okBox} role={dumpNote.bad ? 'alert' : 'status'}>{dumpNote.text}</div>}
              </>
            )}
            {dumps?.length === 0 && (
              <p className={styles.hint}>{filter ? 'No stored dump matches.' : 'No dumps stored for this connection yet.'}</p>
            )}
            {dumps?.length > 0 && (
              <ul className={styles.dumpList}>
                {dumps.map((d) => (
                  <li key={d.id} className={d.id === dumpId ? styles.dumpOn : ''}>
                    <button className={styles.dumpName} onClick={() => choose(d)} aria-pressed={d.id === dumpId} title="Choose this dump to restore">
                      <span>{d.name}</span>
                      <small>
                        {new Date(`${d.created_at.replace(' ', 'T')}Z`).toLocaleString()} · {d.database || d.connection_name}
                        {' · '}{(d.bytes / 1024).toFixed(1)} KB{d.created_by ? ` · ${d.created_by}` : ''}
                      </small>
                      {d.incomplete && <small className={styles.warn}>Not complete: {d.incomplete}</small>}
                    </button>
                    <button className={styles.iconBtn} onClick={() => download(d)} title="Download" aria-label={`Download ${d.name}`}><Download size={14} /></button>
                    <button className={styles.iconBtn} onClick={() => remove(d)} title="Delete" aria-label={`Delete ${d.name}`}><Trash2 size={14} /></button>
                  </li>
                ))}
              </ul>
            )}
          </section>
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
          <button className={styles.btnGhost} onClick={close} disabled={busy}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

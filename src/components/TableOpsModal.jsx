import React, { useEffect, useState } from 'react';
import { X, AlertTriangle, Eraser, CopyPlus, PenLine, Trash2 } from 'lucide-react';
import { api } from '../utils/api';
import { backdrop } from '../utils/backdrop';
import { confirmProduction } from '../utils/environment';
import DropImpact from './DropImpact';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const OPS = {
  truncate: { title: 'Truncate table', icon: Eraser, verb: 'Truncate', destructive: true,
    blurb: 'Deletes every row. The table and its structure stay. This cannot be undone.' },
  duplicate: { title: 'Duplicate table', icon: CopyPlus, verb: 'Duplicate', destructive: false,
    blurb: 'Creates a new table with the same columns, optionally with a copy of the rows.' },
  rename: { title: 'Rename table', icon: PenLine, verb: 'Rename', destructive: false,
    blurb: 'Anything that refers to the old name — views, code, saved queries — will need updating.' },
  drop: { title: 'Drop table', icon: Trash2, verb: 'Drop', destructive: true,
    blurb: 'Removes the table and every row in it. This cannot be undone.' },
};

/**
 * TableOpsModal — truncate / duplicate / rename / drop one table.
 *
 * The server owns the per-engine SQL (SQLite has no TRUNCATE, only MySQL can
 * copy indexes, sp_rename takes an unqualified name) and refuses a destructive
 * op unless `confirm` is the exact table name. This dialog asks for that name
 * before it will even send the request, and then shows the statements that
 * actually ran — plus the server's own caveat when a copy lost its indexes.
 */
export default function TableOpsModal({ request, connection, database, onClose, onDone, toast }) {
  const table = request?.table;
  const schema = request?.schema ?? null;
  const op = request?.op;
  const meta = OPS[op];
  const [newName, setNewName] = useState(op === 'duplicate' ? `${table}_copy` : table || '');
  const [withData, setWithData] = useState(true);
  const [cascade, setCascade] = useState(false);
  const [restartIdentity, setRestartIdentity] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [impact, setImpact] = useState(undefined);   // undefined: still being read

  // What points at the table, before its name is typed back. Only for the two that destroy rows.
  const connectionId = connection?.id;
  useEffect(() => {
    if (!meta?.destructive || !connectionId) return undefined;
    let live = true;
    Promise.resolve()
      .then(() => api.objectDependencies(connectionId, { database, schema, name: table }))
      .catch(() => null)
      .then((r) => { if (live) setImpact(r ?? null); });
    return () => { live = false; };
  }, [meta, connectionId, database, schema, table]);

  if (!request || !meta) return null;
  const needsName = op === 'duplicate' || op === 'rename';
  const nameOk = !needsName || (newName.trim() && newName.trim() !== table);
  const ready = !busy && nameOk && (!meta.destructive || confirm === table) && !result?.success;
  const qualified = schema ? `${schema}.${table}` : table;
  // While it runs the window stays, or a failure goes unnoticed.
  const close = () => { if (!busy) onClose(); };

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      // No connection, no way to know it is not production: nothing runs.
      if (!connection || !await confirmProduction(connection, `${op} the table ${qualified}`)) return;
      const r = await api.tableOp({
        connectionId: connection.id,
        database,
        schema,
        table,
        op,
        ...(needsName ? { newName: newName.trim() } : {}),
        ...(op === 'duplicate' ? { withData } : {}),
        ...(op === 'truncate' || op === 'drop' ? { cascade } : {}),
        ...(op === 'truncate' ? { restartIdentity } : {}),
        ...(meta.destructive ? { confirm } : {}),
      });
      setResult(r);
      if (r.success) {
        toast?.(`${meta.verb} ${qualified}: done`, 'success');
        onDone?.(r);
      } else if (r.code === 'READ_ONLY') {
        toast?.('The server is read-only. Restart it with ALLOW_DB_WRITES=1 to change tables.', 'error');
      }
    } catch (e) {
      setResult({ success: false, error: e.message });
    } finally {
      setBusy(false);
    }
  };

  const Icon = meta.icon;
  return (
    <div className={base.backdrop} {...backdrop(close)}>
      <div className={base.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label={meta.title}>
        <div className={base.head}>
          <div>
            <h2 className={base.title}><Icon size={17} /> {meta.title}</h2>
            <p className={base.sub}><strong>{qualified}</strong> on <strong>{connection?.name}</strong>. {meta.blurb}</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={close} disabled={busy} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          {needsName && (
            <label className={extra.field}>
              {op === 'duplicate' ? 'Name of the copy' : 'New name'}
              <input value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New table name" autoFocus />
            </label>
          )}
          {op === 'duplicate' && (
            <label className={base.check}>
              <input type="checkbox" checked={withData} onChange={(e) => setWithData(e.target.checked)} />
              Copy the rows too
            </label>
          )}
          {(op === 'truncate' || op === 'drop') && (
            <label className={base.check}>
              <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
              Cascade to tables that reference this one
            </label>
          )}
          {op === 'truncate' && (
            <label className={base.check}>
              <input type="checkbox" checked={restartIdentity} onChange={(e) => setRestartIdentity(e.target.checked)} />
              Restart identity / auto-increment counters
            </label>
          )}

          {meta.destructive && !result?.success && <DropImpact impact={impact} />}

          {meta.destructive && (
            <div className={base.confirmRow}>
              <AlertTriangle size={14} className={base.warnIcon} />
              <span>Type <code>{table}</code> to confirm:</span>
              <input className={base.input} value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm table name" />
            </div>
          )}

          {result && (
            <div className={result.success ? base.okBox : base.errBox}>
              {result.success
                ? `${meta.verb} complete — ${result.statements?.length || 0} statement(s) ran.`
                : result.error || 'The operation failed.'}
              {result.success && result.structureComplete === false && (
                <div><strong>Note:</strong> the copy has the columns but not every index or constraint of the original.</div>
              )}
              {result.note && <div>{result.note}</div>}
              {result.statements?.length > 0 && (
                <pre className={extra.stmts}>{result.statements.map((s) => `${s.ok ? '✓' : '✗'} ${s.sql}`).join('\n')}</pre>
              )}
            </div>
          )}
        </div>

        <div className={base.foot}>
          <button className={meta.destructive ? base.btnDanger : extra.btnPrimary} disabled={!ready} onClick={run}>
            {busy ? 'Working…' : meta.verb}
          </button>
          <button className={base.btnGhost} onClick={close} disabled={busy}>{result?.success ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
}

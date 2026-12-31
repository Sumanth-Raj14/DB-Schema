import React, { useMemo, useState } from 'react';
import { X, ArrowRightLeft, AlertTriangle } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

const ON_EXISTING = [
  { id: 'skip', label: 'Skip it', destructive: false },
  { id: 'append', label: 'Append the rows', destructive: false },
  { id: 'replace', label: 'Empty it, then copy', destructive: true },
  { id: 'recreate', label: 'Drop and recreate it', destructive: true },
];

/**
 * SchemaTransferModal — copy several tables to another connection, creating
 * them there.
 *
 * The server plans it (parents before children, a cycle reported rather than
 * mis-ordered, each type converted for the target engine) and names every
 * conversion that changes meaning — a timestamptz landing in MySQL loses its
 * zone and the data still LOOKS fine. So the flow is preview first, and Transfer
 * only runs the exact settings that were previewed. Replace/recreate destroy
 * target data, so they also need the target connection's name typed back.
 */
export default function SchemaTransferModal({ source, sourceDatabase, connections, model, onClose, toast }) {
  const tables = useMemo(
    () => (model?.schemas || []).filter((s) => !s.system).flatMap((s) => (s.tables || []).map((t) => t.name)),
    [model],
  );
  const targets = (connections || []).filter((c) => String(c.id) !== String(source.id));
  const [targetId, setTargetId] = useState(targets[0]?.id ?? '');
  const [targetDatabase, setTargetDatabase] = useState('');
  const [targetSchema, setTargetSchema] = useState('');
  const [picked, setPicked] = useState(() => new Set(tables));
  const [onExisting, setOnExisting] = useState('skip');
  const [includeData, setIncludeData] = useState(true);
  const [confirm, setConfirm] = useState('');
  const [plan, setPlan] = useState(null);         // { key, ...server plan }
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const target = targets.find((c) => String(c.id) === String(targetId));
  const destructive = ON_EXISTING.find((o) => o.id === onExisting)?.destructive;
  const body = {
    sourceConnectionId: source.id,
    sourceDatabase: sourceDatabase || undefined,
    targetConnectionId: targetId,
    targetDatabase: targetDatabase || undefined,
    targetSchema: targetSchema || null,
    tables: [...picked],
    onExisting,
    includeData,
  };
  // The settings a preview was made for. Change any of them and the preview is
  // stale, so Transfer is disabled until it is refreshed.
  const settingsKey = JSON.stringify(body);
  const previewFresh = plan && plan.key === settingsKey;

  const doPreview = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api.transferSchema({ ...body, preview: true });
      if (r.success) setPlan({ ...r, key: settingsKey });
      else { setPlan(null); setError(r.error || 'The plan could not be made.'); }
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const doTransfer = async () => {
    setBusy(true); setError(null);
    try {
      if (!await confirmTarget(target.id, `copy tables into ${target.name}`, toast)) return;
      const r = await api.transferSchema({ ...body, preview: false });
      setResult(r);
      if (r.success) toast?.(`Transferred to ${target?.name}`, 'success');
      else if (r.code === 'READ_ONLY') setError('The server is read-only. Restart it with ALLOW_DB_WRITES=1 to transfer.');
      else setError(r.error || 'The transfer failed.');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const toggle = (name) => setPicked((prev) => {
    const next = new Set(prev);
    next.has(name) ? next.delete(name) : next.add(name);
    return next;
  });

  const canRun = previewFresh && !busy && !result?.success
    && plan.steps?.some((s) => s.action !== 'skip')
    && (!destructive || confirm === target?.name);

  return (
    <div className={base.backdrop} onClick={busy ? undefined : onClose}>
      <div className={[base.modal, 'u-width-min-780px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Copy tables to another connection">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><ArrowRightLeft size={17} /> Copy tables to another connection</h2>
            <p className={base.sub}>From <strong>{source.name}</strong>. Target tables are created with types converted for the target engine; foreign keys are added after the data.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} disabled={busy} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          {!targets.length && <div className={base.errBox}>Add a second connection to copy tables into.</div>}
          {targets.length > 0 && (
            <>
              <div className={extra.row}>
                <label className={extra.field}>Target connection
                  <select value={targetId} onChange={(e) => setTargetId(e.target.value)} aria-label="Target connection">
                    {targets.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.type})</option>)}
                  </select>
                </label>
                <label className={extra.field}>Target database <input value={targetDatabase} onChange={(e) => setTargetDatabase(e.target.value)} placeholder="its default" aria-label="Target database" /></label>
                <label className={extra.field}>Target schema <input value={targetSchema} onChange={(e) => setTargetSchema(e.target.value)} placeholder="its default" aria-label="Target schema" /></label>
              </div>

              <div className={extra.row}>
                <label className={extra.field}>If a table already exists there
                  <select value={onExisting} onChange={(e) => setOnExisting(e.target.value)} aria-label="If a table already exists">
                    {ON_EXISTING.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </label>
                <label className={base.check}><input type="checkbox" checked={includeData} onChange={(e) => setIncludeData(e.target.checked)} /> Copy the rows too</label>
              </div>

              <div className="u-max-height-150px u-overflow-auto u-display-flex u-flex-wrap-wrap u-gap-4px-14px" aria-label="Tables to copy">
                {tables.map((n) => (
                  <label key={n} className={base.check}><input type="checkbox" checked={picked.has(n)} onChange={() => toggle(n)} aria-label={`Copy ${n}`} /> <span className={extra.mono}>{n}</span></label>
                ))}
              </div>
            </>
          )}

          {error && <div className={base.errBox} role="alert">{error}</div>}

          {plan && (
            <div aria-label="Transfer plan">
              <div className={base.stats}>{plan.summary}{!previewFresh && ' — settings changed since this preview'}</div>
              <table className={extra.table}>
                <thead><tr><th>Table</th><th>What happens</th></tr></thead>
                <tbody>
                  {(plan.steps || []).map((s) => (
                    <tr key={s.table}>
                      <td className={extra.mono}>{s.table}</td>
                      <td>
                        {s.action === 'skip' ? `skipped — ${s.reason}` : ({
                          create: 'created', append: 'rows appended', replace: 'emptied, then refilled', recreate: 'dropped and recreated',
                        })[s.action]}
                        {s.action !== 'skip' && !s.copyData ? ' (structure only)' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {plan.losses?.length > 0 && (
                <div className={base.warn} aria-label="Conversions that change meaning">
                  <AlertTriangle size={12} /> Conversions that change meaning:
                  <ul className="u-margin-4px-0-0">
                    {plan.losses.flatMap((l) => l.columns.map((c) => (
                      <li key={`${l.table}.${c.column}.${c.note}`} className={extra.mono}>{l.table}.{c.column}: {c.from} → {c.to} — {c.note}</li>
                    )))}
                  </ul>
                </div>
              )}
              {plan.warnings?.map((w) => <div key={w} className={base.warn}><AlertTriangle size={12} /> {w}</div>)}
            </div>
          )}

          {destructive && previewFresh && (
            <div className={base.confirmRow}>
              <AlertTriangle size={14} className={base.warnIcon} />
              <span>This empties or drops tables on <strong>{target?.name}</strong>. Type <code>{target?.name}</code> to confirm:</span>
              <input className={base.input} value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm target connection name" />
            </div>
          )}

          {result && (
            <div className={result.success ? base.okBox : base.errBox} aria-label="Transfer result">
              {(result.results || []).map((r) => (
                <div key={r.table}>
                  <span className={extra.mono}>{r.table}</span>: {r.skipped ? 'skipped' : r.error ? `failed — ${r.error}` : `${r.created ? 'created, ' : ''}${r.copied} rows copied${r.capped ? ' (capped)' : ''}`}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className={base.foot}>
          <button className={base.btnGhost} onClick={doPreview} disabled={busy || !targetId || !picked.size}>Preview</button>
          <button className={destructive ? base.btnDanger : extra.btnPrimary} onClick={doTransfer} disabled={!canRun}>
            {busy && previewFresh ? 'Transferring…' : 'Transfer'}
          </button>
          <button className={base.btnGhost} onClick={onClose} disabled={busy}>{result?.success ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
}

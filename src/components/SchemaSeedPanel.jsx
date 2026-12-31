import React, { useMemo, useState } from 'react';
import { X, Sprout, AlertTriangle, Check, Loader2 } from 'lucide-react';
import { api } from '../utils/api';
import { planSeed, totalRows } from '../utils/seedPlan';
import { genCell, rowBatches } from '../utils/mockGen';
import { quoteId, qualify, literal } from '../utils/rowSql';
import { confirmProduction } from '../utils/environment';
import { ddlKind } from '../utils/objectDdl';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const INT_TYPE = /int|serial|number|numeric\(\s*\d+\s*(,\s*0\s*)?\)/i;
const SQL_KINDS = new Set(['postgres', 'mysql', 'mssql', 'oracle', 'sqlite', 'duckdb']);
const tkey = (schema, name) => `${schema ?? ''}.${name}`;

/** A table's single integer primary-key column, or null. Only those can be offset. */
function intKey(t) {
  const pk = t.primaryKey?.length ? t.primaryKey : (t.columns || []).filter((c) => c.isPk).map((c) => c.name);
  if (pk.length !== 1) return null;
  const col = (t.columns || []).find((c) => c.name === pk[0]);
  return col && INT_TYPE.test(String(col.type || '')) ? col.name : null;
}

/**
 * SchemaSeedPanel — fill a whole schema with valid test data.
 *
 * seedPlan.js orders tables parents-first and DRAWS every foreign key from a
 * parent row it generated, so the server accepts the rows with every FK
 * enforced. Two things only a live database knows are handled here:
 *
 *   - existing rows. The plan numbers integer keys 1, 2, 3…, which collides with
 *     any row already there. Each single integer key is offset past its current
 *     MAX() first.
 *   - PostgreSQL sequences. Explicit ids do not advance a serial/identity
 *     sequence, so the next ordinary INSERT would collide with a seeded row.
 *     After seeding, each one is set to the new MAX.
 */
export default function SchemaSeedPanel({ connection, database, model, onClose, onDone, toast }) {
  const kind = ddlKind(connection?.type);
  const tables = useMemo(
    () => (model?.schemas || []).filter((s) => !s.system).flatMap((s) => (s.tables || []).map((t) => ({ ...t, schema: t.schema ?? s.name }))),
    [model],
  );
  const [picked, setPicked] = useState(() => new Set(tables.map((t) => tkey(t.schema, t.name))));
  const [perTable, setPerTable] = useState(10);
  const [counts, setCounts] = useState({});
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState(null);   // [{ name, status, inserted?, error? }]
  const [summary, setSummary] = useState(null);

  const chosen = useMemo(() => tables.filter((t) => picked.has(tkey(t.schema, t.name))), [tables, picked]);
  const countMap = useMemo(() => Object.fromEntries(chosen.map((t) => {
    const v = counts[tkey(t.schema, t.name)];
    return [t.name, Math.max(0, Math.min(10000, Number(v ?? perTable) || 0))];
  })), [chosen, counts, perTable]);
  // The plan preview: insert order, cycles and warnings, before anything is sent.
  const preview = useMemo(() => {
    if (!chosen.length) return null;
    try { return planSeed(chosen, { counts: countMap }); } catch (e) { return { error: e.message }; }
  }, [chosen, countMap]);

  if (!SQL_KINDS.has(kind)) {
    return (
      <div className={base.backdrop} onClick={onClose}>
        <div className={base.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Generate test data">
          <div className={base.head}>
            <h2 className={base.title}><Sprout size={17} /> Generate test data</h2>
            <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
          </div>
          <div className={base.body}><div className={base.errBox}>Whole-schema seeding is for SQL databases; {connection?.type} is not one.</div></div>
        </div>
      </div>
    );
  }

  const toggle = (t) => setPicked((prev) => {
    const next = new Set(prev);
    const k = tkey(t.schema, t.name);
    next.has(k) ? next.delete(k) : next.add(k);
    return next;
  });

  const run = async () => {
    setBusy(true);
    setSummary(null);
    const warnings = [];
    try {
      // No connection, no way to know it is not production: nothing runs.
      if (!connection || !await confirmProduction(connection, `insert test data into ${chosen.length} tables`)) return;
      // 1. Offsets past existing rows, for every single integer key.
      const offsets = new Map();
      for (const t of chosen) {
        const col = intKey(t);
        if (!col) continue;
        const r = await api.executeQuery(connection.id,
          `SELECT MAX(${quoteId(kind, col)}) AS m FROM ${qualify(kind, t.schema, t.name)}`, { database });
        if (r?.success) {
          const m = Number(r.rows?.[0]?.m ?? r.rows?.[0]?.M ?? 0) || 0;
          offsets.set(tkey(t.schema, t.name), { col, base: m });
        } else {
          warnings.push(`Could not read the current maximum of ${t.name}.${col}; its keys start at 1.`);
        }
      }

      // 2. The plan, with keys offset and realistic values for everything else.
      const plan = planSeed(chosen, {
        counts: countMap,
        cellFor: (col, { table: t, index }) => {
          const off = offsets.get(tkey(t.schema, t.name));
          if (off && off.col === col.name) return off.base + index + 1;
          return genCell(col, index, { gen: 'auto', params: {} });
        },
      });
      warnings.push(...plan.warnings);

      // 3. Insert parents first. Stop at the first failure: every child after it
      //    would fail its foreign key anyway, and the report should say why once.
      const names = [...plan.order, ...plan.cyclic];
      const progress = names.map((name) => ({ name, status: 'pending' }));
      setSteps(progress);
      let failed = false;
      for (let i = 0; i < names.length; i++) {
        const entry = plan.tables[names[i]];
        if (!entry || !entry.rows.length) { progress[i] = { ...progress[i], status: 'ok', inserted: 0 }; continue; }
        // In order: a row that points at another row of its own table points at an earlier one.
        let done = 0;
        const rowAt = (n) => entry.columns.map((c) => (entry.rows[n][c] === undefined ? null : entry.rows[n][c]));
        for (const rows of rowBatches(entry.rows.length, rowAt)) {
          const r = await api.bulkInsert(connection.id, {
            database, schema: entry.schema, table: names[i], columns: entry.columns, rows,
          });
          const errs = Array.isArray(r?.errors) ? r.errors : [];
          done += r?.inserted ?? (r?.success ? rows.length : 0);
          if (!r?.success || errs.length) {
            progress[i] = { ...progress[i], status: 'error', inserted: done, error: r?.error || errs[0]?.error || errs[0]?.message || 'Insert failed' };
            failed = true;
            break;
          }
          progress[i] = { ...progress[i], inserted: done };
          setSteps([...progress]);
        }
        if (!failed) progress[i] = { ...progress[i], status: 'ok' };
        setSteps([...progress]);
        if (failed) break;
      }

      // 4. PostgreSQL: move each sequence past the seeded ids.
      let resynced = 0;
      if (!failed && kind === 'postgres') {
        for (const t of chosen) {
          const col = intKey(t);
          if (!col) continue;
          const target = qualify(kind, t.schema, t.name);
          const r = await api.executeQuery(connection.id,
            `SELECT setval(pg_get_serial_sequence(${literal(kind, target)}, ${literal(kind, col)}), (SELECT MAX(${quoteId(kind, col)}) FROM ${target}))`,
            { database, allowWrite: true });
          if (r?.success) resynced++;
        }
      }

      const inserted = progress.reduce((n, s) => n + (s.inserted || 0), 0);
      setSummary({ ok: !failed, inserted, resynced, warnings });
      if (!failed) {
        toast?.(`Seeded ${inserted} rows across ${progress.length} tables`, 'success');
        onDone?.();
      }
    } catch (e) {
      setSummary({ ok: false, error: e.message, warnings });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={base.backdrop} onClick={busy ? undefined : onClose}>
      <div className={[base.modal, 'u-width-min-720px-94vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Generate test data">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><Sprout size={17} /> Generate test data for the whole schema</h2>
            <p className={base.sub}>
              Parents are filled before children and every foreign key points at a row that exists, so
              the rows pass the database&apos;s own constraints. Integer keys continue after the rows already there.
            </p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} disabled={busy} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <div className={extra.row}>
            <label className={extra.field}>
              Rows per table
              <input type="number" min={0} max={10000} value={perTable} onChange={(e) => setPerTable(e.target.value)} aria-label="Rows per table" />
            </label>
            <span className={extra.muted}>{chosen.length} of {tables.length} tables selected</span>
          </div>

          <div className="u-max-height-220px u-overflow-auto">
            <table className={extra.table}>
              <thead><tr><th></th><th>Table</th><th className="u-width-90px">Rows</th></tr></thead>
              <tbody>
                {tables.map((t) => {
                  const k = tkey(t.schema, t.name);
                  return (
                    <tr key={k}>
                      <td><input type="checkbox" checked={picked.has(k)} onChange={() => toggle(t)} aria-label={`Seed ${t.name}`} /></td>
                      <td className={extra.mono}>{t.schema ? `${t.schema}.` : ''}{t.name}</td>
                      <td>
                        <input
                          type="number" min={0} max={10000} className="u-width-70px"
                          value={counts[k] ?? perTable}
                          onChange={(e) => setCounts((c) => ({ ...c, [k]: e.target.value }))}
                          disabled={!picked.has(k)}
                          aria-label={`Rows for ${t.name}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {preview?.error && <div className={base.errBox}>{preview.error}</div>}
          {preview && !preview.error && (
            <div className={extra.muted} aria-label="Insert order">
              Insert order: {[...preview.order, ...preview.cyclic].join(' → ') || '—'} · {totalRows(preview)} rows
              {preview.warnings.map((w) => <div key={w} className={base.warn}><AlertTriangle size={12} /> {w}</div>)}
            </div>
          )}

          {steps && (
            <ul className={[extra.muted, 'u-list-style-none u-padding-0 u-margin-0'].filter(Boolean).join(' ')} aria-label="Progress">
              {steps.map((s) => (
                <li key={s.name}>
                  {s.status === 'ok' ? <Check size={12} /> : s.status === 'error' ? <X size={12} /> : <Loader2 size={12} />}
                  {' '}{s.name}{s.status === 'ok' || s.inserted ? ` — ${s.inserted} rows` : ''}{s.error ? ` — ${s.error}` : ''}
                </li>
              ))}
            </ul>
          )}

          {summary && (
            <div className={summary.ok ? base.okBox : base.errBox}>
              {summary.error || (summary.ok
                ? `Inserted ${summary.inserted} rows.${summary.resynced ? ` ${summary.resynced} sequence(s) moved past the new ids.` : ''}`
                : 'Stopped at the first table that failed; the tables before it were filled, and the progress list says how many rows each one has.')}
              {summary.warnings.map((w) => <div key={w}>{w}</div>)}
            </div>
          )}
        </div>

        <div className={base.foot}>
          <button className={extra.btnPrimary} disabled={busy || !chosen.length || !!preview?.error || summary?.ok} onClick={run}>
            {busy ? 'Seeding…' : 'Generate and insert'}
          </button>
          <button className={base.btnGhost} onClick={onClose} disabled={busy}>{summary?.ok ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
}

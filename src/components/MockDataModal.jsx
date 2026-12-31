import { useState, useMemo, useCallback, useEffect } from 'react';
import { X, Loader2, Wand2, Eye, Play, TriangleAlert } from 'lucide-react';
import { api } from '../utils/api';
import { GENERATORS, GEN_ORDER, defaultParams, defaultGen, genCell, num } from '../utils/mockGen';
import { confirmProduction } from '../utils/environment';
import { LANGUAGES } from '../utils/i18n';
import styles from './MockDataModal.module.css';

const MAX_ROWS = 100000;
const PREVIEW_ROWS = 5;
const BATCH_ROWS = 1000;
// JSON characters per request. A character is at most 3 bytes on the wire, so this stays under 10 MB.
const BATCH_CHARS = 2_000_000;


/** Render a generated value for the preview grid. */
function previewCell(v) {
  if (v === null || v === undefined) return <span className={styles.nullTag}>NULL</span>;
  if (typeof v === 'boolean') return String(v);
  return String(v);
}

/**
 * MockDataModal — DBeaver-style mock/test-data generator. Builds N rows honoring a
 * per-column generator, then bulk-inserts them into a live table.
 *
 * Props:
 *   table         { name, schema, columns?, primaryKey? }
 *   columns       [{ name, type, nullable, isPk, isAutoIncrement? }]
 *   connectionId  App-DB connection id.
 *   database      Optional sibling database name (passed through to the server).
 *   onClose       () => void   — close (also Esc + backdrop).
 *   toast         (msg, kind?) => void — 'success' | 'error' | 'warn'.
 */
export default function MockDataModal({ table, columns, connectionId, database, onClose, toast }) {
  const cols = useMemo(() => (Array.isArray(columns) && columns.length ? columns : (table?.columns || [])), [columns, table]);

  const [count, setCount] = useState(100);
  const [busy, setBusy] = useState(false);
  const [locale, setLocale] = useState('en'); // whose names and cities are generated
  const [result, setResult] = useState(null); // { kind:'success'|'warn'|'error', msg, errors? }

  // Per-column generator config, keyed by column name.
  const [cfg, setCfg] = useState(() => {
    const init = {};
    for (const c of cols) {
      const gen = defaultGen(c);
      init[c.name] = { gen, params: defaultParams(gen) };
    }
    return init;
  });

  // Esc closes.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !busy) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const setGen = (name, gen) => setCfg((prev) => ({ ...prev, [name]: { gen, params: defaultParams(gen) } }));
  const setParam = (name, key, value) =>
    setCfg((prev) => ({ ...prev, [name]: { ...prev[name], params: { ...prev[name].params, [key]: value } } }));

  const activeCols = useMemo(() => cols.filter((c) => cfg[c.name]?.gen !== 'skip'), [cols, cfg]);
  const skippedCount = cols.length - activeCols.length;

  const clamped = Math.max(1, Math.min(MAX_ROWS, num(count, 1)));

  // One generated row. A generator that cannot work (a bad pattern) says for which column.
  const buildRow = useCallback((i) => activeCols.map((c) => {
    try { return genCell(c, i, cfg[c.name] || { gen: 'auto', params: {} }, locale); }
    catch (e) { throw new Error(`${c.name}: ${e.message}`); }
  }), [activeCols, cfg, locale]);

  // Preview — first few rows, recomputed on config/count change.
  const preview = useMemo(() => {
    try { return { rows: Array.from({ length: Math.min(PREVIEW_ROWS, clamped) }, (_, i) => buildRow(i)) }; }
    catch (e) { return { rows: [], error: e.message }; }
  }, [buildRow, clamped]);

  async function run() {
    if (!activeCols.length) { toast?.('All columns skipped — nothing to insert', 'warn'); return; }
    if (connectionId == null) { toast?.('No connection', 'error'); return; }
    // Busy from here, so that a second click cannot start a second run.
    setBusy(true);
    setResult(null);
    let inserted = 0;
    const errs = [];
    const setProblem = (why) => {   // a name the translator knows, so the texts given to it are translated
      const msg = inserted ? `${why} — ${inserted} of ${clamped} rows had already been inserted.` : why;
      toast?.(msg, 'error');
      setResult({ kind: 'error', msg, errors: errs });
    };
    try {
      // The table window hands over only an id. The connection is read now, and nothing is
      // inserted when it cannot be: an unknown connection may be the production one.
      const conn = (await api.getConnections()).connections?.find((c) => String(c.id) === String(connectionId));
      if (!conn) { setProblem('This connection could not be checked, so nothing was inserted.'); return; }
      if (!await confirmProduction(conn, `insert ${clamped} generated rows into ${table?.name}`)) return;

      // In batches: one request has a size limit (10 MB), and building 100k rows at once freezes the window.
      for (let from = 0; from < clamped;) {
        const rows = [];
        for (let size = 0; from < clamped && rows.length < BATCH_ROWS && size < BATCH_CHARS; from++) {
          const row = buildRow(from);
          rows.push(row);
          size += JSON.stringify(row).length;
        }
        const res = await api.bulkInsert(connectionId, {
          database,
          schema: table?.schema,
          table: table?.name,
          columns: activeCols.map((c) => c.name),
          rows,
        });
        errs.push(...(Array.isArray(res?.errors) ? res.errors : []));
        inserted += res?.inserted ?? (res?.success ? rows.length : 0);
        if (!res?.success) { setProblem(res?.error || 'Bulk insert failed'); return; }
      }
      toast?.(`Inserted ${inserted}`, errs.length ? 'warn' : 'success');
      setResult(errs.length
        ? { kind: 'warn', msg: `Inserted ${inserted} with ${errs.length} error${errs.length === 1 ? '' : 's'}.`, errors: errs }
        : { kind: 'success', msg: `Inserted ${inserted} row${inserted === 1 ? '' : 's'} into ${table?.name}.` });
    } catch (e) {
      setProblem(e.message);
    } finally {
      setBusy(false);
    }
  }

  const qualified = [table?.schema, table?.name].filter(Boolean).join('.');

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <div className={styles.modal} role="dialog" aria-label="Generate mock data">
        {/* Header */}
        <div className={styles.header}>
          <Wand2 size={15} className={styles.icon} />
          <span className={styles.title}>Generate mock data</span>
          {qualified && <span className={styles.sub}>{qualified}</span>}
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={() => !busy && onClose?.()} title="Close (Esc)" disabled={busy}><X size={16} /></button>
        </div>

        {/* Body */}
        <div className={styles.body}>
          {/* Row count */}
          <div className={styles.controls}>
            <label className={styles.field}>
              <span className={styles.sectionLabel}>Rows</span>
              <input
                className={`input ${styles.countInput}`}
                type="number"
                min={1}
                max={MAX_ROWS}
                value={count}
                disabled={busy}
                onChange={(e) => setCount(e.target.value)}
              />
            </label>
            {activeCols.some((c) => GENERATORS[cfg[c.name]?.gen]?.people) && (
              <label className={styles.field}>
                <span className={styles.sectionLabel}>Names and cities</span>
                <select className="select" value={locale} disabled={busy} onChange={(e) => setLocale(e.target.value)}>
                  {Object.entries(LANGUAGES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
              </label>
            )}
            <span className={styles.note}>Max {MAX_ROWS.toLocaleString()} rows. {skippedCount > 0 && `${skippedCount} column${skippedCount === 1 ? '' : 's'} skipped.`}</span>
          </div>

          {/* Per-column generators */}
          <div className={styles.sectionLabel} style={{ padding: '4px 14px 0' }}>Columns</div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Type</th>
                  <th>Generator</th>
                  <th>Options</th>
                </tr>
              </thead>
              <tbody>
                {cols.map((c) => {
                  const cc = cfg[c.name] || { gen: 'auto', params: {} };
                  const skipped = cc.gen === 'skip';
                  const defs = GENERATORS[cc.gen]?.params || [];
                  return (
                    <tr key={c.name} className={skipped ? styles.rowSkipped : ''}>
                      <td className={styles.nowrap}>
                        <span className={styles.colName}>{c.name}</span>
                        {c.isPk && <span className={styles.tag}>PK</span>}
                        {c.nullable && <span className={styles.tagDim}>null</span>}
                      </td>
                      <td className={`${styles.nowrap} ${styles.muted}`}>{c.type || '—'}</td>
                      <td>
                        <select
                          className={`select ${styles.genSelect}`}
                          value={cc.gen}
                          disabled={busy}
                          onChange={(e) => setGen(c.name, e.target.value)}
                        >
                          {GEN_ORDER.map((id) => (
                            <option key={id} value={id}>{GENERATORS[id].label}</option>
                          ))}
                        </select>
                      </td>
                      <td className={styles.optsCell}>
                        {defs.length === 0 ? (
                          <span className={styles.nullTag}>—</span>
                        ) : (
                          <div className={styles.opts}>
                            {defs.map((d) => (
                              <label key={d.key} className={styles.param}>
                                <span className={styles.paramLabel}>{d.label}</span>
                                <input
                                  className={`input ${styles.paramInput} ${d.wide ? styles.paramWide : ''}`}
                                  type={d.kind === 'number' ? 'number' : d.kind === 'date' ? 'date' : 'text'}
                                  value={cc.params[d.key] ?? ''}
                                  disabled={busy}
                                  placeholder={d.wide ? d.label : ''}
                                  onChange={(e) => setParam(c.name, d.key, e.target.value)}
                                />
                              </label>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Preview */}
          <div className={styles.sectionLabel} style={{ padding: '10px 14px 0', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Eye size={12} /> Preview <span className={styles.previewHint}>first {preview.rows.length} of {clamped.toLocaleString()}</span>
          </div>
          {preview.error && (
            <div role="alert" className={`${styles.resultBar} ${styles.resErr}`}>
              <TriangleAlert size={13} className={styles.resIcon} />
              <div>{preview.error}</div>
            </div>
          )}
          <div className={styles.previewWrap}>
            {activeCols.length === 0 ? (
              <div className={styles.previewEmpty}>All columns skipped — the DB will fill defaults / auto-increment.</div>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>{activeCols.map((c) => <th key={c.name}>{c.name}</th>)}</tr>
                </thead>
                <tbody>
                  {preview.rows.map((row, ri) => (
                    <tr key={ri}>{row.map((v, ci) => <td key={ci}>{previewCell(v)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Result banner */}
          {result && (
            <div className={`${styles.resultBar} ${result.kind === 'success' ? styles.resOk : result.kind === 'warn' ? styles.resWarn : styles.resErr}`}>
              {result.kind !== 'success' && <TriangleAlert size={13} className={styles.resIcon} />}
              <div>
                <div>{result.msg}</div>
                {result.errors && result.errors.length > 0 && (
                  <ul className={styles.errList}>
                    {result.errors.slice(0, 5).map((er, i) => <li key={i}>{typeof er === 'string' ? er : (er.error || er.message || JSON.stringify(er))}</li>)}
                    {result.errors.length > 5 && <li>…and {result.errors.length - 5} more</li>}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <span className={styles.footInfo}>
            {activeCols.length} column{activeCols.length === 1 ? '' : 's'} · {clamped.toLocaleString()} row{clamped === 1 ? '' : 's'}
          </span>
          <div className={styles.spacer} />
          <button className="btn" onClick={() => !busy && onClose?.()} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={run} disabled={busy || activeCols.length === 0 || !!preview.error}>
            {busy ? <Loader2 size={13} className={styles.spin} /> : <Play size={13} />}
            {busy ? 'Inserting…' : 'Generate & insert'}
          </button>
        </div>
      </div>
    </div>
  );
}

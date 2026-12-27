import { useState, useEffect, useMemo } from 'react';
import {
  Play, Loader, ChevronLeft, ChevronRight, CheckCircle2, Table,
} from 'lucide-react';
import { api } from '../utils/api';
import styles from './WalkthroughView.module.css';

// Cap rendered rows so a large result set can't flood the pane.
const MAX_ROWS = 50;

/* Read the column names from a learnQuery result, tolerating either an explicit
   `fields` list or inferring them from the first row's keys. */
function fieldNames(res) {
  if (Array.isArray(res?.fields) && res.fields.length) {
    return res.fields.map((f) => (typeof f === 'string' ? f : f?.name || String(f)));
  }
  if (Array.isArray(res?.rows) && res.rows.length) return Object.keys(res.rows[0]);
  return [];
}

function cellText(v) {
  if (v == null) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/* Highlight lines in `sql` that don't appear (trimmed) in the previous step's
   SQL — the common walkthrough pattern is "same query + one more clause", so a
   line-level set diff emphasizes what changed without a real diff algorithm.
   ponytail: line-set heuristic, swap for a token diff only if steps rewrite lines in place. */
function DiffedSql({ sql, prevSql }) {
  const prevLines = useMemo(
    () => new Set((prevSql || '').split('\n').map((l) => l.trim()).filter(Boolean)),
    [prevSql],
  );
  const lines = (sql || '').split('\n');
  return (
    <pre className={styles.sql}>
      {lines.map((line, i) => {
        const changed = prevSql != null && line.trim() && !prevLines.has(line.trim());
        return (
          <span key={i} className={changed ? styles.sqlChanged : styles.sqlLine}>
            {line || ' '}
            {i < lines.length - 1 ? '\n' : ''}
          </span>
        );
      })}
    </pre>
  );
}

/* Read-only result table. Values render as React children (XSS-safe); NULL is a
   dim tag; rows are capped at MAX_ROWS. */
function ResultGrid({ fields, rows }) {
  if (!rows.length) {
    return <div className={styles.emptyState}>Query ran successfully — no rows returned.</div>;
  }
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <>
      <div className={styles.resultScroll}>
        <table className={styles.resultTable}>
          <thead>
            <tr>
              <th className={styles.rowNumHead}>#</th>
              {fields.map((f) => <th key={f}>{f}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={i}>
                <td className={styles.rowNum}>{i + 1}</td>
                {fields.map((f) => {
                  const txt = cellText(row[f]);
                  return (
                    <td key={f} title={txt == null ? 'NULL' : txt}>
                      {txt == null ? <span className={styles.nullCell}>NULL</span> : txt}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > MAX_ROWS && (
        <div className={styles.diffNote}>Showing first {MAX_ROWS} of {rows.length} rows.</div>
      )}
    </>
  );
}

export default function WalkthroughView({ walkthrough, onComplete }) {
  const steps = walkthrough?.steps || [];
  const [current, setCurrent] = useState(0);
  // Result is tagged with the SQL it belongs to, so "loading" is derived (data
  // for the current step hasn't arrived yet) rather than set synchronously in
  // the effect — which keeps react-hooks/set-state-in-effect happy.
  const [data, setData] = useState(null); // { sql, rows?, fields?, error? }

  const step = steps[current];
  const prevSql = current > 0 ? steps[current - 1]?.sql : null;
  const isLast = current === steps.length - 1;

  const forStep = data?.sql === step?.sql ? data : null;
  const loading = !!step?.sql && !forStep;
  const error = forStep?.error || null;
  const result = forStep && !forStep.error ? forStep : null;

  // Auto-run THIS step's SQL (read-only) whenever the step changes. A cancelled
  // flag drops stale responses if the user steps again mid-request.
  useEffect(() => {
    if (!step?.sql) return;
    let cancelled = false;
    api.learnQuery(step.sql)
      .then((res) => {
        if (cancelled) return;
        if (!res.success) { setData({ sql: step.sql, error: res.error || 'Query returned an error.' }); return; }
        setData({ sql: step.sql, rows: res.rows || [], fields: fieldNames(res) });
      })
      .catch((err) => { if (!cancelled) setData({ sql: step.sql, error: err.message }); });
    return () => { cancelled = true; };
  }, [step?.sql]);

  if (!step) {
    return <div className={styles.wrap}><div className={styles.emptyState}>No walkthrough steps.</div></div>;
  }

  const onNext = () => {
    if (isLast) onComplete?.(walkthrough.id);
    else setCurrent((i) => i + 1);
  };

  return (
    <div className={styles.wrap}>
      {/* ── Header ── */}
      <div className={styles.header}>
        <h1 className={styles.title}>{walkthrough.title}</h1>
        {walkthrough.goal && <p className={styles.goal}>{walkthrough.goal}</p>}
        <div className={styles.progress}>
          <span className={styles.progressText}>Step {current + 1} / {steps.length}</span>
          <div className={styles.dots}>
            {steps.map((s, i) => (
              <span
                key={i}
                className={`${styles.dot} ${i === current ? styles.dotActive : ''} ${i < current ? styles.dotDone : ''}`}
                title={s.title}
              />
            ))}
          </div>
        </div>
      </div>

      {/* ── Body ── */}
      <div className={styles.body}>
        <h2 className={styles.stepTitle}>{step.title}</h2>
        {step.explain && <p className={styles.explain}>{step.explain}</p>}

        <div className={styles.sqlLabel}>
          <Play size={12} /> SQL (auto-run){prevSql != null ? ' — changed lines highlighted' : ''}
        </div>
        <DiffedSql sql={step.sql} prevSql={prevSql} />

        <div className={styles.resultLabel}>
          <Table size={12} /> Result{result ? ` · ${result.rows.length} row(s)` : ''}
        </div>
        {loading && (
          <div className={styles.loading}><Loader size={15} className={styles.spin} /> Running…</div>
        )}
        {!loading && error && (
          <div className={styles.errorNotice}><strong>Database error:</strong> {error}</div>
        )}
        {!loading && !error && result && (
          <ResultGrid fields={result.fields} rows={result.rows} />
        )}
      </div>

      {/* ── Footer nav ── */}
      <div className={styles.footer}>
        <button
          className="btn"
          onClick={() => setCurrent((i) => Math.max(0, i - 1))}
          disabled={current === 0}
        >
          <ChevronLeft size={14} /> Prev
        </button>
        <button className="btn btn-primary" onClick={onNext}>
          {isLast ? <><CheckCircle2 size={14} /> Finish</> : <>Next <ChevronRight size={14} /></>}
        </button>
      </div>
    </div>
  );
}

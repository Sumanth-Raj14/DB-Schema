import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Database, Upload, Play, Loader, Eye, Table as TableIcon, ChevronRight, ChevronDown,
  CheckCircle2, XCircle, AlertTriangle, ListChecks, FlaskConical, RefreshCw, ShieldCheck,
} from 'lucide-react';
import { api } from '../utils/api';
import { compareResults } from '../learn/checkResult';
import styles from './PracticeView.module.css';

// generatePracticeTasks is authored alongside this panel (sibling task). Accept a
// default or named export, and never let a shape surprise crash the panel.
import { generatePracticeTasks } from '../learn/practiceTasks';

const LS_KEY = 'bbf_practice_id';
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024; // 64 MB client-side guard
const MAX_GRID_ROWS = 200;

/* ── small helpers ── */
function readStoredId() {
  try { return localStorage.getItem(LS_KEY) || ''; } catch { return ''; }
}
function storeId(id) {
  try { id ? localStorage.setItem(LS_KEY, id) : localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
}
// Quote a SQLite identifier by doubling embedded double-quotes.
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}
// Column list off the returned rows/fields (fields may be strings or {name}).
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
/* task field readers (tolerate small naming differences) */
const taskId = (t) => t.id || t.title || t.prompt;
const taskTitle = (t) => t.title || t.name || t.prompt || 'Task';
const taskPrompt = (t) => t.prompt || t.task || t.question || '';

/* Read-only result grid — every value rendered as a React child (XSS-safe). */
function ResultGrid({ fields, rows }) {
  if (!rows.length) {
    return <div className={styles.gridEmpty}>Query ran successfully — no rows returned.</div>;
  }
  const shown = rows.slice(0, MAX_GRID_ROWS);
  return (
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
  );
}

export default function PracticeView({ toast }) {
  const [practiceId, setPracticeId] = useState(null);
  const [tables, setTables] = useState(null);
  const [booting, setBooting] = useState(() => !!readStoredId());
  const [uploading, setUploading] = useState(false);
  const [importError, setImportError] = useState(null);

  const [activeTaskId, setActiveTaskId] = useState(null); // null → free-query mode
  const [sqlText, setSqlText] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null); // { rows, fields, rowCount, truncated }
  const [error, setError] = useState(null);
  const [grade, setGrade] = useState(null);   // { correct, reason }
  const [showSolution, setShowSolution] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());

  const fileRef = useRef(null);
  const runSeq = useRef(0); // monotonic token: only the newest run may paint output

  // On mount: reopen the last-used database if we stored one.
  useEffect(() => {
    const id = readStoredId();
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await api.practiceSchema(id);
        if (cancelled) return;
        if (res?.success) {
          setPracticeId(id);
          setTables(res.tables || []);
        } else {
          storeId(''); // stale/expired id — back to the upload screen
        }
      } catch {
        if (!cancelled) storeId('');
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const tasks = useMemo(() => {
    if (!tables) return [];
    try { return generatePracticeTasks(tables) || []; } catch { return []; }
  }, [tables]);

  const activeTask = useMemo(
    () => tasks.find((t) => taskId(t) === activeTaskId) || null,
    [tasks, activeTaskId],
  );

  const clearOutput = useCallback(() => {
    setResult(null); setError(null); setGrade(null); setShowSolution(false);
  }, []);

  const selectFree = useCallback(() => {
    setActiveTaskId(null); setSqlText(''); clearOutput();
  }, [clearOutput]);

  const selectTask = useCallback((id) => {
    setActiveTaskId(id); setSqlText(''); clearOutput();
  }, [clearOutput]);

  const insertSelect = useCallback((t) => {
    setActiveTaskId(null); clearOutput();
    setSqlText(`SELECT * FROM ${quoteIdent(t.name)} LIMIT 50;`);
  }, [clearOutput]);

  const toggleTable = useCallback((name) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  }, []);

  /* ── upload a database ── */
  const onFile = useCallback(async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = ''; // let the same file be re-picked later
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      const msg = 'That file is larger than 64 MB. Please choose a smaller SQLite database.';
      setImportError(msg); toast?.('File too large (max 64 MB)', 'error');
      return;
    }
    setUploading(true); setImportError(null);
    try {
      const buf = await file.arrayBuffer();
      const res = await api.practiceImport(buf);
      if (!res?.success) {
        const msg = res?.error || 'Could not import that file.';
        setImportError(msg); toast?.(msg, 'error');
        return;
      }
      storeId(res.practiceId);
      setPracticeId(res.practiceId);
      setTables(res.tables || []);
      setActiveTaskId(null); setSqlText(''); clearOutput();
      toast?.('Database ready — start practicing!', 'success');
    } catch (err) {
      // Envelope may throw (non-allowFailure wiring): surface the server message.
      setImportError(err.message); toast?.(err.message || 'Import failed', 'error');
    } finally {
      setUploading(false);
    }
  }, [toast, clearOutput]);

  /* ── run the current SQL (grade when a task is active) ── */
  const run = useCallback(async () => {
    const sql = sqlText.trim();
    if (!sql) { toast?.('Write a query first', 'error'); return; }
    if (!practiceId || running) return;

    const seq = ++runSeq.current;
    setRunning(true); setError(null); setGrade(null); setResult(null);
    try {
      const res = await api.practiceQuery(practiceId, sql);
      if (seq !== runSeq.current) return; // superseded by a newer run
      if (!res?.success) {
        setError(res?.error || 'Your query returned an error.');
        toast?.('Query error', 'error');
        return;
      }
      const rows = res.rows || [];
      setResult({
        rows,
        fields: fieldNames(res),
        rowCount: res.rowCount ?? rows.length,
        truncated: !!res.truncated,
      });

      if (activeTask) {
        // A truncated prefix can't be graded — comparing prefixes would report a
        // definitive verdict for the full query the user can't tell apart from a real one.
        if (res.truncated) {
          setError("This result was truncated by the server, so it can't be graded. Add a tighter filter or LIMIT.");
          return;
        }
        const sol = await api.practiceQuery(practiceId, activeTask.solutionSql);
        if (seq !== runSeq.current) return; // superseded by a newer run
        if (!sol?.success) {
          setError('Could not grade this task — the reference solution failed to run.');
          return;
        }
        if (sol.truncated) {
          setError("The reference solution's result was truncated by the server, so this task can't be graded here.");
          return;
        }
        const g = compareResults(rows, sol.rows || [], { orderMatters: !!activeTask.orderMatters });
        setGrade(g);
        if (g.correct) toast?.('Correct!', 'success');
      }
    } catch (err) {
      if (seq !== runSeq.current) return;
      setError(err.message); toast?.(`Error: ${err.message}`, 'error');
    } finally {
      if (seq === runSeq.current) setRunning(false);
    }
  }, [sqlText, practiceId, activeTask, toast, running]);

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); run(); }
  };

  /* ── swap out the database ── */
  const useDifferent = useCallback(async () => {
    if (!window.confirm('Remove this database and upload a different one? Your current practice session will be cleared.')) return;
    const old = practiceId;
    setPracticeId(null); setTables(null); setActiveTaskId(null); setSqlText(''); clearOutput();
    setImportError(null);
    storeId('');
    try { if (old) await api.practiceDelete(old); } catch { /* best effort */ }
  }, [practiceId, clearOutput]);

  /* ─────────────── render ─────────────── */

  if (booting) {
    return (
      <div className={styles.wrap}>
        <div className={styles.centerState}>
          <Loader size={20} className={styles.spin} />
          <span>Loading your practice database…</span>
        </div>
      </div>
    );
  }

  // Empty / upload state
  if (!practiceId) {
    return (
      <div className={styles.wrap}>
        <div className={styles.centerState}>
          <div className={styles.emptyCard}>
            <div className={styles.emptyIcon}><Database size={26} /></div>
            <h1 className={styles.emptyTitle}>Practice on your own data</h1>
            <p className={styles.emptyText}>
              Upload a SQLite database and practice SQL against it. Your file is opened
              strictly <strong>read-only</strong> — nothing you run can change it. We also
              generate a few graded exercises from your tables to get you started.
            </p>
            <div className={styles.privacyNote}>
              <ShieldCheck size={14} />
              <span>Read-only sandbox — only SELECT / WITH queries run.</span>
            </div>
            <input
              ref={fileRef}
              type="file"
              className={styles.hiddenInput}
              accept=".db,.sqlite,.sqlite3,application/octet-stream,application/x-sqlite3"
              onChange={onFile}
            />
            <button
              className="btn btn-primary"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
            >
              {uploading ? <Loader size={14} className={styles.spin} /> : <Upload size={14} />}
              {uploading ? 'Uploading…' : 'Choose a .db / .sqlite file'}
            </button>
            {importError && (
              <div className={styles.errorNotice}>
                <AlertTriangle size={14} />
                <span>{importError}</span>
              </div>
            )}
            <div className={styles.emptyHint}>Accepted: .db, .sqlite, .sqlite3 · up to 64 MB</div>
          </div>
        </div>
      </div>
    );
  }

  const tableList = tables || [];

  // Loaded state
  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <Database size={15} />
          <span>Your database</span>
          <span className={styles.headerMeta}>
            {tableList.length} table{tableList.length === 1 ? '' : 's'} · read-only
          </span>
        </div>
        <button className="btn" onClick={useDifferent}>
          <RefreshCw size={14} /> Use a different database
        </button>
      </div>

      <div className={styles.body}>
        {/* LEFT — schema browser */}
        <div className={styles.schema}>
          <div className={styles.sectionLabel}><TableIcon size={12} /> Tables</div>
          <div className={styles.schemaScroll}>
            {tableList.length === 0 && (
              <div className={styles.railEmpty}>No tables found in this database.</div>
            )}
            {tableList.map((t) => {
              const open = expanded.has(t.name);
              const cols = t.columns || [];
              return (
                <div key={t.name} className={styles.tableGroup}>
                  <div className={styles.tableRow}>
                    <button
                      className={styles.chevBtn}
                      onClick={() => toggleTable(t.name)}
                      aria-label={open ? 'Collapse' : 'Expand'}
                      aria-expanded={open}
                    >
                      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                    <button
                      className={styles.tableName}
                      onClick={() => insertSelect(t)}
                      title={`Insert SELECT * FROM ${t.name}`}
                    >
                      <span className={styles.tableNameText}>{t.name}</span>
                      {typeof t.rowCount === 'number' && (
                        <span className={styles.tableCount}>{t.rowCount}</span>
                      )}
                    </button>
                  </div>
                  {open && (
                    <div className={styles.colList}>
                      {cols.length === 0 && <div className={styles.colEmpty}>No columns</div>}
                      {cols.map((c) => (
                        <div key={c.name} className={styles.colRow}>
                          <span className={styles.colName}>{c.name}</span>
                          {c.type && <span className={styles.colType}>{c.type}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* RIGHT — tasks + editor */}
        <div className={styles.work}>
          <div className={styles.workInner}>
            {/* mode selector */}
            <div className={styles.sectionLabel}><ListChecks size={12} /> Practice</div>
            <div className={styles.taskList}>
              <button
                className={`${styles.taskItem} ${activeTaskId === null ? styles.taskItemActive : ''}`}
                onClick={selectFree}
              >
                <FlaskConical size={13} />
                <span className={styles.taskItemText}>Free query</span>
              </button>
              {tasks.map((t) => {
                const id = taskId(t);
                return (
                  <button
                    key={id}
                    className={`${styles.taskItem} ${activeTaskId === id ? styles.taskItemActive : ''}`}
                    onClick={() => selectTask(id)}
                  >
                    <ListChecks size={13} />
                    <span className={styles.taskItemText}>{taskTitle(t)}</span>
                  </button>
                );
              })}
            </div>

            {/* task prompt */}
            {activeTask && taskPrompt(activeTask) && (
              <section className={styles.promptBox}>
                <div className={styles.blockLabel}>Your task</div>
                <p className={styles.promptText}>{taskPrompt(activeTask)}</p>
              </section>
            )}

            {/* editor */}
            <textarea
              className={styles.editor}
              value={sqlText}
              onChange={(e) => setSqlText(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={activeTask
                ? 'Write your SQL for this task, then Run (Ctrl/⌘+Enter)…'
                : 'Write any SELECT / WITH query, then Run (Ctrl/⌘+Enter)…'}
              spellCheck="false"
              autoCapitalize="off"
              autoCorrect="off"
            />

            <div className={styles.actions}>
              <button className="btn btn-primary" onClick={run} disabled={running}>
                {running ? <Loader size={14} className={styles.spin} /> : <Play size={14} />}
                {running ? 'Running…' : 'Run'}
              </button>
              {activeTask && (
                <button className="btn" onClick={() => setShowSolution((s) => !s)}>
                  <Eye size={14} /> {showSolution ? 'Hide solution' : 'Show solution'}
                </button>
              )}
            </div>

            {activeTask && showSolution && (
              <div className={styles.solutionBox}>
                <div className={styles.blockLabel}>Solution</div>
                <pre className={styles.solutionSql}>{activeTask.solutionSql}</pre>
              </div>
            )}

            {error && (
              <div className={styles.errorNotice}>
                <AlertTriangle size={14} />
                <span><strong>Database error:</strong> {error}</span>
              </div>
            )}

            {grade?.correct && (
              <div className={styles.gradeOk}>
                <CheckCircle2 size={15} />
                <span><strong>Correct!</strong> Your results match the expected output.</span>
              </div>
            )}
            {grade && !grade.correct && (
              <div className={styles.gradeBad}>
                <XCircle size={15} />
                <span><strong>Not quite.</strong> {grade.reason} Compare your columns and rows against the task, then try again.</span>
              </div>
            )}

            {result && (
              <section className={styles.resultBlock}>
                <div className={styles.blockLabel}>
                  <TableIcon size={12} /> Result · {result.rowCount} row{result.rowCount === 1 ? '' : 's'}
                </div>
                <ResultGrid fields={result.fields} rows={result.rows} />
                {(result.truncated || result.rows.length > MAX_GRID_ROWS) && (
                  <div className={styles.truncNote}>
                    Showing first {Math.min(result.rows.length, MAX_GRID_ROWS)} rows
                    {result.truncated ? ' (result was truncated by the server)' : ''}.
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

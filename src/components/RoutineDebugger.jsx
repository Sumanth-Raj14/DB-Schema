import React, { useEffect, useRef, useState } from 'react';
import { X, Play, Square, ArrowDownToDot, ArrowRightToLine, FastForward, Loader2 } from 'lucide-react';
import { api } from '../utils/api';
import { backdrop } from '../utils/backdrop';
import { confirmProduction } from '../utils/environment';
import frame from './ObjectEditorModal.module.css';
import form from './ActionModal.module.css';
import styles from './RoutineDebugger.module.css';
import { dialog } from '../utils/dialog';

/**
 * RoutineDebugger — step through one PL/pgSQL function or procedure, line by line.
 *
 * The routine really runs on the server, so the window says so before it starts:
 * its changes are rolled back unless the user ticked Keep, and a rollback does not
 * reach everything. Closing the window ends the session.
 */

function Source({ text, current, marks, onToggle }) {
  return (
    <ol className={styles.source} aria-label="Source">
      {String(text ?? '').split('\n').map((code, i) => {
        const line = i + 1;
        return (
          <li key={line} className={`${styles.line} ${line === current ? styles.current : ''}`} aria-current={line === current ? 'step' : undefined}>
            <button
              type="button" className={styles.gutter} disabled={!onToggle}
              aria-pressed={onToggle ? marks.has(line) : undefined}
              aria-label={`Breakpoint on line ${line}`}
              onClick={() => onToggle(line, !marks.has(line))}
            >
              {line}
            </button>
            <code>{code}</code>
          </li>
        );
      })}
    </ol>
  );
}

// `head` is markup, not a list of names, so the build translates the headings.
function Grid({ label, head, rows }) {
  return (
    <table className={form.table} aria-label={label}>
      <thead><tr>{head}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className={form.mono}>{v}</td>)}</tr>)}</tbody>
    </table>
  );
}

const shown = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function RoutineDebugger({ connection, database, routine, onClose }) {
  const [candidates, setCandidates] = useState(null);
  const [oid, setOid] = useState(null);
  const [args, setArgs] = useState('');
  const [keep, setKeep] = useState(false);
  const [view, setView] = useState(null);   // the server's last answer about the run
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = useRef(null);                // id of a session the server holds for us
  const run = useRef(0);                    // answers from an earlier run are ignored
  const closed = useRef(false);             // the window is gone: nothing more may start
  const where = { connectionId: connection.id, database, schema: routine.schema, name: routine.name };

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      run.current += 1;
      if (open.current) api.routineDebugStop(open.current).catch(() => {});
    };
  }, []);

  useEffect(() => {
    let alive = true;
    api.routineDebugInfo(where).then((r) => {
      if (!alive) return;
      if (!r.success) { setError(r.error); return; }
      const first = r.candidates.find((c) => !c.reason) || r.candidates[0];
      setCandidates(r.candidates);
      setOid(first.oid);
      setArgs(first.template);
    }).catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [connection.id, database, routine.schema, routine.name]); // eslint-disable-line react-hooks/exhaustive-deps -- `where` is built from these

  /** Send one request and show what came back, unless the run has since been stopped. */
  const send = async (request) => {
    const mine = run.current;
    setBusy(true); setError('');
    try {
      const r = await request();
      if (mine !== run.current) {
        if (r.state === 'paused') api.routineDebugStop(r.id).catch(() => {}); // nobody is looking any more
        return;
      }
      if (!r.success) {
        setError(r.error);
        if (r.code !== 'BUSY') { open.current = null; setView(null); }
      } else {
        open.current = r.state === 'paused' ? r.id : null;
        setView(r);
      }
    } catch (e) {
      if (mine === run.current) setError(e.message);
    } finally {
      if (mine === run.current) setBusy(false);
    }
  };

  const start = async () => {
    const ok = await confirmProduction(connection, `run ${routine.schema}.${routine.name} and step through it`);
    if (!ok || closed.current) return;
    run.current += 1;
    setView(null);
    await send(() => api.routineDebugStart({ ...where, oid, args, keep }));
  };

  const stop = async () => {
    const id = open.current;
    if (!id) return;
    try {
      const r = await api.routineDebugStop(id);
      // Nothing left to stop while a step is out: it ended by itself, and that step's
      // answer says how (it may have committed), so it must not be thrown away.
      if (!r.success && busy) return;
      run.current += 1;
      open.current = null;
      setBusy(false);
      setError(r.success ? '' : r.error);
      setView(r.success ? r : null);
    } catch (e) { setError(e.message); }
  };

  const step = (how) => send(() => api.routineDebugStep(open.current, how));
  const toggle = (line, on) => send(() => api.routineDebugBreakpoint(open.current, view.func, line, on));

  const chosen = candidates?.find((c) => c.oid === oid);
  const paused = view?.state === 'paused';
  const over = view && !paused;
  const marks = new Set((paused ? view.breakpoints : []).filter((b) => b.func === view.func).map((b) => b.line));
  const title = `${routine.schema}.${routine.name}`;

  return (
    <div className={frame.backdrop} {...backdrop(onClose)}>
      <div className={frame.modal} {...dialog} aria-label="Step through a function">
        <div className={frame.head}>
          <div>
            <h2 className={frame.title}>Step through a function</h2>
            <p className={frame.sub}><code>{title}{chosen ? `(${chosen.signature})` : ''}</code></p>
          </div>
          <button data-dialog-close type="button" className={frame.iconBtn} onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className={styles.content}>
          {error && <p className={styles.error} role="alert">{error}</p>}
          {!candidates && !error && <p className={form.muted}><Loader2 size={13} className={styles.spin} /> Reading the function…</p>}

          {candidates && !view && (
            <>
              {candidates.length > 1 && (
                <label className={form.field}>
                  Overload
                  <select
                    value={oid}
                    onChange={(e) => {
                      const next = candidates.find((c) => c.oid === Number(e.target.value));
                      setOid(next.oid); setArgs(next.template);
                    }}
                  >
                    {candidates.map((c) => <option key={c.oid} value={c.oid}>{`${routine.name}(${c.signature})`}</option>)}
                  </select>
                </label>
              )}
              {chosen?.reason && <p className={styles.error}>{chosen.reason}</p>}
              <label className={form.field}>
                Arguments, written as in SQL
                <textarea value={args} onChange={(e) => setArgs(e.target.value)} spellCheck={false} />
              </label>
              <label className={styles.check}>
                <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                Keep the changes it makes when it finishes
              </label>
              <p className={styles.note}>
                The function really runs on this database. Unless you keep them, its changes are rolled back at the end.
                A rollback cannot undo sequence numbers already handed out, anything done outside this database
                (another server, files, programs, web requests) or signals sent to other sessions.
                While it is paused, what it has changed stays locked; after 5 minutes without a step it is rolled back.
              </p>
              <div className={styles.toolbar}>
                <button type="button" className={form.btnPrimary} onClick={start} disabled={busy || !chosen || !!chosen.reason}>
                  {busy ? <Loader2 size={13} className={styles.spin} /> : <Play size={13} />} Start stepping
                </button>
              </div>
              {chosen && <Source text={chosen.source} marks={marks} />}
            </>
          )}

          {paused && (
            <>
              <div className={styles.toolbar} role="toolbar" aria-label="Debugger controls">
                <button type="button" className={form.btnPrimary} onClick={() => step('into')} disabled={busy}><ArrowDownToDot size={13} /> Step into</button>
                <button type="button" className={form.btnPrimary} onClick={() => step('over')} disabled={busy}><ArrowRightToLine size={13} /> Step over</button>
                <button type="button" className={form.btnPrimary} onClick={() => step('continue')} disabled={busy}><FastForward size={13} /> Continue</button>
                <button type="button" className={form.btnPrimary} onClick={stop}><Square size={13} /> Stop</button>
                <span className={form.muted} role="status">
                  {busy ? 'Running…' : `Paused on line ${view.line}`}
                </span>
              </div>
              <p className={styles.note}>
                {keep
                  ? 'Changes are kept if it runs to the end. Stop rolls back whatever the procedure has not committed itself.'
                  : 'Changes are rolled back at the end. Sequence numbers and anything done outside this database stay.'}
                {' '}Click a line number to set or clear a breakpoint.
              </p>
              <div className={styles.split}>
                <Source text={view.source} current={view.line} marks={marks} onToggle={busy ? undefined : toggle} />
                <div className={styles.side}>
                  <section>
                    <h3>Variables</h3>
                    <Grid label="Variables" head={<><th>Name</th><th>Type</th><th>Value</th></>} rows={view.variables.map((v) => [v.name, v.type, v.value])} />
                  </section>
                  <section>
                    <h3>Call stack</h3>
                    <Grid label="Call stack" head={<><th>Function</th><th>Line</th><th>Called with</th></>} rows={view.stack.map((f) => [f.name, f.line, f.args])} />
                  </section>
                </div>
              </div>
            </>
          )}

          {over && (
            <>
              <p role="status">
                {view.state === 'stopped' ? 'Stopped before the end.' : view.error ? 'The call failed.' : 'Finished.'}
                {' '}
                {view.kept && 'The changes were kept.'}
                {!view.kept && !view.partial && 'Everything it changed was rolled back.'}
                {view.partial && 'What the procedure had already committed was kept; the rest was rolled back.'}
              </p>
              {view.error && <p className={styles.error} role="alert">{view.error}</p>}
              {view.fields?.length > 0 && (
                <Grid label="Result" head={view.fields.map((f) => <th key={f}>{f}</th>)} rows={view.rows.map((r) => view.fields.map((f) => shown(r[f])))} />
              )}
              <div className={styles.toolbar}>
                <button type="button" className={form.btnPrimary} onClick={() => { setView(null); setError(''); }}>Run it again</button>
              </div>
            </>
          )}

          {view?.notices?.length > 0 && (
            <section>
              <h3 className={form.muted}>Messages</h3>
              <pre className={`${styles.messages} ${form.mono}`}>{view.notices.join('\n')}</pre>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

import React, { useMemo, useState } from 'react';
import { X, Play, FileCode2, ShieldCheck } from 'lucide-react';
import { runScript, summarizeResult } from '../utils/scriptRuntime.js';
import { SCRIPT_TEMPLATES, templateById } from '../utils/scriptTemplates.js';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const TIMEOUT_MS = 2000;
const PREVIEW_ROWS = 200;

/**
 * ScriptEditor — transform the rows of the last query result (or, before any
 * query has run, of the PLC model) with a small JavaScript script.
 *
 * The comparable vendor feature runs bash, PowerShell, AppleScript and plain
 * command lines straight out of a saved project file, which turns "open this
 * project" into "run this person's code". This one has no shell, no file access
 * and no network: the script runs in a Web Worker and gets rows in, a value out.
 * See utils/scriptRuntime.js for why that is the sandbox and why it can be
 * stopped.
 *
 * Editor surface: a textarea. @uiw/react-codemirror is in the project, but
 * @codemirror/lang-javascript is not (checked package.json), and a CodeMirror
 * instance with no JavaScript mode is a worse textarea with more moving parts.
 * Adding the dependency for syntax colour is not worth it; swap this for
 * CodeMirror the day the package is already there for another reason.
 */
export default function ScriptEditor({ rows = [], fromQuery = false, onClose }) {
  const [code, setCode] = useState(SCRIPT_TEMPLATES[0].code);
  const [templateId, setTemplateId] = useState(SCRIPT_TEMPLATES[0].id);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  // Declared after every useState it reads, on purpose: a useMemo whose
  // dependency names a state declared below it throws on every render.
  const view = useMemo(() => (result ? summarizeResult(result) : null), [result]);
  const template = templateById(templateId);

  const pick = (id) => {
    setTemplateId(id);
    const t = templateById(id);
    if (t) setCode(t.code);
  };

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await runScript(code, rows, { timeoutMs: TIMEOUT_MS }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-900px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Script editor" data-busy={busy || undefined}>
        <div className={base.head}>
          <div>
            <h2 className={base.title}><FileCode2 size={17} /> Script editor</h2>
            <p className={base.sub}>
              {fromQuery ? 'Rows from the last query result:' : 'Rows from the PLC model, until you run a query in the SQL editor:'} {rows.length}.{' '}
              The script gets <code>rows</code> and returns a value.
            </p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <div className={base.hint} role="note" aria-label="What a script can do">
            <ShieldCheck size={14} /> Scripts run in a sandboxed worker: no shell, no files, no network, and anything still
            running after {TIMEOUT_MS} ms is stopped. Nothing here writes to the database.
          </div>

          <div className={extra.row}>
            <label className={extra.field}>Template
              <select value={templateId} onChange={(e) => pick(e.target.value)} aria-label="Template">
                {SCRIPT_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <button className={extra.btnPrimary} onClick={run} disabled={busy}>
              <Play size={14} /> {busy ? 'Running…' : 'Run'}
            </button>
          </div>
          {template && <p className={extra.muted}>{template.description}</p>}

          <div className={extra.field}>
            <textarea
              aria-label="Script"
              spellCheck={false}
              rows={14}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>

          {view?.kind === 'error' && (
            <div className={base.errBox} role="alert">
              {view.text}{view.line != null ? ` (line ${view.line})` : ''}
            </div>
          )}

          {view && view.kind !== 'error' && (
            <div aria-label="Script result">
              <p className={extra.muted}>
                {view.kind === 'rows' ? `${view.count} row${view.count === 1 ? '' : 's'}` : 'Result'} in {result.ms} ms
              </p>
              {view.kind === 'empty' && <p className={extra.muted}>The script returned nothing.</p>}
              {view.kind === 'scalar' && <pre className={extra.stmts}>{view.text}</pre>}
              {view.kind === 'unserialisable' && (
                <>
                  <div className={base.warn}>{view.note}</div>
                  <pre className={extra.stmts}>{view.text}</pre>
                </>
              )}
              {view.kind === 'rows' && (
                <table className={extra.table} aria-label="Result rows">
                  <thead><tr>{view.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                  <tbody>
                    {view.rows.slice(0, PREVIEW_ROWS).map((row, i) => (
                      <tr key={i}>
                        {view.columns.map((c) => (
                          <td key={c} className={extra.mono}>{row[c] === null || row[c] === undefined ? '' : String(row[c])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {view.kind === 'rows' && view.count > PREVIEW_ROWS && (
                <p className={extra.muted}>Showing the first {PREVIEW_ROWS} of {view.count} rows.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { Download, Upload, X, AlertTriangle } from 'lucide-react';
import { api } from '../utils/api';
import { downloadBlob } from '../utils/exportUtils';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * ConnectionPortability — export the connection list to a file and import one.
 *
 * Export carries NO secrets unless asked; the server names what it left out.
 * Import is two steps on purpose: a preview of exactly what will be created,
 * renamed, overwritten or skipped — plus any file paths (a SQLite database, a
 * CA certificate) that do not exist on this machine — and only then the apply.
 */
export default function ConnectionPortability({ onImported, toast }) {
  const [dialog, setDialog] = useState(null); // 'export' | 'import'
  return (
    <>
      <button className="btn" onClick={() => setDialog('export')} title="Save the connection list to a file">
        <Download size={14} /> Export…
      </button>
      <button className="btn" onClick={() => setDialog('import')} title="Add connections from an exported file">
        <Upload size={14} /> Import…
      </button>
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(null)} toast={toast} />}
      {dialog === 'import' && (
        <ImportDialog onClose={() => setDialog(null)} toast={toast} onImported={() => { onImported?.(); }} />
      )}
    </>
  );
}

function Shell({ title, sub, onClose, busy, children, foot }) {
  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={base.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label={title} data-busy={busy || undefined}>
        <div className={base.head}>
          <div>
            <h2 className={base.title}>{title}</h2>
            {sub && <p className={base.sub}>{sub}</p>}
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>
        <div className={base.body}>{children}</div>
        <div className={base.foot}>{foot}</div>
      </div>
    </div>
  );
}

function ExportDialog({ onClose, toast }) {
  const [secrets, setSecrets] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const text = await api.exportConnections({ secrets });
      const doc = JSON.parse(text);
      downloadBlob(new Blob([text], { type: 'application/json;charset=utf-8' }),
        secrets ? 'connections-with-secrets.json' : 'connections.json');
      toast?.(`Exported ${doc.connections?.length ?? 0} connection(s)`, 'success');
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      busy={busy}
      title="Export connections"
      sub="Writes every saved connection to a JSON file you can import on another machine."
      onClose={onClose}
      foot={(
        <>
          <button className={extra.btnPrimary} onClick={run} disabled={busy}>{busy ? 'Exporting…' : 'Export'}</button>
          <button className={base.btnGhost} onClick={onClose}>Cancel</button>
        </>
      )}
    >
      <label className={base.check}>
        <input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
        Include passwords and keys
      </label>
      <p className={base.hint}>
        {secrets
          ? 'The file will contain every password, private key and connection string in plain text. Treat it like the credentials themselves.'
          : 'Passwords and keys are left out; whoever imports the file enters them once.'}
      </p>
      {error && <div className={base.errBox} role="alert">{error}</div>}
    </Shell>
  );
}

function ImportDialog({ onClose, toast, onImported }) {
  const [fileText, setFileText] = useState(null);
  const [fileName, setFileName] = useState('');
  const [onConflict, setOnConflict] = useState('rename');
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadPreview = async (doc, conflict) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.previewConnectionImport(doc, conflict);
      if (r.success) setPreview(r);
      else { setPreview(null); setError(r.error || 'That file could not be read.'); }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    // Sent as text: the server parses and validates it, so a malformed file gets
    // the server's own precise message rather than a generic one from here.
    const text = await f.text();
    setFileText(text);
    loadPreview(text, onConflict);
  };

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.importConnections(fileText, onConflict);
      if (r.success) {
        setResult(r);
        toast?.(`Imported: ${r.summary}`, 'success');
        onImported?.();
      } else {
        setError(r.error || 'The import failed.');
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const willChange = preview?.plan?.some((p) => p.action !== 'skip');
  return (
    <Shell
      busy={busy}
      title="Import connections"
      sub="Nothing is added until you have seen what the file will do."
      onClose={onClose}
      foot={(
        <>
          <button className={extra.btnPrimary} onClick={apply} disabled={busy || !preview || !willChange || !!result}>
            {busy && preview ? 'Importing…' : 'Import'}
          </button>
          <button className={base.btnGhost} onClick={onClose}>{result ? 'Close' : 'Cancel'}</button>
        </>
      )}
    >
      <label className={base.fileBtn}>
        <Upload size={14} /> {fileName || 'Choose an exported .json file…'}
        <input type="file" accept=".json,application/json" onChange={pick} hidden aria-label="Connection export file" />
      </label>

      <label className={extra.field}>
        When a name already exists
        <select
          value={onConflict}
          onChange={(e) => { setOnConflict(e.target.value); if (fileText) loadPreview(fileText, e.target.value); }}
          aria-label="When a name already exists"
        >
          <option value="rename">Add it under a new name</option>
          <option value="skip">Skip it</option>
          <option value="overwrite">Overwrite the existing one</option>
        </select>
      </label>

      {error && <div className={base.errBox} role="alert">{error}</div>}

      {preview && (
        <>
          <div className={base.stats} aria-label="Import summary">{preview.summary}</div>
          <table className={extra.table} aria-label="Import plan">
            <thead><tr><th>Connection</th><th>Type</th><th>What happens</th></tr></thead>
            <tbody>
              {preview.plan.map((p, i) => (
                <tr key={`${p.name}-${i}`}>
                  <td className={extra.mono}>{p.name}</td>
                  <td>{p.type || ''}</td>
                  <td>
                    {p.action === 'create' && (p.renamedFrom ? `added as a copy of "${p.renamedFrom}"` : 'added')}
                    {p.action === 'overwrite' && 'replaces the existing connection'}
                    {p.action === 'skip' && `skipped — ${p.reason}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.containsSecrets && (
            <div className={base.warn}><AlertTriangle size={12} /> This file contains passwords or keys; they will be stored encrypted.</div>
          )}
          {preview.missingFiles?.length > 0 && (
            <div className={base.errBox} aria-label="Missing files">
              These files are referenced but do not exist on this machine — those connections will not work until they are fixed:
              <ul>{preview.missingFiles.map((m) => <li key={`${m.connection}-${m.field}-${m.path}`}><strong>{m.connection}</strong>: {m.path}</li>)}</ul>
            </div>
          )}
        </>
      )}

      {result && (
        <div className={base.okBox}>
          Added {result.created}, overwrote {result.overwritten}{result.skipped?.length ? `, skipped ${result.skipped.length}` : ''}.
        </div>
      )}
    </Shell>
  );
}

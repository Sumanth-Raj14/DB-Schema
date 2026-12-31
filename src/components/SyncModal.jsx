import React, { useEffect, useState } from 'react';
import { X, RefreshCw, FolderOpen } from 'lucide-react';
import { api } from '../utils/api';
import { canSync, chooseFolder, folderFile, savedFolder, syncWith } from '../utils/cloudSync';
import base from './RestoreModal.module.css';
import { dialog } from '../utils/dialog';

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Sync snippets, bookmarks and connections through a cloud-synced folder. */
export default function SyncModal({ onClose, onDone, toast }) {
  const supported = canSync();
  const [dir, setDir] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!supported) return;
    savedFolder().then((d) => setDir(d || null)).catch(() => { /* none chosen yet */ });
  }, [supported]);

  const run = async (getDir) => {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const folder = await getDir();
      setDir(folder);
      const r = await syncWith(await folderFile(folder), api);
      setResult(r);
      toast?.('Synced', 'success');
      onDone?.();
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message);   // AbortError: the picker was closed
    } finally { setBusy(false); }
  };

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={base.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Sync between computers" data-busy={busy || undefined}>
        <div className={base.head}>
          <div>
            <h2 className={base.title}><RefreshCw size={17} /> Sync between computers</h2>
            <p className={base.sub}>
              Choose a folder inside Google Drive, Dropbox or OneDrive on this computer, and the same folder on your
              other computers. Snippets, bookmarks and the connection list are kept in one file there. Passwords and keys are not.
            </p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>
        <div className={base.body}>
          {!supported && (
            <div className={base.errBox} role="note">
              This browser cannot open a folder. Use the desktop app, or Chrome or Edge at a localhost or https address.
            </div>
          )}
          {dir && <p className={base.hint}>Folder: <strong>{dir.name}</strong></p>}
          {error && <div className={base.errBox} role="alert">{error}</div>}
          {result && (
            <div className={base.okBox} role="status">
              In sync: {count(result.snippets, 'snippet')}, {count(result.bookmarks, 'bookmark')}, {count(result.connections, 'connection')}.
              {result.addedConnections > 0 && ` ${count(result.addedConnections, 'connection')} added here; enter their passwords to use them.`}
              {result.conflicts > 0 && ` ${count(result.conflicts, 'snippet')} had been changed on both computers, so both versions were kept.`}
              {result.connectionError && ` Connections were not added here: ${result.connectionError}`}
            </div>
          )}
        </div>
        <div className={base.foot}>
          <button className="btn btn-primary" disabled={!supported || busy || !dir} onClick={() => run(async () => dir)}>{busy ? 'Syncing…' : 'Sync now'}</button>
          <button className={base.btnGhost} disabled={!supported || busy} onClick={() => run(chooseFolder)}>
            <FolderOpen size={14} /> {dir ? 'Change folder…' : 'Choose a folder…'}
          </button>
        </div>
      </div>
    </div>
  );
}

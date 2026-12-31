import React, { useEffect, useState } from 'react';
import { X, Lock } from 'lucide-react';
import { api } from '../utils/api';
import styles from './RestoreModal.module.css';
import { dialog } from '../utils/dialog';

/** Encrypt a SQLite file with SQLCipher, change its key, or decrypt it. */
export default function EncryptionModal({ connection, onClose, onDone, toast }) {
  const [encrypted, setEncrypted] = useState(null);   // null until the server has looked
  const [mode, setMode] = useState('key');            // 'key' = encrypt or change; 'decrypt'
  const [key, setKey] = useState('');
  const [again, setAgain] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api.sqliteEncryption(connection.id)
      .catch((e) => ({ success: false, error: e.message }))
      .then((r) => { if (live) { if (r.success) setEncrypted(r.encrypted); else setError(r.error); } });
    return () => { live = false; };
  }, [connection.id]);

  const decrypting = encrypted && mode === 'decrypt';
  const verb = decrypting ? 'Decrypt' : encrypted ? 'Change key' : 'Encrypt';
  const mismatch = !decrypting && again && key !== again;
  const ready = encrypted !== null && !busy && confirm === connection.name && (decrypting || (key && key === again));

  const run = async () => {
    setBusy(true);
    setError('');
    const r = await api.setSqliteEncryption(connection.id, { newKey: decrypting ? '' : key, confirm })
      .catch((e) => ({ success: false, error: e.message }));
    setBusy(false);
    if (!r.success) { setError(r.error || 'The database was not changed.'); return; }
    toast?.(decrypting ? 'Database decrypted' : encrypted ? 'Encryption key changed' : 'Database encrypted', 'success');
    onDone?.();
    onClose();
  };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Database encryption" data-busy={busy || undefined}>
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><Lock size={17} /> Database encryption</h2>
            <p className={styles.sub}>
              {encrypted === null ? 'Checking the file…' : encrypted
                ? <><strong>{connection.name}</strong> is encrypted (SQLCipher).</>
                : <><strong>{connection.name}</strong> is not encrypted. Encrypting uses the SQLCipher 4 format.</>}
            </p>
          </div>
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>
        <div className={styles.body}>
          {encrypted && (
            <div role="radiogroup" aria-label="Action">
              {[['key', 'Change the key'], ['decrypt', 'Remove the encryption']].map(([id, label]) => (
                <label key={id} className={styles.check}>
                  <input type="radio" name="encryption-action" checked={mode === id} onChange={() => setMode(id)} /> {label}
                </label>
              ))}
            </div>
          )}
          {!decrypting && (
            <>
              <label className={styles.confirmRow}>New key
                <input className={styles.input} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />
              </label>
              <label className={styles.confirmRow}>Repeat it
                <input className={styles.input} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
              </label>
              {mismatch && <p className={styles.warn}>The two keys are different.</p>}
              <p className={styles.hint}>
                There is no way to recover the data without this key. It is saved with this connection; keep your own copy too.
                Other programs that use this file will need it.
              </p>
            </>
          )}
          <label className={styles.confirmRow}>
            <span>Type <code>{connection.name}</code> to confirm:</span>
            <input className={styles.input} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          {error && <div className={styles.errBox} role="alert">{error}</div>}
        </div>
        <div className={styles.foot}>
          <button className={styles.btnDanger} disabled={!ready} onClick={run}>{busy ? 'Working…' : verb}</button>
          <button className={styles.btnGhost} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

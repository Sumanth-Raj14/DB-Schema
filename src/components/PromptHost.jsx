import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { registerPromptHost } from '../utils/dialogs';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * PromptHost — renders the one question `askText()` is currently asking.
 *
 * Mounted once, in App. Everything else calls `await askText(...)` and never
 * touches modal state. See utils/dialogs.js for why this exists at all
 * (window.prompt throws in Electron, including inside the production guard).
 */
export default function PromptHost() {
  const [req, setReq] = useState(null);
  const inputRef = useRef(null);
  const [text, setText] = useState('');

  useEffect(() => registerPromptHost((r) => {
    setReq(r);
    setText(r.defaultValue == null ? '' : String(r.defaultValue));
  }), []);

  // Autofocus so a prompt is answerable from the keyboard, like the native one.
  useEffect(() => { if (req) inputRef.current?.focus(); }, [req]);

  const settle = useCallback((value) => {
    setReq((current) => {
      current?.resolve(value);
      return null;
    });
    setText('');
  }, []);

  if (!req) return null;

  // defaultValue === null is confirm-mode: a question with no text field.
  const isConfirm = req.defaultValue === null;
  // A confirmWord means the typed text must match before OK is allowed.
  const satisfied = !req.confirmWord || text.trim() === String(req.confirmWord).trim();
  const accept = () => { if (satisfied) settle(isConfirm ? '' : text); };

  return (
    <div
      className={styles.overlay}
      // Above every window that can ask: the report designer and the tour included.
      style={{ zIndex: 4100 }}
      onClick={(e) => { if (e.target === e.currentTarget) settle(null); }}
      {...dialog}
      aria-label={req.title}
    >
      <div className={styles.modal} style={{ width: 460 }}>
        <div className={styles.header}>
          <span className={styles.title}>
            {req.danger && <AlertTriangle size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />}
            {req.title}
          </span>
          <button type="button" data-dialog-close className={styles.closeBtn} onClick={() => settle(null)} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className={styles.body}>
          {req.message && (
            <p style={{ margin: '0 0 12px', whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>
              {req.message}
            </p>
          )}
          {!isConfirm && (
            <input
              ref={inputRef}
              className={styles.input}
              style={{ width: '100%' }}
              value={text}
              placeholder={req.placeholder}
              aria-label={req.title}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); accept(); }
              }}
            />
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            <button type="button" className="btn btn-ghost" onClick={() => settle(null)}>Cancel</button>
            <button
              type="button"
              className={`btn ${req.danger ? 'btn-danger' : 'btn-primary'}`}
              disabled={!satisfied}
              onClick={accept}
              ref={isConfirm ? inputRef : undefined}
            >
              {req.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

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
      className={[styles.overlay, 'u-z-index-4100'].filter(Boolean).join(' ')}
      // Above every window that can ask: the report designer and the tour included.
      onClick={(e) => { if (e.target === e.currentTarget) settle(null); }}
      {...dialog}
      aria-label={req.title}
    >
      <div className={[styles.modal, 'u-width-460px'].filter(Boolean).join(' ')}>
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
            <p className="u-margin-0-0-12px u-white-space-pre-wrap u-font-size-13px u-line-height-1p5">
              {req.message}
            </p>
          )}
          {!isConfirm && (
            <input
              ref={inputRef}
              className={[styles.input, 'u-width-100pct'].filter(Boolean).join(' ')}
              value={text}
              placeholder={req.placeholder}
              aria-label={req.title}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); accept(); }
              }}
            />
          )}
          <div className="u-display-flex u-gap-8px u-justify-content-flex-end u-margin-top-16px">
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

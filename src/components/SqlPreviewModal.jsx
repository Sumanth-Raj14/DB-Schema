import React from 'react';
import { X, Copy } from 'lucide-react';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * SqlPreviewModal — a read-only SQL viewer with copy (used for schema export).
 * Props: title, sql, subtitle?, onClose, toast
 */
export default function SqlPreviewModal({ title, sql, subtitle, onClose, toast }) {
  const copy = () => navigator.clipboard?.writeText(sql).then(
    () => toast?.('SQL copied', 'success'), () => toast?.('Clipboard unavailable', 'error'));
  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={[styles.modal, 'u-width-680px'].filter(Boolean).join(' ')} {...dialog} aria-label={title}>
        <div className={styles.header}>
          <span className={styles.title}>{title}</span>
          <button data-dialog-close className={styles.closeBtn} onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          <div className={styles.ddlHead}>
            <label className={styles.fieldLabel}>{subtitle || 'SQL'}</label>
            <button className={styles.copyBtn} onClick={copy}><Copy size={12} /> Copy</button>
          </div>
          <pre className={[styles.ddl, 'u-max-height-60vh'].filter(Boolean).join(' ')}>{sql}</pre>
        </div>
      </div>
    </div>
  );
}

import React from 'react';
import { AlertTriangle, Lightbulb, ChevronDown } from 'lucide-react';
import styles from './Diagnostics.module.css';

/**
 * Diagnostics — renders a classified connection error: a human title, ordered
 * recovery hints, and the raw driver detail tucked into a <details>. Falls back
 * gracefully when only a plain message is available.
 *
 * Props: diagnostics ({ code, title, detail, hints }), message (fallback string)
 */
export default function Diagnostics({ diagnostics, message }) {
  if (!diagnostics && !message) return null;
  const d = diagnostics || { title: 'Error', detail: message, hints: [] };
  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <AlertTriangle size={15} className={styles.icon} />
        <span className={styles.title}>{d.title}</span>
        {d.code && <span className={styles.code}>{d.code}</span>}
      </div>
      {d.hints?.length > 0 && (
        <ul className={styles.hints}>
          {d.hints.map((h, i) => (
            <li key={i}><Lightbulb size={12} className={styles.hintIcon} /> {h}</li>
          ))}
        </ul>
      )}
      {d.detail && (
        <details className={styles.detail}>
          <summary><ChevronDown size={12} /> Technical detail</summary>
          <code>{d.detail}</code>
        </details>
      )}
    </div>
  );
}

import React, { useState } from 'react';
import { Code2 } from 'lucide-react';
import { statementsFor } from '../utils/rowSql';
import styles from './RowSqlMenu.module.css';

const OPS = [
  { op: 'insert', label: 'INSERT', needsKey: false },
  { op: 'update', label: 'UPDATE', needsKey: true },
  { op: 'delete', label: 'DELETE', needsKey: true },
  { op: 'merge', label: 'MERGE / upsert', needsKey: true },
];

/**
 * RowSqlMenu — "Copy as SQL" for one row or a selection.
 *
 * rowSql.js does the quoting and refuses the dangerous shapes (an UPDATE or
 * DELETE with no key would hit every row). This menu disables those shapes up
 * front when the table has no key, with the reason, rather than letting the
 * click fail.
 *
 * sqlOptions: { kind, schema, table, keyColumns, columns }
 */
export default function RowSqlMenu({ rows, sqlOptions, toast, label, writeClipboard }) {
  const [open, setOpen] = useState(false);
  const hasKey = (sqlOptions?.keyColumns || []).length > 0;
  const n = rows?.length || 0;

  const copy = async (op, opLabel) => {
    setOpen(false);
    let text;
    try {
      text = statementsFor(op, rows, sqlOptions);
    } catch (e) {
      toast?.(e.message, 'error');
      return;
    }
    try {
      await (writeClipboard || ((t) => navigator.clipboard.writeText(t)))(text);
      toast?.(`${n} row${n === 1 ? '' : 's'} copied as ${opLabel}`, 'success');
    } catch {
      toast?.('Clipboard unavailable', 'error');
    }
  };

  return (
    <span className={styles.wrap} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); } }}>
      <button
        className={label ? `btn ${styles.textBtn}` : styles.iconBtn}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        disabled={!n}
        aria-label="Copy as SQL"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Copy as INSERT / UPDATE / DELETE / MERGE"
      >
        <Code2 size={13} />{label ? ` ${label}` : null}
      </button>
      {open && (
        <>
          <span className={styles.backdrop} onClick={() => setOpen(false)} />
          <span className={styles.menu} role="menu">
            <span className={styles.title}>Copy {n > 1 ? `${n} rows` : 'row'} as</span>
            {OPS.map(({ op, label: opLabel, needsKey }) => (
              <button
                key={op}
                role="menuitem"
                className={styles.item}
                disabled={needsKey && !hasKey}
                title={needsKey && !hasKey
                  ? `${opLabel} needs a primary key to identify the row — this table has none`
                  : `Copy as ${opLabel}`}
                onClick={() => copy(op, opLabel)}
              >
                {opLabel}
              </button>
            ))}
          </span>
        </>
      )}
    </span>
  );
}

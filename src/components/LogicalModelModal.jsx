import React, { useMemo, useState } from 'react';
import { X, Boxes, Download, ArrowRight } from 'lucide-react';
import { toLogical, toPhysical, describeLogical, LOGICAL_TYPES } from '../utils/logicalModel';
import { schemaToSQL } from '../utils/ddlGenerate';
import styles from './LogicalModelModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * LogicalModelModal — the logical model behind a physical schema.
 *
 * Everything else here shows tables and engine types. This shows what the
 * database MEANS: entities, their attributes as engine-independent types, and
 * relationships stated directly — a junction table appears as one many-to-many,
 * not as a third box you have to interpret.
 *
 * The other direction is the useful half: pick a target engine and get the DDL
 * to build the same model there. That is what makes it a modelling tool rather
 * than a viewer.
 */

const TARGETS = [
  { id: 'postgresql', label: 'PostgreSQL' },
  { id: 'mysql', label: 'MySQL / MariaDB' },
  { id: 'mssql', label: 'SQL Server' },
  { id: 'sqlite', label: 'SQLite' },
  { id: 'oracle', label: 'Oracle' },
];

const CARD_LABEL = {
  'many-to-one': 'many → one',
  'one-to-one': 'one → one',
  'many-to-many': 'many ↔ many',
};

export default function LogicalModelModal({ open, onClose, model, toast }) {
  const [target, setTarget] = useState('postgresql');
  const [collapse, setCollapse] = useState(true);
  const [view, setView] = useState('logical'); // 'logical' | 'ddl'

  const logical = useMemo(
    () => (open && model ? toLogical(model, { collapseJunctions: collapse }) : null),
    [open, model, collapse],
  );

  const ddl = useMemo(() => {
    if (!logical || view !== 'ddl') return '';
    try {
      return schemaToSQL(toPhysical(logical, target), target);
    } catch (e) {
      return `-- Could not generate DDL: ${e.message}`;
    }
  }, [logical, target, view]);

  if (!open) return null;

  const copy = () => {
    navigator.clipboard?.writeText(ddl);
    toast?.('DDL copied', 'success');
  };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Logical model">
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><Boxes size={17} /> Logical model</h2>
            <p className={styles.sub}>
              What the database means, with no engine detail: entities, engine-independent types, and
              relationships stated directly. {logical ? describeLogical(logical) : ''}
            </p>
          </div>
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={styles.bar}>
          <div className={styles.tabs}>
            <button className={view === 'logical' ? styles.tabOn : styles.tab} onClick={() => setView('logical')}>
              Model
            </button>
            <button className={view === 'ddl' ? styles.tabOn : styles.tab} onClick={() => setView('ddl')}>
              Physical DDL
            </button>
          </div>

          {view === 'ddl' ? (
            <>
              <label className={styles.field}>
                <span>Target</span>
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  {TARGETS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
              <button className={styles.action} onClick={copy}><Download size={13} /> Copy DDL</button>
            </>
          ) : (
            <label className={styles.check}>
              <input type="checkbox" checked={collapse} onChange={(e) => setCollapse(e.target.checked)} />
              Show junction tables as many-to-many
            </label>
          )}
        </div>

        <div className={styles.body}>
          {!logical && <div className={styles.empty}>Connect to a database first.</div>}

          {logical && view === 'logical' && (
            <>
              {!logical.entities.length && (
                <div className={styles.empty}>No entities — this schema has no tables.</div>
              )}
              <div className={styles.grid}>
                {logical.entities.map((e) => (
                  <div key={e.name} className={styles.entity}>
                    <div className={styles.entityName}>{e.name}</div>
                    {e.comment && <div className={styles.entityNote}>{e.comment}</div>}
                    <ul className={styles.attrs}>
                      {e.attributes.map((a) => (
                        <li key={a.name} className={styles.attr}>
                          {a.identifier && <span className={styles.pk} title="Identifier">ID</span>}
                          <span className={styles.attrName}>{a.name}</span>
                          <span className={styles.attrType} data-t={a.type}>{a.type}</span>
                          {a.required && !a.identifier && <span className={styles.req} title="Required">•</span>}
                          {a.unique && <span className={styles.uq} title="Unique">U</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>

              {logical.relationships.length > 0 && (
                <div className={styles.rels}>
                  <h3 className={styles.relsTitle}>Relationships</h3>
                  {logical.relationships.map((r, i) => (
                    <div key={i} className={styles.rel}>
                      <code>{r.from}</code>
                      <ArrowRight size={13} />
                      <code>{r.to}</code>
                      <span className={styles.card} data-c={r.cardinality}>
                        {CARD_LABEL[r.cardinality] || r.cardinality}
                      </span>
                      {r.optional && <span className={styles.optional}>optional</span>}
                      {r.through && <span className={styles.through}>via {r.through}</span>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {logical && view === 'ddl' && (
            <>
              <p className={styles.note}>
                Generated for <strong>{TARGETS.find((t) => t.id === target)?.label}</strong>. Types come from
                the logical model, so this is the same model rebuilt for that engine — not a copy of the
                original DDL. Entities with no identifier get a surrogate key.
              </p>
              <pre className={styles.ddl}>{ddl}</pre>
            </>
          )}
        </div>

        <div className={styles.foot}>
          Logical types: {LOGICAL_TYPES.join(' · ')}
        </div>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { Boxes, RefreshCw, X } from 'lucide-react';
import { api } from '../utils/api';
import { useSchema } from '../contexts/SchemaContext';
import { formatFunctionSignature } from '../utils/pgObjects';
import styles from './EditTableModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * PgObjectsModal — the PostgreSQL schema objects that are not tables.
 *
 * Domains, user-defined types, LISTEN channels, functions and procedures, and
 * generated columns. These are the things a Postgres schema actually contains
 * that a table-shaped browser cannot show, so a schema built on domains and
 * enums looked emptier here than it is.
 *
 * Loaded on demand rather than as part of schema introspection: five more
 * catalogue queries on every schema load would slow the common path to serve
 * the rare one.
 */
const GROUPS = [
  ['domains', 'Domains'],
  ['types', 'User-defined types'],
  ['routines', 'Functions & procedures'],
  ['generatedColumns', 'Generated columns'],
  ['channels', 'Notification channels'],
];

export default function PgObjectsModal({ close }) {
  const { activeConnection } = useSchema();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);

  const connId = activeConnection?.id;

  const load = useCallback(async () => {
    if (!connId) return;
    setBusy(true); setProblem(null);
    try {
      const r = await api.pgObjects(connId, { database: activeConnection?.database });
      if (r?.success) setData(r);
      else setProblem(r?.error || 'Could not read the catalogue.');
    } catch (e) {
      setProblem(e.message);
    } finally {
      setBusy(false);
    }
  }, [connId, activeConnection]);

  useEffect(() => { load(); }, [load]);

  const objects = data?.objects || {};

  const renderGroup = (key) => {
    const items = objects[key] || [];
    if (!items.length) return <p className="u-font-size-12px u-opacity-0p6 u-margin-2px-0-10px">None.</p>;

    return (
      <ul className="u-list-style-none u-padding-0 u-margin-2px-0-14px">
        {items.map((o, i) => (
          <li key={`${key}-${i}`} style={{ padding: '4px 0', borderTop: i ? '1px solid var(--border-color)' : 'none' }}>
            {key === 'routines' ? (
              <>
                <code className="u-font-size-12px">{formatFunctionSignature(o)}</code>
                <span className="u-font-size-10px u-opacity-0p6 u-margin-left-6px">{o.kind}</span>
              </>
            ) : key === 'channels' ? (
              <code className="u-font-size-12px">{o.channel ?? o.name ?? String(o)}</code>
            ) : (
              <>
                <code className="u-font-size-12px">
                  {o.schema ? `${o.schema}.` : ''}{o.name}
                  {o.table ? `.${o.column}` : ''}
                </code>
                {(o.baseType || o.expression || o.labels) && (
                  <span className="u-font-size-11px u-opacity-0p75 u-margin-left-8px">
                    {o.baseType || o.expression
                      || (Array.isArray(o.labels) ? o.labels.join(' | ') : '')}
                  </span>
                )}
                {o.notNull && <span className="u-font-size-10px u-opacity-0p6 u-margin-left-6px">NOT NULL</span>}
                {Array.isArray(o.checks) && o.checks.length > 0 && (
                  <div className="u-font-size-11px u-opacity-0p7 u-margin-left-10px">
                    {o.checks.map((c, n) => <div key={n}><code>{c.definition}</code></div>)}
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={[styles.modal, 'u-width-760px u-max-width-94vw'].filter(Boolean).join(' ')} {...dialog} aria-label="PostgreSQL objects">
        <div className={styles.header}>
          <span className={styles.title}>
            <Boxes size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            PostgreSQL objects{activeConnection ? ` — ${activeConnection.name}` : ''}
          </span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={close} aria-label="Close"><X size={16} /></button>
        </div>
        <div className={styles.body}>
          {!connId && <p className="u-font-size-13px">Connect to a PostgreSQL database first.</p>}

          {connId && (
            <div className="u-display-flex u-gap-8px u-align-items-center u-margin-bottom-12px">
              <button type="button" className="btn btn-ghost" onClick={load} disabled={busy}>
                <RefreshCw size={13} /> {busy ? 'Reading…' : 'Refresh'}
              </button>
              {data?.serverVersionNum > 0 && (
                <span className="u-font-size-11px u-opacity-0p6">server {data.serverVersionNum}</span>
              )}
              {data?.ms != null && <span className="u-font-size-11px u-opacity-0p6">{data.ms} ms</span>}
            </div>
          )}

          {problem && <p className="u-color-tint-red-text u-font-size-13px">{problem}</p>}

          {/* Saying WHICH catalogue was unavailable matters: it is usually a
              role without rights to one of them, not a broken feature. */}
          {data?.unavailable?.length > 0 && (
            <p className="u-font-size-12px u-opacity-0p8">
              Not available on this server or to this role: {data.unavailable.join(', ')}.
            </p>
          )}

          {data && GROUPS.map(([key, label]) => (
            <div key={key}>
              <div className={[styles.fieldLabel, 'u-margin-top-6px'].filter(Boolean).join(' ')}>
                {label} <span className="u-opacity-0p55">({(objects[key] || []).length})</span>
              </div>
              {renderGroup(key)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

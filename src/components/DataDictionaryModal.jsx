import React, { useState, useMemo, useCallback } from 'react';
import { X, Search, BookOpen, Loader2, Table2, Eye } from 'lucide-react';
import { api } from '../utils/api';
import { loadOverlay, saveOverlay, setTableDescription, setColumnDescription, clearDescription } from '../utils/descriptions';
import styles from './DataDictionaryModal.module.css';
import { ddlKind } from '../utils/objectDdl';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

/**
 * DataDictionaryModal — Dataedo-style data dictionary editor.
 *
 * Left rail: searchable table list (dot = has any description). Right: the
 * selected table's description + a per-column description grid. Save tries the
 * live DB first (COMMENT ON via api.setComment); UNSUPPORTED engines or any
 * failure fall back to the local overlay (descriptions.js) — text is never lost.
 *
 * Props: { open, onClose, connection, tables, toast }
 *   tables = normalized model tables array (relationalModel Table shape).
 */
export default function DataDictionaryModal({ open, onClose, connection, tables, toast }) {
  if (!open) return null;
  // Keyed remount resets all editing state per connection (and per open/close).
  return (
    <DictionaryEditor
      key={connection?.id ?? 'none'}
      onClose={onClose}
      connection={connection}
      tables={tables}
      toast={toast}
    />
  );
}

function DictionaryEditor({ onClose, connection, tables, toast }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(null); // table name
  const [overlay, setOverlay] = useState(() => (connection?.id != null ? loadOverlay(connection.id) : { tables: {} }));
  // In-memory record of values successfully written to the DB this session, so
  // fields read as clean even though the introspected `tables` prop is stale.
  const [applied, setApplied] = useState({ tables: {} });
  // Drafts: same overlay shape, only for the selected table (switch confirms).
  const [drafts, setDrafts] = useState({ tables: {} });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');

  const list = useMemo(() => tables || [], [tables]);

  const current = useMemo(
    () => list.find((t) => t.name === selected) || list[0] || null,
    [list, selected],
  );

  // Effective saved value: applied (this session) → overlay → live comment.
  const baseTableDesc = useCallback(
    (t) => applied.tables[t.name]?.description ?? overlay.tables[t.name]?.description ?? t.comment ?? '',
    [applied, overlay],
  );
  const baseColDesc = useCallback(
    (t, c) => applied.tables[t.name]?.columns?.[c.name] ?? overlay.tables[t.name]?.columns?.[c.name] ?? c.comment ?? '',
    [applied, overlay],
  );
  // Does the effective saved value come from the local overlay (not the DB)?
  const tableDescIsLocal = useCallback(
    (t) => applied.tables[t.name]?.description === undefined && overlay.tables[t.name]?.description !== undefined,
    [applied, overlay],
  );
  const colDescIsLocal = useCallback(
    (t, c) => applied.tables[t.name]?.columns?.[c.name] === undefined && overlay.tables[t.name]?.columns?.[c.name] !== undefined,
    [applied, overlay],
  );

  // Dirty fields for the current table (drafts differing from the saved base).
  const dirtyFields = useMemo(() => {
    if (!current) return [];
    const d = drafts.tables[current.name];
    if (!d) return [];
    const out = [];
    if (d.description !== undefined && d.description !== baseTableDesc(current)) {
      out.push({ table: current.name, text: d.description });
    }
    current.columns.forEach((c) => {
      const v = d.columns?.[c.name];
      if (v !== undefined && v !== baseColDesc(current, c)) {
        out.push({ table: current.name, column: c.name, text: v });
      }
    });
    return out;
  }, [current, drafts, baseTableDesc, baseColDesc]);

  const dirty = dirtyFields.length > 0;

  const confirmDiscard = useCallback(() => {
    if (!dirty) return true;
    return window.confirm('Discard unsaved description changes?');
  }, [dirty]);

  const guardedClose = useCallback(() => {
    if (saving) return;
    if (confirmDiscard()) onClose();
  }, [saving, confirmDiscard, onClose]);

  const selectTable = (name) => {
    if (current && name === current.name) return;
    if (!confirmDiscard()) return;
    setDrafts({ tables: {} });
    setSelected(name);
  };

  const setDraftTableDesc = (text) => {
    if (!current) return;
    setDrafts((d) => setTableDescription(d, current.name, text));
  };
  const setDraftColDesc = (col, text) => {
    if (!current) return;
    setDrafts((d) => setColumnDescription(d, current.name, col, text));
  };

  const doSave = async () => {
    if (!dirty || saving || !connection) return;
    setSaving(true);
    // Ask only when something reaches the database: elsewhere the text stays in the local dictionary.
    const kind = ddlKind(connection.type);
    if (dirtyFields.some((f) => kind === 'postgres' || kind === 'mssql' || (kind === 'mysql' && !f.column))
      && !await confirmTarget(connection.id, 'save descriptions in the database', toast)) { setSaving(false); return; }
    setStatus('Saving…');
    let db = 0;
    let local = 0;
    let ov = overlay;
    let ap = applied;
    for (const f of dirtyFields) {
      let ok = false;
      try {
        const res = await api.setComment({
          connectionId: connection.id,
          database: connection.database,
          table: f.table,
          ...(f.column ? { column: f.column } : {}),
          comment: f.text,
        });
        ok = !!res?.success;
      } catch { ok = false; }
      if (ok) {
        db += 1;
        ap = f.column ? setColumnDescription(ap, f.table, f.column, f.text) : setTableDescription(ap, f.table, f.text);
        // DB is now source of truth for this field: drop any stale overlay
        // entry so it can't shadow the DB comment on the next open.
        ov = clearDescription(ov, f.table, f.column);
      } else {
        // UNSUPPORTED or any failure → local dictionary. Never lose text.
        local += 1;
        ov = f.column ? setColumnDescription(ov, f.table, f.column, f.text) : setTableDescription(ov, f.table, f.text);
      }
    }
    if (ov !== overlay) saveOverlay(connection.id, ov);
    setOverlay(ov);
    setApplied(ap);
    setDrafts({ tables: {} });
    setSaving(false);
    const parts = [];
    if (db > 0) parts.push(`${db} saved to database`);
    if (local > 0) parts.push(`${local} stored locally`);
    const summary = parts.join(' · ') || 'Nothing to save';
    setStatus(summary);
    toast?.(summary, local > 0 ? 'info' : 'success');
  };

  // Rail: does a table have any description anywhere (draft/applied/overlay/live)?
  const hasAnyDescription = useCallback((t) => {
    const d = drafts.tables[t.name];
    if (d && (d.description || Object.values(d.columns || {}).some(Boolean))) return true;
    if (baseTableDesc(t)) return true;
    return t.columns.some((c) => baseColDesc(t, c));
  }, [drafts, baseTableDesc, baseColDesc]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }, [list, search]);

  const dRow = current ? drafts.tables[current.name] : null;
  const tableDescValue = current ? (dRow?.description ?? baseTableDesc(current)) : '';

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) guardedClose(); }}>
      <div className={styles.modal} {...dialog} aria-label="Data dictionary">
        <div className={styles.header}>
          <span className={styles.title}><BookOpen size={15} /> Data dictionary{connection?.name ? ` — ${connection.name}` : ''}</span>
          <button data-dialog-close type="button" className={styles.closeBtn} onClick={guardedClose} title="Close"><X size={16} /></button>
        </div>

        {list.length === 0 ? (
          <div className={styles.empty}>
            <BookOpen size={28} />
            <div>No tables to document</div>
            <div className={styles.emptyHint}>Connect and introspect a database first.</div>
          </div>
        ) : (
          <div className={styles.body}>
            <div className={styles.rail}>
              <div className={styles.searchWrap}>
                <Search size={13} className={styles.searchIcon} />
                <input
                  className={styles.search}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter tables…"
                />
              </div>
              <div className={styles.tableList}>
                {filtered.length === 0 && <div className={styles.noMatch}>No tables match.</div>}
                {filtered.map((t) => (
                  <button
                    type="button"
                    key={t.name}
                    className={`${styles.tableRow} ${current?.name === t.name ? styles.tableRowActive : ''}`}
                    onClick={() => selectTable(t.name)}
                  >
                    {t.kind === 'table' ? <Table2 size={12} className={styles.kindIcon} /> : <Eye size={12} className={styles.kindIcon} />}
                    <span className={styles.tableName}>{t.name}</span>
                    <span className={styles.colCount}>{t.columns.length}</span>
                    {hasAnyDescription(t) && <span className={styles.dot} title="Has descriptions" />}
                  </button>
                ))}
              </div>
            </div>

            {current && (
              <div className={styles.detail}>
                <div className={styles.detailHead}>
                  <span className={styles.detailName}>{current.name}</span>
                  <span className={styles.detailMeta}>{current.kind.replace('_', ' ')} · {current.columns.length} columns</span>
                </div>
                <label className={styles.fieldLabel} htmlFor="dd-table-desc">
                  Table description
                  {tableDescIsLocal(current) && <span className={styles.localTag} title="Stored in this browser only, not in the database">local</span>}
                </label>
                <textarea
                  id="dd-table-desc"
                  className={styles.tableDesc}
                  value={tableDescValue}
                  onChange={(e) => setDraftTableDesc(e.target.value)}
                  placeholder="What this table stores, who writes to it, retention…"
                  rows={3}
                />
                <label className={styles.fieldLabel}>Columns</label>
                <div className={styles.grid}>
                  {current.columns.map((c) => (
                    <div key={c.name} className={styles.gridRow}>
                      <span className={styles.colName} title={c.name}>{c.name}</span>
                      <span className={styles.colType} title={c.type}>{c.type}</span>
                      <input
                        className={styles.colDesc}
                        value={dRow?.columns?.[c.name] ?? baseColDesc(current, c)}
                        onChange={(e) => setDraftColDesc(c.name, e.target.value)}
                        placeholder="Description…"
                      />
                      {colDescIsLocal(current, c) && <span className={styles.localTag} title="Stored in this browser only, not in the database">local</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className={styles.footer}>
          <span className={styles.status}>
            {saving ? 'Saving…' : dirty ? `${dirtyFields.length} unsaved change${dirtyFields.length === 1 ? '' : 's'}` : status}
          </span>
          <button type="button" className="btn btn-primary" onClick={doSave} disabled={!dirty || saving}>
            {saving && <Loader2 size={13} className={styles.spin} />} Save changes
          </button>
        </div>
      </div>
    </div>
  );
}

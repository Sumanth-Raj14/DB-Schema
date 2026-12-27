import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Search, X, Loader2, ChevronRight, ExternalLink, SearchX, Ban,
  Filter, ListTree, Columns3,
} from 'lucide-react';
import { api } from '../utils/api';
import { groupByObject, groupByPath, buildFilter } from '../utils/searchResults.js';
import styles from './SearchAllModal.module.css';

const s = (n) => (n === 1 ? '' : 's');

const VIEWS = [['rows', 'Rows'], ['objects', 'Objects'], ['paths', 'Paths']];

// Inline because the CSS module has no class for a checkbox label and this file
// owns no stylesheet; three identical labels do not earn a shared component.
const CHK = { display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-muted)', whiteSpace: 'nowrap' };

/**
 * Split `text` on `term` (case-insensitive) and wrap each hit in a <mark>-style
 * span. Built from React children — never dangerouslySetInnerHTML — so cell
 * content is escaped by React and the search term cannot inject markup (XSS-safe).
 */
function highlight(text, term, cls) {
  const str = text == null ? '' : String(text);
  const t = String(term || '');
  if (!t) return str;
  const lower = str.toLowerCase();
  const needle = t.toLowerCase();
  const out = [];
  let i = 0;
  let idx;
  let k = 0;
  while ((idx = lower.indexOf(needle, i)) !== -1) {
    if (idx > i) out.push(str.slice(i, idx));
    out.push(<mark key={k++} className={cls}>{str.slice(idx, idx + needle.length)}</mark>);
    i = idx + needle.length;
  }
  if (out.length === 0) return str;
  if (i < str.length) out.push(str.slice(i));
  return out;
}

/**
 * SearchAllModal — full-text search across every text column of every table on a
 * live connection (DBeaver-style "search across all tables"). Follows the
 * SessionMonitor modal idiom (overlay + Esc + backdrop close).
 *
 * Props:
 *   connectionId {string|number}            App-DB connection id to search.
 *   database     {string}                    Optional sibling database to target.
 *   onOpenTable  {(table, filter) => void}   Open a table's data grid
 *                                            (filter = { schema, col?, value? };
 *                                            col+value seed the grid's filter row).
 *   onClose      {() => void}                Close the modal (Esc + backdrop bound).
 *   toast        {(msg, kind?) => void}      Optional toast reporter.
 *
 * Data: api.searchAll(connectionId, term, database) →
 *   { success, term, matches:[{schema,table,columns,rowCount,rows}], tablesSearched, tablesTotal, truncated, skippedErrors }.
 */
export default function SearchAllModal({ connectionId, database, onOpenTable, onClose, toast }) {
  const [term, setTerm] = useState('');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);   // full envelope of the last successful search
  const [expanded, setExpanded] = useState(() => new Set());
  const [view, setView] = useState('rows');
  const [showFilter, setShowFilter] = useState(false);
  // Client-side refinement of results already in hand — no second round trip.
  const [parts, setParts] = useState({
    text: '', schema: '', table: '', column: '',
    caseSensitive: false, wholeWord: false, regex: false,
  });
  const setPart = (k, v) => setParts((p) => ({ ...p, [k]: v }));

  const reqRef = useRef(0);
  const mounted = useRef(true);
  const inputRef = useRef(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { inputRef.current?.focus(); }, []);

  // Esc closes the modal.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runSearch = useCallback(async () => {
    const q = term.trim();
    if (!q || connectionId == null || searching) return;
    const rid = ++reqRef.current;
    setSearching(true); setError(null);
    try {
      const res = await api.searchAll(connectionId, q, database || '');
      if (!mounted.current || rid !== reqRef.current) return;
      if (res && res.success) {
        setResult(res);
        setExpanded(new Set((res.matches || []).map((_, i) => i))); // expand all on new results
        // Seed the constructor with what was searched, so the derived views show
        // the same hits the server found until the user narrows them.
        setParts((p) => ({ ...p, text: q, regex: false }));
      } else {
        setResult(null);
        setError((res && res.error) || 'Search failed');
        toast?.((res && res.error) || 'Search failed', 'error');
      }
    } catch (e) {
      if (mounted.current && rid === reqRef.current) { setError(e.message); setResult(null); }
    } finally {
      if (mounted.current && rid === reqRef.current) setSearching(false);
    }
  }, [term, connectionId, database, searching, toast]);

  const toggle = (i) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  const openTable = (m) => { onOpenTable(m.table, { schema: m.schema }); onClose(); };

  // Open the grid already filtered to the found value. DataModal reads a
  // {col,value} initialFilter as an exact match, so the grid lands on the row
  // the search found instead of on the table's first page.
  const openHit = (hit) => {
    const row = hit.rows && hit.rows[0];
    onOpenTable(hit.table, { schema: hit.schema, col: hit.column, value: row ? row[hit.column] : undefined });
    onClose();
  };

  const matches = useMemo(() => result?.matches || [], [result]);
  const filter = useMemo(() => buildFilter(parts), [parts]);
  const objects = useMemo(() => groupByObject(matches, filter), [matches, filter]);
  const tree = useMemo(() => groupByPath(matches, filter), [matches, filter]);
  const searchedTerm = result?.term ?? term;
  const totalRows = matches.reduce((a, m) => a + (Number(m.rowCount) || 0), 0);
  const skipped = Array.isArray(result?.skippedErrors) ? result.skippedErrors.length : (Number(result?.skippedErrors) || 0);
  const notes = [];
  if (result?.truncated) notes.push('results truncated');
  if (skipped > 0) notes.push(`${skipped} table${s(skipped)} skipped (errors)`);

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Search all tables">
        {/* Header */}
        <div className={styles.header}>
          <Search size={15} className={styles.icon} />
          <span className={styles.title}>Search all tables</span>
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Search bar */}
        <div className={styles.searchBar}>
          <input
            ref={inputRef}
            className={`input ${styles.field}`}
            type="text"
            placeholder="Search text across all tables…"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') runSearch(); }}
            disabled={searching}
          />
          <button
            className={`btn btn-primary ${styles.searchBtn}`}
            onClick={runSearch}
            disabled={searching || !term.trim()}
          >
            {searching ? <Loader2 size={13} className={styles.spin} /> : <Search size={13} />} Search
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => setShowFilter((v) => !v)}
            aria-pressed={showFilter}
            title="Refine these results without searching again"
          >
            <Filter size={13} /> Filter
          </button>
        </div>

        {/* Filter constructor — narrows the rows already fetched. */}
        {showFilter && (
          <>
            <div className={styles.searchBar}>
              <input
                className={`input ${styles.field}`} type="text" placeholder="Value contains…"
                value={parts.text} onChange={(e) => setPart('text', e.target.value)}
                aria-label="Filter value"
              />
              <input
                className="input" type="text" placeholder="schema" style={{ width: 110 }}
                value={parts.schema} onChange={(e) => setPart('schema', e.target.value)}
                aria-label="Filter schema"
              />
              <input
                className="input" type="text" placeholder="table" style={{ width: 110 }}
                value={parts.table} onChange={(e) => setPart('table', e.target.value)}
                aria-label="Filter table"
              />
              <input
                className="input" type="text" placeholder="column" style={{ width: 110 }}
                value={parts.column} onChange={(e) => setPart('column', e.target.value)}
                aria-label="Filter column"
              />
              <label style={CHK}>
                <input type="checkbox" checked={parts.caseSensitive} onChange={(e) => setPart('caseSensitive', e.target.checked)} />
                Aa
              </label>
              <label style={CHK}>
                <input type="checkbox" checked={parts.wholeWord} onChange={(e) => setPart('wholeWord', e.target.checked)} />
                Word
              </label>
              <label style={CHK}>
                <input type="checkbox" checked={parts.regex} onChange={(e) => setPart('regex', e.target.checked)} />
                .*
              </label>
            </div>
            {filter.error
              ? <div className={styles.errWrap}><Ban size={13} /> {filter.sentence}</div>
              : <div className={styles.resultHead}><span className={styles.resultMeta}>{filter.sentence}</span></div>}
          </>
        )}

        {error && <div className={styles.errWrap}><Ban size={13} /> {error}</div>}

        {/* Results summary */}
        {result && !searching && (
          <div className={styles.resultHead}>
            <span className={styles.resultCount}>
              {view === 'rows'
                ? `${totalRows} match${totalRows === 1 ? '' : 'es'} in ${matches.length} table${s(matches.length)}`
                /* The grouped views count VALUE hits per column, which is a different
                   number from the server's row count — say which one is on screen. */
                : `${tree.hits} hit${s(tree.hits)} in ${objects.length} column${s(objects.length)}`}
            </span>
            <span className={styles.resultMeta}>
              — searched {result.tablesSearched ?? 0}/{result.tablesTotal ?? 0} tables
            </span>
            {notes.length > 0 && <span className={styles.resultNote}>· {notes.join(' · ')}</span>}
            <div className={styles.spacer} />
            {VIEWS.map(([id, label]) => (
              <button
                key={id}
                className={`btn ${view === id ? '' : 'btn-ghost'} ${styles.openBtn}`}
                onClick={() => setView(id)}
                aria-pressed={view === id}
                title={`${label} view`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div className={styles.body}>
          {searching ? (
            <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Searching…</div>
          ) : !result ? (
            <div className={styles.center}>
              <Search size={24} className={styles.muted} />
              <div>Enter a term and press Search.</div>
              <div className={styles.centerSub}>Scans text columns of every table on this connection.</div>
            </div>
          ) : matches.length === 0 ? (
            <div className={styles.center}>
              <SearchX size={24} className={styles.muted} />
              <div>No matches for “{searchedTerm}”.</div>
            </div>
          ) : view === 'objects' ? (
            <ObjectsView objects={objects} onOpen={openHit} />
          ) : view === 'paths' ? (
            <PathsView tree={tree} onOpen={openHit} />
          ) : (
            <div className={styles.sections}>
              {matches.map((m, i) => {
                const isOpen = expanded.has(i);
                const label = `${m.schema ? `${m.schema}.` : ''}${m.table}`;
                const cols = Array.isArray(m.columns) ? m.columns : [];
                const rows = Array.isArray(m.rows) ? m.rows : [];
                const headers = rows.length ? Object.keys(rows[0]) : [];
                return (
                  <div className={styles.section} key={`${label}-${i}`}>
                    <div className={styles.sectionHead}>
                      <button className={styles.toggle} onClick={() => toggle(i)} aria-expanded={isOpen}>
                        <ChevronRight size={14} className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`} />
                        <span className={styles.secTitle}>{label}</span>
                        <span className={styles.secCount}>{m.rowCount ?? rows.length} row{s(m.rowCount ?? rows.length)}</span>
                        {cols.length > 0 && (
                          <span className={styles.secCols}>matched: {cols.join(', ')}</span>
                        )}
                      </button>
                      <button className={`btn ${styles.openBtn}`} onClick={() => openTable(m)} title={`Open ${label}`}>
                        <ExternalLink size={13} /> Open table
                      </button>
                    </div>

                    {isOpen && (
                      rows.length === 0 ? (
                        <div className={styles.emptyRows}>No row data returned.</div>
                      ) : (
                        <div className={styles.tableWrap}>
                          <table className={styles.table}>
                            <thead>
                              <tr>{headers.map((h) => <th key={h}>{h}</th>)}</tr>
                            </thead>
                            <tbody>
                              {rows.map((row, ri) => (
                                <tr key={ri}>
                                  {headers.map((h) => {
                                    const v = row[h];
                                    return (
                                      <td key={h}>
                                        {v == null
                                          ? <span className={styles.nullTag}>—</span>
                                          : highlight(v, searchedTerm, styles.hit)}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Tooltip that says exactly where "Open found" will land. */
function openTitle(hit) {
  const row = hit.rows && hit.rows[0];
  const v = row ? row[hit.column] : undefined;
  const where = `${hit.schema ? `${hit.schema}.` : ''}${hit.table}`;
  return v == null ? `Open ${where}` : `Open ${where} filtered to ${hit.column} = ${String(v).slice(0, 60)}`;
}

function noHits() {
  return (
    <div className={styles.center}>
      <SearchX size={24} className={styles.muted} />
      <div>No hits match this filter.</div>
      <div className={styles.centerSub}>Widen the filter, or clear it to see every result the search returned.</div>
    </div>
  );
}

/**
 * Object Browser — one line per column that actually holds a hit, which the
 * server's per-table envelope cannot tell you on its own.
 */
function ObjectsView({ objects, onOpen }) {
  if (!objects.length) return noHits();
  return (
    <div className={styles.sections}>
      {objects.map((o) => (
        <div className={styles.section} key={`${o.schema}.${o.table}.${o.column}`}>
          <div className={styles.sectionHead}>
            <Columns3 size={13} className={styles.muted} />
            <span className={styles.secTitle}>{o.schema ? `${o.schema}.` : ''}{o.table}</span>
            <span className={styles.secCols}>{o.column}</span>
            <span className={styles.secCount}>{o.hits} hit{s(o.hits)}</span>
            <div className={styles.spacer} />
            <button className={`btn ${styles.openBtn}`} onClick={() => onOpen(o)} title={openTitle(o)}>
              <ExternalLink size={13} /> Open found
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Path Browser — the same hits as schema > table > column, with totals. */
function PathsView({ tree, onOpen }) {
  if (!tree.schemas.length) return noHits();
  return (
    <div className={styles.sections}>
      {tree.schemas.map((sc) => (
        <div className={styles.section} key={sc.path || '(default)'}>
          <div className={styles.sectionHead}>
            <ListTree size={13} className={styles.muted} />
            <span className={styles.secTitle}>{sc.name || '(default schema)'}</span>
            <span className={styles.secCount}>{sc.hits} hit{s(sc.hits)}</span>
          </div>
          {sc.tables.map((t) => (
            <React.Fragment key={t.path}>
              <div className={styles.sectionHead} style={{ paddingLeft: 32 }}>
                <ChevronRight size={12} className={styles.chevron} />
                <span className={styles.secTitle}>{t.name}</span>
                <span className={styles.secCount}>{t.hits} hit{s(t.hits)}</span>
              </div>
              {t.columns.map((c) => (
                <div className={styles.sectionHead} style={{ paddingLeft: 56 }} key={c.path}>
                  <span className={styles.secCols}>{c.name}</span>
                  <span className={styles.secCount}>{c.hits} hit{s(c.hits)}</span>
                  <div className={styles.spacer} />
                  <button
                    className={`btn ${styles.openBtn}`}
                    onClick={() => onOpen({ schema: c.schema, table: c.table, column: c.name, rows: c.rows })}
                    title={openTitle({ schema: c.schema, table: c.table, column: c.name, rows: c.rows })}
                  >
                    <ExternalLink size={13} /> Open found
                  </button>
                </div>
              ))}
            </React.Fragment>
          ))}
        </div>
      ))}
    </div>
  );
}

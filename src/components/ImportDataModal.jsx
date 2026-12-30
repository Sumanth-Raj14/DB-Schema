import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { parseDelimited, sniffDelimiter, DELIMITERS, describeOptions } from '../utils/delimitedText';
import {
  X, Upload, FileText, Key, Loader2, CheckCircle2, AlertTriangle, ArrowRight, RefreshCw,
} from 'lucide-react';
import { api } from '../utils/api';
import { xmlToRows } from '../utils/xmlParse';
import { readWorkbook, gridToRows, xlsxSupported } from '../utils/xlsxRead';
import { fixedWidthToRows, formatSpans, parseSpans } from '../utils/fixedWidth';
import styles from './ImportDataModal.module.css';
import {
  mappingScope, fromNamedMapping, saveMapping, loadMappings, deleteMapping, describeMapping,
} from '../utils/importMappings';
import { askText } from '../utils/dialogs';
import { confirmProduction } from '../utils/environment';
import { backdrop } from '../utils/backdrop';

const PREVIEW_ROWS = 20;
const CHUNK = 1000;               // rows per bulk-insert request (drives the progress bar)

/** Normalize a name for auto-matching file columns to table columns. */
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');

/** Render any parsed value for the preview grid. */
const fmt = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Coerce a parsed value into something a parameterized insert accepts. */
const coerce = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : v);

/**
 * Resolve the 'auto' delimiter against the file, then parse.
 *
 * The parser itself lives in src/utils/delimitedText.js so the delimiter, quote,
 * escape style, comment marker and null literal are all selectable. It used to
 * be inline here with a hardcoded comma and double quote, which meant a
 * European semicolon export or a tab-separated dump could not be read at all.
 */
/**
 * A worksheet grid → the array-of-arrays this modal already works in.
 *
 * The grid is nearly that shape already; what it needs is squaring off. Blank
 * rows are dropped (trailing empties are near-universal in hand-edited sheets
 * and would import as rows of NULLs), and short rows are padded so the header
 * and every data row agree on the column count.
 */
function gridRowsToArrays(grid) {
  const used = (grid || []).filter((r) => r.some((c) => String(c ?? '').trim() !== ''));
  if (!used.length) return [];
  const width = used.reduce((m, r) => (r.length > m ? r.length : m), 0);
  return used.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
}

function parseWith(text, opts) {
  const delimiter = opts.delimiter === 'auto' ? sniffDelimiter(text) : opts.delimiter;
  return parseDelimited(text, { ...opts, delimiter });
}

/**
 * Parse a JSON payload into { header, rows }. Accepts an array of objects
 * (keys → columns, union preserving first-seen order), an array of arrays,
 * or a single object (one row).
 */
function parseJSON(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : [data];
  if (!list.length) return { header: [], rows: [], objectMode: true };
  if (Array.isArray(list[0])) {
    return { header: null, rows: list.map((r) => r.map((v) => v)), objectMode: false };
  }
  const keys = [];
  const seen = new Set();
  list.forEach((o) => {
    if (o && typeof o === 'object') {
      Object.keys(o).forEach((k) => { if (!seen.has(k)) { seen.add(k); keys.push(k); } });
    }
  });
  const rows = list.map((o) => keys.map((k) => (o && typeof o === 'object' ? o[k] ?? null : null)));
  return { header: keys, rows, objectMode: true };
}

/**
 * ImportDataModal — import a .csv or .json file into a live table.
 *
 * Flow: pick file → client-side parse (quoted CSV fields handled) → preview +
 * map file columns onto table columns (auto-matched by name) → chunked
 * api.bulkInsert with a progress bar → inserted / errors summary.
 *
 * Props:
 *   connectionId : number|string  — live connection id.
 *   database     : string|undefined — target database (sibling DB on the server).
 *   table        : { name, schema, columns? } — the relational-model target table.
 *   columns      : Column[]|string[] — target columns (falls back to table.columns).
 *   onClose      : () => void
 *   toast        : (msg, kind?) => void
 */
export default function ImportDataModal({ connectionId, database, table, columns, connection, onClose, toast }) {
  const tableName = table?.name || '';
  const tableSchema = table?.schema;

  const targetColumns = useMemo(() => {
    const src = (columns && columns.length ? columns : table?.columns) || [];
    return src.map((c, i) => (typeof c === 'string' ? { name: c, type: '', ordinal: i } : c));
  }, [columns, table]);

  const [fileName, setFileName] = useState('');
  const [format, setFormat] = useState('');            // 'csv' | 'json' | 'xml' | 'xlsx' | 'fixed'
  // Detected column boundaries for a fixed-width file, in the 1-based notation
  // the user reads and can correct.
  const [spanText, setSpanText] = useState('');
  // How a row that already exists is handled. Import could only ever insert, so
  // re-importing a corrected file meant emptying the table first.
  const [mode, setMode] = useState('insert');          // insert | skip | upsert | update
  const [keyCols, setKeyCols] = useState([]);          // columns that identify a row
  const [sheets, setSheets] = useState([]);            // every sheet in a workbook
  const [sheetIndex, setSheetIndex] = useState(0);
  const [rawHeader, setRawHeader] = useState(null);    // string[]|null (JSON object keys / null)
  const [rawRows, setRawRows] = useState([]);          // parsed rows (before header split)
  const [hasHeader, setHasHeader] = useState(true);    // CSV / array-of-arrays: treat first row as header
  const [overrides, setOverrides] = useState({});      // user-picked mapping tweaks, keyed by target col name
  const [parseError, setParseError] = useState('');
  // Delimited-format options. `auto` sniffs the delimiter from the file, which
  // is right almost always and overridable when it is not.
  const [csvOpts, setCsvOpts] = useState({
    delimiter: 'auto', quote: '"', escape: 'double', comment: '', trimFields: false, nullLiteral: '',
  });
  const [rawText, setRawText] = useState('');   // kept so options can re-parse without re-reading

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState(null);          // { inserted, total, errors:[] }

  const inputRef = useRef(null);

  // ── Derived view of the parsed file ────────────────────────────────────────
  // JSON object-mode always has a header; CSV / array-of-arrays honor hasHeader.
  const headerFixed = format === 'json' && rawHeader != null;
  const width = useMemo(
    // reduce (not Math.max(...spread)) — spreading a 100k+ row array overflows the
    // call-stack argument limit and throws, aborting a large bulk import.
    () => rawRows.reduce((m, r) => (r.length > m ? r.length : m), rawHeader ? rawHeader.length : 0),
    [rawHeader, rawRows],
  );
  const fileColumns = useMemo(() => {
    if (rawHeader) return rawHeader.map((h, i) => ({ name: String(h ?? '') || `Col ${i + 1}`, index: i }));
    if (hasHeader && rawRows.length) return rawRows[0].map((h, i) => ({ name: String(h ?? '') || `Col ${i + 1}`, index: i }));
    return Array.from({ length: width }, (_, i) => ({ name: `Col ${i + 1}`, index: i }));
  }, [rawHeader, rawRows, hasHeader, width]);

  const dataRows = useMemo(() => {
    if (rawHeader) return rawRows;                 // JSON object-mode: every row is data
    return hasHeader ? rawRows.slice(1) : rawRows; // CSV / array-of-arrays
  }, [rawHeader, rawRows, hasHeader]);

  const hasFile = format !== '' && rawRows.length > 0;

  // Saved column mappings. A monthly file whose headers do not match the table
  // was re-mapped by hand every time; see utils/importMappings.js for why these
  // are stored by source column NAME rather than position.
  const mapScope = mappingScope(connectionId, table?.schema, table?.name);
  const [savedMaps, setSavedMaps] = useState(() => (
    typeof localStorage === 'undefined' ? [] : loadMappings(localStorage, mapScope)));
  const colNames = useMemo(() => fileColumns.map((f) => f.name), [fileColumns]);

  const saveCurrentMapping = async () => {
    const name = await askText({
      title: 'Save this mapping',
      message: 'Reuse it next time you import a file with these columns into this table.',
      placeholder: 'e.g. Monthly supplier file',
      confirmLabel: 'Save',
    });
    if (name == null || typeof localStorage === 'undefined') return;
    setSavedMaps(saveMapping(localStorage, mapScope, name, {
      mapping, fileColumns: colNames, mode, keyCols,
    }));
    toast?.(`Mapping "${String(name).trim()}" saved`, 'success');
  };

  const applySavedMapping = (saved) => {
    const { mapping: next, missing } = fromNamedMapping(saved.columns, colNames, targetColumns);
    setOverrides(next);
    if (saved.mode) setMode(saved.mode);
    if (Array.isArray(saved.keyCols)) setKeyCols(saved.keyCols);
    toast?.(missing.length
      ? `Applied "${saved.name}" — this file has no ${missing.join(', ')}`
      : `Applied "${saved.name}"`, missing.length ? 'warn' : 'success');
  };

  const removeSavedMapping = (saved) => {
    if (typeof localStorage === 'undefined') return;
    setSavedMaps(deleteMapping(localStorage, mapScope, saved.name));
  };

  // ── Mapping (target col → file col index) is derived, not stored: an
  // auto-match by name that the user can override per row. Deriving it during
  // render (rather than syncing state in an effect) keeps a single source of
  // truth and avoids cascading re-renders when the file layout changes. ──
  const autoMapping = useMemo(() => {
    const byNorm = new Map();
    fileColumns.forEach((fc) => { if (!byNorm.has(norm(fc.name))) byNorm.set(norm(fc.name), fc.index); });
    const next = {};
    targetColumns.forEach((tc) => {
      const hit = byNorm.get(norm(tc.name));
      next[tc.name] = hit == null ? '' : String(hit);
    });
    return next;
  }, [fileColumns, targetColumns]);

  const mapping = useMemo(() => {
    const m = {};
    targetColumns.forEach((tc) => {
      m[tc.name] = Object.prototype.hasOwnProperty.call(overrides, tc.name)
        ? overrides[tc.name] : (autoMapping[tc.name] ?? '');
    });
    return m;
  }, [targetColumns, overrides, autoMapping]);

  // Escape closes (unless mid-import).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !importing) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, importing]);

  // ── File handling ───────────────────────────────────────────────────────────
  const readFile = useCallback((file) => {
    if (!file) return;
    setParseError(''); setResult(null);
    setOverrides({}); // fresh file → drop any per-column overrides
    // A workbook is binary, so it is read as bytes; everything else is text.
    if (/\.xlsx$/i.test(file.name)) {
      if (!xlsxSupported()) {
        setParseError('Reading .xlsx needs a newer browser. Save the sheet as CSV and import that.');
        return;
      }
      file.arrayBuffer()
        .then(readWorkbook)
        .then(({ sheets: found }) => {
          const { rows } = gridToRows(found[0].grid);
          setSheets(found); setSheetIndex(0);
          setFormat('xlsx'); setRawHeader(null); setRawRows(gridRowsToArrays(found[0].grid));
          setHasHeader(true); setFileName(file.name);
          if (!rows.length) setParseError('That sheet has no rows.');
        })
        .catch((err) => {
          setParseError(`Could not read ${file.name}: ${err.message}`);
          setFormat(''); setRawRows([]); setFileName('');
        });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      // Extension first, content second: a file named .json that starts with a
      // byte-order mark still needs to be read as JSON, so the mark is stripped
      // before sniffing rather than being treated as the first character.
      const body = text.replace(/^\uFEFF/, '');
      const isJson = /\.json$/i.test(file.name) || /^\s*[[{]/.test(body);
      const isXml = /\.xml$/i.test(file.name) || /^\s*(<\?xml|<!DOCTYPE|<)/.test(body);
      const isFixed = /\.(txt|dat|prn|fw)$/i.test(file.name);
      try {
        if (isJson) {
          const { header, rows } = parseJSON(text);
          setFormat('json'); setRawHeader(header); setRawRows(rows);
          setHasHeader(header == null); // array-of-arrays defaults to "first row is header"
        } else if (isXml) {
          const { columns, rows } = xmlToRows(text);
          if (!rows.length) throw new Error('no records found in that document');
          setFormat('xml'); setRawHeader(null);
          setRawRows([columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))]);
          setHasHeader(true);
        } else if (isFixed) {
          setRawText(text);
          const { columns, rows, spans } = fixedWidthToRows(text);
          if (!rows.length) throw new Error('no columns could be detected');
          setSpanText(formatSpans(spans));
          setFormat('fixed'); setRawHeader(null);
          setRawRows([columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))]);
          setHasHeader(true);
        } else {
          setRawText(text);
          const rows = parseWith(text, csvOpts);
          setFormat('csv'); setRawHeader(null); setRawRows(rows); setHasHeader(true);
        }
        setFileName(file.name);
      } catch (err) {
        setParseError(`Could not parse ${file.name}: ${err.message}`);
        setFormat(''); setRawRows([]); setRawHeader(null); setFileName('');
      }
    };
    reader.onerror = () => setParseError('Could not read file.');
    reader.readAsText(file);
  }, [csvOpts]);

  /** Switch to another sheet in an already-loaded workbook. */
  const pickSheet = useCallback((i) => {
    setSheetIndex(i);
    setParseError('');
    setRawRows(gridRowsToArrays(sheets[i]?.grid || []));
  }, [sheets]);

  /** Re-cut a fixed-width file at boundaries the user corrected. */
  const applySpans = useCallback((text) => {
    setSpanText(text);
    if (!rawText) return;
    try {
      const spans = parseSpans(text);
      const { columns, rows } = fixedWidthToRows(rawText, { spans: spans.length ? spans : null });
      setRawRows([columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))]);
      setParseError('');
    } catch (err) {
      setParseError(err.message);
    }
  }, [rawText]);

  // Re-parse in place when an option changes. Derived from rawText rather than
  // re-reading the file, so changing the delimiter is instant.
  const applyOpts = useCallback((patch) => {
    // The next options are computed OUTSIDE the updater. Calling setRawRows
    // from inside a setCsvOpts updater re-parses the whole file twice under
    // StrictMode, because React runs the updater twice to check it is pure.
    const next = { ...csvOpts, ...patch };
    setCsvOpts(next);
    if (!rawText) return;
    try {
      setRawRows(parseWith(rawText, next));
      setParseError('');
    } catch (err) {
      setParseError(err.message);
    }
  }, [csvOpts, rawText]);

  const onPick = (e) => { readFile(e.target.files?.[0]); e.target.value = ''; };
  const reset = () => {
    setFileName(''); setFormat(''); setRawHeader(null); setRawRows([]);
    setOverrides({}); setResult(null); setParseError('');
    setSheets([]); setSheetIndex(0); setSpanText('');
  };

  const mappedTargets = useMemo(
    () => targetColumns.filter((c) => mapping[c.name] !== '' && mapping[c.name] != null),
    [targetColumns, mapping],
  );

  // ── Import ────────────────────────────────────────────────────────────────────
  const runImport = async () => {
    if (!mappedTargets.length) { toast?.('Map at least one column first', 'warn'); return; }
    if (!dataRows.length) { toast?.('No data rows to import', 'warn'); return; }
    const colNames = mappedTargets.map((c) => c.name);
    const values = dataRows.map((r) => mappedTargets.map((c) => coerce(r[Number(mapping[c.name])])));
    if (!await confirmProduction(connection, `import ${values.length} row(s) into ${tableName}`)) return;

    setImporting(true);
    setProgress({ done: 0, total: values.length });
    let inserted = 0;
    const errors = [];
    for (let i = 0; i < values.length; i += CHUNK) {
      const batch = values.slice(i, i + CHUNK);
      let res;
      try {
        res = await api.bulkInsert(connectionId, {
          database, schema: tableSchema, table: tableName, columns: colNames, rows: batch,
          mode, keyColumns: mode === 'insert' ? [] : keyCols,
        });
      } catch (err) {
        res = { success: false, error: err.message };
      }
      if (res && res.success) {
        inserted += res.inserted ?? batch.length;
        // The server reports an engine caveat (MySQL matching on any unique
        // index) once; surfacing it per batch would bury it in noise.
        if (res.warning && i === 0) toast?.(res.warning, 'info');
      }
      else if (errors.length < 8) errors.push(res?.error || 'Insert failed');
      setProgress({ done: Math.min(i + CHUNK, values.length), total: values.length });
    }
    setImporting(false);
    setResult({ inserted, total: values.length, errors });
    if (errors.length) toast?.(`Imported ${inserted}/${values.length} rows — ${errors.length} error(s)`, 'error');
    else toast?.(`Imported ${inserted} row${inserted === 1 ? '' : 's'}`, 'success');
  };

  const previewCols = fileColumns;
  const previewData = dataRows.slice(0, PREVIEW_ROWS);

  return (
    <div className={styles.overlay} {...backdrop(() => { if (!importing) onClose(); })}>
      <div className={styles.modal} role="dialog" aria-label={`Import data into ${tableName}`}>
        {/* Header */}
        <div className={styles.header}>
          <Upload size={15} className={styles.icon} />
          <span className={styles.title}>Import data</span>
          <span className={styles.sub}>{tableSchema ? `${tableSchema}.${tableName}` : tableName}</span>
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={onClose} disabled={importing} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Body */}
        <div className={styles.body}>
          {/* Result view */}
          {result ? (
            <div className={styles.section}>
              <div className={styles.result}>
                <div className={styles.resultIcon}>
                  {result.errors.length
                    ? <AlertTriangle size={30} className={styles.errIcon} />
                    : <CheckCircle2 size={30} className={styles.okIcon} />}
                </div>
                <div className={styles.resultBig}>{result.inserted.toLocaleString()}</div>
                <div className={styles.resultSub}>
                  row{result.inserted === 1 ? '' : 's'} inserted of {result.total.toLocaleString()} parsed
                  {result.errors.length ? ` · ${result.errors.length} error${result.errors.length === 1 ? '' : 's'}` : ''}
                </div>
                {result.errors.length > 0 && (
                  <div className={styles.errList}>
                    {result.errors.map((e, i) => <div key={i} className={styles.errItem}>{e}</div>)}
                  </div>
                )}
              </div>
            </div>
          ) : !hasFile ? (
            /* Step 1 — pick a file */
            <div className={styles.section}>
              <div className={styles.sectionLabel}><span className={styles.stepNum}>1</span> Choose a file</div>
              <div className={styles.drop} onClick={() => inputRef.current?.click()}>
                <div className={styles.dropIcon}><FileText size={26} /></div>
                <div className={styles.dropTitle}>Click to choose a file</div>
                <div className={styles.dropHint}>
                  CSV/TSV · JSON · XML · Excel .xlsx · fixed-width .txt/.dat/.prn
                </div>
                <input
                  ref={inputRef}
                  className={styles.hiddenInput}
                  type="file"
                  accept=".csv,.tsv,.json,.xml,.xlsx,.txt,.dat,.prn,text/csv,application/json,text/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={onPick}
                />
              </div>
              {parseError && <div className={styles.hint} style={{ color: 'var(--tint-red-text)', marginTop: 8 }}>{parseError}</div>}
            </div>
          ) : (
            <>
              {/* File summary */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>1</span> Source file</div>
                <div className={styles.fileBar}>
                  <span className={styles.fileName}><FileText size={14} /> {fileName}</span>
                  <span className={styles.fileMeta}>{format.toUpperCase()} · {dataRows.length.toLocaleString()} rows · {width} cols</span>
                  <div className={styles.spacer} />
                  {format === 'xlsx' && sheets.length > 1 && (
                    <label className={styles.csvOpt}>
                      <span>Sheet</span>
                      <select value={sheetIndex} onChange={(e) => pickSheet(Number(e.target.value))}>
                        {sheets.map((sh, i) => (
                          <option key={i} value={i}>{sh.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {format === 'fixed' && (
                    <label className={styles.csvOpt} title="Character positions, 1-based. A trailing dash runs to the end of the line.">
                      <span>Columns</span>
                      <input
                        className={styles.spanInput}
                        value={spanText}
                        spellCheck={false}
                        onChange={(e) => applySpans(e.target.value)}
                        placeholder="1-6,7-20,21-"
                      />
                    </label>
                  )}
                  {format === 'csv' && (
                    <div className={styles.csvOpts}>
                      <label className={styles.csvOpt}>
                        <span>Delimiter</span>
                        <select value={csvOpts.delimiter} onChange={(e) => applyOpts({ delimiter: e.target.value })}>
                          <option value="auto">Detect automatically</option>
                          {DELIMITERS.map((d) => <option key={d.id} value={d.char}>{d.label}</option>)}
                        </select>
                      </label>
                      <label className={styles.csvOpt}>
                        <span>Quote</span>
                        <select value={csvOpts.quote} onChange={(e) => applyOpts({ quote: e.target.value })}>
                          <option value={'"'}>Double  "</option>
                          <option value={"'"}>Single  '</option>
                          <option value="">None</option>
                        </select>
                      </label>
                      <label className={styles.csvOpt}>
                        <span>Escape</span>
                        <select value={csvOpts.escape} onChange={(e) => applyOpts({ escape: e.target.value })}>
                          <option value="double">Doubled quote  ""</option>
                          <option value="backslash">Backslash  \"</option>
                        </select>
                      </label>
                      <label className={styles.csvOpt}>
                        <span>NULL is</span>
                        <input value={csvOpts.nullLiteral} placeholder="(nothing)" size={6}
                          onChange={(e) => applyOpts({ nullLiteral: e.target.value })} />
                      </label>
                      <label className={styles.csvOpt}>
                        <span>Skip lines starting</span>
                        <input value={csvOpts.comment} placeholder="(none)" size={2}
                          onChange={(e) => applyOpts({ comment: e.target.value.slice(0, 1) })} />
                      </label>
                      <label className={styles.check}>
                        <input type="checkbox" checked={csvOpts.trimFields}
                          onChange={(e) => applyOpts({ trimFields: e.target.checked })} />
                        Trim spaces
                      </label>
                      <span className={styles.csvSummary}>
                        {describeOptions({ ...csvOpts, delimiter: csvOpts.delimiter === 'auto' ? sniffDelimiter(rawText) : csvOpts.delimiter })}
                      </span>
                    </div>
                  )}
                  {!headerFixed && (
                    <label className={styles.check}>
                      <input type="checkbox" checked={hasHeader} onChange={(e) => { setHasHeader(e.target.checked); setOverrides({}); }} />
                      First row is a header
                    </label>
                  )}
                  <button className="btn" onClick={reset} disabled={importing} style={{ padding: '5px 10px', fontSize: 11.5 }}>
                    <RefreshCw size={12} /> Change file
                  </button>
                </div>
              </div>

              {/* Preview */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>2</span> Preview (first {Math.min(PREVIEW_ROWS, dataRows.length)} rows)</div>
                <div className={styles.previewWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className={styles.rownum}>#</th>
                        {previewCols.map((c) => <th key={c.index}>{c.name}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {previewData.map((row, i) => (
                        <tr key={i}>
                          <td className={styles.rownum}>{i + 1}</td>
                          {previewCols.map((c) => {
                            const v = fmt(row[c.index]);
                            return <td key={c.index} title={v ?? ''}>{v == null ? <span className={styles.nullTag}>null</span> : v}</td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Column mapping */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>3</span> Map columns (table&nbsp;←&nbsp;file)</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '0 0 10px' }}>
                  <button type="button" className="btn btn-ghost" onClick={saveCurrentMapping}>
                    Save mapping
                  </button>
                  {savedMaps.map((sm) => (
                    <span key={sm.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => applySavedMapping(sm)}
                        title={describeMapping(sm)}
                      >
                        {sm.name}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => removeSavedMapping(sm)}
                        aria-label={`Delete mapping ${sm.name}`}
                        title={`Delete mapping ${sm.name}`}
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                </div>
                <div className={styles.mapGrid}>
                  {targetColumns.map((tc) => (
                    <div key={tc.name} className={styles.mapRow}>
                      <span className={styles.mapTarget}>
                        {tc.isPk && <Key size={11} className={styles.pkIcon} />}
                        <span className={styles.mapColName}>{tc.name}</span>
                        {tc.type && <span className={styles.mapType}>{tc.type}</span>}
                        {tc.nullable === false && !tc.isAutoIncrement && <span className={styles.reqDot} title="Required (NOT NULL)">*</span>}
                      </span>
                      <span className={styles.arrow}><ArrowRight size={13} /></span>
                      <select
                        className={`${styles.select} ${mapping[tc.name] === '' ? styles.selectSkip : ''}`}
                        value={mapping[tc.name] ?? ''}
                        onChange={(e) => setOverrides((o) => ({ ...o, [tc.name]: e.target.value }))}
                        disabled={importing}
                      >
                        <option value="">— skip —</option>
                        {fileColumns.map((fc) => (
                          <option key={fc.index} value={String(fc.index)}>{fc.name}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {/* Existing rows */}
              <div className={styles.section}>
                <div className={styles.sectionLabel}><span className={styles.stepNum}>4</span> Rows that already exist</div>
                <div className={styles.modeRow}>
                  {[
                    ['insert', 'Insert only', 'A row that clashes is an error.'],
                    ['skip', 'Skip existing', 'Add what is new, leave what is there.'],
                    ['upsert', 'Insert or update', 'Add what is new, overwrite what matches.'],
                    ['update', 'Update only', 'Change matching rows; add nothing.'],
                  ].map(([value, label, hint]) => (
                    <button
                      key={value}
                      className={`${styles.modeChip} ${mode === value ? styles.modeOn : ''}`}
                      onClick={() => setMode(value)}
                      title={hint}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {mode !== 'insert' && (
                  <div className={styles.keyPick}>
                    <span className={styles.keyLabel}>Match rows on</span>
                    {mappedTargets.map((tc) => (
                      <label key={tc.name} className={styles.keyOpt}>
                        <input
                          type="checkbox"
                          checked={keyCols.includes(tc.name)}
                          onChange={() => setKeyCols((cur) => (
                            cur.includes(tc.name) ? cur.filter((c) => c !== tc.name) : [...cur, tc.name]
                          ))}
                        />
                        {tc.isPk && <Key size={10} className={styles.pkIcon} />}
                        {tc.name}
                      </label>
                    ))}
                    {!keyCols.length && (
                      <span className={styles.keyWarn}>
                        Choose at least one column — it is what decides whether a row already exists.
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Progress */}
              {importing && (
                <div className={styles.section}>
                  <div className={styles.progressWrap}>
                    <div className={styles.progressLabel}>
                      <span>Inserting…</span>
                      <span>{progress.done.toLocaleString()} / {progress.total.toLocaleString()}</span>
                    </div>
                    <div className={styles.progressTrack}>
                      <div className={styles.progressBar} style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          {result ? (
            <button className="btn btn-primary" onClick={onClose}>Done</button>
          ) : hasFile ? (
            <>
              <span className={styles.footInfo}>{mappedTargets.length} of {targetColumns.length} columns mapped</span>
              <button className="btn" onClick={onClose} disabled={importing}>Cancel</button>
              <button className="btn btn-primary" onClick={runImport} disabled={importing || !mappedTargets.length || !dataRows.length || (mode !== 'insert' && !keyCols.length)}>
                {importing ? <><Loader2 size={14} className={styles.spin} /> Importing…</> : <><Upload size={14} /> Import {dataRows.length.toLocaleString()} rows</>}
              </button>
            </>
          ) : (
            <button className="btn" onClick={onClose}>Cancel</button>
          )}
        </div>
      </div>
    </div>
  );
}

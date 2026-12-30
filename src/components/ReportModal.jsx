import { useState, useMemo, useEffect, useRef, Fragment } from 'react';
import { FileText, Printer, Download, X, Loader2, LayoutTemplate, ScrollText } from 'lucide-react';
import {
  buildReportHtml, reportFileName, cellText, AGGREGATES, PAGE_SIZES, applyCalculated,
} from '../utils/reportBuild';
import { barcodeSvg, SYMBOLOGIES } from '../utils/barcode';
import { checkExpr } from '../utils/calcExpr';
import { downloadReportAs } from '../utils/reportExportFormats';
import { parseReport, createReport } from '../utils/reportModel.js';
import { createPrintLog } from '../utils/printLog.js';
import { askConfirm } from '../utils/dialogs.js';
import ReportDesigner from './ReportDesigner.jsx';
import styles from './ReportModal.module.css';

const PREVIEW_CAP = 500;

// Reading window.localStorage itself throws where site data is blocked; the
// print log then records nothing rather than breaking the print button.
function browserStorage() {
  try { return window.localStorage; } catch { return null; }
}

/**
 * ReportModal — report designer: query/table results → a printable, self-contained
 * report. Rows can be grouped with subtotals, laid out as a table or as labels,
 * and carry a barcode column (Code 128 / EAN / UPC / ITF / QR).
 *
 * Props:
 *   title    {string}        Default report title (e.g. table or query label).
 *   columns  {string[]}      Column names.
 *   rows     {object[]}      Row objects keyed by column name.
 *   onClose  {() => void}    Close the modal (also bound to Esc + backdrop click). Asks
 *                            first when a designed layout would be lost unsaved.
 */
export default function ReportModal({ title, columns = [], rows = [], onClose, toast }) {
  const [reportTitle, setReportTitle] = useState(title || 'Report');
  const [notes, setNotes] = useState('');
  const [selected, setSelected] = useState(() => new Set(columns));
  const [layout, setLayout] = useState('table');       // table | labels
  const [groupBy, setGroupBy] = useState('');
  const [thenBy, setThenBy] = useState([]);            // grouping levels under it, in order
  const [calcFields, setCalcFields] = useState([]);    // [{ name, expr }]
  const [aggregates, setAggregates] = useState({});    // { column: 'sum' | … }
  const [pageSize, setPageSize] = useState('A4');
  const [orientation, setOrientation] = useState('portrait');
  const [bcCol, setBcCol] = useState('');              // barcode source column
  const [bcFormat, setBcFormat] = useState('CODE128');
  const [qrCache, setQrCache] = useState({});          // value → SVG (QR is async)
  const [qrBusy, setQrBusy] = useState(false);
  const [designing, setDesigning] = useState(false);
  const [design, setDesign] = useState(null);          // the designer's definition, kept so reopening resumes
  // The definition there is nothing to lose over: the one the designer started
  // from, or the last one saved to (or opened from) a file. Definitions are
  // immutable, so "unchanged" is plain identity.
  const [designBaseline, setDesignBaseline] = useState(null);
  const asking = useRef(false);
  const [designNotice, setDesignNotice] = useState('');
  const [printers, setPrinters] = useState(null);      // null until the desktop app answers
  const [printer, setPrinter] = useState('');          // '' = whatever the print dialog picks
  const [showLog, setShowLog] = useState(false);
  const [, setLogTick] = useState(0);

  // Stable "generated on" stamp for the on-screen preview; export/print take a fresh one.
  const previewStamp = useMemo(() => new Date().toLocaleString(), []);

  const printLog = useMemo(() => createPrintLog(browserStorage()), []);
  // Only the desktop app can list printers (electron/preload.js). A browser
  // page has no such API, and the UI says so instead of an empty dropdown.
  // A boolean, not the function: the effect below must not re-run on every render.
  const canListPrinters = typeof window !== 'undefined' && typeof window.electronAPI?.getPrinters === 'function';

  const unsavedDesign = design !== null && design !== designBaseline;
  // Every way out (Esc, backdrop, the close button) comes through here: the
  // designed layout lives only in this dialog, so closing it unsaved loses it.
  const requestClose = async () => {
    if (!unsavedDesign) { onClose(); return; }
    // One question at a time: a second Esc while it is open must not stack another.
    if (asking.current) return;
    asking.current = true;
    try {
      const discard = await askConfirm({
        title: 'Discard the designed layout?',
        message: 'The layout made in the report designer has not been saved, and closing this dialog discards it. To keep it, choose Design layout, then Save.',
        confirmLabel: 'Discard layout',
        danger: true,
      });
      if (discard) onClose();
    } finally {
      asking.current = false;
    }
  };

  useEffect(() => {
    // While the designer is open, Esc is the designer's: it closes that, not this.
    const onKey = (e) => { if (e.key === 'Escape' && !designing) requestClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const listPrinters = window.electronAPI?.getPrinters;
    if (typeof listPrinters !== 'function') return undefined;
    let live = true;
    Promise.resolve()
      .then(() => listPrinters())
      .then((list) => {
        if (!live) return;
        const found = (Array.isArray(list) ? list : []).filter((p) => p && typeof p.name === 'string' && p.name);
        setPrinters(found);
        setPrinter(found.find((p) => p.isDefault)?.name || '');
      })
      .catch(() => { if (live) setPrinters([]); });
    return () => { live = false; };
  }, []);

  const cols = useMemo(() => columns.filter((c) => selected.has(c)), [columns, selected]);

  // QR encoding is asynchronous and the report builder is not, so every distinct
  // value is rendered up front and the builder just looks them up.
  const qrValues = useMemo(() => {
    if (!bcCol || bcFormat !== 'QR') return [];
    return [...new Set(rows.map((r) => cellText((r || {})[bcCol])).filter(Boolean))];
  }, [bcCol, bcFormat, rows]);

  useEffect(() => {
    if (!qrValues.length) return undefined;
    let cancelled = false;
    setQrBusy(true);
    import('qrcode')
      .then((mod) => Promise.all(qrValues.map((v) =>
        mod.default.toString(v, { type: 'svg', margin: 1, width: 96 })
          .then((svg) => [v, svg])
          .catch(() => [v, null]))))
      .then((pairs) => { if (!cancelled) setQrCache(Object.fromEntries(pairs)); })
      .finally(() => { if (!cancelled) setQrBusy(false); });
    // A cancelled encode never reaches the finally above, so the flag is
    // cleared here; otherwise switching away from QR mid-encode left
    // "Encoding QR codes…" in place of the preview for good. A newer encode
    // sets it again in the same commit.
    return () => { cancelled = true; setQrBusy(false); };
  }, [qrValues]);

  // One encoder for the builder, whichever symbology is selected.
  const svgFor = useMemo(() => {
    if (!bcCol) return null;
    if (bcFormat === 'QR') return (v) => qrCache[v] || null;
    return (v) => (v ? barcodeSvg(v, bcFormat, { height: 36, moduleWidth: 1.6 }) : null);
  }, [bcCol, bcFormat, qrCache]);

  // Calculated fields are folded into the rows and column list before anything
  // is grouped or rendered, so a calc column can itself be grouped on or summed.
  // The :names the calculated fields ask for, each with a box for its value.
  const [calcParams, setCalcParams] = useState({});
  const paramNames = [...new Set(calcFields.flatMap((f) => (f.expr ? checkExpr(f.expr).params : [])))];
  const derived = useMemo(() => {
    const typed = Object.entries(calcParams).filter(([, v]) => v !== '');
    const values = Object.fromEntries(typed.map(([k, v]) => [k, Number.isNaN(Number(v)) ? v : Number(v)]));
    return applyCalculated(rows, cols, calcFields, values);
  }, [rows, cols, calcFields, calcParams]);
  const allColumns = derived.columns;

  const groupBySpec = () => {
    const levels = groupBy ? [groupBy, ...thenBy] : [];
    // A single level stays a STRING so the well-worn single-group renderer runs
    // unchanged; more levels become an array for the nested renderer.
    return levels.length > 1 ? levels : (levels[0] || '');
  };

  const spec = () => ({
    title: reportTitle,
    notes,
    columns: allColumns,
    rows: derived.rows,
    layout,
    groupBy: layout === 'table' ? groupBySpec() : '',
    aggregates,
    page: { size: pageSize, orientation },
    barcode: svgFor ? { col: bcCol, svgFor } : null,
    stamp: new Date().toLocaleString(),
  });
  const previewRows = derived.rows.slice(0, PREVIEW_CAP);
  const capped = rows.length > PREVIEW_CAP;

  const toggleCol = (c) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(c)) next.delete(c); else next.add(c);
    return next;
  });

  const buildHtml = () => buildReportHtml(spec());

  // The whole document for the first PREVIEW_CAP rows. Cheap to rebuild, and
  // impossible to drift from what gets printed because it is the same builder.
  const previewHtml = useMemo(
    () => (cols.length ? buildReportHtml({ ...spec(), rows: previewRows, stamp: previewStamp }) : ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cols, allColumns, derived.rows, previewRows, previewStamp, layout, groupBy, thenBy, calcFields, calcParams, aggregates, bcCol, bcFormat, qrCache,
      reportTitle, notes, pageSize, orientation],
  );

  // `title` is the one the printed document carries — the designer's own title
  // when it prints — so the log names the report that actually came out.
  const printHtml = async (html, options, title = reportTitle) => {
    // The desktop app sends the job straight to the printer picked here, so the
    // log names the printer it really went to. Only a job that was accepted is logged.
    if (printer && typeof window.electronAPI?.printReport === 'function') {
      let r;
      try { r = await window.electronAPI.printReport({ html, printer, pageSize: options.pageSize, orientation: options.orientation }); }
      catch (e) { r = { ok: false, error: e?.message || String(e) }; }
      if (!r?.ok) { toast?.(`Not printed on ${printer}: ${r?.error || 'the printer refused the job'}`, 'error'); return; }
      toast?.(`Sent to ${printer}`, 'success');
      logPrint(options, title);
      return;
    }
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();
    // Content is fully inline (no external resources) → rendered synchronously after close.
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1000);
    logPrint(options, title);
  };
  // null = no printer picked here: the system dialog decided, and the app cannot see its choice.
  const logPrint = (options, title) => {
    if (!printLog.record({ printer: printer || null, options, report: title })) {
      toast?.('Printed, but the print log could not be saved (browser storage is full or blocked).', 'error');
    }
    setLogTick((t) => t + 1);
  };

  const printReport = () => printHtml(buildHtml(), {
    source: 'table', pageSize, orientation, layout,
    groupBy: (groupBy ? [groupBy, ...thenBy] : []).join(' > '),
    columns: allColumns.length, rows: rows.length,
  });

  // The designer starts from what this dialog already shows: the flat spec is
  // the "legacy" report shape, and parseReport migrates it to a definition.
  const openDesigner = () => {
    if (!design) {
      const { report, warnings } = parseReport(JSON.stringify({
        title: reportTitle, notes, columns: allColumns, layout, aggregates,
        page: { size: pageSize, orientation },
        groupBy: layout === 'table' ? groupBySpec() : '', barcode: bcCol || null,
      }));
      const start = report || createReport({ title: reportTitle });
      setDesign(start);
      setDesignBaseline(start);
      const note = report ? 'Started from the current table layout.' : 'Started from a blank report.';
      setDesignNotice([note, ...warnings].join(' '));
    }
    setDesigning(true);
  };

  const printerPicker = !canListPrinters ? (
    <span className={styles.footInfo} title="Printer names are only available in the desktop app.">
      Browser: the print dialog picks the printer, so the log records options only.
    </span>
  ) : printers === null ? (
    <span className={styles.footInfo}>Finding printers…</span>
  ) : printers.length === 0 ? (
    <span className={styles.footInfo}>No printers found.</span>
  ) : (
    <select
      className="select" aria-label="Printer" value={printer} onChange={(e) => setPrinter(e.target.value)}
      style={{ width: 190, height: 30 }}
      title="The report goes straight to this printer, and the print log records it."
    >
      <option value="">Printer: chosen in the dialog</option>
      {printers.map((p) => (
        <option key={p.name} value={p.name}>{p.displayName || p.name}{p.isDefault ? ' (default)' : ''}</option>
      ))}
    </select>
  );
  const logEntries = showLog ? printLog.list() : [];

  /**
   * PostScript and OpenDocument Text.
   *
   * Both go straight to a file rather than through the print window the PDF
   * path uses: PostScript is for a press or a queue that wants it, and .odt is
   * for someone who will edit the report afterwards. Neither is a preview.
   */
  const downloadAs = (format) => {
    // The same title, page and rows (calculated fields included) as the preview
    // and the print, not the dialog's opening title and raw columns.
    const r = downloadReportAs(format, {
      title: reportTitle, columns: allColumns, rows: derived.rows, paper: pageSize, orientation,
    });
    if (r?.error) toast?.(r.error, 'error');
    else toast?.(`Report exported as ${format.toUpperCase()}`, 'success');
  };

  const downloadHtml = () => {
    const blob = new Blob([buildHtml()], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = reportFileName(reportTitle);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const canGenerate = cols.length > 0;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) requestClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Report generator">
        {/* Header */}
        <div className={styles.header}>
          <FileText size={15} className={styles.icon} />
          <span className={styles.title}>Report generator</span>
          <span className={styles.sub}>{rows.length} row{rows.length === 1 ? '' : 's'}</span>
          <div className={styles.spacer} />
          <button className={styles.iconBtn} onClick={requestClose} aria-label="Close report generator" title="Close (Esc)"><X size={16} /></button>
        </div>

        <div className={styles.layout}>
          {/* Controls */}
          <div className={styles.controls}>
            <div className={styles.section}>
              <div className={styles.sectionHead}>Report</div>
              <label className={styles.fieldLabel} htmlFor="rm-title">Title</label>
              <input
                id="rm-title"
                className={`input ${styles.control}`}
                value={reportTitle}
                onChange={(e) => setReportTitle(e.target.value)}
                placeholder="Report title"
              />
              <label className={styles.fieldLabel} htmlFor="rm-notes">Subtitle / notes</label>
              <textarea
                id="rm-notes"
                className={`input ${styles.control} ${styles.textarea}`}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional notes shown under the title"
                rows={4}
              />
            </div>

            <div className={styles.section}>
              <div className={styles.sectionHead}>Layout</div>
              <div className={styles.segment} role="group" aria-label="Report layout">
                {[['table', 'Table'], ['labels', 'Labels']].map(([v, lbl]) => (
                  <button
                    key={v}
                    type="button"
                    className={`${styles.segBtn} ${layout === v ? styles.segOn : ''}`}
                    aria-pressed={layout === v}
                    onClick={() => setLayout(v)}
                    title={v === 'table' ? 'Rows in a grid' : 'One card per row — labels, tags, badges'}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {layout === 'table' && (
                <>
                  <label className={styles.fieldLabel} htmlFor="rm-group">Group by</label>
                  <select
                    id="rm-group"
                    className={`select ${styles.control}`}
                    value={groupBy}
                    onChange={(e) => { setGroupBy(e.target.value); setThenBy((cur) => cur.filter((c) => c !== e.target.value)); }}
                  >
                    <option value="">No grouping</option>
                    {allColumns.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  {/* One select per further level, and an empty one to add the next. */}
                  {groupBy && [...thenBy, ''].map((value, i) => {
                    const used = [groupBy, ...thenBy.slice(0, i)];
                    const rest = allColumns.filter((c) => !used.includes(c));
                    if (!value && !rest.length) return null;
                    return (
                      <Fragment key={i}>
                        <label className={styles.fieldLabel} htmlFor={`rm-group${i + 2}`}>Then by</label>
                        <select
                          id={`rm-group${i + 2}`}
                          className={`select ${styles.control}`}
                          value={value}
                          onChange={(e) => setThenBy((cur) => (e.target.value
                            ? [...cur.slice(0, i), e.target.value, ...cur.slice(i + 1).filter((c) => c !== e.target.value)]
                            : cur.slice(0, i)))}
                        >
                          <option value="">—</option>
                          {rest.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </Fragment>
                    );
                  })}
                </>
              )}

              {/* Calculated fields: a name and an expression over the other
                  columns. The expression is evaluated by a real parser, never
                  eval — see calcExpr.js. A broken one is flagged inline. */}
              <label className={styles.fieldLabel}>Calculated fields</label>
              <div className={styles.calcList}>
                {calcFields.map((f, i) => {
                  const check = f.expr ? checkExpr(f.expr) : { ok: true, error: '' };
                  return (
                    <div key={i} className={styles.calcRow}>
                      <input
                        className={`input ${styles.calcName}`}
                        placeholder="name"
                        value={f.name}
                        onChange={(e) => setCalcFields((cur) => cur.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                      />
                      <input
                        className={`input ${styles.calcExpr} ${!check.ok ? styles.calcBad : ''}`}
                        placeholder="e.g. round(qty * price, 2)"
                        value={f.expr}
                        title={check.ok ? '' : check.error}
                        onChange={(e) => setCalcFields((cur) => cur.map((x, j) => (j === i ? { ...x, expr: e.target.value } : x)))}
                      />
                      <button
                        type="button"
                        className={styles.calcDel}
                        onClick={() => setCalcFields((cur) => cur.filter((_, j) => j !== i))}
                        aria-label="Remove field"
                      >&times;</button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className={styles.calcAdd}
                  onClick={() => setCalcFields((cur) => [...cur, { name: `calc${cur.length + 1}`, expr: '' }])}
                >+ add calculated field</button>
              </div>

              {paramNames.length > 0 && <div className={styles.fieldLabel}>Parameters</div>}
              {paramNames.map((name) => (
                <div key={name} className={styles.calcRow}>
                  <span className={styles.calcName}>:{name}</span>
                  <input
                    className={`input ${styles.calcExpr}`}
                    aria-label={`:${name}`}
                    value={calcParams[name] ?? ''}
                    onChange={(e) => setCalcParams((cur) => ({ ...cur, [name]: e.target.value }))}
                  />
                </div>
              ))}

              <label className={styles.fieldLabel} htmlFor="rm-page">Page</label>
              <div className={styles.row}>
                <select
                  id="rm-page"
                  className={`select ${styles.control}`}
                  value={pageSize}
                  onChange={(e) => setPageSize(e.target.value)}
                >
                  {PAGE_SIZES.map((sz) => <option key={sz} value={sz}>{sz}</option>)}
                </select>
                <select
                  className={`select ${styles.control}`}
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value)}
                  aria-label="Page orientation"
                >
                  <option value="portrait">Portrait</option>
                  <option value="landscape">Landscape</option>
                </select>
              </div>
            </div>

            <div className={styles.section}>
              <div className={styles.sectionHead}>Barcode</div>
              <label className={styles.fieldLabel} htmlFor="rm-bc">From column</label>
              <select
                id="rm-bc"
                className={`select ${styles.control}`}
                value={bcCol}
                onChange={(e) => setBcCol(e.target.value)}
              >
                <option value="">None</option>
                {columns.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              {bcCol && (
                <>
                  <label className={styles.fieldLabel} htmlFor="rm-bcfmt">Symbology</label>
                  <select
                    id="rm-bcfmt"
                    className={`select ${styles.control}`}
                    value={bcFormat}
                    onChange={(e) => setBcFormat(e.target.value)}
                  >
                    {SYMBOLOGIES.map((sy) => <option key={sy.value} value={sy.value}>{sy.label}</option>)}
                  </select>
                  <div className={styles.hint}>
                    {bcFormat === 'EAN13' ? 'Needs 13 digits including the check digit.'
                      : bcFormat === 'UPC' ? 'Needs 12 digits.'
                        : bcFormat === 'ITF14' ? 'Needs 14 digits.'
                          : bcFormat === 'CODE39' ? 'Uppercase letters, digits and - . $ / + % only.'
                            : bcFormat === 'QR' ? 'Any text. Encoded when the report is built.'
                              : 'Any printable ASCII.'}
                    {' '}A value the symbology cannot carry prints as “—”.
                  </div>
                </>
              )}
            </div>

            <div className={`${styles.section} ${styles.colSection}`}>
              <div className={styles.sectionHead}>
                Columns
                <span className={styles.colTools}>
                  <button className={styles.linkBtn} onClick={() => setSelected(new Set(columns))}>All</button>
                  <button className={styles.linkBtn} onClick={() => setSelected(new Set())}>None</button>
                </span>
              </div>
              <div className={styles.colList}>
                {columns.length === 0 ? (
                  <div className={styles.emptyCols}>No columns.</div>
                ) : columns.map((c) => (
                  <div key={c} className={styles.colItem}>
                    <label className={styles.colPick}>
                      <input type="checkbox" checked={selected.has(c)} onChange={() => toggleCol(c)} />
                      <span className={styles.colName}>{c}</span>
                    </label>
                    {/* A total belongs to the column it totals, so it is chosen here. */}
                    <select
                      className={`select ${styles.aggSel}`}
                      value={aggregates[c] || ''}
                      disabled={!selected.has(c)}
                      onChange={(e) => setAggregates((a) => ({ ...a, [c]: e.target.value }))}
                      aria-label={`Total for ${c}`}
                    >
                      {AGGREGATES.map((a) => <option key={a || 'none'} value={a}>{a || 'no total'}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Preview */}
          <div className={styles.previewWrap}>
            {!canGenerate ? (
              <div className={styles.pEmpty}>Select at least one column to include.</div>
            ) : qrBusy ? (
              <div className={styles.pEmpty}><Loader2 size={16} className={styles.spin} /> Encoding QR codes…</div>
            ) : (
              <>
                {/* The preview IS the generated document, rendered in its own
                    frame: what is on screen is exactly what prints, and the
                    report's stylesheet cannot leak into the app (or vice versa).
                    Sandboxed with no permissions — the report is static markup. */}
                <iframe
                  className={styles.previewFrame}
                  title="Report preview"
                  sandbox=""
                  srcDoc={previewHtml}
                />
                {capped && (
                  <div className={styles.pCap}>Preview shows first {PREVIEW_CAP} of {rows.length} rows. The exported / printed report includes all rows.</div>
                )}
              </>
            )}
          </div>
        </div>

        {showLog && (
          <div className={styles.section} role="region" aria-label="Print log" style={{ maxHeight: 180, overflow: 'auto' }}>
            {logEntries.length === 0 ? (
              <div className={styles.footInfo}>Nothing printed yet.</div>
            ) : (
              <table className={styles.pTable}>
                <thead><tr><th>When</th><th>Report</th><th>Printer</th><th>Options</th></tr></thead>
                <tbody>
                  {logEntries.map((e, i) => (
                    <tr key={i}>
                      <td>{new Date(e.at).toLocaleString()}</td>
                      <td>{e.report}</td>
                      <td>{e.printer || '(print dialog)'}</td>
                      <td>{Object.entries(e.options || {}).map(([k, v]) => `${k}: ${v}`).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Footer */}
        <div className={styles.footer}>
          <span className={styles.footInfo}>{cols.length} of {columns.length} columns selected</span>
          <button className={`btn ${styles.action}`} onClick={openDesigner} title="Lay the report out by hand: bands, controls, parameters, labels">
            <LayoutTemplate size={14} /> Design layout
          </button>
          <button className={`btn ${styles.action}`} onClick={() => setShowLog((v) => !v)} aria-expanded={showLog}>
            <ScrollText size={14} /> Print log
          </button>
          <div className={styles.spacer} />
          {!designing && printerPicker}
          <button className={`btn ${styles.action}`} onClick={downloadHtml} disabled={!canGenerate}>
            <Download size={14} /> Download HTML
          </button>
          <button className={`btn ${styles.action}`} onClick={() => downloadAs('odt')} disabled={!canGenerate}>
            <Download size={14} /> ODT
          </button>
          <button className={`btn ${styles.action}`} onClick={() => downloadAs('ps')} disabled={!canGenerate}>
            <Download size={14} /> PostScript
          </button>
          <button className={`btn btn-primary ${styles.action}`} onClick={printReport} disabled={!canGenerate}>
            <Printer size={14} /> Print / Save as PDF
          </button>
        </div>
      </div>
      {designing && (
        <ReportDesigner
          initial={design}
          initialNotice={designNotice}
          columns={allColumns}
          rows={derived.rows}
          printerSlot={printerPicker}
          onPrint={printHtml}
          onSaved={setDesignBaseline}
          onClose={(def) => { setDesign(def); setDesignNotice(''); setDesigning(false); }}
        />
      )}
    </div>
  );
}

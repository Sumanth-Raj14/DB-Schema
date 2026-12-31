import { useMemo, useState } from 'react';
import { X, Copy, Check, Braces, Download, Upload, Lock, Plus, Trash2 } from 'lucide-react';
import { parseGeometry, geometryToSvg, mapFit, mapOnWorld } from '../utils/geometry';
import { CATALOG_BY_TYPE } from '../utils/engineCatalog.js';
import {
  editorFor, readOnlyReason, parseArrayLiteral, formatArrayLiteral,
  enumValues as allowedEnumValues, looksLikeImage, editorValue, applyEditorValue, isUuid, MAX_CELL_FILE_MB,
} from '../utils/cellTypes.js';
import { backdrop } from '../utils/backdrop';
import styles from './CellViewer.module.css';
import { dialog } from '../utils/dialog';

/* ────────────────────────────────────────────────────────────────────────────
 * Pure, dependency-free, side-effect-free helpers.
 * None of these evaluate/execute the content: they only build strings that are
 * rendered as React children (textContent) or set as an <img src> data-URI.
 * No eval, no new Function, no innerHTML/dangerouslySetInnerHTML anywhere.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Decode base64 → Uint8Array, or null if it isn't valid base64. */
function b64ToBytes(b64) {
  try {
    const bin = atob(String(b64).replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Sniff whether a string is an image: a data:image/… URI, or a bare base64
 * string whose first bytes are a PNG / JPEG / GIF magic header.
 * Returns { type, src } (src is always a data-URI safe for <img>), or null.
 */
function sniffImage(str) {
  const uri = /^data:(image\/[\w.+-]+)(;base64)?,/i.exec(str);
  if (uri) return { type: uri[1].replace(/^image\//i, ''), src: str };

  const clean = str.replace(/\s+/g, '');
  if (clean.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  try {
    const head = atob(clean.slice(0, 12)); // 12 base64 chars → 9 bytes, no padding needed
    const b = (i) => head.charCodeAt(i);
    let type = null;
    if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) type = 'png';
    else if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) type = 'jpeg';
    else if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) type = 'gif';
    if (type) return { type, src: `data:image/${type};base64,${clean}` };
  } catch {
    /* not base64 */
  }
  return null;
}

/**
 * A Node Buffer that has been through JSON.stringify, which is what every
 * binary column looks like by the time it reaches the browser: the drivers hand
 * the server a Buffer and the HTTP layer serialises it as {type,data}. Without
 * this it renders as a JSON object listing a few thousand small integers.
 */
function bufferBytes(value) {
  if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
    return Uint8Array.from(value.data);
  }
  return null;
}

/** Base64 for an <img src>, built from bytes rather than re-reading the string. */
function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  try {
    return btoa(bin);
  } catch {
    return '';
  }
}

/** Classify the value → { kind, label, src? }. kind drives Auto rendering. */
function detect(value) {
  if (value === null || value === undefined) return { kind: 'null', label: 'NULL' };
  const t = typeof value;
  if (t === 'object') {
    const buf = bufferBytes(value);
    if (buf) {
      const mime = looksLikeImage(buf);
      if (mime) return { kind: 'image', label: `Image · ${mime.split('/')[1]}`, src: `data:${mime};base64,${bytesToB64(buf)}`, mime };
      return { kind: 'hex', label: 'Binary' };
    }
    const g = parseGeometry(value);
    if (g) return { kind: 'geometry', label: `Geometry · ${g.type}`, geometry: g };
    return { kind: 'json', label: Array.isArray(value) ? 'JSON array' : 'JSON object' };
  }
  if (t === 'number') return { kind: 'text', label: 'Number' };
  if (t === 'boolean') return { kind: 'text', label: 'Boolean' };
  if (t === 'bigint') return { kind: 'text', label: 'BigInt' };

  const s = String(value);
  const trimmed = s.trim();
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        const geom = parseGeometry(parsed);   // GeoJSON kept as text is a shape too
        if (geom) return { kind: 'geometry', label: `Geometry · ${geom.type}`, geometry: geom };
        return { kind: 'json', label: Array.isArray(parsed) ? 'JSON array' : 'JSON object' };
      }
    } catch {
      /* not JSON */
    }
  }
  if (trimmed[0] === '<' && /<\/[\w:.-]+\s*>|\/>/.test(trimmed)) return { kind: 'xml', label: 'XML' };

  const img = sniffImage(trimmed);
  if (img) return { kind: 'image', label: `Image · ${img.type}`, src: img.src };

  // Spatial columns arrive as WKB hex (the PostGIS default), WKT or GeoJSON —
  // all unreadable as text, and all worth drawing.
  const geom = parseGeometry(trimmed);
  if (geom) return { kind: 'geometry', label: `Geometry · ${geom.type}`, geometry: geom };

  return { kind: 'text', label: 'Text' };
}

/** Bytes we display/hex-dump: decoded payload for a base64 data-URI, else UTF-8. */
// ponytail: only base64-data-URIs are decoded to real bytes; arbitrary "bytea-ish"
// text stays UTF-8. Widen the heuristic only if a real bytea column needs it.
function toBytes(str) {
  const s = str.trim();
  const m = /^data:[^,]*;base64,([\s\S]*)$/i.exec(s);
  if (m) {
    const bytes = b64ToBytes(m[1]);
    if (bytes) return bytes;
  }
  // SQL Server and PostgreSQL both hand binary back as a hex string when it is
  // not a Buffer — `0x89504E47…` and `\x89504e47…` respectively.
  const hex = /^(0x|\\x)([0-9a-f]*)$/i.exec(s);
  if (hex && hex[2].length % 2 === 0 && hex[2].length > 0) {
    const out = new Uint8Array(hex[2].length / 2);
    for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex[2].substr(i * 2, 2), 16);
    return out;
  }
  return new TextEncoder().encode(str);
}

function safeStringify(v) {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * Indent XML by depth. Tokenises into tags / text runs and never parses into a
 * DOM, so nothing in the content can execute.
 */
// ponytail: regex tokeniser; a comment/CDATA containing a literal '>' can split
// oddly. Swap to a real streaming tokeniser only if that shows up in practice.
function formatXml(src) {
  const PAD = '  ';
  const tokens = String(src).trim().match(/<[^>]+>|[^<]+/g) || [];
  const lines = [];
  let depth = 0;
  for (const raw of tokens) {
    const tok = raw.trim();
    if (!tok) continue;
    if (tok[0] === '<') {
      const isClose = tok[1] === '/';
      const isVoid = /\/>$/.test(tok) || tok[1] === '?' || tok[1] === '!'; // self-close, decl, comment
      if (isClose) depth = Math.max(0, depth - 1);
      lines.push(PAD.repeat(depth) + tok);
      if (!isClose && !isVoid) depth += 1;
    } else {
      lines.push(PAD.repeat(depth) + tok);
    }
  }
  return lines.join('\n');
}

/** Classic hex dump: `offset  16 bytes (two groups of 8)  |ascii|`. */
function hexDump(bytes) {
  const lines = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const slice = bytes.subarray(off, off + 16);
    const cols = [];
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      if (i < slice.length) {
        const byte = slice[i];
        cols.push(byte.toString(16).padStart(2, '0'));
        ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
      } else {
        cols.push('  ');
      }
    }
    const hex = cols.slice(0, 8).join(' ') + '  ' + cols.slice(8).join(' ');
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex}  |${ascii}|`);
  }
  return bytes.length ? lines.join('\n') : '(empty)';
}

/** Build the text to render/copy for the effective (non-image) mode. */
function buildText(mode, value, bytes) {
  switch (mode) {
    case 'json':
      if (value && typeof value === 'object') return safeStringify(value);
      try {
        return safeStringify(JSON.parse(String(value)));
      } catch {
        return String(value);
      }
    case 'xml':
    case 'html':
      // HTML is shown as indented SOURCE, never as markup. The same tokeniser
      // serves both because neither is parsed — the output is text content.
      return formatXml(String(value));
    case 'hex':
      return hexDump(bytes);
    default: // 'text', and every editor whose control lives above the body
      return value && typeof value === 'object' ? safeStringify(value) : String(value);
  }
}

const MODES = ['auto', 'json', 'xml', 'html', 'text', 'hex'];

/** Editors whose control is rendered above the body rather than in it. */
const INLINE_EDITORS = new Set(['uuid', 'date', 'time', 'datetime', 'array', 'enum', 'html']);

/**
 * CellViewer — DBeaver-style value viewer modal for a single cell.
 *
 * Props:
 *   value       {string|number|object|null}  The cell value.
 *   columnName  {string}                      Optional column name (title).
 *   column      {object}                      Optional column metadata; `type` picks
 *                                             the editor, `enumValues` fills a select.
 *   engine      {string}                      Optional engine type, e.g. 'mssql'. Only
 *                                             its catalogue `kind` is used, so all ~60
 *                                             Postgres-wire engines behave alike.
 *   onClose     {() => void}                  Close (also bound to Esc + backdrop).
 *   onReplace   {(v) => void}                 Write a new value back, if editable.
 */
export default function CellViewer({ value, columnName, column, engine, engineKind, onClose, onReplace }) {
  const [mode, setMode] = useState('auto');
  const [copied, setCopied] = useState(false);
  const [loadError, setLoadError] = useState('');
  // null means "untouched". Keeping that distinct from '' is what lets an
  // unedited cell be left exactly as it was found.
  const [draft, setDraft] = useState(null);

  const kind = engineKind || CATALOG_BY_TYPE[engine]?.kind || null;
  const columnType = column?.type ?? column?.dataType ?? null;

  const detected = useMemo(() => detect(value), [value]);
  const isNull = detected.kind === 'null';

  // Bytes for the header count + hex dump (decode base64 image src to real bytes;
  // serialize objects so the count/hex reflect the JSON, not "[object Object]").
  const bytes = useMemo(() => {
    if (isNull) return new Uint8Array(0);
    const buf = bufferBytes(value);
    if (buf) return buf;
    const src = detected.kind === 'image'
      ? detected.src
      : (value && typeof value === 'object' ? safeStringify(value) : String(value));
    return toBytes(src);
  }, [value, detected, isNull]);

  // Declared BEFORE typeEditor because typeEditor reads it. (A useMemo whose
  // dependency names a binding declared below it throws on every render.)
  const allowed = useMemo(() => (columnType ? allowedEnumValues(columnType, column) : []), [columnType, column]);

  // What the DECLARED type asks for, which outranks sniffing the value: a
  // uniqueidentifier that happens to look like text is still a GUID.
  const typeEditor = useMemo(() => {
    if (!columnType) return null;
    const chosen = editorFor(columnType, kind);
    // PostgreSQL reports an enum column as its own enum TYPE name — 'mood', not
    // 'enum' — so a value list from the introspector is the only signal there is.
    return chosen === 'text' && allowed.length ? 'enum' : chosen;
  }, [columnType, kind, allowed]);
  const lockedWhy = useMemo(() => (columnType ? readOnlyReason(columnType, kind) : null), [columnType, kind]);
  const imgMime = useMemo(() => looksLikeImage(bytes), [bytes]);

  // A binary column says "bytes"; bytes that are a picture are shown as one.
  const effective = mode !== 'auto' ? mode
    : typeEditor === 'hex' && imgMime ? 'image'
    : (typeEditor && typeEditor !== 'text' ? typeEditor : detected.kind);

  // A binary column holding a picture is shown as the picture. The hex dump is
  // still one click away, and is the fallback when the bytes are not an image.
  const imgSrc = useMemo(() => {
    if (effective !== 'image') return null;
    if (detected.src) return detected.src;
    return imgMime ? `data:${imgMime};base64,${bytesToB64(bytes)}` : null;
  }, [effective, detected, imgMime, bytes]);

  // Composed as real SVG elements from path data — this file never injects markup.
  const shape = useMemo(
    // geometryToSvg parses a raw value itself and returns null when it cannot,
    // which is what a geometry column holding unreadable WKB needs.
    () => (effective === 'geometry' ? geometryToSvg(detected.geometry || value, { size: 420, padding: 12 }) : null),
    [effective, detected, value],
  );
  const [onMap, setOnMap] = useState(false);
  const geo = shape ? detected.geometry || parseGeometry(value) : null;
  const fit = geo ? mapFit(value, geo, columnType) : 'no';
  const map = onMap && fit !== 'no' ? mapOnWorld(geo) : null;

  // Text the body renders and the Copy button copies (image copies its source URI).
  const output = useMemo(() => {
    if (isNull) return '';
    if (effective === 'image') return imgSrc ? (detected.src || imgSrc) : hexDump(bytes);
    // A ROWVERSION is 8 bytes, not a string; stringifying the Buffer that holds
    // it would print a list of integers.
    if (effective === 'rowversion') return bufferBytes(value) ? hexDump(bytes) : String(value);
    return buildText(effective, value, bytes);
  }, [effective, value, bytes, detected, isNull, imgSrc]);

  // The editable text of the cell, and the live draft of it.
  const raw = isNull ? '' : (value && typeof value === 'object' ? safeStringify(value) : String(value));
  const current = draft === null ? raw : draft;
  const canEditInline = !!onReplace && !lockedWhy && INLINE_EDITORS.has(effective);


  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard blocked — no-op */
    }
  };

  /**
   * Save the cell to a file. Uses the decoded BYTES, not the rendered text, so
   * a PNG saves as a real PNG rather than as its base64 transcription.
   */
  const saveToFile = () => {
    const useBytes = !!bufferBytes(value) || detected.kind === 'image' || mode === 'hex';
    const blob = useBytes
      ? new Blob([bytes], { type: detected.mime || 'application/octet-stream' })
      : new Blob([output], { type: 'text/plain;charset=utf-8' });
    const ext = detected.kind === 'image' ? (detected.mime || 'image/png').split('/')[1]
      : detected.kind === 'json' ? 'json'
        : detected.kind === 'xml' ? 'xml' : useBytes ? 'bin' : 'txt';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(columnName || 'value').replace(/[^\w.-]+/g, '_')}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoking immediately can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  /**
   * Load a file into the cell. Text files come in as text; anything else as a
   * base64 data URI, which is what the rest of the grid already understands
   * (it is how an image cell is detected and rendered).
   */
  const loadFromFile = (file) => {
    if (!file || !onReplace) return;
    if (file.size > MAX_CELL_FILE_MB * 1024 * 1024) {
      setLoadError(`${file.name} is larger than ${MAX_CELL_FILE_MB} MB, the most a file in a cell may be.`);
      return;
    }
    const reader = new FileReader();
    // A binary column takes the file's bytes, in the shape the server sends them.
    if (bufferBytes(value) || ['hex', 'image'].includes(typeEditor)) {
      reader.onload = () => { onReplace({ type: 'Buffer', data: Array.from(new Uint8Array(reader.result)) }); onClose(); };
      reader.readAsArrayBuffer(file);
      return;
    }
    const asText = /^text\/|json|xml|csv|javascript$/i.test(file.type) || !file.type;
    reader.onload = () => {
      if (asText) onReplace(String(reader.result ?? ''));
      else onReplace(String(reader.result ?? ''));   // already a data: URI
      onClose();
    };
    reader.onerror = () => { /* the caller's grid keeps its existing value */ };
    if (asText) reader.readAsText(file);
    else reader.readAsDataURL(file);
  };

  const commit = () => { if (draft !== null) onReplace(draft); onClose(); };

  /** Elements of a PostgreSQL array, or null when the literal is not a flat one. */
  const items = effective === 'array' ? parseArrayLiteral(current) : null;
  const setItems = (next) => setDraft(formatArrayLiteral(next));

  /**
   * The one rule the date/time controls exist to enforce: a value the picker
   * cannot read is shown as text, never as an empty picker. `null` here means
   * "unreadable", which is why it is checked rather than coerced.
   */
  const pickable = (effective === 'date' || effective === 'time' || effective === 'datetime')
    ? editorValue(current, effective) : null;

  const inlineEditor = () => {
    switch (effective) {
      case 'uuid': {
        const ok = isUuid(current);
        return (
          <>
            <input
              className="input" style={{ flex: 1, fontFamily: "'Fira Code', monospace" }}
              aria-label="UUID" value={current} spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
            />
            <span className={styles.hint}>{ok ? 'valid UUID' : 'not a valid UUID — 8-4-4-4-12 hex digits'}</span>
          </>
        );
      }
      case 'date':
      case 'time':
      case 'datetime':
        return pickable !== null ? (
          <>
            <input
              className="input"
              type={effective === 'datetime' ? 'datetime-local' : effective}
              aria-label={`${effective} value`}
              step={effective === 'date' ? undefined : 1}
              value={pickable}
              // An empty picker is a half-finished keystroke, not an instruction
              // to clear the cell, so it is ignored rather than written through.
              onChange={(e) => { if (e.target.value) setDraft(applyEditorValue(current, effective, e.target.value)); }}
            />
            <span className={styles.hint}>stored as {current}</span>
          </>
        ) : (
          <>
            <input
              className="input" style={{ flex: 1, fontFamily: "'Fira Code', monospace" }}
              aria-label={`${effective} value`} value={current} spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
            />
            <span className={styles.hint}>
              not a format the picker reads — editing as text so the value is kept
            </span>
          </>
        );
      case 'enum':
        return allowed.length ? (
          <select
            className="select" aria-label="Allowed values" value={current}
            onChange={(e) => setDraft(e.target.value)}
          >
            {!allowed.includes(current) && <option value={current}>{current || '(current value)'}</option>}
            {allowed.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        ) : (
          <>
            <input
              className="input" style={{ flex: 1 }} aria-label="Enum value"
              value={current} onChange={(e) => setDraft(e.target.value)}
            />
            <span className={styles.hint}>no value list in this column&apos;s metadata</span>
          </>
        );
      case 'html':
        return (
          <>
            <textarea
              className="input" style={{ flex: 1, minHeight: 90, fontFamily: "'Fira Code', monospace" }}
              aria-label="HTML source" value={current} spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
            />
            <span className={styles.hint}>source only — never rendered as markup</span>
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className={styles.overlay} {...backdrop(onClose)}>
      <div
        className={styles.modal} {...dialog} aria-label={`Value viewer${columnName ? `: ${columnName}` : ''}`}
        onDragOver={onReplace ? (e) => e.preventDefault() : undefined}
        onDrop={onReplace ? (e) => { e.preventDefault(); loadFromFile(e.dataTransfer?.files?.[0]); } : undefined}
      >
        {/* Header */}
        <div className={styles.header}>
          <Braces size={15} className={styles.icon} />
          <span className={styles.title}>{columnName || 'Value'}</span>
          <span className={styles.sub}>{detected.label} · {bytes.length.toLocaleString()} bytes</span>
          <div className={styles.spacer} />
          {!isNull && (
            <button className={`btn ${styles.copyBtn}`} onClick={copy} title="Copy shown value">
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {!isNull && (
            <button className={`btn ${styles.copyBtn}`} onClick={saveToFile}
              title="Save this value to a file (binary stays binary)">
              <Download size={13} /> Save
            </button>
          )}
          {onReplace && !lockedWhy && (
            <label className={`btn ${styles.copyBtn}`} title="Replace this value with a file's contents (or drop one here)">
              <Upload size={13} /> Load
              <input
                type="file"
                style={{ display: 'none' }}
                onChange={(e) => { loadFromFile(e.target.files?.[0]); e.target.value = ''; }}
              />
            </label>
          )}
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Format switcher */}
        {!isNull && (
          <div className={styles.toolbar}>
            <span className={styles.formLabel}>Format</span>
            <div className={styles.seg} role="group" aria-label="Format">
              {MODES.map((m) => (
                <button
                  key={m}
                  className={`${styles.segBtn} ${mode === m ? styles.segOn : ''}`}
                  onClick={() => setMode(m)}
                  aria-pressed={mode === m}
                >
                  {m === 'auto' ? 'Auto' : m.toUpperCase()}
                </button>
              ))}
            </div>
            {mode === 'auto' && (
              <span className={styles.hint}>detected: {effective}{columnType ? ` · ${columnType}` : ''}</span>
            )}
          </div>
        )}

        {/* Why this value cannot be edited — a greyed-out box with no sentence
            sends people to the vendor docs to find out what they did wrong. */}
        {lockedWhy && (
          <div className={styles.toolbar}>
            <Lock size={13} className={styles.icon} />
            <span className={styles.hint}>{lockedWhy}</span>
          </div>
        )}

        {loadError && (
          <div className={styles.toolbar}>
            <span className={styles.hint} style={{ color: 'var(--tint-red-text)' }} role="alert">{loadError}</span>
          </div>
        )}

        {/* Type-specific editor */}
        {canEditInline && (
          <div className={styles.toolbar}>
            <span className={styles.formLabel}>Edit</span>
            {inlineEditor()}
            <div className={styles.spacer} />
            <button className="btn btn-primary" onClick={commit} disabled={draft === null}>Apply</button>
          </div>
        )}

        {/* A PostgreSQL array, one row per element. Editing the literal by hand
            is where the quoting mistakes happen, so it is built back from the
            elements instead — and a literal we cannot parse keeps its textarea. */}
        {canEditInline && effective === 'array' && (
          <div className={styles.toolbar} style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            {items === null ? (
              <>
                <textarea
                  className="input" style={{ flex: 1, minHeight: 70, fontFamily: "'Fira Code', monospace" }}
                  aria-label="Array literal" value={current} spellCheck={false}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <span className={styles.hint}>
                  not a flat array literal — editing the text directly so nothing is reshaped
                </span>
              </>
            ) : (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {items.map((el, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className={styles.hint} style={{ minWidth: 22 }}>{i + 1}</span>
                    <input
                      className="input" style={{ flex: 1 }}
                      aria-label={`Element ${i + 1}`}
                      value={el === null ? '' : el}
                      disabled={el === null}
                      onChange={(e) => setItems(items.map((v, j) => (j === i ? e.target.value : v)))}
                    />
                    <label className={styles.hint} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="checkbox" aria-label={`Element ${i + 1} is NULL`} checked={el === null}
                        onChange={(e) => setItems(items.map((v, j) => (j === i ? (e.target.checked ? null : '') : v)))}
                      />
                      NULL
                    </label>
                    <button
                      className={styles.iconBtn} aria-label={`Remove element ${i + 1}`}
                      onClick={() => setItems(items.filter((_, j) => j !== i))}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button className="btn" onClick={() => setItems([...items, ''])}>
                    <Plus size={13} /> Add element
                  </button>
                  <span className={styles.hint}>literal: {formatArrayLiteral(items)}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className={styles.body}>
          {isNull ? (
            <div className={styles.nullState}>
              <span className={styles.nullBadge}>NULL</span>
              <span className={styles.nullNote}>No value stored in this cell.</span>
            </div>
          ) : effective === 'image' && imgSrc ? (
            <div className={styles.imgWrap}>
              <img className={styles.img} src={imgSrc} alt={columnName || 'cell image'} />
              <div className={styles.geoMeta}>
                {(imgMime || 'image').split('/')[1]} · {bytes.length.toLocaleString()} bytes
              </div>
            </div>
          ) : effective === 'image' ? (
            // An IMAGE/BLOB column that does not hold a picture. Saying so beats
            // a broken-image icon, and the bytes are still shown underneath.
            <>
              <div className={styles.geoMeta}>
                No image signature in these bytes (PNG, JPEG, GIF, BMP and WEBP are recognised) — showing them as binary.
              </div>
              <pre className={styles.pre}>{hexDump(bytes)}</pre>
            </>
          ) : effective === 'geometry' && shape ? (
            <div className={`${styles.imgWrap} ${styles.geoWrap}`}>
              <svg
                className={styles.geo}
                viewBox={`0 0 ${(map || shape).width} ${(map || shape).height}`}
                width={map ? '100%' : undefined}
                role="img"
                aria-label={map ? 'Position on a world map' : `${shape.type} with ${shape.count} points`}
              >
                {/* One path, even-odd: an inland sea is a ring inside a ring and must stay water. */}
                {map && <path d={map.land.map((p) => p.d).join(' ')} fill="var(--text-dim)" fillOpacity="0.28" fillRule="evenodd" />}
                {map?.ring && <circle cx={map.ring[0]} cy={map.ring[1]} r="9" fill="none" stroke="var(--accent-primary)" strokeWidth="2" />}
                {(map || shape).paths.map((pth, i) => (
                  <path
                    key={i}
                    d={pth.d}
                    fill={pth.fill ? 'rgba(181,188,56,0.22)' : 'none'}
                    stroke="var(--accent-primary)"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                ))}
                {(map || shape).points.map(([x, y], i) => (
                  <circle key={`p${i}`} cx={x} cy={y} r="3.5" fill="var(--accent-primary)" />
                ))}
              </svg>
              <div className={styles.geoMeta}>
                {shape.type} · {shape.count} point{shape.count === 1 ? '' : 's'} ·
                {' '}x {shape.bounds.minX} … {shape.bounds.maxX} · y {shape.bounds.minY} … {shape.bounds.maxY}
              </div>
              {fit === 'no' ? (
                <div className={styles.geoMeta}>No map: these coordinates are not longitude and latitude.</div>
              ) : (
                <div className={styles.geoMeta}>
                  <button type="button" className="btn" aria-pressed={onMap} onClick={() => setOnMap((v) => !v)}>
                    {onMap ? 'Show the shape alone'
                      : fit === 'yes' ? 'Show on map' : 'Show on map, reading x as longitude and y as latitude'}
                  </button>
                  {onMap && <div>Outline map from Natural Earth, drawn on this computer.</div>}
                </div>
              )}
            </div>
          ) : (
            <>
              {effective === 'geometry' && (
                // No map, and no pretending: a shape we cannot plot gets the one
                // line that is actually true about it.
                <div className={styles.geoMeta}>
                  {/^(0x|\\x)?[0-9a-f]+$/i.test(raw.trim())
                    ? `WKB · ${bytes.length.toLocaleString()} bytes · no plottable points`
                    : `WKT · ${raw.trim().split(/[\s(]/)[0].toUpperCase() || 'unknown'} · not plottable`}
                </div>
              )}
              <pre className={`${styles.pre} ${effective === 'hex' ? '' : styles.wrap}`}>{output}</pre>
            </>
          )}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <span className={styles.footInfo}>{columnName || 'value'}</span>
          <div className={styles.spacer} />
          <span className={styles.footNote}>
            {mode === 'auto' ? `auto · ${effective}` : effective}
          </span>
        </div>
      </div>
    </div>
  );
}

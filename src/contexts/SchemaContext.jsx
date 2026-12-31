import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { plcSchemaRows } from '../utils/seedData';
import { api } from '../utils/api';

// Name of the schema in the server-side version store (Epic 1). Single-schema for now.
const BACKEND_SCHEMA_NAME = 'default';
const readBackendSyncFlag = () => {
  try { return localStorage.getItem('bbf_backend_sync') === '1'; } catch { return false; }
};

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const SWATCHES = [
  '#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4',
  '#ec4899','#64748b','#a855f7','#14b8a6','#f97316','#6366f1'
];

const DEFAULT_MEASUREMENTS = [
  { id: 'plc_heartbeat', label: 'PLC Heartbeat',       regStart: 'D3100', regEnd: 'D3107', color: '#3b82f6' },
  { id: 'plc_io',        label: 'Bit-packed I/O',      regStart: 'D3108', regEnd: 'D3113', color: '#10b981' },
  { id: 'plc_pressure',  label: 'Pressure & Flow',     regStart: 'D3114', regEnd: 'D3145', color: '#f59e0b' },
  { id: 'plc_actuators', label: 'Actuators & Status',  regStart: 'D3146', regEnd: 'D3154', color: '#ef4444' },
  { id: 'plc_counters',  label: 'Counters & Sequence', regStart: 'D3155', regEnd: 'D3162', color: '#8b5cf6' },
  { id: 'plc_scara',     label: 'SCARA & Errors',      regStart: 'D3163', regEnd: 'D3199', color: '#06b6d4' }
];

const DEFAULT_ROWS = plcSchemaRows;

const DEFAULT_CONFIG = { bucket: 'plc', org: 'blackbox', tags: 'plc_ip,plc_port' };

const MAX_HISTORY = 50;

const CURRENT_SCHEMA_VERSION = 2;

/* ------------------------------------------------------------------ */
/*  localStorage helpers                                               */
/* ------------------------------------------------------------------ */

const LS_KEYS = {
  measurements: 'bbf_meas_react',
  rows:         'bbf_schema_react',
  config:       'bbf_cfg_react',
  version:      'bbf_schema_version',
  history:      'bbf_history_react',  // undo/redo cache (offline fallback for reload-survival)
  base:         'bbf_working_base'    // server revision the model cached above came from
};

// Work the server has not confirmed is also kept under a key of the tab's own, so
// neither a reload nor another tab's successful save can drop it.
const UNSAVED_PREFIX = 'bbf_unsaved_';
const modelOf = (d) => JSON.stringify([d.measurements, d.rows, d.config]);

// Cap on persisted undo/redo entries so the working-state blob stays reasonable.
const MAX_PERSISTED_HISTORY = 100;

function isValidMeasurements(data) {
  return Array.isArray(data) && data.every(m =>
    m && typeof m.id === 'string' && typeof m.label === 'string'
  );
}

function isValidRows(data) {
  return Array.isArray(data) && data.every(r =>
    r && typeof r.sub === 'string' && typeof r.key === 'string'
  );
}

function isValidConfig(data) {
  return data && typeof data === 'object';
}

function loadJSON(key, fallback, validator) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (validator && !validator(parsed)) {
      console.warn(`[Schema] Invalid data in localStorage for ${key}, using defaults`);
      return fallback;
    }
    return parsed;
  } catch {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('[Schema] localStorage write failed:', e.message);
  }
}

/* ------------------------------------------------------------------ */
/*  Undo/redo history (durable working state)                          */
/* ------------------------------------------------------------------ */

// A history snapshot is the {measurements, rows} pair captured before a mutation.
function isValidSnapshot(s) {
  return s && isValidMeasurements(s.measurements) && isValidRows(s.rows);
}

// Clamp an index into [-1, len-1]; -1 means "empty".
function clampIndex(idx, len) {
  const n = Number.isInteger(idx) ? idx : len - 1;
  return Math.max(-1, Math.min(n, len - 1));
}

// history[i] is the state before the last edit, until an undo or redo makes it the state on
// screen. With a single entry it can only be the former: an undo always leaves two.
const canUndo = (i, length) => i > 0 || (i === 0 && length === 1);
const sameSnapshot = (a, b) => !!a && JSON.stringify([a.measurements, a.rows]) === JSON.stringify([b.measurements, b.rows]);

// Normalize an arbitrary {history, historyIndex} blob (from LS or the server) into
// a bounded, validated pair. Returns null when nothing usable is present.
function normalizeHistory(blob) {
  if (!blob || !Array.isArray(blob.history) || !blob.history.every(isValidSnapshot)) return null;
  let history = blob.history;
  let index = clampIndex(blob.historyIndex, history.length);
  // Bound to the most-recent MAX_PERSISTED_HISTORY entries, keeping the index aligned.
  if (history.length > MAX_PERSISTED_HISTORY) {
    const drop = history.length - MAX_PERSISTED_HISTORY;
    history = history.slice(drop);
    index = clampIndex(index - drop, history.length);
  }
  return { history, historyIndex: index };
}

// Read the undo/redo cache from localStorage (offline fallback).
function loadHistoryCache() {
  try {
    const raw = localStorage.getItem(LS_KEYS.history);
    if (!raw) return { history: [], historyIndex: -1 };
    return normalizeHistory(JSON.parse(raw)) || { history: [], historyIndex: -1 };
  } catch {
    return { history: [], historyIndex: -1 };
  }
}

// Unsaved work left in this browser: this tab's own from before a reload if there
// is any, otherwise another tab's.
// ponytail: a tab that is still open cannot be told from a closed one, so a new tab may
// show an open one's refused work too; asking over a BroadcastChannel would tell them apart.
function findUnsaved() {
  try {
    const keys = Object.keys(localStorage).filter(k => k.startsWith(UNSAVED_PREFIX));
    const own = UNSAVED_PREFIX + sessionStorage.getItem('bbf_tab');
    const key = keys.includes(own) ? own : keys[0];
    const kept = key && JSON.parse(localStorage.getItem(key));
    return kept && isValidMeasurements(kept.doc?.measurements) && isValidRows(kept.doc?.rows) ? { ...kept, key } : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Schema version migration                                           */
/* ------------------------------------------------------------------ */

function migrateSchema() {
  try {
    const storedVersion = parseInt(localStorage.getItem(LS_KEYS.version) || '0', 10);
    if (storedVersion < CURRENT_SCHEMA_VERSION) {
      if (storedVersion < 1) {
        if (!localStorage.getItem(LS_KEYS.measurements)) {
          saveJSON(LS_KEYS.measurements, DEFAULT_MEASUREMENTS);
          saveJSON(LS_KEYS.rows, DEFAULT_ROWS);
          saveJSON(LS_KEYS.config, DEFAULT_CONFIG);
        }
      }
      if (storedVersion < 2) {
        const config = loadJSON(LS_KEYS.config, DEFAULT_CONFIG, isValidConfig);
        if (!config.tags) {
          config.tags = 'plc_ip,plc_port';
          saveJSON(LS_KEYS.config, config);
        }
      }
      localStorage.setItem(LS_KEYS.version, String(CURRENT_SCHEMA_VERSION));
    }
  } catch (e) {
    console.warn('[Schema] Migration error:', e.message);
  }
}

/* ------------------------------------------------------------------ */
/*  Context                                                            */
/* ------------------------------------------------------------------ */

const SchemaContext = createContext();

// Run the version migration once at module load, before any provider mounts and
// before the lazy state initializers below read localStorage. Doing this in the
// render body is a side effect during render (disallowed; double-runs in StrictMode).
migrateSchema();

export function SchemaProvider({ children }) {
  /* ---- core state (persisted) ---- */
  const [measurements, setMeasurements] = useState(() => loadJSON(LS_KEYS.measurements, DEFAULT_MEASUREMENTS, isValidMeasurements));
  const [rows, setRows]                 = useState(() => loadJSON(LS_KEYS.rows, DEFAULT_ROWS, isValidRows));
  const [config, setConfig]             = useState(() => loadJSON(LS_KEYS.config, DEFAULT_CONFIG, isValidConfig));

  /* ---- UI state ---- */
  const [activeModal, setActiveModal]   = useState(null);
  // Universal-workbench behavior: land on the last-used perspective; first run
  // lands on Learn (the tool's teaching mission), not the PLC table editor.
  const [activeTab, setActiveTab]       = useState(() => {
    try { return localStorage.getItem('bbf_active_tab') || 'learn'; } catch { return 'learn'; }
  });
  useEffect(() => {
    try { localStorage.setItem('bbf_active_tab', activeTab); } catch { /* ignore */ }
  }, [activeTab]);
  // Which lane the Table Editor is in ('db' | 'plc' | null = decide from context).
  // It lives here, not inside TableEditor, because the surrounding chrome depends
  // on it: the PLC measurement sidebar and properties panel have nothing to say
  // about a live SQL table.
  const [editorLane, setEditorLane] = useState(null);
  // A one-shot "open this live-database tool" request. The tools live inside
  // DatabaseBrowser, but the toolbar that should launch them is global — this
  // is the smallest seam that lets the top bar act on the connected database
  // instead of only ever on the PLC model.
  const [browserAction, setBrowserAction] = useState(null); // { name, at } | null
  const requestBrowserAction = useCallback((name) => {
    // `at` makes each request unique so asking twice in a row still fires.
    setBrowserAction({ name, at: Date.now() });
    setActiveTab('database');
  }, []);
  const [selectedSub, setSelectedSub]   = useState('all');
  const [selectedField, setSelectedField] = useState(null);

  /* ---- pending changes ---- */
  const [pendingChanges, setPendingChanges] = useState(0);

  /* ---- backend sync (Epic 1): server-backed version store ---- */
  const [backendSync, setBackendSyncState] = useState(readBackendSyncFlag);

  /* ---- toast system ---- */
  const [toasts, setToasts] = useState([]);
  const toastIdRef = useRef(0);

  /* ---- auto-save timer ---- */
  const [lastSavedTime, setLastSavedTime] = useState(Date.now());
  // Gate the debounced server autosave until the initial load-from-server settles,
  // so we never clobber the server copy with pre-load localStorage state.
  const [hydrated, setHydrated] = useState(false);
  const applyRef = useRef(null);
  const toastRef = useRef(null); // latest toast fn, for use inside effects without dep churn
  const skipNextSyncRef = useRef(false); // suppress the working-sync echo right after a hydrate
  const pendingChangesRef = useRef(pendingChanges);
  pendingChangesRef.current = pendingChanges;

  // Keep the ref pointing at the latest applyChanges so the auto-save
  // interval never persists a stale closure's data.
  useEffect(() => { applyRef.current = applyChanges; });

  // Steady 30s timer. Reading pendingChanges via the ref (instead of a dep) keeps
  // the interval from being torn down/reset on every edit, which would otherwise
  // starve auto-save during sustained editing.
  useEffect(() => {
    const timer = setInterval(() => {
      if (pendingChangesRef.current > 0 && typeof applyRef.current === 'function') {
        applyRef.current();
        setLastSavedTime(Date.now());
      }
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  /* ---- lastSaved ref for apply/discard ---- */
  const lastSaved = useRef({
    measurements: loadJSON(LS_KEYS.measurements, DEFAULT_MEASUREMENTS),
    rows:         loadJSON(LS_KEYS.rows, DEFAULT_ROWS),
    config:       loadJSON(LS_KEYS.config, DEFAULT_CONFIG)
  });

  /* ---- undo/redo history (seeded from the localStorage cache; the server copy
         overrides it on boot if present, so undo/redo survives a reload) ---- */
  const [initialHistory] = useState(loadHistoryCache); // lazy: reads localStorage once
  const history = useRef(initialHistory.history);
  const historyIndex = useRef(initialHistory.historyIndex);
  const [undoable, setUndoable] = useState(canUndo(initialHistory.historyIndex, initialHistory.history.length));
  const [redoable, setRedoable] = useState(initialHistory.historyIndex < initialHistory.history.length - 1);

  const syncUndoRedoFlags = useCallback(() => {
    setUndoable(canUndo(historyIndex.current, history.current.length));
    setRedoable(historyIndex.current < history.current.length - 1);
  }, []);

  // Persist the undo/redo stacks to localStorage (fast offline cache). The server
  // copy is canonical; this is the fallback used when the backend is unreachable.
  const persistHistoryCache = useCallback(() => {
    saveJSON(LS_KEYS.history, { history: history.current, historyIndex: historyIndex.current });
  }, []);

  // Apply {history, historyIndex} coming from a server document (if present & valid).
  const applyHistoryFromDoc = useCallback((doc) => {
    const norm = normalizeHistory(doc);
    if (!norm) return;
    history.current = norm.history;
    historyIndex.current = norm.historyIndex;
    syncUndoRedoFlags();
    persistHistoryCache();
  }, [syncUndoRedoFlags, persistHistoryCache]);

  const pushHistory = useCallback(() => {
    // Snapshot current state before mutation
    const snapshot = {
      measurements: JSON.parse(JSON.stringify(measurements)),
      rows:         JSON.parse(JSON.stringify(rows))
    };

    // Discard any redo entries beyond current index
    history.current = history.current.slice(0, historyIndex.current + 1);

    // Straight after an undo the state on screen is already the last entry.
    if (!sameSnapshot(history.current.at(-1), snapshot)) history.current.push(snapshot);

    // Enforce max size
    if (history.current.length > MAX_HISTORY) {
      history.current = history.current.slice(history.current.length - MAX_HISTORY);
    }

    historyIndex.current = history.current.length - 1;
    syncUndoRedoFlags();
  }, [measurements, rows, syncUndoRedoFlags]);

  const undo = useCallback(() => {
    const i = historyIndex.current;
    if (i < 0) return;
    const now = {
      measurements: JSON.parse(JSON.stringify(measurements)),
      rows:         JSON.parse(JSON.stringify(rows))
    };
    // Just edited: go back to history[i], keeping what is on screen for redo.
    if (i === history.current.length - 1 && !sameSnapshot(history.current[i], now)) history.current.push(now);
    else if (i > 0) historyIndex.current = i - 1;
    else return;
    const snapshot = history.current[historyIndex.current];
    setMeasurements(JSON.parse(JSON.stringify(snapshot.measurements)));
    setRows(JSON.parse(JSON.stringify(snapshot.rows)));
    syncUndoRedoFlags();
  }, [measurements, rows, syncUndoRedoFlags]);

  const redo = useCallback(() => {
    if (historyIndex.current >= history.current.length - 1) return;
    historyIndex.current += 1;
    const snapshot = history.current[historyIndex.current];
    setMeasurements(JSON.parse(JSON.stringify(snapshot.measurements)));
    setRows(JSON.parse(JSON.stringify(snapshot.rows)));
    syncUndoRedoFlags();
  }, [syncUndoRedoFlags]);

  /* ---- load shared schema from URL hash (#schema=...) ---- */
  useEffect(() => {
    const hash = window.location.hash;
    const match = hash.match(/#schema=(.+)$/);
    if (!match) return;
    try {
      const data = JSON.parse(decodeURIComponent(atob(match[1])));
      if (isValidMeasurements(data.measurements)) setMeasurements(data.measurements);
      if (isValidRows(data.rows)) setRows(data.rows);
      if (isValidConfig(data.config)) setConfig(data.config);
      // Clear the hash so a refresh doesn't re-import over local edits.
      // window.history, not the undo ref of the same name in this scope.
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (e) {
      console.warn('[Schema] Failed to load shared schema from URL:', e.message);
    }
  }, []);

  /* ---- persist to localStorage on every change ---- */
  useEffect(() => { saveJSON(LS_KEYS.measurements, measurements); }, [measurements]);
  useEffect(() => { saveJSON(LS_KEYS.rows, rows); },               [rows]);
  useEffect(() => { saveJSON(LS_KEYS.config, config); },           [config]);

  /* ---- beforeunload warning when there are pending changes ---- */
  useEffect(() => {
    if (pendingChanges <= 0) return;
    const handler = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [pendingChanges]);

  /* ================================================================ */
  /*  Helper functions                                                 */
  /* ================================================================ */

  /* -- change tracking -- */

  const markChange = useCallback(() => {
    setPendingChanges(prev => prev + 1);
  }, []);

  const applyChanges = useCallback(() => {
    // Store current state as the "clean" snapshot
    lastSaved.current = {
      measurements: JSON.parse(JSON.stringify(measurements)),
      rows:         JSON.parse(JSON.stringify(rows)),
      config:       JSON.parse(JSON.stringify(config))
    };
    saveJSON(LS_KEYS.measurements, measurements);
    saveJSON(LS_KEYS.rows, rows);
    saveJSON(LS_KEYS.config, config);
    setPendingChanges(0);
  }, [measurements, rows, config]);

  const discardChanges = useCallback(() => {
    // Restore from the lastSaved ref, not from localStorage (BUG-2/BUG-3 fix)
    const saved = lastSaved.current;
    setMeasurements(JSON.parse(JSON.stringify(saved.measurements)));
    setRows(JSON.parse(JSON.stringify(saved.rows)));
    setConfig(JSON.parse(JSON.stringify(saved.config)));
    setPendingChanges(0);
  }, []);

  /* -- saving the working copy -- */

  // The server numbers the saves of the working copy. A save names the number this
  // tab's model came from, and is refused when someone has saved since.
  const [tabId] = useState(() => Math.random().toString(36).slice(2));
  const [initialBase] = useState(() => loadJSON(LS_KEYS.base, 0, Number.isInteger));
  const baseRef = useRef(initialBase);
  const modelRef = useRef(null);
  modelRef.current = { measurements, rows, config };
  const [initialModel] = useState(() => modelOf({ measurements, rows, config }));
  const syncedRef = useRef(initialModel); // the model that needs no keeping: saved, or as opened
  const queueRef = useRef(null);          // the newest document not yet sent
  const sendingRef = useRef(false);
  const conflictRef = useRef(false);
  const [saveConflict, setSaveConflict] = useState(false);

  const setConflict = useCallback((on) => {
    conflictRef.current = on;
    setSaveConflict(on);
  }, []);

  const setBase = useCallback((rev) => {
    if (!Number.isInteger(rev)) return;
    baseRef.current = rev;
    saveJSON(LS_KEYS.base, rev);
  }, []);
  // localStorage is shared by every tab: whoever writes the model also writes its revision.
  useEffect(() => { saveJSON(LS_KEYS.base, baseRef.current); }, [measurements, rows, config]);

  const workingDoc = useCallback(() => ({
    ...modelRef.current,
    history: history.current,
    historyIndex: historyIndex.current,
  }), []);

  const keepUnsaved = useCallback((doc) => {
    const kept = { base: baseRef.current, writer: tabId, doc };
    try {
      sessionStorage.setItem('bbf_tab', tabId);
      localStorage.setItem(UNSAVED_PREFIX + tabId, JSON.stringify(kept));
    } catch { // full: keep the model without its undo stacks
      const { measurements, rows, config } = doc;
      saveJSON(UNSAVED_PREFIX + tabId, { ...kept, doc: { measurements, rows, config } });
    }
  }, [tabId]);

  const dropUnsaved = useCallback(() => {
    try { localStorage.removeItem(UNSAVED_PREFIX + tabId); } catch { /* ignore */ }
  }, [tabId]);

  // One save at a time, each based on the revision the one before it returned: two
  // on their way at once would make a single tab refuse itself.
  const flush = useCallback(async () => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    while (queueRef.current && !conflictRef.current) {
      const doc = queueRef.current;
      queueRef.current = null;
      const sent = modelOf(doc);
      let res;
      try {
        res = await api.saveWorkingSchema(BACKEND_SCHEMA_NAME, doc, baseRef.current, tabId);
      } catch { // offline: the kept copy holds the work
        continue;
      }
      if (res?.success) {
        setBase(res.rev);
        syncedRef.current = sent;
        if (modelOf(modelRef.current) === sent) dropUnsaved();
        else keepUnsaved(modelRef.current);
        setLastSavedTime(Date.now()); // drives the existing autosave indicator
      } else if (res?.code === 'CONFLICT') {
        // Nothing to ask when theirs is exactly what we are sending.
        if (res.doc && modelOf(res.doc) === sent) {
          setBase(res.rev);
          queueRef.current ??= doc;
        } else {
          setConflict(true);
        }
      } else if (res?.code === 'READ_ONLY') {
        syncedRef.current = sent; // this account cannot save, so there is nothing to hold for it
        dropUnsaved();
      }
    }
    sendingRef.current = false;
    // Did not get through: keep it with its undo stacks (too big to write on every edit).
    if (modelOf(modelRef.current) !== syncedRef.current) keepUnsaved(workingDoc());
  }, [tabId, setBase, setConflict, keepUnsaved, dropUnsaved, workingDoc]);

  // Just before the model is replaced: work the server does not have is filed as a
  // version, again if more is typed meanwhile. Throws when it cannot be filed, so that
  // nothing gets replaced.
  const setAside = useCallback(async () => {
    let filed = syncedRef.current;
    while (modelOf(modelRef.current) !== filed) {
      const model = modelRef.current;
      await api.saveSchemaVersion(BACKEND_SCHEMA_NAME, model, 'Unsaved changes, kept when another copy was loaded');
      filed = modelOf(model);
    }
  }, []);

  // The person's choice to write over what was saved meanwhile, which is filed first.
  const keepMine = useCallback(async () => {
    const res = await api.getWorkingSchema(BACKEND_SCHEMA_NAME);
    if (!Number.isInteger(res?.rev)) throw new Error(res?.error || 'Request failed');
    if (res.doc) {
      const { measurements, rows, config } = res.doc;
      await api.saveSchemaVersion(BACKEND_SCHEMA_NAME, { measurements, rows, config }, 'Replaced by another copy of the model');
    }
    setBase(res.rev);
    setConflict(false);
    queueRef.current = workingDoc();
    await flush();
  }, [setBase, setConflict, workingDoc, flush]);

  /* -- backend sync (Epic 1) -- */

  const setBackendSync = useCallback((on) => {
    setBackendSyncState(on);
    try { localStorage.setItem('bbf_backend_sync', on ? '1' : '0'); } catch { /* ignore */ }
  }, []);

  // Hydrate the working model from the server (resume across machines). Prefers the
  // mutable working doc (most recent edits) and falls back to the latest committed
  // version. Returns true if anything was loaded. localStorage stays as offline cache.
  const loadFromServer = useCallback(async () => {
    let doc = null;
    let rev;
    try { ({ doc, rev } = await api.getWorkingSchema(BACKEND_SCHEMA_NAME)); } catch { /* none yet */ }
    if (!doc && !conflictRef.current) {
      try { doc = (await api.getLatestSchema(BACKEND_SCHEMA_NAME))?.version?.doc; } catch { /* none */ }
    }
    if (!doc || !isValidMeasurements(doc.measurements) || !isValidRows(doc.rows)) return false;
    await setAside();
    skipNextSyncRef.current = true; // don't echo the freshly-loaded doc back to the server
    setMeasurements(doc.measurements);
    setRows(doc.rows);
    if (isValidConfig(doc.config)) setConfig(doc.config);
    // Restore undo/redo stacks when the working doc carries them. After a refused save,
    // ours must go either way: undo would put our copy back over theirs.
    applyHistoryFromDoc(conflictRef.current ? { history: [], historyIndex: -1, ...doc } : doc);
    setBase(rev);
    queueRef.current = null;
    dropUnsaved();
    setConflict(false);
    lastSaved.current = {
      measurements: JSON.parse(JSON.stringify(doc.measurements)),
      rows: JSON.parse(JSON.stringify(doc.rows)),
      config: JSON.parse(JSON.stringify(doc.config || DEFAULT_CONFIG)),
    };
    saveJSON(LS_KEYS.measurements, doc.measurements);
    saveJSON(LS_KEYS.rows, doc.rows);
    if (doc.config) saveJSON(LS_KEYS.config, doc.config);
    setPendingChanges(0);
    return true;
  }, [applyHistoryFromDoc, setAside, setBase, setConflict, dropUnsaved]);

  // Load only the mutable working document (measurements/rows/config + undo/redo).
  // Used by the always-on boot hydrate; unlike loadFromServer it does NOT fall back
  // to a committed version, so it never resurrects an old snapshot over local edits.
  const loadWorkingState = useCallback(async () => {
    let res = null;
    try { res = await api.getWorkingSchema(BACKEND_SCHEMA_NAME); } catch { /* offline */ }
    // Read after the answer: a tab that saved while we waited has dropped its copy by now.
    const kept = findUnsaved();
    let doc = res?.doc;
    const unsent = !!kept && !(doc && modelOf(doc) === modelOf(kept.doc));
    // Re-filed below under this tab's key; removed first so two copies need not fit.
    if (kept) localStorage.removeItem(kept.key);
    if (unsent) {
      // Work that never reached the server goes back on screen. The autosave then sends
      // it, or the server refuses it because someone has saved since.
      doc = kept.doc;
      // The server's copy may be that tab's own last save, the reply to which it never saw.
      setBase(kept.writer && res?.writer === kept.writer ? res.rev : kept.base);
      keepUnsaved(doc);
      syncedRef.current = null;
    } else {
      setBase(res?.rev);
    }
    if (!doc || !isValidMeasurements(doc.measurements) || !isValidRows(doc.rows)) return false;
    skipNextSyncRef.current = !unsent; // don't echo the freshly-loaded doc back to the server
    setMeasurements(doc.measurements);
    setRows(doc.rows);
    if (isValidConfig(doc.config)) setConfig(doc.config);
    applyHistoryFromDoc(doc);
    lastSaved.current = {
      measurements: JSON.parse(JSON.stringify(doc.measurements)),
      rows: JSON.parse(JSON.stringify(doc.rows)),
      config: JSON.parse(JSON.stringify(doc.config || DEFAULT_CONFIG)),
    };
    saveJSON(LS_KEYS.measurements, doc.measurements);
    saveJSON(LS_KEYS.rows, doc.rows);
    if (doc.config) saveJSON(LS_KEYS.config, doc.config);
    setPendingChanges(0);
    return true;
  }, [applyHistoryFromDoc, setBase, keepUnsaved]);

  // Restore a specific server version by id into the working model.
  const restoreServerVersion = useCallback(async (id) => {
    const doc = (await api.getSchemaVersion(BACKEND_SCHEMA_NAME, id))?.version?.doc;
    if (!doc || !isValidMeasurements(doc.measurements) || !isValidRows(doc.rows)) return false;
    await setAside();
    queueRef.current = null;
    dropUnsaved();
    skipNextSyncRef.current = true;
    setMeasurements(doc.measurements);
    setRows(doc.rows);
    if (isValidConfig(doc.config)) setConfig(doc.config);
    lastSaved.current = {
      measurements: JSON.parse(JSON.stringify(doc.measurements)),
      rows: JSON.parse(JSON.stringify(doc.rows)),
      config: JSON.parse(JSON.stringify(doc.config || DEFAULT_CONFIG)),
    };
    saveJSON(LS_KEYS.measurements, doc.measurements);
    saveJSON(LS_KEYS.rows, doc.rows);
    if (doc.config) saveJSON(LS_KEYS.config, doc.config);
    setPendingChanges(0);
    return true;
  }, [setAside, dropUnsaved]);

  // Commit the current working model as an immutable server version.
  const commitToServer = useCallback(async (message = '') => {
    const res = await api.saveSchemaVersion(BACKEND_SCHEMA_NAME, { measurements, rows, config }, message);
    return res?.id;
  }, [measurements, rows, config]);

  // On boot, always hydrate the working model (model + undo/redo) from the server so
  // a reload restores the last saved state. The server copy is canonical; if it's
  // absent or the backend is unreachable we keep the localStorage working copy that
  // the lazy state initializers already loaded. When the opt-in server-sync flag is
  // on and there's no working doc yet, fall back to the latest committed version
  // (preserves the prior "resume from server" behavior). Runs exactly once.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    (async () => {
      let loaded = false;
      try { loaded = await loadWorkingState(); } catch { /* offline — keep local copy */ }
      if (!loaded && readBackendSyncFlag()) {
        try {
          loaded = await loadFromServer();
          if (loaded) toastRef.current?.('Loaded latest schema from server', 'info');
        } catch { /* offline */ }
      }
      setHydrated(true); // release the debounced autosave below
    })();
    // Boot runs once; deps intentionally omitted (guarded by bootedRef).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Durable server autosave (always on): ~1s after edits settle, push the live model
  // AND the bounded undo/redo stacks to the server's mutable working doc, and refresh
  // the localStorage cache. Gated on `hydrated` so it can't overwrite the server copy
  // with pre-load state; skips the echo right after a server hydrate.
  useEffect(() => {
    if (!hydrated) return;
    const model = modelOf({ measurements, rows, config });
    if (skipNextSyncRef.current) { skipNextSyncRef.current = false; syncedRef.current = model; return; }
    // Kept at once, not after the delay: a reload within that second must not lose it.
    if (model !== syncedRef.current) keepUnsaved({ measurements, rows, config });
    else dropUnsaved();
    const t = setTimeout(() => {
      persistHistoryCache(); // fast local cache first (survives an offline reload)
      queueRef.current = workingDoc();
      flush();
    }, 1000);
    return () => clearTimeout(t);
  }, [hydrated, measurements, rows, config, persistHistoryCache, workingDoc, keepUnsaved, dropUnsaved, flush]);

  /* -- toasts -- */

  const toast = useCallback((msg, type = 'info') => {
    const id = ++toastIdRef.current;
    setToasts(prev => [...prev, { id, msg, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 2000);
  }, []);
  toastRef.current = toast;

  /* -- measurements CRUD -- */

  const addMeasurement = useCallback((newM) => {
    pushHistory();
    setMeasurements(prev => [...prev, newM]);
    markChange();
  }, [markChange, pushHistory]);

  // Duplicate a table (measurement) and all its columns under a fresh, unique id.
  const duplicateMeasurement = useCallback((id) => {
    const src = measurements.find(m => m.id === id);
    if (!src) return;
    const ids = new Set(measurements.map(m => m.id));
    let newId = `${id}_copy`, n = 2;
    while (ids.has(newId)) newId = `${id}_copy${n++}`;
    pushHistory();
    setMeasurements(prev => [...prev, { ...src, id: newId, label: `${src.label || id} (copy)` }]);
    setRows(prev => [...prev, ...prev.filter(r => r.sub === id).map(r => ({ ...r, sub: newId }))]);
    markChange();
  }, [measurements, markChange, pushHistory]);

  const updateMeasurement = useCallback((id, updates) => {
    pushHistory();
    setMeasurements(prev => prev.map(m => (m.id === id ? { ...m, ...updates } : m)));
    markChange();
  }, [markChange, pushHistory]);

  const deleteMeasurement = useCallback((id) => {
    pushHistory();
    setMeasurements(prev => prev.filter(m => m.id !== id));
    // BUG-9 fix: also delete rows belonging to this measurement
    // The confirmation modal says "delete all fields" so we must actually remove them
    setRows(prev => prev.filter(r => r.sub !== id));
    markChange();
  }, [markChange, pushHistory]);

  /* -- rows CRUD -- */

  const addRow = useCallback((newRow) => {
    pushHistory();
    setRows(prev => [...prev, newRow]);
    markChange();
  }, [markChange, pushHistory]);

  const updateRow = useCallback((index, updatedRow) => {
    pushHistory();
    setRows(prev => {
      const next = [...prev];
      next[index] = updatedRow;
      return next;
    });
    markChange();
  }, [markChange, pushHistory]);

  const deleteRow = useCallback((index) => {
    pushHistory();
    setRows(prev => prev.filter((_, i) => i !== index));
    markChange();
  }, [markChange, pushHistory]);

  const duplicateRow = useCallback((index) => {
    pushHistory();
    setRows(prev => {
      const source = prev[index];
      if (!source) return prev;
      const copy = { ...source, key: source.key + '_copy' };
      const next = [...prev];
      next.splice(index + 1, 0, copy);
      return next;
    });
    markChange();
  }, [markChange, pushHistory]);

  const moveRow = useCallback((fromIndex, toIndex) => {
    pushHistory();
    setRows(prev => {
      if (fromIndex < 0 || fromIndex >= prev.length) return prev;
      if (toIndex < 0 || toIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
    markChange();
  }, [markChange, pushHistory]);

  /* ================================================================ */
  /*  Context value (memoized)                                         */
  /* ================================================================ */

  /* ---- database connection state ---- */
  const [activeConnection, setActiveConnection] = useState(null);
  const [queryResults, setQueryResults] = useState(null);

  /* ---- theme state ---- */
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('bbf_theme') || 'dark'; } catch { return 'dark'; }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('bbf_theme', theme); } catch { /* ignore */ }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark');
  }, []);

  const value = useMemo(() => ({
    // persisted state
    measurements, setMeasurements,
    rows, setRows,
    config, setConfig,

    // UI state
    activeModal, setActiveModal,
    activeTab, setActiveTab,
    editorLane, setEditorLane,
    browserAction, setBrowserAction, requestBrowserAction,
    selectedSub, setSelectedSub,
    selectedField, setSelectedField,

    // pending changes
    pendingChanges, setPendingChanges,

    // toasts
    toasts, toast,

    // measurement helpers
    addMeasurement,
    duplicateMeasurement,
    updateMeasurement,
    deleteMeasurement,

    // row helpers
    addRow,
    updateRow,
    deleteRow,
    duplicateRow,
    moveRow,

    // change tracking helpers
    markChange,
    applyChanges,
    discardChanges,

    // undo/redo
    undo,
    redo,
    undoable,
    redoable,

    // auto-save
    lastSavedTime,

    // database connection
    activeConnection, setActiveConnection,
    queryResults, setQueryResults,

    // theme
    theme, toggleTheme,

    // backend sync (Epic 1)
    backendSync, setBackendSync, loadFromServer, commitToServer, restoreServerVersion,

    // a save the server refused because someone saved since
    saveConflict, keepMine,

    // constants
    SWATCHES
  }), [
    // changing state values
    measurements,
    rows,
    config,
    activeModal,
    activeTab,
    editorLane,
    browserAction,
    requestBrowserAction,
    selectedSub,
    selectedField,
    pendingChanges,
    toasts,
    queryResults,
    undoable,
    redoable,
    lastSavedTime,
    activeConnection,
    theme,

    // stable useCallback references
    toast,
    addMeasurement,
    duplicateMeasurement,
    updateMeasurement,
    deleteMeasurement,
    addRow,
    updateRow,
    deleteRow,
    duplicateRow,
    moveRow,
    markChange,
    applyChanges,
    discardChanges,
    undo,
    redo,
    toggleTheme,
    backendSync,
    setBackendSync,
    loadFromServer,
    commitToServer,
    restoreServerVersion,
    saveConflict,
    keepMine
  ]);

  return (
    <SchemaContext.Provider value={value}>
      {children}
    </SchemaContext.Provider>
  );
}

// Standard React context pattern: the hook is co-located with its provider;
// splitting it into a separate file would touch every consumer for a dev-only
// fast-refresh nicety.
// eslint-disable-next-line react-refresh/only-export-components
export function useSchema() {
  return useContext(SchemaContext);
}

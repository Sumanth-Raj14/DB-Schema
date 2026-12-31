import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './TableEditor.module.css';
import { CommandsView, InfoView, GuideView } from './TableEditorTabs';
import LiveTableEditor from './LiveTableEditor';
import tabStyles from './TableEditorTabs.module.css';
import { handoff } from './handoff';
import anime from 'animejs';
import {
  Trash2, GripVertical, Search, Copy, Plus,
  ChevronUp, ChevronDown, Download, Upload
} from 'lucide-react';
import {
  exportJSON, exportSQL, exportCSV, exportVector,
  exportMongo, exportCypher, exportRedis, exportCQL,
  exportMQTT, exportTSDB
} from '../utils/exportUtils';

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const PLC_TYPES = [
  'u16','i16','u32','i32','f32',
  'bit0','bit1','bit2','bit3','bit4','bit5','bit6','bit7',
  'bit8','bit9','bit10','bit11','bit12','bit13','bit14','bit15',
  'lobyte','hibyte'
];

const INFLUX_TYPES = ['integer','float','string','boolean'];

const DTYPE_COLOR_MAP = {
  f32:     'f32',
  i32:     'i32',
  u32:     'u32',
  u16:     'u16',
  i16:     'i16',
  lobyte:  'lobyte',
  hibyte:  'hibyte',
};

function getDtypeAttr(dtype) {
  const d = (dtype || '').toLowerCase();
  if (DTYPE_COLOR_MAP[d]) return d;
  if (d.startsWith('bit')) return 'bit';
  return '';
}

function calcWidth(dtype) {
  const d = (dtype || '').toLowerCase();
  if (d === 'f32' || d === 'i32' || d === 'u32') return '2W';
  return '1W';
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

/* ---- Column definitions for resize support ---- */
const COLUMNS = [
  { id: '#',      w: 44,  min: 36 },
  { id: 'sub',    w: 180, min: 100, sort: true, label: 'MEASUREMENT' },
  { id: 'reg',    w: 80,  min: 50,  sort: true, label: 'REG' },
  { id: 'off',    w: 55,  min: 36,  sort: true, label: 'OFF' },
  { id: 'key',    w: 240, min: 100, sort: true, label: 'FIELD KEY' },
  { id: 'dtype',  w: 100, min: 60,  sort: true, label: 'PLC DTYPE' },
  { id: 'itype',  w: 100, min: 60,  sort: true, label: 'INFLUXDB' },
  { id: 'w',      w: 50,  min: 36,  sort: true, label: 'WIDTH' },
  { id: 'pk',     w: 35,  min: 28 },
  { id: 'fk',     w: 110, min: 50 },
  { id: 'nn',     w: 35,  min: 28 },
  { id: 'uq',     w: 35,  min: 28 },
  { id: 'def',    w: 70,  min: 40 },
  { id: 'tag',    w: 35,  min: 28 },
  { id: 'ai',     w: 35,  min: 28 },
  { id: 'chk',    w: 70,  min: 40 },
  { id: 'desc',   w: 260, min: 80,  sort: true, label: 'DESCRIPTION' },
  { id: 'actions',w: 60,  min: 50 },
];

const INITIAL_WIDTHS = Object.fromEntries(COLUMNS.map(c => [c.id, c.w]));

// The tool began as a PLC/InfluxDB register editor; the Table Editor now serves
// BOTH worlds. Default follows context: a live DB connection → the real-SQL
// table editor; otherwise the PLC register model. The user can switch freely.
export default function TableEditor() {
  const { editorLane, setEditorLane } = useSchema();
  // Shared with App so the PLC sidebar/properties follow the lane. null = auto.
  const effective = editorLane ?? 'db';
  const setMode = setEditorLane;
  const pill = (active) => ({
    padding: '4px 12px', fontSize: 12, cursor: 'pointer',
    background: active ? 'var(--bg-hover)' : 'transparent',
    color: active ? 'var(--text-main)' : 'var(--text-muted)',
    border: '1px solid var(--border-color)', borderRadius: 'var(--radius-sm)',
  });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '8px 14px', borderBottom: '1px solid var(--border-color)' }}>
        {effective === 'plc' ? (
          <>
            <span style={{ fontSize: 10, color: 'var(--accent-primary)' }}>PLC register model (InfluxDB)</span>
            <button type="button" style={{ ...pill(false), marginLeft: 'auto' }} onClick={() => setMode('db')}>
              &larr; Back to database tables
            </button>
          </>
        ) : (
          <>
            <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>Editing database tables</span>
            {/* The PLC editor is a separate world with its own sidebar and
                properties rail. It opens only from here, so the database side
                stays the whole screen until it is asked for. */}
            <button type="button" style={{ ...pill(false), marginLeft: 'auto' }} onClick={() => setMode('plc')}>
              Open PLC model (InfluxDB)
            </button>
          </>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {effective === 'db' ? <LiveTableEditor /> : <PlcTableEditor />}
      </div>
    </div>
  );
}

function PlcTableEditor() {
  const {
    rows, measurements, selectedSub,
    updateRow, deleteRow, duplicateRow, moveRow, addRow,
    config, setActiveModal, setSelectedField, toast, pendingChanges,
    lastSavedTime,
    saveConflict
  } = useSchema();

  const tbodyRef   = useRef(null);
  const wrapperRef = useRef(null);
  const dragRef    = useRef({ from: null });
  const prevFilter = useRef(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sortCol, setSortCol]       = useState(null);
  const [sortDir, setSortDir]       = useState('asc');
  const [dragOver, setDragOver]     = useState(null);
  const [showExport, setShowExport] = useState(false);
  const [selectedRows, setSelectedRows] = useState(new Set());
  const [ctxMenu, setCtxMenu]       = useState(null); // { x, y, rowIndex }
  const [colWidths, setColWidths]   = useState(INITIAL_WIDTHS);
  const exportRef = useRef(null);
  const ctxRef = useRef(null);
  const resizeRef = useRef(null); // tracks active resize
  const [activeSubTab, setActiveSubTab] = useState('table');

  /* ---- close export dropdown + context menu on outside click ---- */
  useEffect(() => {
    const handler = (e) => {
      if (exportRef.current && !exportRef.current.contains(e.target)) {
        setShowExport(false);
      }
      if (ctxRef.current && !ctxRef.current.contains(e.target)) {
        setCtxMenu(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  /* ---- current measurement info ---- */
  const currentMeas = useMemo(() => {
    if (selectedSub === 'all') return null;
    return measurements.find(m => m.id === selectedSub) || null;
  }, [selectedSub, measurements]);

  /* ================================================================ */
  /*  Filtering & Sorting                                              */
  /* ================================================================ */

  const filteredRows = useMemo(() => {
    let indexed = rows.map((r, i) => ({ ...r, _oi: i }));

    // measurement filter
    if (selectedSub !== 'all') {
      indexed = indexed.filter(r => r.sub === selectedSub);
    }

    // type filter
    if (typeFilter !== 'all') {
      indexed = indexed.filter(r => r.itype === typeFilter);
    }

    // search
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      indexed = indexed.filter(r =>
        r.key.toLowerCase().includes(term) ||
        r.reg.toLowerCase().includes(term) ||
        (r.desc || '').toLowerCase().includes(term)
      );
    }

    // sort
    if (sortCol) {
      indexed.sort((a, b) => {
        let va = a[sortCol] ?? '';
        let vb = b[sortCol] ?? '';
        if (typeof va === 'string') va = va.toLowerCase();
        if (typeof vb === 'string') vb = vb.toLowerCase();
        if (va < vb) return sortDir === 'asc' ? -1 : 1;
        if (va > vb) return sortDir === 'asc' ? 1 : -1;
        return 0;
      });
    }

    return indexed;
  }, [rows, selectedSub, typeFilter, searchTerm, sortCol, sortDir]);

  /* ================================================================ */
  /*  Memory Overlap Detection                                         */
  /* ================================================================ */

  const overlaps = useMemo(() => {
    const result = {};
    const memUsed = {};

    rows.forEach((r, idx) => {
      if (!r.reg) return;
      if (selectedSub !== 'all' && r.sub !== selectedSub) return;

      const regNum = parseInt(r.reg.replace(/\D/g, ''));
      if (isNaN(regNum)) return;

      const base = r.reg.charAt(0);
      const dt   = (r.dtype || '').toLowerCase();
      const is32 = (dt === 'f32' || dt === 'i32' || dt === 'u32');
      const isBit = dt.startsWith('bit');
      const bitOff = isBit ? dt.replace('bit', '') : null;

      const mark = (key) => {
        if (memUsed[key] !== undefined) {
          result[idx] = true;
          result[memUsed[key]] = true;
        }
        memUsed[key] = idx;
      };

      if (isBit) {
        mark(`${r.sub}|${base}${regNum}_bit${bitOff}`);
      } else {
        mark(`${r.sub}|${base}${regNum}`);
        if (is32) mark(`${r.sub}|${base}${regNum + 1}`);
      }
    });

    return result;
  }, [rows, selectedSub]);

  /* ================================================================ */
  /*  Counters                                                         */
  /* ================================================================ */

  const overlapCount = useMemo(() => Object.keys(overlaps).length, [overlaps]);

  const counts = useMemo(() => {
    const integers = filteredRows.filter(r => r.itype === 'integer').length;
    const floats   = filteredRows.filter(r => r.itype === 'float').length;
    return { shown: filteredRows.length, total: rows.length, integers, floats };
  }, [filteredRows, rows]);

  /* ================================================================ */
  /*  Staggered Row Animation                                          */
  /* ================================================================ */

  useEffect(() => {
    const key = `${selectedSub}|${typeFilter}`;
    if (prevFilter.current !== key) {
      prevFilter.current = key;
      if (tbodyRef.current && tbodyRef.current.children.length > 0) {
        anime({
          targets: tbodyRef.current.children,
          translateY: [15, 0],
          opacity: [0, 1],
          duration: 400,
          delay: anime.stagger(8, { start: 0 }),
          easing: 'easeOutSine'
        });
      }
    }
  }, [selectedSub, typeFilter, filteredRows.length]);

  /* ================================================================ */
  /*  Handlers                                                         */
  /* ================================================================ */

  const handleRowChange = useCallback((originalIndex, field, value) => {
    const row = { ...rows[originalIndex], [field]: value };

    // auto-width recalculation on dtype change
    if (field === 'dtype') {
      row.w = calcWidth(value);
      // auto-set influx type
      if (value === 'f32') row.itype = 'float';
      else if (value.startsWith('bit')) row.itype = 'integer';
    }
    if (field === 'itype') {
      row.w = value === 'float' ? '2W' : calcWidth(row.dtype);
    }

    updateRow(originalIndex, row);
  }, [rows, updateRow]);

  const handleDeleteRow = useCallback((originalIndex) => {
    handoff.confirm = {
      message: 'Delete this row?',
      onConfirm: () => {
        deleteRow(originalIndex);
        toast('Row deleted', 'info');
      },
    };
    setActiveModal('confirm');
  }, [deleteRow, toast, setActiveModal]);

  const handleDuplicateRow = useCallback((originalIndex) => {
    duplicateRow(originalIndex);
    toast('Row duplicated', 'info');
  }, [duplicateRow, toast]);

  const handleAddRow = useCallback(() => {
    // Smart add: auto-increment register based on last row in current context
    const contextRows = selectedSub !== 'all'
      ? rows.filter(r => r.sub === selectedSub)
      : rows;
    const lastRow = contextRows.length > 0 ? contextRows[contextRows.length - 1] : null;

    let newReg = '';
    let newOff = 0;
    let newDtype = 'u16';
    let newItype = 'integer';
    let newW = '1W';

    if (lastRow && lastRow.reg) {
      const base = lastRow.reg.replace(/[0-9]/g, '');
      const regNum = parseInt(lastRow.reg.replace(/\D/g, ''));
      const lastDtype = (lastRow.dtype || '').toLowerCase();

      if (lastDtype.startsWith('bit')) {
        const bitNum = parseInt(lastDtype.replace('bit', ''));
        if (bitNum < 15) {
          // next bit on same register
          newReg = lastRow.reg;
          newOff = lastRow.off;
          newDtype = `bit${bitNum + 1}`;
        } else {
          // overflow to bit0 of next register (matching HTML v2)
          newReg = `${base}${regNum + 1}`;
          newOff = (parseInt(lastRow.off) || 0) + 1;
          newDtype = 'bit0';
        }
      } else {
        const width = (lastDtype === 'f32' || lastDtype === 'i32' || lastDtype === 'u32') ? 2 : 1;
        newReg = `${base}${regNum + width}`;
        newOff = (parseInt(lastRow.off) || 0) + width;
      }
    }

    newW = calcWidth(newDtype);
    newItype = newDtype === 'f32' ? 'float' : 'integer';

    const sub = selectedSub !== 'all' ? selectedSub : (measurements[0]?.id || '');
    const newRow = {
      sub,
      reg: newReg,
      off: newOff,
      key: `New_Field_${rows.length}`,
      dtype: newDtype,
      itype: newItype,
      w: newW,
      pk: false, fk: '', nn: false, uq: false, def: '',
      tag: false, ai: false, chk: '', desc: ''
    };

    addRow(newRow);
    toast('Row added', 'info');
    // Auto-scroll to new row
    setTimeout(() => {
      if (wrapperRef.current) {
        wrapperRef.current.scrollTop = wrapperRef.current.scrollHeight;
      }
    }, 50);
  }, [rows, selectedSub, measurements, addRow, toast]);

  const handleSelectRow = useCallback((row, e) => {
    const oi = row._oi;
    // Ctrl/Cmd+Click: toggle multi-select
    if (e && (e.ctrlKey || e.metaKey)) {
      setSelectedRows(prev => {
        const next = new Set(prev);
        if (next.has(oi)) next.delete(oi); else next.add(oi);
        return next;
      });
      return;
    }
    // Shift+Click: range select over the *visible* order. Iterating the raw _oi
    // numeric range would select hidden/wrong rows when a sort or filter is active,
    // so map the anchor and clicked rows to their positions in filteredRows.
    if (e && e.shiftKey && selectedRows.size > 0) {
      const existing = [...selectedRows];
      const last = existing[existing.length - 1];
      const lastPos = filteredRows.findIndex(r => r._oi === last);
      const clickPos = filteredRows.findIndex(r => r._oi === oi);
      if (lastPos !== -1 && clickPos !== -1) {
        const from = Math.min(lastPos, clickPos);
        const to = Math.max(lastPos, clickPos);
        const next = new Set(selectedRows);
        for (let i = from; i <= to; i++) next.add(filteredRows[i]._oi);
        setSelectedRows(next);
        return;
      }
    }
    // Normal click: single select
    setSelectedRows(new Set([oi]));
    setSelectedField({ ...row, index: oi });
  }, [setSelectedField, selectedRows, filteredRows]);

  /* ---- right-click context menu ---- */
  const handleContextMenu = useCallback((e, row) => {
    e.preventDefault();
    const oi = row._oi;
    if (!selectedRows.has(oi)) {
      setSelectedRows(new Set([oi]));
    }
    setCtxMenu({ x: e.clientX, y: e.clientY, rowIndex: oi });
  }, [selectedRows]);

  const handleBulkDelete = useCallback(() => {
    if (selectedRows.size === 0) return;
    handoff.confirm = {
      message: `Delete ${selectedRows.size} selected row(s)?`,
      onConfirm: () => {
        const indices = [...selectedRows].sort((a, b) => b - a);
        indices.forEach(i => deleteRow(i));
        setSelectedRows(new Set());
        setCtxMenu(null);
        toast(`Deleted ${indices.length} row(s)`, 'info');
      },
    };
    setActiveModal('confirm');
  }, [selectedRows, deleteRow, toast, setActiveModal]);

  /* ---- column sort toggle ---- */
  const toggleSort = useCallback((col) => {
    if (sortCol === col) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  }, [sortCol]);

  /* ---- drag & drop reorder ---- */
  const onDragStart = useCallback((e, originalIndex) => {
    dragRef.current.from = originalIndex;
    e.dataTransfer.effectAllowed = 'move';
    e.currentTarget.style.opacity = '0.4';
  }, []);

  const onDragEnd = useCallback((e) => {
    e.currentTarget.style.opacity = '';
    setDragOver(null);
  }, []);

  const onDragOverHandler = useCallback((e, originalIndex) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(originalIndex);
  }, []);

  const onDrop = useCallback((e, toOriginalIndex) => {
    e.preventDefault();
    const fromIdx = dragRef.current.from;
    if (fromIdx !== null && fromIdx !== toOriginalIndex) {
      moveRow(fromIdx, toOriginalIndex);
      toast('Row moved', 'info');
    }
    dragRef.current.from = null;
    setDragOver(null);
  }, [moveRow, toast]);

  /* ---- export helpers ---- */
  const doExport = useCallback((fn, ...args) => {
    const result = fn(measurements, rows, config, ...args);
    if (result?.error) {
      toast(result.error, 'error');
    } else {
      toast('Exported successfully', 'info');
    }
    setShowExport(false);
  }, [measurements, rows, config, toast]);

  /* ================================================================ */
  /*  Column Resize Logic                                              */
  /* ================================================================ */

  const onResizeStart = useCallback((e, colId) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[colId];
    const colDef = COLUMNS.find(c => c.id === colId);
    const minW = colDef?.min || 28;

    const onMouseMove = (ev) => {
      const delta = ev.clientX - startX;
      const newW = Math.max(minW, startW + delta);
      setColWidths(prev => ({ ...prev, [colId]: newW }));
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      resizeRef.current = null;
    };

    resizeRef.current = colId;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [colWidths]);

  /* ================================================================ */
  /*  Header renderer                                                  */
  /* ================================================================ */

  const renderSortHeader = (col, label) => {
    const isSorted = sortCol === col;
    return (
      <th
        key={col}
        className={styles.sortableTh}
        onClick={() => toggleSort(col)}
        title={`Sort by ${label}`}
        style={{ position: 'relative' }}
      >
        <span className={styles.thInner}>
          {label}
          {isSorted && (
            <span className={styles.sortArrow}>
              {sortDir === 'asc'
                ? <ChevronUp size={10} />
                : <ChevronDown size={10} />}
            </span>
          )}
        </span>
        <span
          className={styles.resizeHandle}
          onMouseDown={e => onResizeStart(e, col)}
        />
      </th>
    );
  };

  const renderStaticHeader = (colId, label) => (
    <th key={colId} style={{ position: 'relative' }}>
      {label}
      <span
        className={styles.resizeHandle}
        onMouseDown={e => onResizeStart(e, colId)}
      />
    </th>
  );

  /* ================================================================ */
  /*  Render                                                           */
  /* ================================================================ */

  return (
    <div className={styles.container}>

      {/* ── Tabs ── */}
      <div className={tabStyles.subTabs}>
        <button 
          className={`${tabStyles.subTab} ${activeSubTab === 'table' ? tabStyles.subTabActive : ''}`}
          onClick={() => setActiveSubTab('table')}
        >
          Schema
        </button>
        <button 
          className={`${tabStyles.subTab} ${activeSubTab === 'info' ? tabStyles.subTabActive : ''}`}
          onClick={() => setActiveSubTab('info')}
        >
          Info
        </button>
        <button 
          className={`${tabStyles.subTab} ${activeSubTab === 'commands' ? tabStyles.subTabActive : ''}`}
          onClick={() => setActiveSubTab('commands')}
        >
          Commands
        </button>
        <button 
          className={`${tabStyles.subTab} ${activeSubTab === 'guide' ? tabStyles.subTabActive : ''}`}
          onClick={() => setActiveSubTab('guide')}
        >
          Guide
        </button>
      </div>

      {activeSubTab === 'table' && (
      <>
      {/* ── Toolbar ── */}
      <div className={styles.toolbar}>
        <div className={styles.toolsLeft}>
          {/* Title */}
          <span className={styles.measTitle}>
            {currentMeas
              ? `${currentMeas.label} (${currentMeas.regStart}-${currentMeas.regEnd})`
              : 'All Measurements'}
          </span>

          {/* Overlap warning badge */}
          {overlapCount > 0 && (
            <span className={styles.overlapBadge}>
              Warning: {overlapCount} Overlap(s) Detected!
            </span>
          )}

          {/* Search */}
          <div className={styles.searchBox}>
            <Search size={14} className={styles.searchIcon} />
            <input
              type="text"
              placeholder="Search key, register, desc..."
              className="input"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              style={{ paddingLeft: '28px', width: '220px' }}
            />
          </div>

          {/* Add Row */}
          <button className="btn btn-primary" onClick={handleAddRow}>
            <Plus size={13} style={{ marginRight: '3px' }} /> Add Row
          </button>

          {/* Sample LP */}
          <button className="btn" onClick={() => setActiveModal('lp')}>
            Sample LP
          </button>

          <div className={styles.divider} />

          {/* Export dropdown */}
          <div className={styles.exportWrap} ref={exportRef}>
            <button
              className="btn"
              onClick={() => setShowExport(p => !p)}
              style={{ gap: '4px' }}
            >
              <Download size={13} /> Export / Import
            </button>
            {showExport && (
              <div className={styles.exportDropdown}>
                <button className={styles.expBtn} data-color="blue"   onClick={() => doExport(exportTSDB)}>Export TSDB (.lp)</button>
                <button className={styles.expBtn} data-color="yellow" onClick={() => doExport(exportSQL)}>Export RDBMS (.sql)</button>
                <button className={styles.expBtn} data-color="purple" onClick={() => doExport(exportVector)}>Export Vector (.json)</button>
                <button className={styles.expBtn} data-color="teal"   onClick={() => doExport(exportMongo)}>MongoDB (.js)</button>
                <button className={styles.expBtn} data-color="indigo" onClick={() => doExport(exportCypher)}>Neo4j (.cypher)</button>
                <button className={styles.expBtn} data-color="red"    onClick={() => doExport(exportRedis)}>Redis (.redis)</button>
                <button className={styles.expBtn} data-color="orange" onClick={() => doExport(exportCQL)}>Cassandra (.cql)</button>
                <button className={styles.expBtn} data-color="cyan"   onClick={() => doExport(exportMQTT)}>MQTT (.txt)</button>
                <div className={styles.expSep} />
                <button className={styles.expBtn}                     onClick={() => doExport(exportCSV)}>CSV</button>
                <button className={styles.expBtn}                     onClick={() => { setActiveModal('importCSV'); setShowExport(false); }}>
                  <Upload size={12} /> Import CSV
                </button>
                <button className={styles.expBtn}                     onClick={() => doExport(exportJSON)}>Export JSON</button>
                <button className={styles.expBtn}                     onClick={() => { setActiveModal('importJSON'); setShowExport(false); }}>
                  <Upload size={12} /> Import JSON
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: Type filter pills */}
        <div className={styles.toolsRight}>
          <span className={styles.typeLabel}>Type:</span>
          <div className={styles.pillGroup}>
            <button
              className={`${styles.pill} ${typeFilter === 'all' ? styles.pillAll : ''}`}
              onClick={() => setTypeFilter('all')}
            >All</button>
            <button
              className={`${styles.pill} ${typeFilter === 'integer' ? styles.pillInt : ''}`}
              onClick={() => setTypeFilter('integer')}
            >Integer</button>
            <button
              className={`${styles.pill} ${typeFilter === 'float' ? styles.pillFloat : ''}`}
              onClick={() => setTypeFilter('float')}
            >Float</button>
          </div>
        </div>
      </div>

      {/* ── Table ── */}
      <div className={styles.tableWrapper} ref={wrapperRef}>
        <table className={styles.schemaTable}>
          <colgroup>
            {COLUMNS.map(c => (
              <col key={c.id} style={{ width: colWidths[c.id] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {renderStaticHeader('#', '#')}
              {renderSortHeader('sub',   'MEASUREMENT')}
              {renderSortHeader('reg',   'REG')}
              {renderSortHeader('off',   'OFF')}
              {renderSortHeader('key',   'FIELD KEY')}
              {renderSortHeader('dtype', 'PLC DTYPE')}
              {renderSortHeader('itype', 'INFLUXDB')}
              {renderSortHeader('w',     'WIDTH')}
              {renderStaticHeader('pk',  'PK')}
              {renderStaticHeader('fk',  'FK')}
              {renderStaticHeader('nn',  'NN')}
              {renderStaticHeader('uq',  'UQ')}
              {renderStaticHeader('def', 'DEF')}
              {renderStaticHeader('tag', 'TAG')}
              {renderStaticHeader('ai',  'AI')}
              {renderStaticHeader('chk', 'CHK')}
              {renderSortHeader('desc',  'DESCRIPTION')}
              {renderStaticHeader('actions', '')}
            </tr>
          </thead>
          <tbody ref={tbodyRef}>
            {filteredRows.map((row, idx) => {
              const oi = row._oi;
              const isOverlap = !!overlaps[oi];
              const isDragTarget = dragOver === oi;
              const meas = measurements.find(m => m.id === row.sub);
              const rowColor = meas ? meas.color : '#64748b';

              return (
                <tr
                  key={`${oi}-${row.sub}-${row.key}`}
                  className={
                    `${styles.tableRow}` +
                    `${isOverlap ? ` ${styles.overlapRow}` : ''}` +
                    `${isDragTarget ? ` ${styles.dragOverRow}` : ''}` +
                    `${selectedRows.has(oi) ? ` ${styles.selectedRow}` : ''}`
                  }
                  title={isOverlap ? 'Memory overlap detected at this register' : ''}
                  onClick={(e) => handleSelectRow(row, e)}
                  onContextMenu={(e) => handleContextMenu(e, row)}
                  draggable
                  onDragStart={e => onDragStart(e, oi)}
                  onDragEnd={onDragEnd}
                  onDragOver={e => onDragOverHandler(e, oi)}
                  onDrop={e => onDrop(e, oi)}
                >
                  {/* 1. Row # + grip */}
                  <td className={styles.rowNum}>
                    <GripVertical size={12} className={styles.grip} />
                    <span>{idx + 1}</span>
                  </td>

                  {/* 2. Measurement */}
                  <td>
                    <select
                      className="select"
                      value={row.sub}
                      onChange={e => handleRowChange(oi, 'sub', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    >
                      {measurements.map(m => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </select>
                  </td>

                  {/* 3. Register */}
                  <td style={{ borderLeft: `3px solid ${rowColor}` }}>
                    <input
                      type="text" className="input" value={row.reg}
                      onChange={e => handleRowChange(oi, 'reg', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 4. Offset */}
                  <td>
                    <input
                      type="number" className="input" value={row.off}
                      onChange={e => handleRowChange(oi, 'off', e.target.value)}
                      onClick={e => e.stopPropagation()}
                      style={{ padding: '4px' }}
                    />
                  </td>

                  {/* 5. Field Key */}
                  <td>
                    <input
                      type="text"
                      className={`input ${styles.fieldKeyInput}`}
                      value={row.key}
                      onChange={e => handleRowChange(oi, 'key', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 6. PLC Dtype */}
                  <td>
                    <select
                      className={`select ${styles.dtypeSelect}`}
                      value={row.dtype}
                      data-dtype={getDtypeAttr(row.dtype)}
                      onChange={e => handleRowChange(oi, 'dtype', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    >
                      {PLC_TYPES.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </td>

                  {/* 7. InfluxDB Type */}
                  <td>
                    <select
                      className="select"
                      value={row.itype}
                      onChange={e => handleRowChange(oi, 'itype', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    >
                      {INFLUX_TYPES.map(t => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </td>

                  {/* 8. Width (display only) */}
                  <td className={styles.widthCell}>{row.w || calcWidth(row.dtype)}</td>

                  {/* 9. PK */}
                  <td className={styles.checkCell}>
                    <input type="checkbox" checked={!!row.pk}
                      onChange={e => handleRowChange(oi, 'pk', e.target.checked)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 10. FK */}
                  <td>
                    <input
                      type="text" className="input" value={row.fk || ''}
                      placeholder="table.field"
                      onChange={e => handleRowChange(oi, 'fk', e.target.value)}
                      onClick={e => e.stopPropagation()}
                      style={{ padding: '4px' }}
                    />
                  </td>

                  {/* 11. NN */}
                  <td className={styles.checkCell}>
                    <input type="checkbox" checked={!!row.nn}
                      onChange={e => handleRowChange(oi, 'nn', e.target.checked)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 12. UQ */}
                  <td className={styles.checkCell}>
                    <input type="checkbox" checked={!!row.uq}
                      onChange={e => handleRowChange(oi, 'uq', e.target.checked)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 13. DEF */}
                  <td>
                    <input
                      type="text" className="input" value={row.def || ''}
                      onChange={e => handleRowChange(oi, 'def', e.target.value)}
                      onClick={e => e.stopPropagation()}
                      style={{ padding: '4px' }}
                    />
                  </td>

                  {/* 14. TAG */}
                  <td className={styles.checkCell}>
                    <input type="checkbox" checked={!!row.tag}
                      onChange={e => handleRowChange(oi, 'tag', e.target.checked)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 15. AI */}
                  <td className={styles.checkCell}>
                    <input type="checkbox" checked={!!row.ai}
                      onChange={e => handleRowChange(oi, 'ai', e.target.checked)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 16. CHK */}
                  <td>
                    <input
                      type="text" className="input" value={row.chk || ''}
                      onChange={e => handleRowChange(oi, 'chk', e.target.value)}
                      onClick={e => e.stopPropagation()}
                      style={{ padding: '4px' }}
                    />
                  </td>

                  {/* 17. Description */}
                  <td>
                    <input
                      type="text" className="input" value={row.desc || ''}
                      onChange={e => handleRowChange(oi, 'desc', e.target.value)}
                      onClick={e => e.stopPropagation()}
                    />
                  </td>

                  {/* 18. Actions */}
                  <td className={styles.actionsCell}>
                    <Copy
                      size={14}
                      className={styles.dupIcon}
                      onClick={e => { e.stopPropagation(); handleDuplicateRow(oi); }}
                      title="Duplicate row"
                    />
                    <Trash2
                      size={14}
                      className={styles.delIcon}
                      onClick={e => { e.stopPropagation(); handleDeleteRow(oi); }}
                      title="Delete row"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* No results message */}
        {filteredRows.length === 0 && (
          <div className={styles.noResults}>No fields match the current filter.</div>
        )}

        {/* Below-table add row button */}
        <button className={styles.addRowBottom} onClick={handleAddRow}>
          + Add Row
        </button>
      </div>
      </>
      )}

      {activeSubTab === 'info' && <InfoView currentMeas={currentMeas} filteredRows={filteredRows} />}
      {activeSubTab === 'commands' && <CommandsView />}
      {activeSubTab === 'guide' && <GuideView />}

      {/* ── Status Bar ── */}
      <div className={styles.statusBar}>
        <span>
          Shown: <strong>{counts.shown}</strong> of {counts.total} total
        </span>
        <span className={styles.statusSep} />
        <span>Integers: <strong>{counts.integers}</strong></span>
        <span className={styles.statusSep} />
        <span>Floats: <strong>{counts.floats}</strong></span>
        <span className={styles.statusSep} />
        <span>Modified: <strong>{pendingChanges}</strong></span>
        <span className={styles.statusSep} />
        <span style={{ color: pendingChanges > 0 || saveConflict ? 'var(--accent-orange)' : 'var(--accent-green)', fontSize: 10 }}>
          {pendingChanges > 0 || saveConflict ? '● Unsaved' : '● Auto-saved ' + new Date(lastSavedTime).toLocaleTimeString()}
        </span>
        <span className={styles.statusSep} />
        <span className={styles.helpHint}>
          Click to select &middot; Ctrl+click multi-select &middot; Shift+click range &middot; Right-click menu
        </span>
      </div>

      {/* ── Right-click Context Menu ── */}
      {ctxMenu && (
        <div
          ref={ctxRef}
          className={styles.contextMenu}
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
        >
          <div className={styles.ctxItem} onClick={() => { duplicateRow(ctxMenu.rowIndex); setCtxMenu(null); }}>
            Duplicate Row
          </div>
          <div className={styles.ctxItem} onClick={() => { handleDeleteRow(ctxMenu.rowIndex); setCtxMenu(null); }}>
            Delete Row
          </div>
          {selectedRows.size > 1 && (
            <div className={styles.ctxItem} style={{ color: '#fca5a5' }} onClick={handleBulkDelete}>
              Delete {selectedRows.size} Selected Rows
            </div>
          )}
          <div className={styles.ctxDivider} />
          <div className={styles.ctxItem} onClick={() => { setActiveModal('lp'); setCtxMenu(null); }}>
            Show Line Protocol
          </div>
          <div className={styles.ctxItem} onClick={() => { setActiveModal('validator'); setCtxMenu(null); }}>
            Validate Schema
          </div>
        </div>
      )}
    </div>
  );
}

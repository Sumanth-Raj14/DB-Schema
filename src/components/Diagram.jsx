import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Pencil } from 'lucide-react';
import { useSchema } from '../contexts/SchemaContext';
import styles from './Diagram.module.css';
import html2canvas from 'html2canvas';

/* ================================================================ */
/*  Constants                                                        */
/* ================================================================ */

const LS_POS_KEY = 'bbf_pos_react';
const LS_ANNO_KEY = 'bbf_anno_react';

const BOX_W = 280;
const HDR_H = 40;
const SUB_H = 22;
const ROW_H = 22;
const GRID_COLS = 3;
const GRID_GAP_X = 340;
const GRID_GAP_Y = 50;
const GRID_START_X = 60;
const GRID_START_Y = 80;

const DTYPE_CLASS_MAP = {
  u16: 'dtInt', i16: 'dtInt', u32: 'dtInt', i32: 'dtInt', u64: 'dtInt',
  float: 'dtFloat', f32: 'dtFloat', f64: 'dtFloat',
  string: 'dtString', str: 'dtString',
};

function dtypeClass(dtype) {
  if (!dtype) return '';
  const lower = dtype.toLowerCase();
  if (lower.startsWith('bit')) return 'dtBit';
  return DTYPE_CLASS_MAP[lower] || '';
}

/* ================================================================ */
/*  Component                                                        */
/* ================================================================ */

export default function Diagram() {
  const {
    measurements, rows, setRows, config, SWATCHES,
    setSelectedSub,
    setSelectedField, setActiveModal, markChange, toast,
  } = useSchema();

  /* ---- refs ---- */
  const canvasRef = useRef(null);
  const innerRef = useRef(null);
  const minimapRef = useRef(null);

  /* ---- zoom / pan state ---- */
  const [zoom, setZoom] = useState(0.85);
  const [panX, setPanX] = useState(40);
  const [panY, setPanY] = useState(60);
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, px: 0, py: 0 });
  const panRaf = useRef(null);              // coalesces pan updates to one per animation frame
  const panLatest = useRef({ x: 0, y: 0 }); // most recent pointer position during a pan
  const [paradigm, setParadigm] = useState('relational'); // relational | graph | document | timeseries

  /* ---- box positions ---- */
  const [positions, setPositions] = useState(() => {
    try {
      const raw = localStorage.getItem(LS_POS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch { return {}; }
  });

  /* ---- annotations ---- */
  const [annotations, setAnnotations] = useState(() => {
    try {
      const raw = localStorage.getItem(LS_ANNO_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  });

  /* ---- dragging state ---- */
  const [dragBox, setDragBox] = useState(null);      // { id, ox, oy }
  const [dragAnno, setDragAnno] = useState(null);    // { idx, ox, oy }
  const [dragTags, setDragTags] = useState(null);     // { ox, oy }

  /* ---- tags box position ---- */
  const [tagsPos, setTagsPos] = useState(() => {
    try {
      const raw = localStorage.getItem(LS_POS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed.__tags || { x: 20, y: 20 };
    } catch { return { x: 20, y: 20 }; }
  });

  /* ---- note input state ---- */
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [noteText, setNoteText] = useState('');
  const noteInputRef = useRef(null);

  useEffect(() => {
    if (showNoteInput && noteInputRef.current) {
      noteInputRef.current.focus();
    }
  }, [showNoteInput]);

  /* ---- FK drag state ---- */
  const [fkDrag, setFkDrag] = useState(null); // { srcSub, srcKey, sx, sy, mx, my }

  /* ---- selection ---- */
  const [selectedBox, setSelectedBox] = useState(null);

  /* ================================================================ */
  /*  Derived data                                                     */
  /* ================================================================ */

  const fieldsBySub = useMemo(() => {
    const map = {};
    measurements.forEach(m => { map[m.id] = []; });
    rows.forEach(r => {
      if (map[r.sub]) map[r.sub].push(r);
    });
    return map;
  }, [measurements, rows]);

  const tagsList = useMemo(() => {
    if (!config.tags) return [];
    return config.tags.split(',').map(t => t.trim()).filter(Boolean);
  }, [config]);

  /* ================================================================ */
  /*  Auto-layout unpositioned boxes                                   */
  /* ================================================================ */

  // Key the effect off the set of measurement ids (not just the count) so that
  // swapping/renaming a box without changing the count still assigns positions
  // to new ids. Reading the latest positions via the functional updater avoids a
  // stale-closure clobber.
  const measurementIds = measurements.map((m) => m.id).join('|');
  useEffect(() => {
    setPositions((prev) => {
      const newPos = { ...prev };
      let changed = false;
      let idx = 0;
      measurements.forEach((m) => {
        if (!newPos[m.id]) {
          const fieldCount = (fieldsBySub[m.id] || []).length;
          const boxH = HDR_H + SUB_H + Math.min(fieldCount, 40) * ROW_H + 30;
          newPos[m.id] = {
            x: GRID_START_X + (idx % GRID_COLS) * GRID_GAP_X,
            y: GRID_START_Y + Math.floor(idx / GRID_COLS) * (boxH + GRID_GAP_Y),
          };
          changed = true;
        }
        idx++;
      });
      return changed ? newPos : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measurementIds]);

  /* ================================================================ */
  /*  Persist positions + annotations                                  */
  /* ================================================================ */

  useEffect(() => {
    const toSave = { ...positions, __tags: tagsPos };
    localStorage.setItem(LS_POS_KEY, JSON.stringify(toSave));
  }, [positions, tagsPos]);

  useEffect(() => {
    localStorage.setItem(LS_ANNO_KEY, JSON.stringify(annotations));
  }, [annotations]);

  /* ================================================================ */
  /*  Coordinate helpers                                               */
  /* ================================================================ */

  const clientToCanvas = useCallback((clientX, clientY) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - panX) / zoom,
      y: (clientY - rect.top - panY) / zoom,
    };
  }, [zoom, panX, panY]);

  /* ================================================================ */
  /*  Wheel zoom                                                       */
  /* ================================================================ */

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const handler = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      setZoom(prev => {
        const delta = e.deltaY > 0 ? -0.08 : 0.08;
        const next = Math.min(2.0, Math.max(0.2, prev + delta));
        const scale = next / prev;
        setPanX(px => mx - scale * (mx - px));
        setPanY(py => my - scale * (my - py));
        return next;
      });
    };

    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  /* ================================================================ */
  /*  Global mousemove / mouseup for all drag operations               */
  /* ================================================================ */

  useEffect(() => {
    const handleMove = (e) => {
      /* --- canvas pan (coalesced to one update per frame, using latest pointer) --- */
      if (isPanning) {
        panLatest.current = { x: e.clientX, y: e.clientY };
        if (panRaf.current == null) {
          panRaf.current = requestAnimationFrame(() => {
            panRaf.current = null;
            setPanX(panStart.current.px + (panLatest.current.x - panStart.current.x));
            setPanY(panStart.current.py + (panLatest.current.y - panStart.current.y));
          });
        }
        return;
      }

      /* --- box drag --- */
      if (dragBox) {
        const pt = clientToCanvas(e.clientX, e.clientY);
        setPositions(prev => ({
          ...prev,
          [dragBox.id]: { x: pt.x - dragBox.ox, y: pt.y - dragBox.oy },
        }));
        return;
      }

      /* --- tags box drag --- */
      if (dragTags) {
        const pt = clientToCanvas(e.clientX, e.clientY);
        setTagsPos({ x: pt.x - dragTags.ox, y: pt.y - dragTags.oy });
        return;
      }

      /* --- annotation drag --- */
      if (dragAnno) {
        const pt = clientToCanvas(e.clientX, e.clientY);
        setAnnotations(prev => prev.map((a, i) =>
          i === dragAnno.idx ? { ...a, x: pt.x - dragAnno.ox, y: pt.y - dragAnno.oy } : a
        ));
        return;
      }

      /* --- FK port drag --- */
      if (fkDrag) {
        setFkDrag(prev => prev ? { ...prev, mx: e.clientX, my: e.clientY } : null);
        return;
      }
    };

    const handleUp = (e) => {
      /* --- FK drop --- */
      if (fkDrag) {
        // find what field we dropped on
        const target = document.elementFromPoint(e.clientX, e.clientY);
        const fieldRow = target?.closest('[data-field-id]');
        if (fieldRow) {
          const targetSub = fieldRow.dataset.sub;
          const targetKey = fieldRow.dataset.fieldId;
          if (targetSub && targetKey && targetSub !== fkDrag.srcSub) {
            // Set FK on source field
            const fkValue = `${targetSub}.${targetKey}`;
            const rowIdx = rows.findIndex(r => r.sub === fkDrag.srcSub && r.key === fkDrag.srcKey);
            if (rowIdx >= 0) {
              setRows(prev => {
                const next = [...prev];
                next[rowIdx] = { ...next[rowIdx], fk: fkValue };
                return next;
              });
              markChange();
              toast(`Relation Created: ${fkDrag.srcSub}.${fkDrag.srcKey} → ${fkValue}`, 'success');
            }
          }
        }
        setFkDrag(null);
      }

      if (isPanning) setIsPanning(false);
      if (dragBox) {
        // Snap to 24px grid on drop
        setPositions(prev => {
          const cur = prev[dragBox.id];
          if (!cur) return prev;
          return { ...prev, [dragBox.id]: { x: snapToGrid(cur.x), y: snapToGrid(cur.y) } };
        });
        setDragBox(null);
      }
      if (dragTags) setDragTags(null);
      if (dragAnno) setDragAnno(null);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      if (panRaf.current != null) { cancelAnimationFrame(panRaf.current); panRaf.current = null; }
    };
  }, [isPanning, dragBox, dragTags, dragAnno, fkDrag, clientToCanvas, rows, setRows, markChange, toast]);

  /* ================================================================ */
  /*  Canvas mousedown (pan)                                           */
  /* ================================================================ */

  const onCanvasMouseDown = (e) => {
    // Only pan if clicking canvas background (not a box)
    if (e.target === canvasRef.current || e.target === innerRef.current ||
        e.target.classList.contains(styles.inner)) {
      setIsPanning(true);
      panStart.current = { x: e.clientX, y: e.clientY, px: panX, py: panY };
      setSelectedBox(null);
      setSelectedSub('all');
    }
  };

  /* ================================================================ */
  /*  Box mousedown (drag)                                             */
  /* ================================================================ */

  const onBoxMouseDown = (e, id) => {
    if (e.target.closest('[data-port]') || e.target.tagName === 'BUTTON') return;
    e.stopPropagation();
    const pt = clientToCanvas(e.clientX, e.clientY);
    const pos = positions[id] || { x: 0, y: 0 };
    setDragBox({ id, ox: pt.x - pos.x, oy: pt.y - pos.y });
    setSelectedBox(id);
    setSelectedSub(id);
  };

  /* ================================================================ */
  /*  Tags box mousedown                                               */
  /* ================================================================ */

  const onTagsMouseDown = (e) => {
    if (e.target.tagName === 'BUTTON') return;
    e.stopPropagation();
    const pt = clientToCanvas(e.clientX, e.clientY);
    setDragTags({ ox: pt.x - tagsPos.x, oy: pt.y - tagsPos.y });
  };

  /* ================================================================ */
  /*  Annotation mousedown                                             */
  /* ================================================================ */

  const onAnnoMouseDown = (e, idx) => {
    e.stopPropagation();
    const pt = clientToCanvas(e.clientX, e.clientY);
    const anno = annotations[idx];
    setDragAnno({ idx, ox: pt.x - anno.x, oy: pt.y - anno.y });
  };

  /* ================================================================ */
  /*  Port mousedown (FK creation)                                     */
  /* ================================================================ */

  const onPortMouseDown = (e, sub, key) => {
    e.stopPropagation();
    e.preventDefault();
    setFkDrag({
      srcSub: sub,
      srcKey: key,
      sx: e.clientX,
      sy: e.clientY,
      mx: e.clientX,
      my: e.clientY,
    });
  };

  /* ================================================================ */
  /*  Toolbar handlers                                                 */
  /* ================================================================ */

  const zoomIn = () => setZoom(z => Math.min(2.0, z + 0.1));
  const zoomOut = () => setZoom(z => Math.max(0.2, z - 0.1));
  const resetView = () => { setZoom(0.85); setPanX(40); setPanY(60); };

  const snapToGrid = (val) => Math.round(val / 24) * 24;

  const zoomToFit = () => {
    if (measurements.length === 0) { setZoom(0.85); setPanX(40); setPanY(60); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    measurements.forEach(m => {
      const pos = positions[m.id];
      if (!pos) return;
      const fCount = (fieldsBySub[m.id] || []).length;
      const bh = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 30;
      minX = Math.min(minX, pos.x);
      minY = Math.min(minY, pos.y);
      maxX = Math.max(maxX, pos.x + BOX_W);
      maxY = Math.max(maxY, pos.y + bh);
    });
    if (minX === Infinity) return;
    const pad = 60;
    const bw = maxX - minX + pad * 2;
    const bh = maxY - minY + pad * 2;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const cw = canvasEl.clientWidth;
    const ch = canvasEl.clientHeight;
    const newZoom = Math.min(Math.max(cw / bw, 0.2), Math.min(ch / bh, 2.0), cw / bw, ch / bh);
    const clampedZoom = Math.max(0.2, Math.min(2.0, newZoom));
    setZoom(clampedZoom);
    setPanX(-(minX - pad) * clampedZoom + (cw - bw * clampedZoom) / 2);
    setPanY(-(minY - pad) * clampedZoom + (ch - bh * clampedZoom) / 2);
  };

  const addNote = () => {
    setNoteText('');
    setShowNoteInput(true);
  };

  const submitNote = () => {
    if (!noteText.trim()) { setShowNoteInput(false); return; }
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    const cx = canvasRect ? ((canvasRect.width / 2 - panX) / zoom) : 300;
    const cy = canvasRect ? ((canvasRect.height / 2 - panY) / zoom) : 300;
    setAnnotations(prev => [...prev, { text: noteText.trim(), x: cx, y: cy }]);
    setShowNoteInput(false);
    toast('Note added', 'info');
  };

  const deleteNote = (idx) => {
    setAnnotations(prev => prev.filter((_, i) => i !== idx));
  };

  /* ================================================================ */
  /*  Auto-Layout (DAG Level Sorting)                                  */
  /* ================================================================ */

  const autoAlign = () => {
    if (measurements.length === 0) return;
    const levels = {};
    measurements.forEach(m => levels[m.id] = 0);

    // Calculate topological depths based on FKs
    let changed = true;
    let iterations = 0;
    while(changed && iterations < 100) {
      changed = false;
      iterations++;
      rows.forEach(r => {
        if (r.fk) {
          const tgtT = r.fk.split('.')[0];
          if (levels[tgtT] !== undefined && levels[r.sub] !== undefined) {
             if (levels[r.sub] <= levels[tgtT]) {
               levels[r.sub] = levels[tgtT] + 1;
               changed = true;
             }
          }
        }
      });
    }

    const byLevel = [];
    Object.keys(levels).forEach(id => {
       const lvl = levels[id];
       if (!byLevel[lvl]) byLevel[lvl] = [];
       byLevel[lvl].push(id);
    });

    const newPos = {};
    const START_X = 60;
    const START_Y = 80;
    const GAP_X = 360;
    const GAP_Y = 50;

    byLevel.forEach((list, lvl) => {
       if (!list) return;
       let curY = START_Y;
       list.forEach(id => {
         newPos[id] = { x: START_X + (lvl * GAP_X), y: curY };
         const fCount = (fieldsBySub[id] || []).length;
         const h = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 30;
         curY += h + GAP_Y;
       });
    });

    setPositions(prev => ({ ...prev, ...newPos }));
    toast('Schema intelligently auto-aligned', 'success');
  };

  /* ================================================================ */
  /*  Image Export                                                     */
  /* ================================================================ */

  const downloadDiagram = async () => {
    if (!innerRef.current) return;
    toast('Capturing diagram image...', 'info');
    
    // Find absolute bounds of all content to capture the exact crop
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    measurements.forEach(m => {
      const p = positions[m.id];
      if (!p) return;
      const fCount = (fieldsBySub[m.id] || []).length;
      const bh = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 30;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + BOX_W > maxX) maxX = p.x + BOX_W;
      if (p.y + bh > maxY) maxY = p.y + bh;
    });

    if (minX === Infinity) {
       toast('No diagram to capture', 'error');
       return;
    }

    const pad = 80;
    minX -= pad; minY -= pad;
    maxX += pad; maxY += pad;

    const exportW = maxX - minX;
    const exportH = maxY - minY;

    try {
      // Temporarily frame the container strictly around the content to avoid 5000x5000 capturing
      const originalTransform = innerRef.current.style.transform;
      const originalWidth = innerRef.current.style.width;
      const originalHeight = innerRef.current.style.height;
      const originalBgPos = innerRef.current.style.backgroundPosition;

      // Reset zoom but shift coordinates so crop starts at 0,0 locally
      innerRef.current.style.transform = `translate(${-minX}px, ${-minY}px) scale(1)`;
      innerRef.current.style.width = `${maxX}px`;
      innerRef.current.style.height = `${maxY}px`;
      innerRef.current.style.backgroundPosition = `${-minX}px ${-minY}px`; // align grid dots

      // Wait for reflow
      await new Promise(res => setTimeout(res, 50));

      const canvas = await html2canvas(innerRef.current, {
        width: exportW,
        height: exportH,
        scrollX: 0,
        scrollY: 0,
        windowWidth: exportW,
        windowHeight: exportH,
        backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--bg-main').trim() || '#0d1117'
      });

      // Restore
      innerRef.current.style.transform = originalTransform;
      innerRef.current.style.width = originalWidth;
      innerRef.current.style.height = originalHeight;
      innerRef.current.style.backgroundPosition = originalBgPos;

      const link = document.createElement('a');
      link.download = `schema_diagram_${Date.now()}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      toast('Diagram exported successfully', 'success');
    } catch (err) {
      toast('Failed to generate image', 'error');
      console.error(err);
    }
  };

  /* ================================================================ */
  /*  SVG Connections                                                   */
  /* ================================================================ */

  const renderConnections = () => {
    const paths = [];

    if (paradigm === 'document' || paradigm === 'timeseries') return <svg className={styles.svgLayer} />;

    // --- Graph Paradigm Connections ---
    if (paradigm === 'graph') {
      measurements.forEach(m => {
        const srcPos = positions[m.id];
        if (!srcPos) return;

        const mFields = fieldsBySub[m.id] || [];
        mFields.forEach((f) => {
          if (!f.fk) return;
          const targetTableId = f.fk.split('.')[0];
          const tgtPos = positions[targetTableId];
          if (!tgtPos) return;

          // graph nodes are 160x160 circles, centers are x+80, y+80
          const sx = srcPos.x + 80;
          const sy = srcPos.y + 80;
          const tx = tgtPos.x + 80;
          const ty = tgtPos.y + 80;

          paths.push(
            <line
              key={`graphfk-${m.id}-${f.key}`}
              x1={sx} y1={sy} x2={tx} y2={ty}
              stroke="var(--accent-purple)"
              strokeWidth="2"
              markerEnd="url(#arr-blue)"
              opacity={0.6}
            />
          );
        });
      });
    }

    // --- Relational Paradigm Connections (Existing) ---
    if (paradigm === 'relational') {
      // Matching HTML v2: tags apply to all measurements, so draw line to each box
      if (tagsList.length > 0) {
        measurements.forEach(m => {
          const mPos = positions[m.id];
          if (!mPos) return;

          // Draw from bottom-center of tags box to top-center of measurement box
          const tx = tagsPos.x + 100;
          const ty = tagsPos.y + 60;
          const bx = mPos.x + BOX_W / 2;
          const by = mPos.y;
          const d = `M${tx},${ty} C${tx},${ty + 40} ${bx},${by - 40} ${bx},${by - 4}`;

          paths.push(
            <path
              key={`tag-${m.id}`}
              d={d}
              stroke="var(--accent-blue)"
              strokeWidth="2"
              fill="none"
              opacity={0.13}
              markerEnd="url(#arr-blue)"
            />
          );
        });
      }

    // --- FK relationships (red bezier with crow's foot) ---
    measurements.forEach(m => {
      const srcPos = positions[m.id];
      if (!srcPos) return;

      const mFields = fieldsBySub[m.id] || [];
      mFields.forEach((f, fIdx) => {
        if (!f.fk) return;
        const targetTableId = f.fk.split('.')[0];
        const targetFieldKey = f.fk.split('.')[1];
        const tgtPos = positions[targetTableId];
        if (!tgtPos) return;

        // Edge culling: skip when both endpoint boxes are off-screen.
        const srcFieldCount = mFields.length;
        const tgtFieldCount = (fieldsBySub[targetTableId] || []).length;
        if (!isBoxVisible(srcPos, srcFieldCount) && !isBoxVisible(tgtPos, tgtFieldCount)) return;

        const tgtFields = fieldsBySub[targetTableId] || [];
        const tgtFieldIdx = tgtFields.findIndex(tf => tf.key === targetFieldKey);

        const sx = srcPos.x + BOX_W;
        const sy = srcPos.y + HDR_H + SUB_H + (fIdx * ROW_H) + ROW_H / 2;

        let tx, ty;
        if (tgtFieldIdx >= 0) {
          tx = tgtPos.x;
          ty = tgtPos.y + HDR_H + SUB_H + (tgtFieldIdx * ROW_H) + ROW_H / 2;
        } else {
          tx = tgtPos.x;
          ty = tgtPos.y + HDR_H / 2;
        }

        // If target is to the left, connect from left side of source
        let actualSx = sx, actualTx = tx;
        if (tgtPos.x + BOX_W < srcPos.x) {
          actualSx = srcPos.x;
          actualTx = tgtPos.x + BOX_W;
        }

        const cpx = (actualSx + actualTx) / 2;
        const pathData = `M${actualSx},${sy} C${cpx},${sy} ${cpx},${ty} ${actualTx},${ty}`;

        paths.push(
          <path
            key={`fk-${m.id}-${f.key}`}
            d={pathData}
            stroke="var(--tint-red-text)"
            strokeWidth="1.5"
            fill="none"
            markerEnd="url(#arr-crows-foot)"
            opacity={0.7}
          />
        );

        const midX = (actualSx + actualTx) / 2;
        const midY = (sy + ty) / 2;
        paths.push(
          <text
            key={`fk-label-${m.id}-${f.key}`}
            x={midX}
            y={midY - 6}
            fill="var(--tint-red-text)"
            fontSize="9"
            fontFamily="'Fira Code', monospace"
            textAnchor="middle"
            opacity={0.6}
            pointerEvents="none"
          >
            {(f.uq || f.pk) ? '1:1' : '1:N'} · {f.key} → {f.fk}
          </text>
        );
      });
    });
  } // end original relational loop

  return (
      <svg className={styles.svgLayer}>
        <defs>
          <marker id="arr-crows-foot" markerWidth="12" markerHeight="12"
            refX="11" refY="6" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0,0 L12,6 M0,12 L12,6 M0,6 L12,6"
              stroke="var(--tint-red-text)" strokeWidth="1.5" fill="none" />
          </marker>
          <marker id="arr-blue" markerWidth="10" markerHeight="10"
            refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0,0 L10,5 L0,10" fill="var(--accent-blue)" opacity="0.5" />
          </marker>
        </defs>
        {paths}
      </svg>
    );
  };

  /* ================================================================ */
  /*  FK drag preview line                                             */
  /* ================================================================ */

  const renderFkDragLine = () => {
    if (!fkDrag) return null;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return (
      <svg className={styles.fkDragLine} style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', zIndex: 999 }}>
        <line
          x1={fkDrag.sx} y1={fkDrag.sy}
          x2={fkDrag.mx} y2={fkDrag.my}
          stroke="var(--accent-red)" strokeWidth="2" strokeDasharray="6 3" opacity={0.8}
        />
        <circle cx={fkDrag.sx} cy={fkDrag.sy} r="4" fill="var(--accent-red)" />
        <circle cx={fkDrag.mx} cy={fkDrag.my} r="4" fill="var(--accent-red)" opacity={0.5} />
      </svg>
    );
  };

  /* ================================================================ */
  /*  Minimap                                                          */
  /* ================================================================ */

  useEffect(() => {
    const cvs = minimapRef.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;

    const W = 160;
    const H = 110;
    cvs.width = W;
    cvs.height = H;

    ctx.clearRect(0, 0, W, H);

    // Determine bounds
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    measurements.forEach(m => {
      const p = positions[m.id];
      if (!p) return;
      const fCount = (fieldsBySub[m.id] || []).length;
      const bh = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 10;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + BOX_W > maxX) maxX = p.x + BOX_W;
      if (p.y + bh > maxY) maxY = p.y + bh;
    });

    // tags box
    if (tagsPos.x < minX) minX = tagsPos.x;
    if (tagsPos.y < minY) minY = tagsPos.y;
    if (tagsPos.x + 200 > maxX) maxX = tagsPos.x + 200;
    if (tagsPos.y + 80 > maxY) maxY = tagsPos.y + 80;

    if (!isFinite(minX)) return;

    const padding = 50;
    minX -= padding; minY -= padding;
    maxX += padding; maxY += padding;
    const worldW = maxX - minX || 1;
    const worldH = maxY - minY || 1;
    const scale = Math.min(W / worldW, H / worldH);

    // Draw entity boxes
    measurements.forEach(m => {
      const p = positions[m.id];
      if (!p) return;
      const fCount = (fieldsBySub[m.id] || []).length;
      const bh = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 10;
      ctx.fillStyle = m.color || '#3b82f6';
      ctx.globalAlpha = 0.6;
      ctx.fillRect(
        (p.x - minX) * scale,
        (p.y - minY) * scale,
        BOX_W * scale,
        bh * scale
      );
    });

    // Draw tags box
    ctx.fillStyle = '#3b82f6';
    ctx.globalAlpha = 0.4;
    ctx.fillRect(
      (tagsPos.x - minX) * scale,
      (tagsPos.y - minY) * scale,
      200 * scale,
      80 * scale
    );

    // Draw viewport rectangle
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    if (canvasRect) {
      const vpLeft = -panX / zoom;
      const vpTop = -panY / zoom;
      const vpW = canvasRect.width / zoom;
      const vpH = canvasRect.height / zoom;

      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        (vpLeft - minX) * scale,
        (vpTop - minY) * scale,
        vpW * scale,
        vpH * scale
      );
    }

    ctx.globalAlpha = 1;
  }, [positions, tagsPos, measurements, fieldsBySub, zoom, panX, panY]);

  /* ---- Minimap click to navigate ---- */
  const onMinimapClick = (e) => {
    const cvs = minimapRef.current;
    if (!cvs) return;
    const rect = cvs.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const W = 160;
    const H = 110;

    // Recalculate bounds (same as render)
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    measurements.forEach(m => {
      const p = positions[m.id];
      if (!p) return;
      const fCount = (fieldsBySub[m.id] || []).length;
      const bh = HDR_H + SUB_H + Math.min(fCount, 40) * ROW_H + 10;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + BOX_W > maxX) maxX = p.x + BOX_W;
      if (p.y + bh > maxY) maxY = p.y + bh;
    });
    if (tagsPos.x < minX) minX = tagsPos.x;
    if (tagsPos.y < minY) minY = tagsPos.y;
    if (tagsPos.x + 200 > maxX) maxX = tagsPos.x + 200;
    if (tagsPos.y + 80 > maxY) maxY = tagsPos.y + 80;
    if (!isFinite(minX)) return;

    const padding = 50;
    minX -= padding; minY -= padding;
    maxX += padding; maxY += padding;
    const worldW = maxX - minX || 1;
    const worldH = maxY - minY || 1;
    const scale = Math.min(W / worldW, H / worldH);

    const worldX = clickX / scale + minX;
    const worldY = clickY / scale + minY;

    const canvasRect = canvasRef.current?.getBoundingClientRect();
    if (canvasRect) {
      setPanX(-(worldX * zoom - canvasRect.width / 2));
      setPanY(-(worldY * zoom - canvasRect.height / 2));
    }
  };

  /* ================================================================ */
  /*  Render                                                           */
  /* ================================================================ */

  // Viewport culling: only render boxes that intersect the visible area (plus a
  // generous margin so nothing pops in late). Renders O(visible) instead of
  // O(total) DOM nodes — the key scale fix for large diagrams.
  const CULL_MARGIN = 600;        // world-units of overscan around the viewport
  const EST_BOX_W = 280;          // ebox width estimate for the intersection test
  const _vpRect = canvasRef.current?.getBoundingClientRect();
  const viewport = _vpRect ? {
    left: (-panX) / zoom - CULL_MARGIN,
    top: (-panY) / zoom - CULL_MARGIN,
    right: (_vpRect.width - panX) / zoom + CULL_MARGIN,
    bottom: (_vpRect.height - panY) / zoom + CULL_MARGIN,
  } : null;
  const isBoxVisible = (pos, fieldCount) => {
    if (!viewport || !pos) return true; // no measurement yet → render (avoids blank first paint)
    const boxH = HDR_H + SUB_H + Math.min(fieldCount, 40) * ROW_H + 30;
    return !(pos.x > viewport.right || pos.x + EST_BOX_W < viewport.left ||
             pos.y > viewport.bottom || pos.y + boxH < viewport.top);
  };

  return (
    <div className={styles.wrapper}>
      {/* ---- Toolbar ---- */}
      <div className={styles.toolbar}>
        <span className={styles.toolbarLabel}>Diagram</span>

        <select
          className={styles.paradigmSelect}
          value={paradigm}
          onChange={(e) => setParadigm(e.target.value)}
        >
          <option value="relational">Paradigm: ERD (Relational)</option>
          <option value="graph">Paradigm: Graph (Neo4j)</option>
          <option value="document">Paradigm: Document (Mongo)</option>
          <option value="timeseries">Paradigm: Time-Series (TSDB)</option>
        </select>

        <button className={styles.toolbarBtn} onClick={zoomOut} title="Zoom out">−</button>
        <span className={styles.zoomValue}>{Math.round(zoom * 100)}%</span>
        <button className={styles.toolbarBtn} onClick={zoomIn} title="Zoom in">+</button>

        <button className={styles.toolbarBtn} onClick={zoomToFit} title="Zoom to fit all boxes">Fit All</button>
        <button className={styles.toolbarBtn} onClick={resetView} title="Reset to default view">Reset</button>

        <div className={styles.toolbarDivider} />

        <button className={styles.toolbarBtn} onClick={autoAlign} title="Intelligently calculate and organize layout">
          Auto Align
        </button>
        <button className={styles.toolbarBtn} onClick={downloadDiagram} title="Download diagram as high-res PNG image">
          Export Image
        </button>

        <div className={styles.toolbarDivider} />

        <button className={styles.toolbarBtn} onClick={addNote}>Add Note</button>

        <span className={styles.helpText}>Scroll to zoom · Drag to pan · Click box to select</span>
      </div>

      {/* ---- Canvas ---- */}
      <div
        ref={canvasRef}
        className={`${styles.canvas} ${isPanning ? styles.grabbing : ''}`}
        onMouseDown={onCanvasMouseDown}
      >
        <div
          ref={innerRef}
          className={styles.inner}
          style={{ transform: `translate(${panX}px, ${panY}px) scale(${zoom})` }}
        >
          {/* ---- SVG connection layer ---- */}
          {renderConnections()}

          {/* ---- Tags Box ---- */}
          {tagsList.length > 0 && (
            <div
              className={styles.tagsBox}
              style={{ left: tagsPos.x, top: tagsPos.y }}
              onMouseDown={onTagsMouseDown}
            >
              <div className={styles.tagsHdr}>
                <span className={styles.tagsHdrDot} />
                <span className={styles.tagsHdrName}>Global Tags</span>
                <span className={styles.ebCnt}>{tagsList.length}</span>
              </div>
              <div style={{ padding: '4px 0' }}>
                {tagsList.map(tag => (
                  <div key={tag} className={styles.tagsField}>
                    <span className={styles.badgeTag}>TAG</span>
                    <span className={styles.efKey}>{tag}</span>
                    <span className={styles.efDt} style={{ color: 'var(--tint-blue-text)' }}>string</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ---- Entity Boxes (Relational ERD Mode) ---- */}
          {paradigm === 'relational' && measurements.map(m => {
            const pos = positions[m.id];
            if (!pos) return null;
            const fields = fieldsBySub[m.id] || [];
            if (!isBoxVisible(pos, fields.length)) return null; // viewport culling
            const hasTags = fields.some(f => f.tag);
            const isSelected = selectedBox === m.id;

            return (
              <div
                key={m.id}
                className={`${styles.ebox} ${isSelected ? styles.eboxSelected : ''}`}
                style={{
                  left: pos.x,
                  top: pos.y,
                  zIndex: dragBox?.id === m.id ? 100 : 5,
                  borderTop: `3px solid ${m.color}`,
                }}
                onMouseDown={(e) => onBoxMouseDown(e, m.id)}
              >
                {/* Header */}
                <div
                  className={styles.ebHdr}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedBox(m.id);
                    setSelectedSub(m.id);
                  }}
                >
                  <span className={styles.ebDot} style={{ background: m.color }} />
                  <span className={styles.ebName}>{m.label}</span>
                  {m.objType && m.objType !== 'table' && (
                    <span
                      title={m.objType}
                      style={{ marginLeft: 6, padding: '0 5px', borderRadius: 3, fontSize: 9, fontWeight: 700,
                               letterSpacing: 0.5, color: 'var(--accent-purple)', background: 'var(--bg-surface)', border: '1px solid var(--border-color)' }}
                    >
                      {({ matview: 'MVIEW', view: 'VIEW', procedure: 'PROC', function: 'FUNC', trigger: 'TRIG' })[m.objType] || m.objType.toUpperCase()}
                    </span>
                  )}
                  <span className={styles.ebCnt}>{fields.length}</span>
                </div>

                {/* Subtitle */}
                <div className={styles.ebSub}>
                  <span>{m.regStart}–{m.regEnd}</span>
                  {hasTags && (
                    <span className={styles.ebSubTag}>
                      ● tags
                    </span>
                  )}
                  <span
                    className={styles.ebEdit}
                    title="Edit measurement"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.__editMeasurementId = m.id;
                      setActiveModal('editMeasurement');
                    }}
                  >
                    <Pencil size={12} />
                  </span>
                </div>

                {/* Fields */}
                <div className={styles.ebFields}>
                  {fields.slice(0, 40).map((f) => (
                    <div
                      key={f.key}
                      className={styles.efRow}
                      data-field-id={f.key}
                      data-sub={m.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedField(f);
                      }}
                    >
                      {/* Badges */}
                      {f.pk && <span className={styles.badgePK} title="Primary Key">PK</span>}
                      {f.fk && <span className={styles.badgeFK} title={`FK → ${f.fk}`}>FK</span>}
                      {f.nn && <span className={styles.badgeNN}>NN</span>}
                      {f.uq && <span className={styles.badgeUQ}>UQ</span>}
                      {f.tag && <span className={styles.badgeTag}>TAG</span>}

                      {/* Field key */}
                      <span className={styles.efKey}>{f.key}</span>

                      {/* Dtype */}
                      <span className={`${styles.efDt} ${styles[dtypeClass(f.dtype)] || ''}`}>
                        {f.dtype}
                      </span>

                      {/* Influx type */}
                      <span className={styles.efIt}>
                        {f.itype === 'float' ? 'f' : 'i'}
                      </span>

                      {/* Port handle */}
                      <span
                        className={styles.port}
                        data-port="true"
                        onMouseDown={(e) => onPortMouseDown(e, m.id, f.key)}
                      />
                    </div>
                  ))}
                  {fields.length > 40 && (
                    <div className={styles.moreIndicator}>
                      +{fields.length - 40} more
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* ---- Graph Nodes Mode ---- */}
          {paradigm === 'graph' && measurements.map(m => {
            const pos = positions[m.id];
            if (!pos) return null;
            const isSelected = selectedBox === m.id;
            const fields = fieldsBySub[m.id] || [];

            return (
              <div
                key={m.id}
                className={`${styles.graphNode} ${isSelected ? styles.graphNodeSelected : ''}`}
                style={{
                  left: pos.x,
                  top: pos.y,
                  backgroundColor: m.color,
                  boxShadow: `0 0 15px ${m.color}66`
                }}
                onMouseDown={(e) => onBoxMouseDown(e, m.id)}
              >
                <div className={styles.graphNodeLabel}>{m.id}</div>
                <div className={styles.graphNodeProps}>{fields.length} props</div>
              </div>
            );
          })}

          {/* ---- Document Mode (NoSQL JSON Format) ---- */}
          {paradigm === 'document' && measurements.map(m => {
            const pos = positions[m.id];
            if (!pos) return null;
            const fields = fieldsBySub[m.id] || [];
            const isSelected = selectedBox === m.id;

            return (
              <div
                key={m.id}
                className={`${styles.docNode} ${isSelected ? styles.eboxSelected : ''}`}
                style={{ left: pos.x, top: pos.y, borderTop: `3px solid ${m.color}` }}
                onMouseDown={(e) => onBoxMouseDown(e, m.id)}
              >
                <div className={styles.docHeader}>
                  <span style={{color: 'var(--accent-purple)'}}>db</span>.<span style={{color: 'var(--tint-green-text)'}}>{m.id}</span>.<span style={{color: 'var(--tint-blue-text)'}}>insert</span>(&#123;
                </div>
                <div className={styles.docBody}>
                  <div className={styles.docProp}>
                    <span className={styles.docKey}>"_id"</span>: <span className={styles.docVal}>ObjectId(...)</span>,
                  </div>
                  <div className={styles.docProp}>
                    <span className={styles.docKey}>"timestamp"</span>: <span className={styles.docVal}>ISODate(...)</span>,
                  </div>
                  {tagsList.map(t => (
                    <div key={t} className={styles.docProp}>
                      <span className={styles.docKey}>"{t}"</span>: <span className={styles.docVal}>"..."</span>,
                    </div>
                  ))}
                  {fields.map(f => {
                    if(!f.key) return null;
                    let val = '"text"';
                    if (f.itype === 'float' || f.itype === 'integer') val = '0';
                    if (f.dtype.toLowerCase().startsWith('bit')) val = 'false';
                    return (
                      <div key={f.id} className={styles.docProp}>
                        <span className={styles.docKey}>"{f.key}"</span>: <span className={styles.docVal}>{val}</span>,
                      </div>
                    );
                  })}
                </div>
                <div className={styles.docFooter}>&#125;)</div>
              </div>
            );
          })}

          {/* ---- Time-Series Mode (Influx/Prometheus Format) ---- */}
          {paradigm === 'timeseries' && measurements.map(m => {
            const pos = positions[m.id];
            if (!pos) return null;
            const fields = fieldsBySub[m.id] || [];
            const isSelected = selectedBox === m.id;

            return (
              <div
                key={m.id}
                className={`${styles.tsNode} ${isSelected ? styles.eboxSelected : ''}`}
                style={{ left: pos.x, top: pos.y, borderColor: m.color }}
                onMouseDown={(e) => onBoxMouseDown(e, m.id)}
              >
                <div className={styles.tsHeader}>
                  <span className={styles.tsProtocolLabel}>Line Protocol</span>
                  {m.id}
                </div>
                <div className={styles.tsBody}>
                  <div className={styles.tsBlock}>
                    <strong>Tags (Indexed)</strong>
                    {tagsList.map(t => <div key={t} className={styles.tsItem}>{t}=val</div>)}
                    {fields.filter(f=>f.tag).map(f => <div key={f.id} className={styles.tsItem}>{f.key}=val</div>)}
                  </div>
                  <div className={styles.tsBlock}>
                    <strong>Fields (Metrics)</strong>
                    {fields.filter(f=>!f.tag && f.key).map(f => (
                      <div key={f.id} className={styles.tsItem}>
                        {f.key}={f.itype==='float'?'0.0':'0i'}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}

          {/* ---- Annotations (Shared) ---- */}
          {annotations.map((anno, idx) => (
            <div
              key={idx}
              className={styles.annotation}
              style={{ left: anno.x, top: anno.y }}
              onMouseDown={(e) => onAnnoMouseDown(e, idx)}
            >
              {anno.text}
              <button
                className={styles.annotationDel}
                onClick={(e) => { e.stopPropagation(); deleteNote(idx); }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* ---- FK drag preview ---- */}
      {renderFkDragLine()}

      {/* ---- Minimap ---- */}
      <div className={styles.minimap} onClick={onMinimapClick} title="Click to navigate">
        <canvas ref={minimapRef} className={styles.minimapCanvas} />
      </div>

      {/* ---- Note Input Overlay ---- */}
      {showNoteInput && (
        <div
          style={{
            position: 'absolute', inset: 0, zIndex: 100,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.4)',
          }}
          onClick={() => setShowNoteInput(false)}
        >
          <div
            style={{
              background: 'var(--bg-panel)', border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-md)', padding: 20, width: 320,
              boxShadow: 'var(--shadow-md)',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ color: 'var(--text-main)', fontSize: 14, fontWeight: 600, marginBottom: 12 }}>
              Add Note
            </div>
            <input
              ref={noteInputRef}
              type="text"
              value={noteText}
              onChange={e => setNoteText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') submitNote(); if (e.key === 'Escape') setShowNoteInput(false); }}
              placeholder="Enter note text..."
              style={{
                width: '100%', padding: '8px 12px', background: 'var(--input-bg)',
                border: '1px solid var(--border-color)', color: 'var(--text-main)', borderRadius: 6,
                fontSize: 13, outline: 'none', boxSizing: 'border-box',
              }}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" onClick={() => setShowNoteInput(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={submitNote}>Add</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

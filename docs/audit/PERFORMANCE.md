# Performance Report (static analysis + benchmark harness)

> **No numbers are fabricated.** This section identifies bottlenecks from code, predicts
> where they bite, and ships a **runnable harness** (`scripts/benchmark/`) so you can
> produce real FPS / render-time / memory figures at 10 / 100 / 1,000 / 10,000 tables.

## 1. Identified bottlenecks (with evidence)

| # | Bottleneck | Evidence | Why it scales badly |
|---|---|---|---|
| P1 | **No diagram virtualization** | `Diagram.jsx` renders every box as DOM (required by `html2canvas`, `:4,:536`) | DOM node count grows with tables × columns; layout/paint cost is O(nodes) every interaction |
| P2 | **Minimap/viewport recompute on every pan/zoom** | effect deps `[positions, tagsPos, measurements, fieldsBySub, zoom, panX, panY]` (`Diagram.jsx:835`) | Redraws on each pointer move during pan → frame drops |
| P3 | **Whole-schema localStorage serialization on apply** | `saveJSON` of full `measurements`/`rows` (`SchemaContext.jsx`) | `JSON.stringify` of entire model per save; main-thread blocking; quota ceiling |
| P4 | **html2canvas full-DOM rasterization** | `Diagram.jsx:536` | Synchronous, O(DOM); seconds-long freeze on large diagrams |
| P5 | **Auto-layout + fieldsBySub recompute** | layout effect iterates all measurements/fields | O(tables×fields) on structural change |
| P6 | **TableEditor renders all rows** | `filteredRows.map` (`TableEditor.jsx`) | Long tables → large DOM; no row windowing |
| P7 | **Undo/redo snapshots full state** | history stack in Context | Memory grows with history × model size |
| P8 | **Per-request DB connect/disconnect** | `drivers.js` connect→query→end | Latency per query; no pooling |
| P9 | **animejs stagger on mount** | `App.jsx:60`, `TopNav` | Extra main-thread work on load |

## 2. Predicted breakdown (hypotheses to confirm with harness)

| Scale | Prediction | Driver |
|---|---|---|
| 10 tables | Smooth everywhere | baseline |
| 100 tables | Minor pan/zoom jank; export ~1–2 s | P1, P2, P4 |
| 1,000 tables | Diagram interaction laggy; localStorage near/over quota; PNG export very slow or OOM | P1–P4 |
| 10,000 tables | **Will not load from localStorage** (quota); diagram unusable; likely tab crash | P3 (hard cap) + P1 |

The **10,000-table target is blocked by P3 before rendering even matters** — localStorage
cannot hold it. Backend persistence (Epic 1) is a prerequisite to *measuring* that scale.

## 3. Fixes (ordered by leverage)

1. **Virtualize the diagram (P1, P2, P4).** Render to **canvas/WebGL** (e.g. a scene
   graph or `@pixi`/`konva`) OR window the SVG to the viewport. Decouple PNG/SVG export
   from the live scene (render off-screen on demand). Target: O(visible nodes), not
   O(total).
2. **Move persistence off localStorage (P3).** Backend model + incremental, debounced,
   structural-sharing saves; keep an IndexedDB offline cache (much larger quota than
   localStorage) for the desktop case.
3. **Throttle viewport/minimap recompute (P2).** `requestAnimationFrame`-coalesced pan;
   only redraw minimap on idle / debounced.
4. **Web-worker the heavy pure functions (P5, P4, diff).** Run layout, diff, and export
   serialization in a worker; keep the main thread for UI.
5. **Window long tables (P6).** `react-window`/`@tanstack/virtual` for the field grid.
6. **Cap/compress undo history (P7).** Store deltas, not full snapshots; bound depth.
7. **Connection pooling (P8)** once multi-user/server-side query exists.

## 4. Benchmark harness

`scripts/benchmark/` contains:
- `generate-schema.mjs` — emits a synthetic model (`measurements`+`rows`) of N tables ×
  C columns in the app's exact shape, writes JSON you can load via the import flow or
  inject into localStorage.
- `bench.md` — a Playwright/Puppeteer recipe (the repo already depends on `puppeteer`)
  to load each size, measure **load time, FPS during pan, interaction latency, JS heap**,
  and dump a CSV.

Run:
```bash
node scripts/benchmark/generate-schema.mjs 1000 12 > bench-1000.json   # 1000 tables, 12 cols
# then follow scripts/benchmark/bench.md to capture metrics per size
```

Record results in a `RESULTS.md` next to the harness so the numbers are real and dated,
not assumed.

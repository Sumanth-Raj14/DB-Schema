# UX Improvement Report (screen by screen)

Benchmark: DbSchema (information-dense desktop modeler), dbdiagram.io (keyboard-first,
fast), DrawSQL (collaborative, beautiful). Evaluated on density, usability,
discoverability, accessibility (keyboard/ARIA/contrast), responsiveness, dead space,
clicks-to-task.

## Global findings

- **Strengths:** consistent dark/light theming (`TopNav` toggle), toasts with
  `aria-live="polite"` (`App.jsx:39`), real keyboard shortcuts (Ctrl+S/Z/Y, `?`,
  Esc), lazy-loaded tabs.
- **Cross-cutting issues:**
  1. **Confirm dialogs via `window.__confirmMsg/__confirmCb`** — non-standard, no focus
     trap, not screen-reader friendly. Replace with a real modal service + focus
     management.
  2. **No global command palette** (Cmd/Ctrl-K). dbdiagram/modern tools live on this;
     it collapses dozens of clicks.
  3. **No global search across objects** — only per-table filtering.
  4. **Accessibility:** modals need focus trap + `role="dialog"`/`aria-modal`; icon-only
     buttons (`TopNav`) need `aria-label` (titles help but verify); verify contrast in
     light theme; tab order through the diagram canvas is unmanaged.
  5. **PLC terminology leak** ("measurement", register/offset columns) raises the
     learning curve for general DB users — add a UI alias toggle.
  6. **Right PropertiesPanel always reserves width** even when nothing is selected —
     dead space on smaller screens; make it collapsible/overlay.

## Screen 1 — Sidebar (`Sidebar.jsx`)
- **Issues:** static nav; if it lists tables, it lacks search/grouping/drag-reorder.
- **Recommend:** searchable, collapsible object tree (Schemas ▸ Tables ▸ Columns/Indexes),
  drag-to-diagram, right-click context actions, unsaved-change badges.

## Screen 2 — TopNav (`TopNav.jsx`)
- **Strengths:** clear 5-tab model, apply/discard with pending count, undo/redo,
  connection indicator, theme toggle.
- **Issues:** export/AI/collab are buried in modal triggers; no breadcrumb of
  project/schema (because there's only one); icon buttons need labels.
- **Recommend:** add project/schema switcher (post-backend), surface "Export" as a
  first-class menu with format search, add command-palette entry point.

## Screen 3 — Table Editor (`TableEditor.jsx`)
- **Strengths:** dense editable grid, multi-select, filter.
- **Issues:** PLC columns (reg/off/w) inflate horizontal density and cause scrolling;
  no column drag-reorder; no copy/paste columns; no inline FK creation; bulk edit is
  delete-only; no per-column comment/description field.
- **Recommend:** column visibility presets ("Relational view" hides PLC columns); sticky
  header + frozen name column; drag-reorder; multi-row inline edit; "duplicate
  column/table"; add description column.

## Screen 4 — Diagram (`Diagram.jsx`)
- **Strengths:** minimap, zoom-to-fit, grid auto-layout, PNG export, per-table color.
- **Issues:** straight-line FK edges (no cardinality labels, crossings); no orthogonal
  routing; no alignment guides/snapping; no layers; single diagram per schema; no
  SVG/PDF export; **non-virtualized DOM** makes large diagrams sluggish (see
  PERFORMANCE).
- **Recommend:** elbow/orthogonal routing with crow's-foot cardinality; snapping +
  align/distribute; multiple named diagrams (subject areas); SVG/PDF export; layers
  (notes/tables/relations); auto-layout options (tree/force/grid).

## Screen 5 — SQL Editor (`SqlEditor.jsx`)
- **Issues:** appears to lack a real code editor (no Monaco/CodeMirror highlighting/
  autocomplete — verify); no query history, saved queries, multi-result tabs, or result
  export; no schema-aware completion.
- **Recommend:** embed Monaco with a SQL language service seeded from the model + live
  connection; query history & favorites; result grid with export; EXPLAIN visualizer.

## Screen 6 — Query Builder (`QueryBuilder.jsx`)
- **Strengths:** visual field/agg/criteria; FK-driven joins; live SQL preview.
- **Issues:** auto-joins only (no manual join editor); no subqueries/unions/CTEs; can't
  run against a connection from here; can't save built queries.
- **Recommend:** manual join canvas, run+preview against active connection, save/share
  queries, generate parameterized query.

## Screen 7 — Database Browser (`DatabaseBrowser.jsx`)
- **Issues:** import-only; no object tree, no data browsing, no selective/ incremental
  re-sync, no direct ER-from-live-DB.
- **Recommend:** full object tree with lazy expand; data grid with paging; "diff live DB
  vs model" entry point (feeds drift detection); selective import.

## Screen 8 — Connection Manager (`ConnectionManager.jsx`)
- **Strengths:** create/test/delete, type-specific fields, password masking; secrets now
  encrypted at rest (prior fix) and never returned to client.
- **Issues:** no folders/grouping, no environment tagging (dev/stage/prod), no SSH
  tunnel/SSL options surfaced, no edit flow (create/delete only — `ConnectionManager`),
  no connection color/risk badge for prod.
- **Recommend:** add edit; group by folder/environment; SSL/SSH-tunnel options; "prod"
  guard banner; import/export connection profiles (without secrets).

## Screen 9 — AI Assistant (`AIFeatures.jsx`)
- **Issues:** BYO-key chat in a modal; no inline actions (apply suggestion to model), no
  context awareness surfaced, key stored client-side.
- **Recommend:** see DEVOPS_AND_AI.md — make AI *act on the model* (generate tables,
  suggest indexes/normalization) with diff-preview-apply, not just chat.

## Screen 10 — "Collaboration" modal (`AIFeatures.jsx:540`)
- **Reality:** share-link (base64 in URL) + JSON export + ≤20 localStorage versions.
- **Issue:** the name promises team collaboration; this is single-machine sharing.
- **Recommend:** rename to "Share & Snapshots" until real collaboration ships; move
  versioning server-side.

## Top 10 highest-leverage UX changes
1. Command palette (Cmd/Ctrl-K). 2. Global object search. 3. Collapsible object tree
sidebar. 4. Real SQL editor (Monaco) with completion. 5. Orthogonal edges + cardinality
in diagram. 6. Multiple diagrams/subject areas. 7. Relational-view column preset (hide
PLC fields). 8. Proper accessible modal/confirm service. 9. Connection folders +
environment tags. 10. SVG/PDF diagram export.

# Feature Inventory & Modeling-Feature Audit

Status legend: ✅ working · 🟡 partial/stub · ❌ absent. Completeness % is relative to the
equivalent feature in mature competitors (DbSchema/DBeaver/Navicat).

## A. Core surfaces (the 5 tabs)

### A1. Table Editor — ✅ working, ~70%
- **Where:** `src/components/TableEditor.jsx` (965 lines), `TableEditorTabs.jsx`.
- **Does:** grid edit of fields per measurement; type/flag columns (pk/nn/uq/fk/ai/chk/
  def/tag); search/filter; multi-select with shift-range (fixed in prior pass);
  bulk-delete.
- **Missing:** cross-table bulk edit; column reordering by drag; copy/paste columns
  between tables; inline relationship creation; per-column comments; data preview.
- **UX problems:** PLC register columns (reg/off/w) add density that confuses non-PLC
  users; no column templates.
- **Enterprise gap:** no field-level change attribution.

### A2. Diagram — ✅ working, ~55%
- **Where:** `src/components/Diagram.jsx` (1248 lines).
- **Does:** zoom (`0.2–2.0`), pan, wheel-zoom, **minimap** (canvas), **zoom-to-fit**,
  **grid auto-layout**, drag boxes, FK link rendering, **PNG export** via `html2canvas`,
  annotations/tags positioning.
- **Missing:** orthogonal/elbow edge routing; smart/force layout; relationship grouping;
  **layers**; diagram **templates**; multiple diagrams/views per schema; export to
  SVG/PDF; print; snapping/alignment guides; **virtualization** (perf, see PERFORMANCE).
- **UX problems:** no edge labels for cardinality; links are straight lines only.

### A3. SQL Editor — 🟡 partial, ~45%
- **Where:** `src/components/SqlEditor.jsx` (749 lines); executes via `api.executeQuery`
  → `/api/query` (`SqlEditor.jsx:515`).
- **Does:** write SQL, run against an active connection, render results; read-only
  enforced server-side.
- **Missing:** syntax highlighting/autocomplete (no Monaco/CodeMirror — verify), schema-
  aware completion, multi-result tabs, query history, saved queries, explain/plan
  visualization, parameterized queries, export results.
- **Enterprise gap:** no query audit, no row-limit governance UI.

### A4. Query Builder — 🟡 partial, ~50%
- **Where:** `src/components/QueryBuilder.jsx` (277 lines).
- **Does:** visual pick of tables/fields, aggregates, criteria→WHERE/HAVING (fixed),
  FK-driven joins (fixed), GROUP/ORDER, deterministic aliases (fixed). Emits SQL text.
- **Missing:** subqueries, unions, CTE authoring, function library, live preview against
  a connection, save/load of built queries, more than auto-FK joins (manual join editor).

### A5. Database Browser — 🟡 partial, ~40%
- **Where:** `src/components/DatabaseBrowser.jsx` (326 lines).
- **Does:** introspect a live connection and import its tables/columns into the model
  (type mapping incl. bigint fix).
- **Missing:** browse data rows; object tree (views/procs/indexes/sequences); ER from
  live DB directly; incremental re-sync; per-object selective import.

## B. Object types (modeling audit — Phase 5)

| Object | Status | Evidence | Notes |
|---|---|---|---|
| Tables (measurements) | ✅ | seedData, TableEditor | First-class |
| Columns/fields | ✅ | `rows` | Rich flags |
| Primary key | ✅ | `pk` flag, exportUtils | Single & multi (multi → ClickHouse ORDER BY) |
| Foreign key | 🟡 | `fk = "table.col"` string | **Single-column only; no on-delete/update; no composite** |
| Unique | ✅ | `uq` | |
| Check | 🟡 | `chk` raw expression | Interpolated unescaped into DDL (see SECURITY note) |
| Not null | ✅ | `nn` | |
| Default | ✅ | `def` + `sqlDefault()` | Escaping fixed prior pass |
| Auto-increment / identity | ✅ | `ai` | Per-dialect |
| Index | 🟡 | `tag` → `CREATE INDEX` | Implicit; no composite/partial/unique-index editor |
| **Views** | ❌ | — | Not modeled |
| **Materialized views** | ❌ | — | Not modeled |
| **Triggers** | ❌ | — | Not modeled |
| **Stored procedures** | ❌ | — | Not modeled |
| **Functions** | ❌ | — | Not modeled |
| **Sequences** | ❌ | — | Not modeled |
| **Enums/domains** | ❌ | — | Not modeled |
| **Schemas/namespaces** | ❌ | — | Flat table list |

> **Biggest modeling gap:** no relational objects beyond tables/columns, and FKs are a
> stringly-typed single-column ref. This is the difference between a "diagram tool" and a
> "data modeler." DBeaver/Navicat model the full object catalog.

## C. Visual features (Phase 5)

| Feature | Status | Evidence |
|---|---|---|
| Auto layout (grid) | ✅ | `Diagram.jsx` auto-layout effect |
| Smart/force layout | ❌ | — |
| Orthogonal routing | ❌ | straight lines only |
| Relationship grouping | ❌ | — |
| Minimap | ✅ | `minimapRef`, `Diagram.jsx:749` |
| Zoom controls | ✅ | `zoomIn/Out/zoomToFit` |
| Layer management | ❌ | — |
| Diagram templates | ❌ | — |
| Color themes | ✅ | dark/light toggle (`TopNav`), per-table color swatches |

## D. Productivity features (Phase 5)

| Feature | Status | Evidence |
|---|---|---|
| Undo / redo | ✅ | SchemaContext, `App.jsx:83-96` |
| Multi-select | ✅ | TableEditor (rows); Diagram (boxes — verify) |
| Bulk edit | 🟡 | bulk **delete** only |
| Clipboard ops | ❌ | no copy/paste of objects |
| Search | ✅ | TableEditor filter; (global search ❌) |
| Replace | ❌ | — |
| Smart suggestions | 🟡 | only via AI chat, not inline |

## E. Import / export / interop

- **Export (13 generators, `exportUtils.js`):** JSON; SQL for **PostgreSQL, MySQL,
  SQLite, SQL Server, ClickHouse**; **InfluxDB** line protocol (TSDB); **CSV**; **Vector**
  config; **MongoDB**; **Neo4j Cypher**; **Redis**; **Cassandra CQL**; **MQTT**; **Docs**
  (markdown/Word via `docx`). This breadth is the product's differentiator.
- **Import:** CSV, JSON, schema JSON, SQL import, line-protocol, plus live reverse-
  engineering (4 engines). (`Modals.jsx`: importCSV/importJSON/importSchema/sqlImport/lp).
- **Missing interop:** dbml (dbdiagram), DBML/PlantUML/Mermaid, Liquibase/Flyway
  changelogs, Prisma/SQLAlchemy/TypeORM model export, OpenAPI/JSON-Schema, Avro/Protobuf.

## F. Auxiliary tools (modals, `Modals.jsx`)

| Modal | Status | Purpose |
|---|---|---|
| `validator` | ✅ | schema validation rules |
| `testdata` | ✅ | synthetic test-data generation |
| `diff` | 🟡 | schema diff + migration (5 dialects) |
| `reveng` | 🟡 | reverse-engineering import |
| `lp` | ✅ | InfluxDB line-protocol import |
| `aiAssistant` | 🟡 | AI chat (BYO key) |
| `collaboration` | 🟡 | **share-link + local versions only (not collab)** |
| `beginnerWizard` | ✅ | guided onboarding |
| `config`, `shortcuts`, `confirm`, measurement editors | ✅ | utility |

## G. Completeness scorecard

| Area | Completeness |
|---|---|
| Relational object modeling | ~35% |
| Visual diagramming | ~55% |
| Export breadth | ~95% (best-in-class) |
| Live DB connectivity | ~20% (4 of ~30 targets) |
| Reverse engineering | ~25% |
| Collaboration | ~5% |
| Enterprise/governance | ~5% |
| DB DevOps | ~20% |
| AI | ~15% |
| Performance at scale | ~30% |

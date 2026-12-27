# MODULE_REFERENCE.md — Detailed Module Documentation

Every significant file: purpose, responsibilities, interfaces, dependencies, failure modes.
Cross-refs: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`FEATURE_CATALOG.md`](FEATURE_CATALOG.md).

---

## Renderer — entry & state

### `src/main.jsx`
- **Purpose:** React root. **Responsibilities:** mount `AppErrorBoundary → AuthGate → SchemaProvider → App`.
- **Failure modes:** error boundary renders a recovery screen (reset localStorage / reload).

### `src/App.jsx`
- **Purpose:** layout + tab router (Table/Diagram/SQL/QueryBuilder/Databases), keyboard shortcuts (Ctrl+S/Z/Y, `?`, Esc), toast container. Tabs lazy-loaded via `React.lazy`.

### `src/contexts/SchemaContext.jsx`
- **Purpose:** global store + persistence. **State:** `measurements`, `rows`, `config`, UI state, undo/redo history, pending changes, theme, backendSync.
- **Public interface (`useSchema()`):** CRUD (`add/update/delete/duplicateMeasurement`, `add/update/delete/duplicate/moveRow`), `applyChanges/discardChanges`, `undo/redo`, `toast`, `loadFromServer/commitToServer/restoreServerVersion`, `setBackendSync`.
- **Persistence:** localStorage (`LS_KEYS`); optional server sync (debounced working-doc PUT, boot hydrate). **Failure:** localStorage quota → console warn; server offline → silent fallback.
- **Notes:** `migrateSchema()` runs at module load; auto-save 30s ref-guarded interval.

---

## Renderer — components (`src/components/`)

| File | Purpose | Key interfaces / notes |
|---|---|---|
| `TableEditor.jsx` | Grid edit of columns | drag-reorder (`moveRow`), multi/shift select, filter, bulk delete |
| `TableEditorTabs.jsx` | Commands/Exports grid | `EXPORT_CARDS` (15 formats), action cards (validate/testdata/diff/reveng) |
| `Diagram.jsx` | ER diagram (PLC model) | zoom/pan/minimap/auto-layout, viewport culling, rAF pan, FK edges + cardinality, PNG export, object badges |
| `SqlEditor.jsx` | Run SQL | `api.executeQuery`; results grid |
| `QueryBuilder.jsx` | Visual query | deterministic aliases, WHERE/HAVING split, FK joins; `fieldConfig` reconciled to rows |
| `DatabaseBrowser.jsx` | Live DB workbench | Split-pane layout (tree \| diagram \| right dock); per-connection tabs with introspection cache; Refresh; schema SQL export (`SqlPreviewModal`); data browser; `Diagnostics` on introspection errors; hosted `SchemaTree`, `LiveDiagram`, `AskAiPanel`, `AdvisorPanel` |
| `ConnectionManager.jsx` | Connection CRUD form (v3 overhaul) | Full create/edit/duplicate/delete/test/connect; engine list from `engines.js`; SSL/TLS toggle + verify-cert; configurable timeout; SSH tunnel fields (host/port/user/password/private-key); env-var placeholders documented; favorites/recent sections via `connectionPrefs.js`; secret fields never pre-filled (server strips them) |
| `PropertiesPanel.jsx` | Right inspector | selected field/table editing |
| `Sidebar.jsx`/`TopNav.jsx` | Nav | tab switching, apply/discard, undo/redo, theme |
| `Modals.jsx` | ~17 modals | Validator (health score+suggestions), TestData, Diff (+Flyway/Liquibase), RevEng, Measurement (objType), Import, Config, Shortcuts |
| `AIFeatures.jsx` | AI + collaboration modals (~50KB) | AIAssistantModal (chat + Generate), SQLImportModal (SQL/DBML), CollaborationModal (share/versions/export/activity + account); provider config shared via `aiProvider.loadAiConfig` |
| `AuthGate.jsx` | Auth wrapper | checks `/auth/me`; sign-in screen when `REQUIRE_AUTH` |

### `src/components/LiveDiagram.jsx` _(new in v3)_
- **Purpose:** Renders a connected database's native RelationalSchema as an interactive ER diagram — no PLC conversion, real SQL types and real FK relationships.
- **Responsibilities:** force-directed auto-layout via `erdLayout.layoutSchema`; draggable nodes with manual positions persisted per `(engine, database, schema)` in localStorage; multi-select (shift-click) and lasso (shift-drag background) with group drag; viewport culling (`visibleNodeIds`) for performance on large schemas; pan/zoom (cursor- and center-anchored); minimap; fit-to-screen; FK crow's-foot cardinality edges; optional dashed relationships; PK/FK/unique/nullable column indicators; row-count badges; type toggle; table search; schema-namespace selector; legend; grid-snap and lock-layout toggles; relationship drag-to-create (drag a column FK handle to another table → `RelationshipModal`); double-click a table → `EditTableModal`.
- **Props:** `model` (RelationalSchema), `schemaName` (initial namespace), `focusRequest`, `toast`, `connectionId`.
- **Key internal logic:** `posKey(model, schema)` generates a stable localStorage key; `overrides` map stores only manually-moved node positions so auto-layout remains valid for untouched nodes; `visibleNodeIds` set gates React render so off-screen cards are skipped entirely.
- **Dependencies:** `relationalModel.computeRelationships`, `erdLayout.{layoutSchema,edgePath,nodeId,visibleNodeIds}`, `EditTableModal`, `RelationshipModal`, `LiveDiagram.module.css`.
- **Failure modes:** empty/null `model` → empty canvas; localStorage quota on position save → silently skipped; `EditTableModal`/`RelationshipModal` apply path requires `ALLOW_DB_WRITES=1`.
- **Perf:** viewport culling is the primary optimization — rendering is O(visible tables), not O(total tables).

### `src/components/SchemaTree.jsx` _(new in v3)_
- **Purpose:** Virtualized database object explorer (Server → Database → Schema → {Tables, Views, Procedures, Functions, Triggers, Sequences, Enums, Extensions} → columns/indexes/FKs).
- **Responsibilities:** renders a flat virtual-scroll list at `ROW_H = 26px` with 8-row overscan; lazily materializes children on expand; search/filter with auto-expand of matching paths; expand-all/collapse-all; per-type icons and accent colors; right-click context menu (View data, Show in diagram, Copy SELECT/columns/name/definition).
- **Props:** `model` (RelationalSchema), `connectionName`, `onShowInDiagram(tableNode)`, `onViewData`, `toast`.
- **Key internal logic:** delegates tree construction to `schemaTree.buildTree`; `flattenTree(roots, expanded)` produces the render list; `filterTree(roots, query)` returns a filtered root set; a `containerRef` + `scrollTop` state drives the visible slice.
- **Dependencies:** `schemaTree.{buildTree,flattenTree,filterTree,allExpandableIds}`, `SchemaTree.module.css`.
- **Failure modes:** model without schemas → empty tree; clipboard copy → graceful toast on `navigator.clipboard` unavailability.

### `src/components/Diagnostics.jsx` _(new in v3)_
- **Purpose:** Renders a classified connection error in a structured panel: human title, ordered recovery hints list, and a collapsible `<details>` for the raw driver message.
- **Props:** `diagnostics` (`{ code, title, detail, hints }`), `message` (plain-string fallback). Returns `null` when both are absent.
- **Dependencies:** `Diagnostics.module.css`.
- **Notes:** Used by `DatabaseBrowser`, `AskAiPanel`, `DataModal`, and the connection test flow. Decoupled from the error classifier — it renders any object that conforms to the Diagnostics shape.

### `src/components/AskAiPanel.jsx` _(new in v3)_
- **Purpose:** Natural-language → SQL panel over the live connected database. Sends the introspected relational schema as AI prompt context, extracts the returned SQL, and lets the user run it read-only.
- **Responsibilities:** two modes — `sql` (NL→SQL) and `explain` (prose description of the DB schema); renders AI-extracted SQL in a code block; Run button executes read-only via `api.executeQuery`; results grid; Copy SQL; surfaces classified diagnostics from failed runs via `Diagnostics`.
- **Props:** `model` (RelationalSchema), `connection` (active), `schemaName`, `toast`, `onConfigureAi()`.
- **Key internal logic:** resolves provider/key/model from `aiProvider.loadAiConfig()`; refuses to run without a key (prompts `onConfigureAi`); calls `aiSql.{buildSqlMessages,buildExplainMessages}` to build the prompt, then `api.aiChat`; calls `aiSql.extractSql` to pull the code block from the reply; `isReadOnlySql` guards the Run path.
- **Dependencies:** `aiProvider.loadAiConfig`, `aiSql`, `api.aiChat/executeQuery`, `Diagnostics`, `AskAiPanel.module.css`.
- **Security:** never runs write SQL via Run; write gate is `isReadOnlySql` check client-side + server read-only default.

### `src/components/AdvisorPanel.jsx` _(new in v3)_
- **Purpose:** AI-free local schema review. Lists design findings (NO_PK, UNINDEXED_FK, MISSING_FK, ORPHAN_TABLE) with severity, detail, and a suggested SQL remediation.
- **Responsibilities:** calls `analyzeRelationalSchema` on mount/model-change; shows a summary badge (warnings + infos); per-finding Copy SQL and Apply (two-click confirm via `applyMigration`); clean-state illustration when no issues found.
- **Props:** `model` (RelationalSchema), `connectionId`, `toast`.
- **Dependencies:** `schemaAdvisor.{analyzeRelationalSchema,advisorSummary}`, `applyMigration`, `AdvisorPanel.module.css`.
- **Security:** Apply is gated by server `ALLOW_DB_WRITES=1`; the two-click confirm prevents accidental execution.

### `src/components/EditTableModal.jsx` _(new in v3)_
- **Purpose:** In-diagram table structure editor — rename table, rename/retype columns, toggle NOT NULL, add/drop columns, and optionally drop existing foreign keys. Generates a reviewable ALTER DDL migration preview; never auto-applies.
- **Props:** `table` (relational Table), `dialect` (engine key), `connectionId`, `onClose`, `toast`.
- **Key internal logic:** `columns` state carries `originalName` to distinguish renames from new columns; `useMemo` on `diffTableToDDL` + `dropForeignKeyDDL` recomputes DDL on every edit; Apply requires two-click confirm; the actual apply goes through `applyMigration` (requires `ALLOW_DB_WRITES=1`).
- **Dependencies:** `ddlGenerate.{diffTableToDDL,dropForeignKeyDDL}`, `applyMigration`, `EditTableModal.module.css` (shared by `RelationshipModal` and `SqlPreviewModal`).

### `src/components/RelationshipModal.jsx` _(new in v3)_
- **Purpose:** Confirm a new foreign key created by drag-to-connect in the ER diagram; preview `ADD CONSTRAINT` DDL; optionally apply (two-click, write-gated).
- **Props:** `fromTable`, `toTable`, `initialFromColumn`, `dialect`, `connectionId`, `onClose`, `toast`.
- **Key internal logic:** `pairs` array supports composite (multi-column) FK definitions; `foreignKeyDDL` recomputed on every pair/action change; comment-only DDL (e.g., SQLite) disables Apply.
- **Dependencies:** `ddlGenerate.foreignKeyDDL`, `applyMigration`, `EditTableModal.module.css`.

### `src/components/DataModal.jsx`
- **Purpose:** An editable data grid over a live table — browse, edit, insert, delete, import, export, chart, compare and report.
- **Props:** `{ table, connectionId, database, multi, onClose, toast, onOpenTable?, initialFilter?, connections }`. `table` is a relational-model Table (`.name`, `.schema`, `.columns[]`, `.primaryKey[]`); `initialFilter` (`{col, value, schema}`) seeds a filter when opened via FK click-through. (`engine` is still passed by parents but unused — the server handles dialect-specific quoting for the `/api/data` endpoints.)
- **Browse:** **continuous scroll**, not pages — chunks are appended as the user reaches the bottom (`CHUNK_SIZES` 25–1000, default 100; the server caps `pageSize` at 1000) and only the visible window is mounted as real `<tr>`s. `ROW_H = 26` **must** match the CSS row height because the virtual spacers are computed from it; `OVERSCAN = 8`; `MAX_BUFFER = 200000` is a hard ceiling on auto-fetching. The table is `table-layout: fixed` with an explicit `<colgroup>` (`W_CHECK 30`, `W_ROWNUM 60`, `W_ACTIONS 68`, `W_COL 180`) so geometry can't be re-derived from whichever rows happen to be mounted. Click-header sort and a per-column filter row; `buildFilters` picks `LIKE` for `TEXTISH` types and `=` otherwise, and an FK click-through forces exact `=` so navigating to key `A1` doesn't `LIKE`-match `A10`.
- **Edit:** double-click a cell → save via `api.updateRow` keyed on the primary key; FK columns get a value dropdown (`FK_OPTION_LIMIT = 200` rows pulled from the referenced table, labelled by `pickLabelColumn` — an obviously human column via `LABELISH`, else the first short string column that isn't the key); insert a blank row; per-row delete; bulk select, bulk delete and bulk set-column; a **manual-commit transaction mode** (`api.txnBegin`/`txnEnd`, rolled back on unmount).
- **Views and tools:** grid or **record form** (`RecordForm`); named saved filters and column layouts (`gridPrefs`); a column-layout popover; an aggregate/calc panel; full-cell viewer (`CellViewer`); import (`ImportDataModal`), transfer (`DataTransferModal`), mock data (`MockDataModal`), data compare (`DataCompareModal`), printable report (`ReportModal`); export to CSV / JSON / Excel / XML / Parquet with guards (`EXPORT_CONFIRM = 50000` asks before serialising, `XLS_MAX = 65000` is the legacy sheet ceiling).
- **Dependencies:** `api.{fetchRows,updateRow,insertRow,deleteRow,txnBegin,txnExec,txnEnd}`, `gridPrefs.{tableKey,loadFilters,saveFilter,deleteFilter,loadLayouts,saveLayout,deleteLayout,applyLayout}`, `exportUtils.exportRowsToExcel`, `rowExport.{rowsToXml,rowsToParquet}`, `Diagnostics`, `ImportDataModal`, `DataTransferModal`, `CellViewer`, `MockDataModal`, `DataCompareModal`, `ReportModal`, `RecordForm`, `DataModal.module.css`.
- **Failure modes:** a table with **no primary key** is read-only (editing, delete and the record form are disabled); write paths require `ALLOW_DB_WRITES=1` and surface `READ_ONLY` calmly; query failures render classified `Diagnostics`.

### `src/components/SqlPreviewModal.jsx` _(new in v3)_
- **Purpose:** Read-only SQL viewer with a Copy button. Used for full schema SQL export (`schemaToSQL`).
- **Props:** `title`, `sql`, `subtitle?`, `onClose`, `toast`.
- **Dependencies:** `EditTableModal.module.css` (shared stylesheet).

---

## Renderer — utilities (`src/utils/`) — pure, tested

| File | Purpose | Failure modes |
|---|---|---|
| `api.js` | Fetch wrapper + endpoints + token store | throws on `!ok`/`!success`; `allowFailure` option returns the full envelope for structured-error callers |
| `exportUtils.js` | SQL (5 dialects) + 8 non-SQL exporters, docs, `sqlDefault`-style escaping | returns `{error}` on empty |
| `schemaDiff.js` | `diffSchemas`, `generateMigration`, `sqlDefault`; views/routines/constraints | — |
| `introspectNormalize.js` | introspection→model, `computeDrift`, `compareIntrospections`, `mapSqlType` | invalid shape → returns false/empty |
| `migrationExport.js` | Flyway / Liquibase YAML+XML | — |
| `diagramExport.js` | DBML, Mermaid, SVG, PDF (print) | popup-blocked → `{error}` |
| `diagramImport.js` | `parseDBML` → importer shape | garbage → `[]` |
| `schemaHealth.js` | `analyzeSchema` → issues + score + suggestions | — |
| `aiSchema.js` | NL→schema prompt + `parseSchemaResponse` | throws on invalid JSON/empty |
| `engines.js` | UI engine list (labels/ports/file-based/wire) — **v3: +oracle/mongodb** | — |
| `seedData.js` | Default PLC schema | — |

### `src/utils/relationalModel.js` _(new in v3)_
- **Purpose:** Canonical native relational schema model — the shape the Database Explorer and Live ER Diagram render directly from introspection. Framework-free and pure; lives alongside the PLC model and does not replace it.
- **Responsibilities:** defines TypeScript-style JSDoc shapes (`RelationalSchema`, `Schema`, `Table`, `Column`, `ForeignKey`, `Index`, `Unique`, `Routine`, `Sequence`, `Relationship`); normalizes raw driver output; computes FK relationship graph; utility accessors.
- **Exports:**
  - `formatType(col)` — display-friendly SQL type string (e.g. `varchar(255)`, `numeric(10,2)`).
  - `buildRelationalSchema(raw, opts)` — normalizes a raw introspection payload (from any engine) into a `RelationalSchema`; accepts `opts.engine`, `opts.database`.
  - `allTables(schema)` — flat array of all tables and views across all schemas.
  - `schemaStats(schema)` — `{ tableCount, viewCount, columnCount, fkCount, schemaCount }` summary.
  - `computeRelationships(schema)` — returns `Relationship[]` edges `{ fromSchema, fromTable, fromColumn, toSchema, toTable, toColumn, constraint, onDelete, onUpdate }` used by the ERD renderer.
- **Dependencies:** none (pure).
- **Failure modes:** malformed raw input → partial/empty schema (graceful); unknown column types → `rawType` passed through unchanged.
- **Notes:** the single source of truth for the relational model; all v3 DB features depend on it.

### `src/utils/erdLayout.js` _(new in v3)_
- **Purpose:** Automatic force-directed graph layout for the Live ER Diagram. Pure and dependency-free.
- **Responsibilities:** splits the graph into connected components and force-lays only those up to `opts.maxForceNodes` (default 24) with a Fruchterman–Reingold style simulation and box-aware repulsion — a force pass on a big densely-connected component just yields a hairball, and it keeps the O(n²) work small — then rotates each component so its long axis runs horizontally (principal-axis rotation) and packs the component boxes linearly. `opts` is `{ iterations, padding = 80, gutter = 64, rowAspect = 1.6, maxForceNodes = 24, displayMode }`. Seeded deterministically by content (FNV-1a over node ids feeding mulberry32), seeded deterministic initial placement (mulberry32 PRNG seeded from node ids), and a final overlap-resolution pass; card dimension calculation.
- **Exports:**
  - `nodeId(schema, name)` — stable string id for a table node.
  - `nodeSize(table, mode = 'all')` / `visibleColumns(table, mode)` — `mode` is the ERD detail level (`all` / `keys` — PK, FK and unique only / `entity` — name only). Height capped at `MAX_VISIBLE_ROWS=18` rows; excess shown as "+N more".
  - `layoutSchema(tables, edges, opts?)` — runs simulation, returns `{ positions: Record<string,{x,y,w,h}>, bounds:{w,h} }`.
  - `edgePath(from, to, positions)` — SVG `d` path string for an FK edge between two positioned nodes.
  - `visibleNodeIds(positions, view, margin = 300)` — `view` is the viewport rect in world coordinates — set of node ids whose bounding boxes intersect the current viewport (used for render culling).
- **Key internal logic:** gravity term pulls isolated (FK-less) nodes toward the center; `k` (spring constant) sized relative to canvas area; overlap-resolution runs after the force loop to guarantee no cards overlap.
- **Dependencies:** none (pure).
- **Perf:** deterministic → same input always produces the same layout; no randomness across renders.

### `src/utils/schemaTree.js` _(new in v3)_
- **Purpose:** Converts a RelationalSchema into a navigable tree and flattens the expanded portion into a render list for virtual scrolling. Pure and dependency-free.
- **Responsibilities:** builds a tree hierarchy (Server → Database → Schema → object-type groups → objects → column/index/FK children); lazy child materialization via thunks so collapsed subtrees cost nothing; search/filter with subtree matching; expand-all id enumeration.
- **Exports:**
  - `buildTree(model, connectionName)` — returns `TreeNode[]` roots for the full schema.
  - `flattenTree(roots, expanded)` — returns the ordered flat `TreeNode[]` list for the current expand state (virtual scroll input).
  - `filterTree(roots, query)` — returns filtered roots with matching nodes auto-expanded; empty query returns original roots.
  - `allExpandableIds(roots)` — set of all node ids that have children (used by expand-all).
- **Key internal logic:** `children` on a node may be `TreeNode[]` (cheap groups) or `() => TreeNode[]` (thunk); `flattenTree` evaluates thunks on demand.
- **Dependencies:** none (pure).

### `src/utils/connectionPrefs.js` _(new in v3)_
- **Purpose:** Client-side connection UX state: favorites (starred connections) and recent-connection history. Stored in localStorage, not the server.
- **Exports:**
  - `loadFavorites()` → `Set<number>` of favorite connection ids.
  - `toggleFavorite(id)` → new `Set<number>` after toggle.
  - `isFavorite(id)` → `boolean`.
  - `loadRecent()` → `number[]` most-recent-first (max 8).
  - `pushRecent(id)` → updated recent list after recording a successful connect.
  - `pruneMissing(existingIds)` — removes stale ids from both stores (call after connection delete).
- **Dependencies:** none (pure localStorage helpers).
- **Failure modes:** localStorage unavailable or quota exceeded → silently no-ops (try/catch throughout).

### `src/utils/aiProvider.js` _(new in v3)_
- **Purpose:** Shared client-side AI provider configuration. Exposes localStorage keys and a loader so all AI features (AIFeatures modal + AskAiPanel + AdvisorPanel apply) read from the same user-configured provider/key/model.
- **Exports:**
  - `AI_PROVIDER_LS` — localStorage key for the selected provider.
  - `aiKeyLS(provider)`, `aiModelLS(provider)` — per-provider key/model localStorage keys.
  - `AI_PROVIDERS` — registry of supported providers: `anthropic`, `openai`, `gemini`, `openrouter` with labels, placeholder text, and model lists.
  - `loadAiConfig()` → `{ provider, apiKey, model }` — resolves current config, defaulting to `anthropic`.
- **Dependencies:** none (pure localStorage helpers).

### `src/utils/aiSql.js` _(new in v3)_
- **Purpose:** Natural-language → SQL helpers — schema serialization for AI prompts, message builders, SQL extraction, dialect mapping. Pure and unit-tested.
- **Exports:**
  - `dialectFor(engine)` — maps engine key to dialect label string.
  - `SQL_SYSTEM` — system prompt constant for the SQL assistant role.
  - `serializeSchemaForAI(model, opts?)` — compact token-efficient schema description: one line per table (`TABLE name (col type [flags]) \n  FK: ...`); multi-schema queries qualify names.
  - `buildSqlMessages({ question, model, schema?, engine? })` — builds the `{ system, messages }` payload for `api.aiChat`.
  - `buildExplainMessages({ model, schema? })` — explain-schema variant.
  - `extractSql(reply)` — extracts the SQL from a ` ```sql ` code block in the AI reply; returns empty string when absent.
  - `isReadOnlySql(sql)` — heuristic to gate the Run button to read-only queries.
- **Dependencies:** `relationalModel.allTables`.

### `src/utils/schemaAdvisor.js` _(new in v3)_
- **Purpose:** Local, AI-free schema review over the RelationalSchema model. Runs entirely client-side; no API key required.
- **Responsibilities:** checks: `NO_PK` (table missing a primary key), `UNINDEXED_FK` (FK column not covered by a leading index or PK prefix), `MISSING_FK` (column named `*_id` with no FK declared — inferred from name), `ORPHAN_TABLE` (not referenced by any FK and references none). Each finding includes a `severity`, `code`, `table`, `title`, `detail`, and `sql` (suggested remediation or comment-only hint).
- **Exports:**
  - `analyzeRelationalSchema(model)` → `Finding[]`.
  - `advisorSummary(findings)` → `{ total, warnings, infos }`.
- **Dependencies:** `relationalModel.{allTables,computeRelationships}`.
- **Perf/security:** fully local computation, no network round-trip, no secrets touched.

### `src/utils/ddlGenerate.js` _(new in v3)_
- **Purpose:** Diff an edited table against its original and emit ALTER DDL; also provides FK DDL helpers, full schema SQL export, data query builder, and statement splitter. Pure and unit-tested across dialects.
- **Exports:**
  - `diffTableToDDL(before, edited, dialect?)` → `string[]` ALTER statements (empty when no changes). Handles rename table, rename/retype columns (MySQL `CHANGE COLUMN`, MSSQL `sp_rename`, standard `RENAME COLUMN`), ADD COLUMN, DROP COLUMN.
  - `dropForeignKeyDDL(spec, dialect?)` → single DROP CONSTRAINT statement.
  - `diffTableToSQL(before, edited, dialect?)` → `diffTableToDDL` joined as a single string.
  - `createTableDDL(table, dialect?, opts?)` → full `CREATE TABLE` statement.
  - `schemaToSQL(model, dialect?)` → full export script: all CREATE TABLE statements + FK ALTER statements.
  - `dataQuery(table, opts?)` → dialect-aware `SELECT * FROM … LIMIT … OFFSET …` for pagination.
  - `splitStatements(sql)` → `string[]` non-empty, non-comment-only statements (used by `applyMigration`).
  - `foreignKeyDDL(spec, dialect?)` → `ADD CONSTRAINT … FOREIGN KEY … REFERENCES …` statement; falls back to a comment when SQLite (no ALTER ADD FK).
- **Dependencies:** `relationalModel.allTables`.
- **Notes:** SQLite does not support `ALTER TABLE ADD FOREIGN KEY`; `foreignKeyDDL` emits a comment in that case and `RelationshipModal` disables Apply.

### `src/utils/applyMigration.js` _(new in v3)_
- **Purpose:** Execute a migration script against a connection, statement-by-statement, with toast feedback.
- **Responsibilities:** splits SQL via `ddlGenerate.splitStatements`; calls `api.applyMigration` (which submits each statement to `/query` with `allowWrite=true`); surfaces the first failure's diagnostics via toast; returns `{ applied, ok, error? }`.
- **Exports:** `applyMigration(connectionId, sql, toast?)`.
- **Dependencies:** `api.applyMigration`, `ddlGenerate.splitStatements`.
- **Security:** requires server `ALLOW_DB_WRITES=1`; server returns 403 without it, surfaced to the caller. Never called without explicit user confirmation in the UI (two-click pattern).

### `src/utils/engines.js` _(v3: +oracle/mongodb)_
- **Purpose:** UI engine list kept in sync with server `ENGINES` map.
- **Exports:** `ENGINES` array (**20 entries** — `postgresql`, `mysql`, `mariadb`, `mssql`, `sqlite`, `duckdb`, `cockroachdb`, `yugabytedb`, `timescaledb`, `redshift`, `aurora-postgresql`, `aurora-mysql`, `synapse`, `oracle`, `mongodb`, `snowflake`, `bigquery`, `databricks`, `odbc`, `jdbc`), `ENGINE_LABELS`, `ENGINE_BY_TYPE`, `defaultPortFor(type)`, `isFileBased(type)`.
- **New in v3:** `oracle` (port 1521, wire `oracle`) and `mongodb` (port 27017, wire `mongodb`) added. `wire` field documents the underlying protocol for compatibility hints.

### `src/utils/api.js`
- **Purpose:** Fetch wrapper + endpoint registry + auth token store. **66 methods.** Beyond connections/introspection/query, the registry groups are: **data** (`fetchRows`, `updateRow`, `insertRow`, `deleteRow`, `bulkInsert`, `transferData`), **transactions** (`txnBegin`, `txnExec`, `txnEnd`), **admin** (`serverMetrics`, `listSessions`, `killSession`, `serverCatalog`, `runMaintenance`, `explainQuery`, `nativeBackup`), **history** (`listHistory`, `recordHistory`, `clearHistory`), **scripts** (`listScripts`, `saveScript`, `updateScript`, `deleteScript`), **users** (`listUsers`, `createUser`, `updateUserRole`, `resetUserPassword`, `deleteUser`), **virtual FKs** (`listVirtualFks`, `addVirtualFk`, `deleteVirtualFk`), **learn** (`learnQuery`, `sandboxGrade`, `practiceImport`, `practiceQuery`, `practiceSchema`, `practiceDelete`), plus `cancelQuery`, `searchAll`, `setComment`, `listDatabases`, `listSchemas`, `testConnectionData`.
- **Notable options:**
  - `duplicateConnection(id)` — POST `/connections/:id/duplicate`; server-side copy with re-encrypted secret.
  - `applyMigration(connectionId, statements[])` — iterates statements, POSTs each to `/query` with `allowWrite:true`, stops on first failure; returns `[{ sql, success, error?, diagnostics? }]`.
  - `allowFailure` request option — returns the full response envelope even when `success` is false, so callers can read structured `diagnostics`.
  - `allowWrite` option on `executeQuery` — sets `allowWrite:true` in the body (gated by server `ALLOW_DB_WRITES=1`).

---

## Server (`server/`)

| File | Purpose | Interfaces / security |
|---|---|---|
| `index.js` | Express app | loopback bind, localhost CORS, optional `API_TOKEN`, route mounting + `requireAuth`/`auditMutations` |
| `db.js` | SQLite (better-sqlite3) | tables: connections, schemas, schema_versions, users, sessions, audit_log; `DB_PATH` env override; idempotent migrations |
| `drivers.js` | Engine dispatch | `ENGINES`/`resolveKind`; test/exec/introspect for all engines; SSH tunnel via `withConn`; opt-in pooling; diagnostics |
| `crypto.js` | Secret encryption | AES-256-GCM, 0600 key file; `encryptSecret`/`decryptSecret`/`decryptConnSecrets` |
| `auth.js` | Sessions + RBAC | scrypt hashing, token sessions, `requireAuth`, roles, `canWrite/canAdmin` |
| `audit.js` | Audit trail | `recordAudit`, `auditMutations` middleware, `listAudit` |
| `routes/connections.js` | Connection CRUD | encrypt on write, strip secrets on read, SSL/SSH/env/duplicate support |
| `routes/query.js` | Execute SQL | read-only guard; `ALLOW_DB_WRITES` gate; `decryptConnSecrets` |
| `routes/schema.js` | Introspect | `decryptConnSecrets`; classified diagnostics on failure |
| `routes/schemas.js` | Version store | versions + mutable working doc |
| `routes/ai.js` | Anthropic proxy | server-side key preferred; model allow-list |
| `routes/auth.js` | register/login/logout/me | first user → owner |
| `routes/audit.js` | Audit listing | owner-gated when auth on |

### `server/drivers.js` _(major v3 rewrite)_
- **Purpose:** Engine dispatch layer — maps connection definitions to test/exec/introspect implementations for all **20** supported engines.
- **Responsibilities:**
  - **`withConn(rawConn, fn)`** — resolves `${ENV_VAR}` placeholders via `connEnv.resolveConnEnv`, then routes through an SSH tunnel (`sshTunnel.openTunnel`) when `sshEnabled` is true, closing the tunnel in `finally`; falls back to direct call when SSH is off. Centralizes env-resolution + tunnel for test/exec/introspect paths.
  - **`ENGINES` map** — **20 entries**, matching `src/utils/engines.js`. Six engines dispatch to lazily-imported sibling modules (`./drivers/{odbc,jdbc,duckdb,snowflake,bigquery,databricks}.js`); MongoDB query execution lives in `./drivers/mongoQuery.js` rather than living inline. `withConn` routes through `sshTunnel.openTunnel` **or** `proxyTunnel.openProxyTunnel` when `proxyEnabled(conn)`, closing the tunnel in `finally` either way. Also exported but previously undocumented: `registerCancel(token, engine, cancel)` / `cancelQuery(token)`, `executeTransaction(rawConn, statements)`, `openTxnSession(rawConn)` / `txnExec` / `txnEnd`. Each entry: `{ kind, dialect, label, defaultPort }`. `resolveKind(type)` returns the wire-protocol kind.
  - **`testConnection(conn)`** — uses `withConn`; returns `{ success, diagnostics? }` (never throws to the route layer).
  - **`executeQuery(conn, sql, opts)`** — uses `withConn`; opts: `{ readOnly, allowWrite }`. Session-level read-only enforced at driver level; `ALLOW_DB_WRITES=1` must be set server-side to allow writes.
  - **`introspectSchema(conn)`** — uses `withConn`; delegates to engine-specific introspector, normalizes output via `buildRelationalSchema`.
  - **SQLite introspection** (fully verified): composite FKs, ON DELETE/UPDATE rules, UNIQUE constraints, view definitions, autoincrement, row counts, schema namespacing.
  - **Postgres introspection** (unit-tested, live-unverified): multi-schema, set-based catalog queries (`pg_class`/`pg_constraint`/`pg_index`/`pg_enum`/`pg_extension`); no N+1; discovers all user schemas, composite FKs + cascade rules, uniques, indexes, sequences, materialized views, row-count estimates, autoincrement, enums, extensions; mapper in `introspectPg.mapPostgresCatalog`.
  - **MySQL introspection** (unit-tested): enriched — FK cascade rules + composite grouping, uniques, row counts, schema tag, autoincrement.
  - **SQL Server introspection** (unit-tested): rewritten to set-based `sys.*` multi-schema queries; composite FK + rules, uniques, indexes, identity, row counts; shares `mapCatalog` alias from `introspectPg`.
  - **Oracle introspection** (live-unverified): lazy `oracledb`; `USER_*` catalog → shared mapper; returns `DRIVER_MISSING` diagnostic when package absent.
  - **MongoDB introspection** (live-unverified): lazy `mongodb`; samples documents → `introspectMongo.inferMongoSchema`; returns `DRIVER_MISSING` when package absent.
  - **Pooling (opt-in):** when `conn.pooled` is set, `acquirePool` from `pool.js` caches a `pg.Pool`/`mysql2` pool by `poolKey`; auto-reconnect comes for free from the pool. Default per-request path is unchanged.
  - All errors are passed through `classifyConnectionError` and returned as `{ success: false, diagnostics }`.
- **Dependencies:** `connectionErrors.js`, `introspectPg.js`, `introspectMongo.js`, `connEnv.js`, `sshTunnel.js`, `pool.js`, `relationalModel.buildRelationalSchema` (via inline import or direct call).
- **Security:** reads `ALLOW_DB_WRITES` env var; read-only enforced at both driver and route layer; SSH/SSL config never logged; driver packages for Oracle/MongoDB/SSH lazy-loaded so the server starts without them.
- **Caveats:** Postgres/MySQL/MSSQL/Oracle/MongoDB/SSH/pooling live paths are unit-tested with fixtures but not run against real servers in the build environment.

### `server/db.js` _(v3: new columns)_
- **Purpose:** SQLite metadata store (better-sqlite3). Provides `getDb()` which opens/initializes the database and runs idempotent `ALTER TABLE ADD COLUMN` migrations on boot.
- **v3 additions to the `connections` table:**
  - `ssl INTEGER DEFAULT 0` — SSL/TLS enabled flag.
  - `ssl_reject_unauthorized INTEGER DEFAULT 0` — verify server certificate.
  - `timeout INTEGER DEFAULT 0` — connection timeout in seconds (0 = driver default).
  - `ssh_enabled INTEGER DEFAULT 0`, `ssh_host TEXT`, `ssh_port INTEGER DEFAULT 22`, `ssh_user TEXT`, `ssh_password TEXT`, `ssh_private_key TEXT` — SSH bastion tunnel fields. SSH secret columns are encrypted at rest.
- **Notes:** `CHECK (type IN (...))` constraint from older installs is detected and the table is rebuilt without it (allows new engine types to be stored). Each `ALTER TABLE ADD COLUMN` is wrapped in its own try/catch so partially-migrated installs self-heal.

### `server/crypto.js` _(v3: +decryptConnSecrets)_
- **Purpose:** AES-256-GCM encryption for secrets stored in the connections table. Key persisted to a 0600 file (`server/data/secret.key`); protects against reading `connections.db` without the key file.
- **Exports:**
  - `encryptSecret(plain)` → `"enc:v1:<iv>:<tag>:<ciphertext>"` (hex); returns `''` for blank/falsy.
  - `decryptSecret(stored)` → plaintext; legacy plaintext values (no prefix) are returned as-is.
  - `decryptConnSecrets(conn)` _(new in v3)_ → decrypts `password`, `ssh_password`, and `ssh_private_key` fields on a connection row in-place before handing it to a driver. Used by `routes/connections.js`, `routes/query.js`, and `routes/schema.js`.
- **Failure modes:** tampered ciphertext → `decryptSecret` returns `''` (decipher final throws, caught); missing key file → auto-generated on first run.

### `server/routes/connections.js` _(v3 overhaul)_
- **Purpose:** Connection CRUD REST API.
- **v3 changes:**
  - **GET /connections** — strips `password`, `ssh_password`, `ssh_private_key` from all rows; returns `hasPassword` and `hasSshSecret` booleans instead.
  - **POST /connections** — accepts `ssl`, `sslRejectUnauthorized`, `timeout`, `sshEnabled`, `sshHost`, `sshPort`, `sshUser`, `sshPassword`, `sshPrivateKey`; encrypts all secret fields; validates type against `ENGINES`.
  - **PUT /connections/:id** — preserves existing encrypted secrets when the client sends blank (blank-means-unchanged semantics); updates all SSL/SSH fields.
  - **POST /connections/:id/duplicate** _(new)_ — copies the connection row server-side (including the encrypted secret) with name `"{name} (copy)"`; returns the new id.
  - **POST /connections/test/:id** — decrypts secrets via `decryptConnSecrets` before testing; returns classified `diagnostics` on failure.
- **Security:** secrets never returned to the client in any response; type validated against `ENGINES` allow-list on write; `decryptConnSecrets` used only server-side before driver calls.

### `server/routes/query.js` _(v3: decryptConnSecrets, allowWrite)_
- **Purpose:** Execute arbitrary SQL against a saved connection.
- **v3 changes:** calls `decryptConnSecrets` before handing the connection to `drivers.executeQuery`; respects `allowWrite` body field (passed through to the driver's `opts`); returns classified `diagnostics` on failure.

### `server/routes/schema.js` _(v3: decryptConnSecrets)_
- **Purpose:** Introspect a saved connection and return a `RelationalSchema`.
- **v3 changes:** calls `decryptConnSecrets` before introspection; returns classified `diagnostics` on failure (so `DatabaseBrowser` can render `Diagnostics` instead of a raw error string).

### `server/connectionErrors.js` _(new in v3)_
- **Purpose:** Map raw driver error strings to actionable classified diagnostics. Pure and dependency-free.
- **Responsibilities:** pattern-matches the error `message` string against known driver error patterns; returns a `Diagnostics` object `{ code, title, detail, hints[] }` with ordered, concrete recovery suggestions.
- **Exports:** `classifyConnectionError(error, conn?)` → `Diagnostics`.
- **Error codes and their triggers:**
  | Code | Trigger patterns |
  |---|---|
  | `DRIVER_MISSING` | "Cannot find module/package", "ERR_MODULE_NOT_FOUND", ESM "Cannot find package", "requires X to be installed" |
  | `FILE_NOT_FOUND` | SQLite: "unable to open database", "ENOENT", "no such file" |
  | `READ_ONLY` | "readonly", "read-only", "attempt to write" |
  | `AUTH_FAILED` | "password authentication failed", "ER_ACCESS_DENIED_ERROR", "Login failed" |
  | `CONN_REFUSED` | "ECONNREFUSED" |
  | `DNS_FAILURE` | "ENOTFOUND", "getaddrinfo" |
  | `TIMEOUT` | "ETIMEDOUT", "connection timed out", "connect timeout" |
  | `HOST_UNREACHABLE` | "EHOSTUNREACH", "ENETUNREACH" |
  | `SSL_REQUIRED` | "SSL required", "must use SSL" |
  | `SSL_ERROR` | "certificate verify failed", "self signed certificate", "SSL SYSCALL" |
  | `DB_NOT_FOUND` | "does not exist" / "unknown database" / "database … not found" |
  | `PERMISSION_DENIED` | "permission denied", "insufficient privilege" |
  | `SQL_ERROR` | "syntax error", "no such table", "column does not exist" |
  | `UNKNOWN` | fallback |
- **Notes:** `DRIVER_MISSING` extracts the package name from the error message when available (e.g., `ssh2`, `oracledb`, `mongodb`) so the hint names the exact `npm install` command.

### `server/introspectPg.js` _(new in v3)_
- **Purpose:** Postgres catalog row sets → RelationalSchema table/column/constraint data. Engine-agnostic given consistent row shapes — also used by SQL Server (`sys.*` queries produce the same shapes).
- **Exports:**
  - `normPgAction(action)` — normalizes referential action strings; treats "NO ACTION" as `null`.
  - `mapPostgresCatalog(sets)` / alias `mapCatalog` — accepts `{ tables, columns, pks, fks, uniques, indexes, sequences, enums }` row arrays; returns normalized table map keyed by `"schema table"`. Used by `drivers.js` for both Postgres and SQL Server introspection paths.
- **Dependencies:** none (pure mapper).
- **Security/perf notes:** pure function, no I/O; fully unit-testable without a live database; the SQL that produces the row sets is in `drivers.js` (multi-schema set-based catalog queries).

### `server/introspectMongo.js` _(new in v3)_
- **Purpose:** Infer a relational-ish schema from sampled MongoDB documents (metadata only). Pure function; the sampling is done by the driver and passed in.
- **Exports:** `inferMongoSchema(collections, dbName?)` — maps collections to "tables", infers field types (`bsonType`) and nullability from the sample. Returns a shape compatible with `RelationalSchema` (engine `'mongodb'`, schema = dbName, no FK edges).
- **Dependencies:** none (pure).
- **Caveats:** inferred types reflect the sample; sparse fields appear nullable; nested documents shown as `object`; arrays as `array`. Live path unverified (requires `mongodb` npm package installed on server).

### `server/connEnv.js` _(new in v3)_
- **Purpose:** Resolve `${ENV_VAR}` placeholders in connection fields at connect time. Pure (env passed in).
- **Exports:** `resolveConnEnv(conn, env?)` → copy of `conn` with `host`, `database`, `username`, `password`, `filepath`, and `port` fields substituted. Unresolved placeholders are left unchanged.
- **Dependencies:** none (pure).
- **Security:** substitution runs server-side at connect time only — env vars are never stored or logged. Allows secrets/hosts to live in the server's process environment rather than the database.

### `server/sshTunnel.js` _(new in v3)_
- **Purpose:** Optional SSH tunnel for database connections. Pure config builder + lazy-loaded tunnel opener.
- **Exports:**
  - `sshEnabled(conn)` → boolean — checks `sshEnabled` / `ssh_enabled` (camelCase or snake_case).
  - `buildTunnelConfig(conn)` → `ssh2` client config object (pure; unit-tested); uses `sshPrivateKey` or `sshPassword` for auth.
  - `openTunnel(conn)` → `Promise<{ host: '127.0.0.1', port: number, close: () => void }>` — lazy-imports `ssh2`, opens a TCP forward server on a random local port, resolves with the local endpoint. The caller must call `close()` in `finally`.
- **Dependencies:** `net` (Node built-in); `ssh2` (lazy dynamic import — `DRIVER_MISSING` when absent).
- **Failure modes:** `ssh2` absent → `openTunnel` throws with a "Cannot find package" message → `withConn` catches it and returns `{ success: false }` which `classifyConnectionError` maps to `DRIVER_MISSING`. Live path unverified.

### `server/pool.js` _(new in v3)_
- **Purpose:** Opt-in connection pooling with idle eviction. A keyed registry caches one pool per logical connection (by `type|host|port|database|username`).
- **Exports:**
  - `poolKey(conn)` → stable string key (non-secret fields only).
  - `acquirePool(key, factory, opts?)` → cached pool (creates via `factory()` on first access); resets an idle timer (`idleMs`, default 5 min) on each access; evicts + calls `onEvict` (e.g., `pool.end()`) when idle.
  - `poolCount()` → number of live pools (diagnostics/tests).
  - `clearPools()` → close + clear all (shutdown and tests).
- **Dependencies:** none (pure registry; actual pg.Pool/mysql pool objects created by callers in `drivers.js`).
- **Caveats:** opt-in only (`conn.pooled` flag); default per-request path unchanged. Live pool path unverified without live DB servers. `idleTimer.unref()` prevents the timer from keeping the Node process alive.

---

## Electron (`electron/`)
- `main.js` — window + forks API; `sandbox:true`, CSP (prod), nav/window-open guards. `preload.js` — `contextBridge` (`electronAPI`).

---

## Build / tooling
- `vite.config.js` (dev proxy `/api`→3042), `vitest.config.js` (jsdom component tests), `eslint.config.js` (browser + node overrides, incl. `react/jsx-no-undef`), `scripts/` (18 entries incl. `benchmark/` perf harness), `test/` (`node --test`, **566 tests over 72 files**; plus 5 `vitest` files, 37 tests).

---

## Renderer — components (`src/components/`) — additional entries

### `src/components/LiveTableEditor.jsx`
- **Purpose:** Edit the **real** tables of a live database — the Database lane of the Table Editor tab. Picks a saved connection + database, introspects it, shows real columns and SQL types, edits them, previews the generated DDL, applies it.
- **Responsibilities:** connection + database pickers (`api.getConnections`, `api.listDatabases`, auto-skips maintenance DBs via `SYSTEM_DB_RE`); per-table draft editing (rename table, rename/retype columns, NOT NULL, add/drop, new tables); a pending-change badge per table; live DDL preview; destructive-statement detection; statement-by-statement apply with a results strip; four sub-tabs (`schema` | `info` | `commands` | `guide`) and two schema views (`table` | `columns`).
- **Key internal logic:** every async result is guarded by a `seq` ref and every piece of view state is *key-tagged by derivation* rather than reset with a synchronous setState in an effect. Async loads carry `loadKey` (which embeds the refresh nonce) so a stale introspection can never paint; user drafts carry `connKey`, so **Refresh keeps drafts** and only a real connection/database switch discards them (and asks first). `toDraft(t)` mirrors `EditTableModal`'s column shape (`originalName` distinguishes a rename from a new column); `countChanges` deliberately counts only what `diffTableToDDL` actually emits, so the badge never promises DDL that isn't generated (PK/DEFAULT are display-only on existing tables). `dotColor(name)` hashes a stable sidebar colour per table. `TYPES_BY_WIRE` supplies the per-engine `<datalist>` — a shortcut, never a whitelist.
- **Apply flow:** `window.confirm` naming the target and listing any destructive statements → `confirmProduction(conn, …)` second gate → each statement through `api.executeQuery(…, { allowWrite: true })`, stopping on the first failure. Anything that landed triggers a re-introspection even on partial failure, so the grid can never describe a schema that no longer exists (and Apply cannot replay committed statements). Only the applied table's draft is cleared.
- **Dependencies:** `api`, `environment.confirmProduction`, `SchemaContext.useSchema`, `relationalModel.{buildRelationalSchema,isSystemSchema}`, `ddlGenerate.{diffTableToDDL,createTableDDL,splitStatements}`, `engines.{ENGINE_BY_TYPE,ENGINE_LABELS}`, `Diagnostics`, `LiveDbTabs.{LiveInfoView,LiveCommandsView}`, `UserGuide`, `LiveColumnGrid`, `LiveProperties`, `DataModal`, `LiveTableEditor.module.css` + `TableEditorTabs.module.css`.
- **Failure modes:** no saved connections → guided empty state; introspection failure → `Diagnostics`; a `READ_ONLY` apply failure is reported as a calm inline strip (the server's default mode), **not** an error toast; views are locked against structural edit.

### `src/components/LiveColumnGrid.jsx`
- **Purpose:** Every column in the database in one flat, editable, searchable grid — the "where is that column" view, as opposed to the per-table editor's "what is in this table".
- **Responsibilities:** one row per column across every table; inline edit of name/type/nullable; drop/undrop; jump to the owning table; a counts status bar (tables, views, PK, FK, nullable, pending); free-text search over table + column + type + FK label; a **type-conflict** chip — one column name carrying different types in different tables — with a conflicts-only filter.
- **Props:** `tables` (`[{ id, label, schema, isNew, isView, draft, original }]`), `onSetCol(tableId, colIndex, key, value)`, `onDropCol(tableId, colIndex, dropped)`, `onOpenTable(tableId)`, `pending` (`{ [tableId]: number }`), `typeOptions` (datalist suggestions), `fkLabel(originalTable, columnName)`, `onSelect`, `selected`, `properties` (rendered as the right rail).
- **Key internal logic:** edits write through the **same draft map** as the per-table editor, so the DDL generator, pending badges and apply flow are all unchanged — a column edited here is applied from its own table.
- **Dependencies:** `LiveColumnGrid.module.css`. Covered by `test/ui/LiveColumnGrid.test.jsx`.
- **Failure modes:** views and dropped columns render locked; empty filter result → "No columns match."

### `src/components/LiveProperties.jsx`
- **Purpose:** The Database lane's properties rail — select a column or table, see everything about it over real SQL metadata.
- **Responsibilities:** for a column: type, nullability, default, "renamed from", pending DROP, key/constraint flags (PK / FK / UNIQUE / AUTO-INCREMENT), the FK target as a clickable link, `ON DELETE`/`ON UPDATE`, participating indexes, comment. For a table: kind, column/row counts, primary key (warns when absent — rows are then read-only in the grid), FK/index/unique/check counts, an FK reference list, comment.
- **Props:** `table` (introspected relational Table or null), `column` (draft column or null), `onOpenTable(tableName)`.
- **Dependencies:** `LiveProperties.module.css`.
- **Notes:** **Read-only by design** — editing happens in the grid, which owns the draft and the DDL; a second editing path to the same change would be a second source of truth. The `Row` sub-component is hoisted to module scope so it doesn't remount on every render.

### `src/components/LiveDbTabs.jsx`
- **Purpose:** The Info and Commands tabs for the **database** lane — live-schema counterparts of the PLC editor's tabs, so both lanes have the same structure.
- **Public interface:** `LiveInfoView({ model, connection })` and `LiveCommandsView({ model, connection, toast })`.
- **`LiveInfoView`:** stat tiles derived from the introspected model (user schemas, tables, views, columns, PK/FK/index/check counts, nullable vs NOT NULL, unique, auto-increment, total rows and how many are known), a metadata card, a capped DDL preview of the widest table, a type-distribution bar chart (top 5 types), biggest/widest table lists, and a no-PK table list. Unique counting reads UNIQUE **constraints** as well as the per-column `isUnique` flag, because some drivers (SQLite) only report the constraint — counting the flag alone read 0 there.
- **`LiveCommandsView`:** ~35 export cards in five groups — **Schema (SQL)** (5 dialects via `schemaToSQL`), **Documentation** (HTML docs, Markdown dictionary, SQL dump), **Diagrams** (DBML, Mermaid, PlantUML), **ORM & code** (Prisma, TypeScript, Drizzle, Zod, Sequelize, TypeORM, Knex, SQLAlchemy, Django, Pydantic, Alembic, Java JPA, Go GORM, EF Core, ActiveRecord, Ecto), **Contracts & data** (JSON Schema, OpenAPI, GraphQL, Avro, Protobuf).
- **Key internal logic:** SQL/docs/dump generators consume the relational model natively; every other format goes through `relationalToModel()`, which carries the true SQL type on `sqlType` so a live database exports honest types rather than PLC registers. Imports reach for the **pure generators** in `utils/formats/*` (not the barrel's download wrappers) because these cards name their own files. `Stat` is at module scope to avoid remounting each tile.
- **Dependencies:** `ddlGenerate.schemaToSQL`, `dbDocsGenerate.downloadDbDocs`, `sqlDumpExport.downloadSqlDump`, `formats/fromRelational.relationalToModel`, `relationalModel.isSystemSchema`, `formats/{dbml,erdText,ormModels,jsonSchema,webCodegen,backendModels,dataFormats,nodeOrms,polyglotOrms}`, `TableEditorTabs.module.css`.
- **Failure modes:** every export is wrapped in a `guard()` that toasts `"<label> failed: <message>"` instead of throwing; the SQL dump reports rows/tables on success.

### `src/components/RecordForm.jsx`
- **Purpose:** One record at a time in a designed data-entry form — the shape data entry actually takes, next to the grid's "what is in this table".
- **Responsibilities:** first/prev/next/last record navigation with an "N of M" counter; per-field controls chosen from the layout spec; save (changed columns only), insert, delete; a **form designer** (relabel, change control, half/full width, hide, reorder) with save-as-name / reset; a saved-form picker per scope.
- **Props:** `columns`, `rows`, `index`, `onIndex(i)`, `onSave(changes) → Promise<boolean>`, `onInsert(values) → Promise<boolean>`, `onDelete()`, `canEdit` (false when the table has no primary key), `fkOptions` (`{ [col]: [{value,label}] }`), `scope` (storage key: connection + schema + table), `busy`, `toast`.
- **Key internal logic:** the working form is `null` = "the default derived from the table"; a stored form is run through `reconcileForm` so dropped columns disappear and new columns appear rather than being silently uneditable. Values shown are the unsaved draft where one exists, else the record; saving coerces through `coerceValue`.
- **Dependencies:** `formLayout.{CONTROLS,WIDTHS,defaultForm,reconcileForm,moveField,patchField,coerceValue,displayValue,loadForms,saveForm,deleteForm}`, `RecordForm.module.css`. Covered by `test/ui/RecordForm.test.jsx`.
- **Failure modes:** no primary key → `canEdit` false, form is read-only; empty table → "No records. Use **New**…".

### `src/components/ReportModal.jsx`
- **Purpose:** Report designer — turn query or table results into a printable, self-contained report.
- **Responsibilities:** title + notes; column selection; table or **labels** layout; group-by with per-group counts and subtotals; per-column aggregates (sum/avg/min/max/count); page size (A4/Letter/A5) and orientation; a barcode column (Code 128 / Code 39 / EAN-13 / UPC-A / ITF-14 / QR); live preview capped at `PREVIEW_CAP = 500` rows; print and download.
- **Props:** `title`, `columns` (`string[]`), `rows` (`object[]`), `onClose` (also bound to Esc + backdrop).
- **Key internal logic:** QR encoding is asynchronous and the report builder is not, so every distinct QR value is pre-rendered into `qrCache` (lazy `import('qrcode')`) and the builder just looks them up; linear symbologies come from `barcode.barcodeSvg` synchronously. The on-screen preview holds a stable `previewStamp`; print/export take a fresh one.
- **Dependencies:** `reportBuild.{buildReportHtml,reportFileName,cellText,AGGREGATES,PAGE_SIZES}`, `barcode.{barcodeSvg,SYMBOLOGIES}`, lazy `qrcode`, `ReportModal.module.css`.
- **Failure modes:** an unencodable barcode value degrades to `—` for that row rather than failing the report (see `reportBuild.buildReportHtml`).

### `src/components/DashboardView.jsx`
- **Purpose:** Live server-health and maintenance dashboard for a connection.
- **Responsibilities:** polls `api.serverMetrics` on an interval (paused while the tab is hidden) into a rolling ≤60-point history; stat tiles with sparklines (connections, transactions/s, cache hit, size, uptime); custom saved metric queries rendered through `ResultChart`; per-engine maintenance actions (VACUUM / VACUUM ANALYZE / ANALYZE / REINDEX / OPTIMIZE) with a table picker where the action requires one.
- **Props:** `connection`, `toast`.
- **Key internal logic:** an `epochRef` guards every async callback (bumped on connection change and unmount) so a late response never sets state on a stale view; health state is *tagged* with `${connId}|${db}` and reset by derivation rather than a synchronous setState in an effect. TPS is derived client-side from successive transaction counts. The `MAINTENANCE` map's `action` strings must match the server's per-engine whitelist exactly (`server/routes/admin.js`), and `needsTable` actions stay disabled until a table is picked.
- **Dependencies:** `api.{serverMetrics,runMaintenance,executeQuery,introspectSchema}`, `environment.confirmProduction`, `engines.ENGINE_BY_TYPE`, `relationalModel.{buildRelationalSchema,isSystemSchema}`, `ResultChart`, `DashboardView.module.css`.
- **Failure modes:** engines without a metrics collector return `UNSUPPORTED` → a calm empty state, not an error; a permission-denied system view nulls that one field instead of sinking the snapshot; maintenance requires `ALLOW_DB_WRITES=1` (403 `READ_ONLY` surfaced inline) and passes `confirmProduction` first.

### `src/components/RelationalQueryBuilder.jsx`
- **Purpose:** Visual query builder over a **live** database (the relational counterpart of `QueryBuilder.jsx`, which builds against the PLC model).
- **Responsibilities:** pick connection → database → tables; column selection with aggregates (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `COUNT DISTINCT`); joins (`INNER`/`LEFT`/`RIGHT`/`FULL`) with FK-derived **join suggestions**; WHERE/HAVING conditions over 12 operators; GROUP BY / ORDER BY / LIMIT; generated SQL with copy; run read-only and render results (capped at `MAX_GRID_ROWS = 200`).
- **Key internal logic:** SQL generation is delegated entirely to `queryBuild.buildQuerySQL(spec, dialect)` so quoting and dialect rules live in one tested place; `suggestJoins` proposes edges from real foreign keys and `sameEdge` hides suggestions already accepted in either direction. Alias/column pairs are encoded as JSON in `<select>` values because column names may contain dots.
- **Dependencies:** `SchemaContext.useSchema`, `api`, `relationalModel.{buildRelationalSchema,isSystemSchema}`, `queryBuild.{buildQuerySQL,suggestJoins}`, `environment.confirmProduction`, `Diagnostics`, `RelationalQueryBuilder.module.css`.
- **Security:** every result value is rendered as a React child (never `dangerouslySetInnerHTML`); writes go through `confirmProduction`.

### `src/components/SchemaCompareModal.jsx`
- **Purpose:** Compare the schemas of two live connections and generate the migration DDL that makes **target** match **source** (DBeaver-style schema sync).
- **Responsibilities:** pick source/target connection + database + schema; introspect both; render added / removed / changed tables and columns with old → new text; generate the sync script; copy or apply it statement-by-statement with per-statement results; swap sides.
- **Props:** `open`, `onClose`, `connections`, `activeConnection`, `toast`. Mounted through a thin wrapper that returns `null` when closed, so the dialog's state resets per open.
- **Dependencies:** `api`, `relationalModel.{buildRelationalSchema,isSystemSchema}`, `schemaCompare.{compareSchemas,syncDDL}`, `Diagnostics`, `SchemaCompareModal.module.css`.
- **Failure modes:** either introspection failing renders `Diagnostics`; apply requires `ALLOW_DB_WRITES=1`.

### `src/components/DataCompareModal.jsx`
- **Purpose:** Compare the **rows** of two tables (same or different connections) and generate the INSERT/UPDATE/DELETE script that syncs them.
- **Responsibilities:** fetch up to `CAP = 5000` rows per side, key on the primary key, classify each row as added / missing / changed / identical, render the diff (capped at `LIST_CAP = 1000` entries so a huge diff can't lock the DOM), emit dialect-correct sync SQL, copy or run it.
- **Key internal logic:** `dialectOf(type)` collapses an engine string to one of the four quoting families; `quoteIdent` escapes the dialect's own quote char; **`sqlLiteral` is the single value path** — nulls become `NULL`, only finite numbers go in bare, booleans become `TRUE/FALSE` (or `1/0` on mysql/sqlite/mssql), objects become quoted JSON, everything else is single-quoted with `''` doubling (and `\\` doubling on the mysql family, which treats backslash as an escape unless `NO_BACKSLASH_ESCAPES`). The module carries an inline self-check for the postgres dialect.
- **Dependencies:** `api`, `DataCompareModal.module.css`.
- **Caveats:** `ponytail:` capped compare — only the first `CAP` rows per side are examined.

### `src/components/DataTransferModal.jsx`
- **Purpose:** Copy rows from a source table into a target table on the same or a different connection.
- **Responsibilities:** pick target connection → database (`api.listDatabases`) → table (`api.introspectSchema` → `buildRelationalSchema`) → map source columns to target columns (auto-matched by normalised name) → optional truncate-first and row limit → `api.transferData` → copied-count result.
- **Props:** `connections`, `sourceConnectionId`, `sourceDatabase`, `sourceTable` (object or string), `sourceColumns` (Column[] or string[]), `onClose`, `toast`.
- **Key internal logic:** `norm()` lower-cases and strips spaces/underscores/hyphens so `customer_id` auto-maps to `CustomerID`; string source columns are normalised to objects so the mapper has one shape.
- **Dependencies:** `api.{listDatabases,introspectSchema,transferData}`, `relationalModel.{buildRelationalSchema,allTables}`, `DataTransferModal.module.css`.
- **Security:** the transfer itself runs server-side through `POST /api/data/transfer` with parameterized inserts; it requires `ALLOW_DB_WRITES=1`.

### `src/components/ImportDataModal.jsx`
- **Purpose:** Load a CSV or JSON file into a live table.
- **Responsibilities:** file pick → parse → `PREVIEW_ROWS = 20` preview grid → map file columns to table columns (auto-matched by normalised name) → insert in `CHUNK = 1000`-row batches via `api.bulkInsert` with a progress bar and a per-chunk error report.
- **Key internal logic:** `parseCSV` is a hand-written state machine handling quoted fields, embedded commas and newlines, and `""` escapes; CR is dropped outside quotes so CRLF and LF files parse identically. `coerce()` turns objects into JSON strings so every value is acceptable to a parameterized insert.
- **Dependencies:** `api.bulkInsert`, `ImportDataModal.module.css`.
- **Failure modes:** a failing chunk stops the run and reports which rows landed; no dependency is added for parsing (no PapaParse).

### `src/components/MockDataModal.jsx`
- **Purpose:** Generate realistic mock rows for a table and optionally insert them.
- **Responsibilities:** per-column generator selection (Auto, plus name/email/company/city/country/lorem/uuid/int/decimal/date/datetime/boolean/sequence/constant) inferred from column name and SQL type; row count up to `MAX_ROWS = 100000`; a `PREVIEW_ROWS = 5` preview; insert through `api.bulkInsert`.
- **Key internal logic:** dependency-free wordlists (`FIRST`, `LAST`, `COMPANY_A/B`, `WORDS`, `CITIES`, `COUNTRIES`, `EMAIL_DOMAINS`) — no faker dependency; `uuidv4()` prefers `crypto.randomUUID` with a manual fallback; `NULL_PCT = 0.08` nulls are applied **only** to `Auto` on nullable columns.
- **Dependencies:** `api.bulkInsert`, `MockDataModal.module.css`.
- **Security:** requires `ALLOW_DB_WRITES=1`; the confirm step names the target table and row count.

### `src/components/DataDictionaryModal.jsx`
- **Purpose:** Dataedo-style data dictionary editor — table and column descriptions for a live database.
- **Responsibilities:** left rail is a searchable table list (a dot marks any table carrying a description); right pane holds the table description plus a per-column description grid; save writes to the live database first (`COMMENT ON` via `api.setComment`) and falls back to the local overlay on `UNSUPPORTED` or any failure, so **text is never lost**.
- **Props:** `open`, `onClose`, `connection`, `tables` (normalized model tables), `toast`.
- **Key internal logic:** keyed remount (`key={connection?.id}`) resets all editing state per connection; an in-memory `applied` record tracks values successfully written this session so fields read as clean even though the introspected `tables` prop is stale; drafts are held in the same overlay shape and switching tables confirms first.
- **Dependencies:** `api.setComment`, `descriptions.{loadOverlay,saveOverlay,setTableDescription,setColumnDescription,clearDescription}`, `DataDictionaryModal.module.css`.

### `src/components/CellViewer.jsx`
- **Purpose:** Full-value viewer for one grid cell — the escape hatch for content a 180px column cannot show.
- **Responsibilities:** detects and renders JSON (pretty-printed), XML, images, and spatial geometry; plain text otherwise; copy to clipboard with a confirmation tick; character/byte counts.
- **Key internal logic:** `sniffImage` accepts a `data:image/…` URI or a bare base64 string whose first bytes carry a PNG / JPEG / GIF magic header (12 base64 chars → 9 bytes, no padding needed) and always returns a data-URI safe for `<img src>`. Geometry goes through `geometry.parseGeometry` → `geometryToSvg`, composed as real SVG elements.
- **Dependencies:** `geometry.{parseGeometry,geometryToSvg}`, `CellViewer.module.css`.
- **Security:** every helper only builds strings that are rendered as React children (textContent) or set as an `<img src>` data-URI — **no `eval`, no `new Function`, no `innerHTML`/`dangerouslySetInnerHTML` anywhere** in the module.

### `src/components/ResultChart.jsx`
- **Purpose:** Chart a result set — bar, line, area or pie — as hand-built SVG.
- **Responsibilities:** auto-detects which columns are numeric (a column is numeric when ≥80% of up to 50 sampled non-null values parse as numbers), lets the user pick category and value columns and the chart type, renders axes, gridlines, labels and a legend inside a fixed `760×340` viewBox with margins, and truncates beyond `CAP = 50` categories with an inline note.
- **Props:** result `fields` / `rows` plus the chart-type selection (rendered inline).
- **Key internal logic:** `toNum` strips thousands separators and rejects booleans; all geometry is computed in SVG user units and scaled responsively, so there is no charting dependency.
- **Dependencies:** `ResultChart.module.css`. Covered by `test/ui/ResultChart.test.jsx`.
- **Failure modes:** no numeric column → an explanatory empty state rather than a blank chart.

### `src/components/SessionMonitor.jsx`
- **Purpose:** List active server-side sessions and running queries for a live connection, with per-row termination.
- **Responsibilities:** polls `api.listSessions` every `AUTO_REFRESH_MS = 3000` (toggleable), shows pid / user / database / client / state / duration / query, tints rows by state (`idle in transaction`, locks and waits warn), and kills a session via `api.killSession` behind a confirm.
- **Props:** `connectionId`, `engine`, `onClose` (Esc + backdrop bound).
- **Key internal logic:** `fmtDuration` renders sub-second values with two decimals and longer ones as `h m s`; `stateClass` maps a driver's state string to a tint.
- **Dependencies:** `api.{listSessions,killSession}`, `SessionMonitor.module.css`.
- **Failure modes:** `isUnsupported(engine)` (SQLite and other single-user/file engines) renders a dedicated empty state instead of an error.

### `src/components/ServerInfoModal.jsx`
- **Purpose:** Read-only DB-admin catalog views (PostgreSQL) in one tabbed modal.
- **Responsibilities:** five tabs — `roles`, `extensions`, `tablespaces`, `locks`, `settings` — each fetched from `api.serverCatalog(connectionId, kind)`; manual refresh; a generic grid whose columns come from the first row's keys, so it is robust to driver field-shape differences.
- **Props:** `connectionId`, `onClose`.
- **Dependencies:** `api.serverCatalog`, `ServerInfoModal.module.css`.
- **Failure modes:** non-PostgreSQL engines get the server's `UNSUPPORTED` envelope, surfaced as the inline error line.

### `src/components/SearchAllModal.jsx`
- **Purpose:** Full-text search across every text column of every table on a live connection (DBeaver's "search in tables").
- **Responsibilities:** submit a term to `api.searchAll`, group hits by table, show the matching row with the search term highlighted, report how many tables were searched and skipped, and open a table's data grid at the hit.
- **Props:** `connectionId`, `database`, `onOpenTable(table, filter)`, `onClose` (Esc + backdrop bound).
- **Key internal logic:** `highlight(text, term, cls)` splits on a case-insensitive match and returns React children with `<mark>` elements — never `dangerouslySetInnerHTML`, so cell content stays escaped and the search term cannot inject markup.
- **Dependencies:** `api.searchAll`, `SearchAllModal.module.css`.
- **Failure modes:** engines outside PostgreSQL/MySQL/SQLite return the server's `UNSUPPORTED` diagnostics, rendered as a calm "not supported yet" state.

### `src/components/UserAdminModal.jsx`
- **Purpose:** Manage application users and their roles.
- **Responsibilities:** list users (id / username / role / created_at) with the valid role set from the backend; create a user (`MIN_PASSWORD = 8`); change a role; reset a password; delete a user behind a confirm.
- **Props:** `open`, `onClose` (Esc + backdrop bound).
- **Dependencies:** `api.{listUsers,createUser,updateUserRole,resetUserPassword,deleteUser}`, `UserAdminModal.module.css`.
- **Notes:** all calls use `allowFailure` envelopes, so every response is checked for `res.success` and `res.error` is shown inline rather than relying on a throw. Server-side the routes require an admin/owner session when `REQUIRE_AUTH=1`.

### `src/components/AiExplainModal.jsx`
- **Purpose:** Explain a given SQL statement in plain English through the app's AI proxy.
- **Responsibilities:** builds the prompt with `aiSql.buildQueryExplainMessages({ sql, engine })`, calls `api.aiChat`, renders the reply with copy and re-run; prompts for configuration when no key is stored.
- **Props:** `sql`, `engine`, `onClose` (Esc + backdrop bound).
- **Key internal logic:** a `reqRef` request id plus a `mounted` ref discard superseded and post-unmount responses; the reply is read as `res.content || res.text`, mirroring `AskAiPanel`.
- **Dependencies:** `api.aiChat`, `aiProvider.{loadAiConfig,AI_PROVIDERS}`, `aiSql.buildQueryExplainMessages`, `AiExplainModal.module.css`.
- **Failure modes:** empty SQL or missing API key disables the run; an empty reply reports "No explanation returned. Try again."

### `src/components/DiagramTabs.jsx`
- **Purpose:** The Diagram perspective for both worlds — live database ERD or PLC register model.
- **Responsibilities:** a lane switch (`Database ERD` | `PLC model (InfluxDB)`) that renders `LiveDiagram` or `Diagram`; when the DB lane is active it resolves the active connection, introspects it and builds the relational model, with refresh and `Diagnostics` on failure.
- **Key internal logic:** the lane lives in `SchemaContext` (`editorLane`) and is **shared with the Table Editor**, so switching in one place is not undone by the other; it defaults to `db` when a connection is active. This fixes the split where clicking the Diagram tab with a database connected showed the PLC model.
- **Dependencies:** `SchemaContext.useSchema`, `api`, `relationalModel.buildRelationalSchema`, `engines.ENGINES`, `Diagram`, `LiveDiagram`, `Diagnostics`, `DiagramTabs.module.css`.

### `src/components/CommandPalette.jsx`
- **Purpose:** Global command palette / "search everywhere" — `Ctrl`/`Cmd`+`K`.
- **Responsibilities:** a memoized registry of tab navigations, modal openers and actions (apply, discard, undo, redo, theme) plus one jump entry per measurement/table; fuzzy filtering; full keyboard drive (↑/↓, Enter, Esc) with scroll-into-view.
- **Key internal logic:** ranking is delegated to the pure `commandFilter.filterCommands`, which scores `label` at full weight and `hint` at 0.6.
- **Dependencies:** `SchemaContext.useSchema`, `commandFilter.filterCommands`.

### `src/components/FeatureMapModal.jsx`
- **Purpose:** The whole workbench in one searchable list — every capability with the exact path to reach it.
- **Responsibilities:** renders `FEATURE_GROUPS` grouped by area with a live search box, an "N of TOTAL" counter, and a jump button that switches to the perspective holding the feature.
- **Props:** `onClose` (Esc + backdrop bound).
- **Dependencies:** `featureCatalog.{FEATURE_GROUPS,FEATURE_COUNT,searchFeatures}`, `SchemaContext.setActiveTab`, `FeatureMapModal.module.css`.
- **Notes:** exists because a feature nobody can find does not exist — the tool had grown past what its own toolbars could advertise.

### `src/components/Tour.jsx`
- **Purpose:** Dependency-free guided product tour.
- **Responsibilities:** a dimmed scrim with a spotlight cut-out around the current step's target element and an adjacent tooltip card (prev / next / finish / skip); a step with no target renders a centred card and no spotlight.
- **Props:** `steps` (`[{ target?, title, body }]`), `onFinish`, `onSkip`.
- **Key internal logic:** positioning is **imperative** through refs (`GAP = 12`, `PAD = 6`, `MARGIN = 12`, `SCRIM = rgba(0,0,0,0.55)`), so scroll/resize repositioning costs no React re-render — only a step change re-renders the card content. Off-screen targets are scrolled into view before measuring.
- **Dependencies:** `Tour.module.css`.
- **Failure modes:** a selector that matches nothing degrades to the centred-card form rather than throwing.

### `src/components/SqlCheatSheet.jsx`
- **Purpose:** Static SQL quick reference, shown under Learn → Reference.
- **Responsibilities:** a data-driven `GROUPS` map (querying rows, aggregates & grouping, joining tables, changing data, table & schema DDL, …), each a list of `[description, snippet]` pairs, so the markup stays one small render.
- **Dependencies:** `SqlCheatSheet.module.css`.

### `src/components/editMeasurement.js`
- **Purpose:** One-line handoff used by `Sidebar` to tell `MeasurementModal` (in `Modals.jsx`) which measurement to edit.
- **Public interface:** `setEditMeasurementId(id)` — writes `window.__editMeasurementId`.
- **Notes:** `window.__editMeasurementId` stays the single store because `Diagram.jsx` and `PropertiesPanel.jsx` also assign it directly.

---

## Renderer — Learn feature components

### `src/components/LearnPanel.jsx`
- **Purpose:** The Learn perspective — the whole SQL curriculum, concepts, quizzes, walkthroughs, review, practice and reference in one panel.
- **Responsibilities:** merges three lesson modules into one curriculum and orders it by `TRACK_ORDER` (`Foundations`, `Beginner`, `Querying`, `Intermediate`, `Aggregation`, `Relationships`, `Advanced`, `Design`, `Operations`, `Hands-on`); runs a learner's SQL against the read-only teaching DB (`api.learnQuery`) or, for write lessons, the disposable sandbox (`api.sandboxGrade`); grades with `checkResult.compareResults`; staged hints then the solution; per-track quizzes; concept explainers with interactive visuals; walkthroughs; review queue; practice-on-your-own-data; achievements; cheat sheet and user guide.
- **Persistence:** three localStorage keys — `bbf_learn_progress` (completed lesson ids), `bbf_quiz_results` (per-track results), `bbf_learn_review` (lesson ids answered wrong) — plus export/import/merge via `progressIO`.
- **Key internal logic:** the learn data modules are imported as namespaces and read as `mod.x || mod.default || []`, so a named or default export both work and a shape surprise cannot crash the panel. Concepts are the original explainers plus `deepConcepts`; a concept with an entry in `conceptVisuals` gets its interactive visual, otherwise it renders text-only.
- **Dependencies:** `api.{learnQuery,sandboxGrade,aiChat}`, `learn/{lessons,lessonsFoundations,lessonsAdvanced,concepts,conceptsDeep,checkResult,quizzes,walkthroughs,reviewQueue,progressIO}`, `conceptVisuals`, `QuizView`, `AchievementsPanel`, `WalkthroughView`, `ReviewView`, `PracticeView`, `UserGuide`, `SqlCheatSheet`, `AiExplainModal`, `LearnPanel.module.css`.
- **Failure modes:** localStorage unavailable → progress is in-memory only (every read/write is try/catch'd); a lesson whose SQL rots fails `test/lessonsSql.test.mjs` rather than the student.

### `src/components/PracticeView.jsx`
- **Purpose:** "Practice on your own data" — upload a SQLite file and run graded, read-only tasks against it.
- **Responsibilities:** file upload (`MAX_UPLOAD_BYTES = 64MB` client guard) via `api.practiceImport`; schema browse via `api.practiceSchema`; auto-generated tasks from `learn/practiceTasks.generatePracticeTasks`; run + grade with `checkResult.compareResults`; results grid capped at `MAX_GRID_ROWS = 200`; delete the uploaded DB.
- **Key internal logic:** the practice id is remembered in `localStorage` under `bbf_practice_id` so a reload keeps the uploaded database; `generatePracticeTasks` is resolved defensively (`default || named || noop`) so a shape surprise can't crash the panel.
- **Dependencies:** `api.{practiceImport,practiceQuery,practiceSchema,practiceDelete}`, `learn/checkResult.compareResults`, `learn/practiceTasks`, `PracticeView.module.css`.
- **Security:** the server opens every uploaded file `{ readonly: true }` and accepts only `SELECT`/`WITH`, so a practice DB can never be written.

### `src/components/QuizView.jsx`
- **Purpose:** Interactive multiple-choice quiz for one track.
- **Props:** `quiz` (`{ track, title, questions:[{ id, q, options, answer, explain }] }`), `savedResult` (prior result, for a "last score" badge), `onComplete(track, result)`.
- **Responsibilities:** radio selection per question, an answered counter, submit (locks the answers), per-question correct/incorrect marking with the explanation revealed, a pass/fail badge, and retake.
- **Dependencies:** `learn/quizScore.scoreQuiz`, `QuizView.module.css`.
- **Security/notes:** all values render as React children → XSS-safe. Question `id`s must be unique within a quiz or the options share one radio group.

### `src/components/ReviewView.jsx`
- **Purpose:** Resurface what the learner got wrong so they can re-practice it.
- **Props:** `missedLessons` (`[{id,title,track}]`), `missedQuestions` (`[{track, question}]`), `onPractice(id)`.
- **Responsibilities:** lists missed lessons with a jump-back button; re-asks missed quiz questions and scores the attempt locally; an all-caught-up empty state; reset.
- **Key internal logic:** answers are keyed by `${track}:${question.id}:${index}` so radio groups never collide across tracks.
- **Dependencies:** `ReviewView.module.css`. Covered by `test/ui/ReviewView.test.jsx`.
- **Notes:** self-test only — re-answering here is deliberately **not** persisted.

### `src/components/WalkthroughView.jsx`
- **Purpose:** Guided "build one query" walkthroughs — a query assembled one clause at a time so the learner watches it grow.
- **Responsibilities:** step navigation with the explanation and the step's complete runnable SQL, run against the teaching DB (`api.learnQuery`), a results grid capped at `MAX_ROWS = 50`, and a completion state.
- **Key internal logic:** `DiffedSql` highlights lines not present (trimmed) in the previous step's SQL — the walkthrough pattern is "same query plus one more clause", so a line-level set diff emphasises the change without a real diff algorithm (`ponytail:` line-set heuristic; swap for a token diff only if steps start rewriting lines in place).
- **Dependencies:** `api.learnQuery`, `learn/walkthroughs`, `WalkthroughView.module.css`.

### `src/components/AchievementsPanel.jsx`
- **Purpose:** Progress, badges and a printable certificate for the Learn curriculum.
- **Responsibilities:** per-track completion bars (`TRACKS` mirrors `LearnPanel`'s order), tier badges by total lessons complete (`SQL Novice` at 5, `SQL Adept` at 20, `SQL Master` at all), locked/unlocked states, progress export/import, and a printable "SQL Mastery Certificate".
- **Key internal logic:** `normalizeProgress` accepts a `Set`, an array of ids, `{id: true}` or `{index: id}`, so it survives every shape the panel has ever stored. `certificateHtml(total, dateStr)` is a self-contained document whose only dynamic values (a number and a date) are HTML-escaped, so a stray value can never inject markup.
- **Dependencies:** `AchievementsPanel.module.css`. Covered by `test/ui/AchievementsPanel.test.jsx`.

### `src/components/conceptVisuals/`
- **Purpose:** Interactive visual explainers for the Learn concepts, keyed by concept id. A concept without an entry here simply renders text-only.
- **`index.js`** — exports the `conceptVisuals` registry: `{ joins, keys, indexes, normalization, transactions }`.
- **`KeysVisual.jsx`** — a `users`/`orders` pair with SVG connectors drawn between primary and foreign key rows. Geometry is fixed arithmetic (`TITLE_H`/`HEAD_H`/`ROW_H`/`GAP_W`), never measured from the DOM, so it renders identically in tests and in print.
- **`JoinsVisual.jsx`** — switches between `INNER`/`LEFT`/`RIGHT`/`FULL` over the same small dataset (order 103 is a deliberate orphan and user "Cy" has no orders), showing exactly which rows drop out and where NULLs appear, with a caption per join type.
- **`IndexesVisual.jsx`** — animates a full scan against a binary search over 16 sorted values (`STEP_MS = 180`), probing every index up to the target versus only the midpoints; makes the cost difference visible rather than asserted.
- **`NormalizationVisual.jsx`** — steps a messy table through normalization stages, highlighting duplicated cells red and newly-extracted rows as new, so 1NF/2NF/3NF is watched rather than defined.
- **`TransactionsVisual.jsx`** — a $30 transfer between two balances with explicit `BEGIN` / debit / credit / `COMMIT` / `ROLLBACK` controls, a pending-vs-committed split, a rolling log, and an invariant check that the total stays 150.
- **Dependencies:** one CSS module each; no external libraries. All five are pure presentational components with local state only.

---

## Renderer — utilities (`src/utils/`) — additional entries

### `src/utils/environment.js`
- **Purpose:** Per-connection environment marking with DBeaver-style production guards.
- **Exports:** `ENVIRONMENTS` (`''` Unmarked, `dev`, `staging`, `production` with labels and short tags), `envOf(conn)`, `isProduction(conn)`, `confirmProduction(conn, action, extra?)`.
- **Key internal logic:** the tag is advisory metadata — it changes nothing about how a statement executes. `confirmProduction` returns `true` immediately for unmarked/dev/staging connections and, for production, requires the user to **type the connection name** via `window.prompt`; only an exact trimmed match proceeds.
- **Dependencies:** none (pure apart from `window.prompt`).
- **Notes:** unmarked/dev/staging are deliberately **not** interrupted — over-prompting trains people to click through, which is how the guard stops working. Callers: `LiveTableEditor`, `DashboardView`, `RelationalQueryBuilder`, `SqlEditor`.

### `src/utils/gridPrefs.js`
- **Purpose:** Per-table data-grid preferences — saved filters and named column layouts. Per-user look-at-it state, so localStorage rather than the server store.
- **Exports:** `tableKey(connectionId, schema, table)`, `namedStore(key, build)`, `loadFilters/saveFilter/deleteFilter(scope, …)`, `loadLayouts/saveLayout/deleteLayout(scope, …)`, `applyLayout(columns, layout)`.
- **Key internal logic:** the scope key joins connection id + schema + table with ASCII unit separator (`\x1F`), which cannot occur in an identifier, so no two tables can collide into one key. `upsert` replaces a name case-insensitively (newest edit wins). A filter set stores the applied filters **plus** the sort, because "my open tickets, newest first" is one thought. Layouts store column **names**, so a schema change is survivable: unknown names drop out and new columns appear at the end rather than vanishing behind a stale layout; hiding every column is treated as no layout at all.
- **Dependencies:** none (pure apart from two storage calls, so the merge rules are unit-testable — `test/gridPrefs.test.mjs`).
- **Failure modes:** a blank name is refused (an unnamed filter can never be recalled); localStorage quota/unavailability silently no-ops.

### `src/utils/formLayout.js`
- **Purpose:** Data-entry form specs for a table (Valentina's Forms Editor class) — which column, what it is called on screen, which control edits it, how wide it sits.
- **Exports:** `CONTROLS` (`text`, `textarea`, `number`, `checkbox`, `date`, `datetime`, `select`), `WIDTHS` (`half`, `full`), `inferControl(column)`, `humanLabel(name)`, `defaultForm(columns)`, `reconcileForm(form, columns)`, `moveField(form, col, delta)`, `patchField(form, col, patch)`, `coerceValue(field, raw, column)`, `displayValue(field, value)`, `loadForms`/`saveForm`/`deleteForm`.
- **Key internal logic:** `inferControl` matches longest-concept-first (`timestamp` must not read as `time`; `smallint` is still an int), makes an FK a `select`, and treats a `varchar` over 255 as a paragraph — but **bare `TEXT` is not**, because SQLite declares every string column `TEXT` and assuming prose would turn a whole form into text areas. `humanLabel` sentence-cases `customer_id`/`customerId` to "Customer id" while leaving all-caps words alone (ISBN, VAT, URL). `coerceValue` returns a real boolean for a checkbox, a real number for a number field, and `null` (not `''`) for a blank in a nullable column. `displayValue` slices values into the formats `<input type=date>`/`datetime-local` actually accept.
- **Dependencies:** `gridPrefs.namedStore` (under key `bbf_form_layouts`) — so form storage is not a third copy of the same logic.
- **Notes:** every table has a usable form before anyone designs one; designing is an edit of that default, not a blank page. `reconcileForm` keeps a saved form honest against the current columns. Tested by `test/formLayout.test.mjs`.

### `src/utils/reportBuild.js`
- **Purpose:** A report spec → one self-contained, printable HTML document.
- **Exports:** `AGGREGATES` (`''`, `sum`, `avg`, `min`, `max`, `count`), `PAGE_SIZES` (`A4`, `Letter`, `A5`), `escapeHtml(v)`, `cellText(v)`, `aggregate(kind, rows, col)`, `groupRows(rows, col)`, `buildReportHtml(spec)`, `reportFileName(title)`.
- **Spec:** `{ title, notes, columns[], rows[], layout, groupBy, aggregates, page:{size,orientation}, barcode:{col,svgFor}, stamp }`. `layout` is `'table'` (grid, with group headers, per-group subtotals and a grand total) or `'labels'` (one definition-list card per row).
- **Key internal logic:** fully pure — no DOM, no fetches, and **no clock of its own** (the caller passes `stamp`), so output is reproducible and unit-testable. `barcode.svgFor` is injected by the caller, which is why this file needs no encoder and why asynchronous QR still works. `aggregate('count')` counts rows that actually **have** a value (100 rows with 3 filled in reports 3, not 100); `num()` tolerates thousands separators. Every asset is inline, because a printed report that needs the network prints blank on the day it matters. `@page` size/orientation and `@media print` rules (`thead` as a table header group, no page-break inside a row) come from `REPORT_CSS`.
- **Failure modes:** an unencodable barcode value is caught per row and rendered as `—` rather than taking the report down.
- **Dependencies:** none. Tested by `test/reportBuild.test.mjs`.

### `src/utils/barcode.js`
- **Purpose:** Barcode symbols as SVG source, for printed reports and labels.
- **Exports:** `SYMBOLOGIES` (`CODE128`, `CODE39`, `EAN13`, `UPC`, `ITF14`, `QR`), `barcodeBits(value, format)` → `{ bits, text }` (`"1"` is a bar, `"0"` a space), `bitsToSvg(bits, opts)`, `barcodeSvg(value, format, opts)`.
- **Key internal logic:** encoding comes from **JsBarcode's object renderer**, which returns raw module bits and needs no DOM — its SVG renderer measures text through a canvas, which both drags in a canvas dependency and can't be tested outside a browser. JsBarcode reports invalid input through its `valid` callback rather than by throwing, so `barcodeBits` installs that callback and raises `"<value>" is not a valid <format> value.` — an unchecked call would silently render nothing. `bitsToSvg` emits one `<rect>` per **run** of bars, not per module, which matters in a 500-row report; width is expressed in modules scaled by `moduleWidth` because a scanner cares about the ratio, not the pixel size.
- **Dependencies:** `jsbarcode`.
- **Failure modes:** `barcodeSvg(value, 'QR')` throws by design — QR is asynchronous and library-backed (`qrcode`), so callers render it themselves rather than have this pretend to be synchronous.
- **Tests:** `test/barcode.test.mjs`.

### `src/utils/rowExport.js`
- **Purpose:** Result rows → XML and Parquet — the two formats a data platform expects and a spreadsheet can't give you. (CSV/JSON/Excel live in `exportUtils.js`.)
- **Exports:** `xmlName(name)`, `rowsToXml(columns, rows, opts?)`, `columnType(values)`, `rowsToParquet(columns, rows)` → `ArrayBuffer`.
- **Key internal logic:** `xmlName` produces a legal XML element name (no leading digit, no reserved `xml` prefix) and is reused for Parquet column names. `rowsToXml` strips the control characters XML 1.0 cannot carry (a single illegal byte makes a parser reject the whole document) and writes a null cell as `<col xsi:nil="true"/>` so "no value" and "empty string" survive the round trip. `columnType` decides **one** Parquet type per column: a SQL result set can hold a number in one row and text in another, so anything genuinely mixed falls back to text — a readable file beats a faithful crash; int widens to double or bigint where those are the only disagreement. `toType` converts `int`/`bigint` to `BigInt` because the writer refuses a plain number for `INT64`.
- **Dependencies:** `hyparquet-writer`.
- **Failure modes:** `rowsToParquet` throws `"Nothing to export — no columns."` on an empty column list. Both builders are pure and return strings/bytes; downloading is the caller's job, so they test without a DOM (`test/rowExport.test.mjs`).

### `src/utils/geometry.js`
- **Purpose:** Read a spatial column and turn it into something you can look at.
- **Exports:** `parseWkt(text)`, `parseGeometry(value)`, `isGeometry(value)`, `geometryToSvg(geometry, { size, padding })`.
- **Responsibilities:** accepts all three shapes a driver hands back — **WKB hex** (what PostGIS returns from a plain `SELECT`, optionally EWKB with an SRID), **WKT/EWKT** (`POINT(1 2)`, `SRID=4326;POINT(1 2)`), and **GeoJSON** (from `ST_AsGeoJSON` or a JSON column) — normalises all of them to a GeoJSON geometry, then flattens it to SVG path data.
- **Key internal logic:** `hexToBytes` rejects anything that isn't clean, even-length hex (tolerating a leading `\x`); the WKB `reader` re-reads the byte order per geometry as the spec allows, and decodes the EWKB high-bit flags for Z (`0x80000000`), M (`0x40000000`) and SRID (`0x20000000`). `GEOM_TYPES` covers Point through GeometryCollection.
- **Dependencies:** none (pure).
- **Security:** no DOM and no `innerHTML` — the viewer composes real SVG elements from the returned path strings, so nothing here can inject markup. Tested by `test/geometry.test.mjs`.

### `src/utils/erdSvg.js`
- **Purpose:** A schema as a standalone SVG diagram, for generated documentation.
- **Exports:** `buildSchemaSvg(tables, rels = [], opts = {})` → SVG string.
- **Key internal logic:** pure — model in, SVG out. Geometry comes from the same `erdLayout.layoutSchema` the screen uses, so the printed diagram matches the interactive one; colours are **literal** (`C.paper`, `C.cardFill`, `C.pk`, `C.fk`, …) rather than CSS custom properties, because documentation is read on white paper years later and must render without a DOM. Card metrics are `HEADER_H = 26`, `ROW_H = 18`, `MAX_ROWS = 14`; `colMarker` renders PK/FK/UQ anchors matching the on-screen legend; `connector(a, b)` draws an orthogonal path entering from the nearer sides. Every table name is a link target so the diagram and the table list in the docs agree.
- **Dependencies:** `erdLayout.{layoutSchema,nodeId}`.
- **Notes:** the live ERD's own export path is separate — it resolves CSS variables and reuses on-screen positions, which is right for exporting what you're looking at and wrong for generated docs. Tested by `test/erdSvg.test.mjs`.

### `src/utils/dbDocsGenerate.js`
- **Purpose:** Self-contained interactive HTML documentation for a live database (Dataedo / SchemaSpy class).
- **Exports:** `escapeHtml(v)`, `anchorId(schema, name)`, `analyzeDocs(tables)`, `generateDbHtmlDocs(model, meta)`, `downloadDbDocs(model, meta)`; default export is `generateDbHtmlDocs`.
- **Responsibilities:** turns a `RelationalSchema` into **one** standalone HTML string — inline CSS, a small inline vanilla-JS sidebar filter, an embedded ER diagram, no external assets — so the output can be saved, emailed, hosted or printed to PDF from the browser. `analyzeDocs` is the SchemaSpy-parity anomaly analysis (kept exported so it stays unit-testable) and is rendered as the trailing ANALYSIS section.
- **`meta`:** `{ connectionName|name, database, engine, generatedAt, includeSystem, overlay }`. `overlay` is the local descriptions dictionary from `descriptions.js`; **overlay descriptions win over live database comments**.
- **Dependencies:** `erdSvg.buildSchemaSvg`, `relationalModel.computeRelationships`.
- **Notes:** `downloadDbDocs` is the only DOM-touching function (Blob + `.html` download); everything else is pure. Tested by `test/dbDocsGenerate.test.mjs`.

### `src/utils/sqlDumpExport.js`
- **Purpose:** Portable, binary-free SQL backup/dump for a **live** database — a single self-contained `.sql` script that recreates an introspected database from scratch, with no native tooling (no `pg_dump`/`mysqldump`/`sqlcmd`).
- **Exports:** `generateSqlDump(model, rowsByTable = {}, opts = {})` (pure string), `downloadSqlDump(connectionId, model, opts = {})` (fetches rows, builds, downloads), `downloadSchemaOnlySql(model, opts = {})`; default export is `generateSqlDump`.
- **Key internal logic:** **load-order safety** — foreign keys are emitted *after* all tables and data as trailing `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY`, so inserting a child before its parent can never violate a constraint. SQLite cannot `ALTER … ADD FOREIGN KEY`, so there FKs are inlined into `CREATE TABLE` and the whole script is wrapped in `PRAGMA foreign_keys = OFF/ON`. `generateSqlDump` never reads the clock — the caller passes `opts.generatedAt` (epoch ms / `Date` / ISO string); only the two download helpers touch the DOM and default it to `Date.now()`.
- **Dependencies:** `api` (row fetching, in the download helpers only).
- **Notes:** the whole dump is built in JS from the relational model plus rows the workbench already has, so it runs anywhere the app runs — browser, Electron, headless. The vendor-tool alternative is `server/routes/backup.js`.

### `src/utils/sqlDumpParser.js`
- **Purpose:** Pure, dependency-free SQL-dump parser that **recovers foreign keys** (and primary keys, uniques, checks) from real `CREATE TABLE` dumps — PostgreSQL / MySQL / SQL Server / generic.
- **Exports:** `parseSqlDump(sql)` → `{ tables: [{ name, schema, columns:[{name,type,nullable,default,isPk,isUnique,isAutoIncrement}], primaryKey:[], foreignKeys:[{columns,refSchema,refTable,refColumns,onDelete,onUpdate}], uniques:[{columns}], checks:[{definition}] }] }`; default export is `parseSqlDump`.
- **Key internal logic:** a proper depth- and quote-aware scanner. It replaces an older reverse-engineer path that regex-matched `CREATE TABLE` and split the body on bare commas — which shattered `numeric(10,2)` into two pieces and explicitly dropped `PRIMARY`/`FOREIGN`/`CONSTRAINT` lines, so **every relationship was lost**. `TYPE_CONT` continues multi-word types (`DOUBLE PRECISION`, `INT UNSIGNED`); `CONSTRAINT_KW` recognises a table-level constraint at the head of a body definition.
- **Dependencies:** none — framework-free and side-effect-free, so it is unit-testable in Node and reusable on either side of the wire.

### `src/utils/schemaCompare.js`
- **Purpose:** Diff two normalized schemas and build the sync migration.
- **Exports:** `compareSchemas(sourceTables, targetTables)` → structural diff; `syncDDL(diff, dialect = 'postgresql', opts = {})` → the script that makes **target** look like **source**.
- **Key internal logic:** `TYPE_ALIASES` folds common cross-dialect spellings of the same type (`integer`/`int4`/`serial` → `int`, `character varying` → `varchar`, `decimal` → `numeric`, `double precision` → `float8`, …) and `normalizeType` canonicalises `'character varying (50)'` to `varchar(50)`, so a cosmetic spelling difference is not reported as a change.
- **Dependencies:** `ddlGenerate.{createTableDDL,createIndexDDL,foreignKeyDDL,dropForeignKeyDDL}` — the DDL builders are reused rather than duplicated.
- **Notes:** pure and dependency-free otherwise; inputs are arrays of normalized model tables (`relationalModel` shape). Tested by `test/schemaCompare.test.mjs`. Consumed by `SchemaCompareModal`.

### `src/utils/queryBuild.js`
- **Purpose:** Visual query builder → dialect-correct, read-only `SELECT`.
- **Exports:** `buildQuerySQL(spec, dialect)` (throws on an invalid spec), `buildWriteSQL(spec, dialect, mode)`, `suggestJoins(tables, modelTables)`.
- **Key internal logic:** `dialectKey` collapses any engine label to a family (`mysql`, `mssql`, `sqlite`, `oracle`, else the pg-wire family covering redshift/cockroach/yugabyte/timescale/aurora). Quoting mirrors `sqlDumpExport.js`: `"x"` (pg/sqlite/oracle), `` `x` `` (mysql family), `[x]` (mssql). String values double single quotes everywhere **and** double backslashes on the mysql family, where backslash is an escape character unless `NO_BACKSLASH_ESCAPES` — the same lesson as `DataCompareModal.sqlLiteral`.
- **Notes:** output is deliberately human-readable (this app is also a teaching tool) — select items one per line, and `FROM`/`JOIN`/`WHERE`/`GROUP BY`/`ORDER BY`/`LIMIT` each on their own line.
- **Dependencies:** none (pure). Tested by `test/queryBuild.test.mjs`.

### `src/utils/sqlFormat.js`
- **Purpose:** Dependency-free SQL pretty-printer.
- **Exports:** `formatSql(sql, opts = {})`; also the default export.
- **Responsibilities:** uppercases SQL keywords, puts major clauses on their own lines, indents the select list and boolean conditions, and normalises whitespace — while preserving string literals (`'…'` with `''` escapes), comments (`--` line and block), and quoted identifiers (`"…"`, `` `…` ``) **exactly**, never uppercased or reflowed inside them.
- **Key internal logic:** **idempotent by construction** — every run first masks literals/comments, then collapses all whitespace to single spaces, so re-formatting already-formatted SQL canonicalises to the same intermediate form and yields identical output (the transform only inserts/removes whitespace and changes keyword case, both erased by the canonical step, and never adds or drops other tokens). Masking uses private-use-area sentinels rather than NUL/`\x01`, so it can never collide with real SQL and never trips ESLint's `no-control-regex`. `KEYWORDS` deliberately excludes ambiguous common column names (`name`, `status`, `value`, `type`, …) so identifiers stay intact; clause leads are matched longest-first so `LEFT JOIN` beats `JOIN`.
- **Dependencies:** none. Tested by `test/sqlFormat.test.mjs`.

### `src/utils/featureCatalog.js`
- **Purpose:** Every capability in the workbench, and exactly where it is — the single list behind the in-app Feature map.
- **Exports:** `FEATURE_GROUPS` (grouped `{ id, title, blurb, items:[{ name, path, tab?, note? }] }`), `FEATURE_COUNT` (derived), `searchFeatures(query)`.
- **Notes:** written as data so it can be searched, counted and kept honest — **if something is listed here it must be reachable by the path given**. The optional `tab` lets the Feature map jump straight to the perspective holding the feature. Groups cover Connect, Explore the schema, and the rest of the workbench.
- **Dependencies:** none. Tested by `test/featureCatalog.test.mjs`, which is what keeps the paths from rotting.

### `src/utils/descriptions.js`
- **Purpose:** Local data-dictionary overlay — table and column descriptions for engines that can't store comments, and a never-lose-text fallback for those that can.
- **Overlay shape:** `{ tables: { [tableName]: { description?: string, columns: { [columnName]: string } } } }`. Keys are case-sensitive, exactly as displayed.
- **Exports:** `loadOverlay(connectionId)`, `saveOverlay(connectionId, overlay)`, `setTableDescription(overlay, table, text)`, `setColumnDescription(overlay, table, column, text)`, `clearDescription(overlay, table, column)`.
- **Key internal logic:** stored per connection under `bbf_dict_<connectionId>`; the three mutators are **immutable** (return a new overlay) so React state updates cleanly.
- **Failure modes:** corrupt or missing storage → an empty overlay; `saveOverlay` is best-effort (quota / private-mode failures ignored).
- **Dependencies:** none. Tested by `test/descriptions.test.mjs`.

### `src/utils/commandFilter.js`
- **Purpose:** Pure fuzzy matching for the command palette / "search everywhere".
- **Exports:** `fuzzyScore(text, query)`, `filterCommands(commands, query)`.
- **Key internal logic:** subsequence match (query characters appear in order) with a light relevance score — prefix 100, word-boundary 80, substring 60, subsequence ~30 with a small length penalty, 0 for no match. `filterCommands` scores each command's `label` at full weight and its `hint` at 0.6, then filters and sorts descending.
- **Dependencies:** none. Tested by `test/commandFilter.test.mjs`.

---

## Renderer — schema formats (`src/utils/formats/`)

The exporters and importers behind the schema-builder export menu and the reverse-engineer flow. Every generator is pure and unit-tested; the barrel adds the download wrappers.

### `src/utils/formats/index.js`
- **Purpose:** Barrel for the format exporters/importers.
- **Exports:** download wrappers `exportPlantUML`, `exportPrisma`, `exportTypeScript`, `exportSQLAlchemy`, `exportDjango`, `exportJSONSchema`, `exportOpenAPI`, `exportGraphQL`, `exportZod`, `exportDrizzle`, `exportPydantic`, `exportJavaJPA`, `exportGoGORM`, `exportAvro`, `exportProtobuf`, `exportMarkdownDict`, `exportSequelize`, `exportTypeORM`, `exportKnex`, `exportEFCore`, `exportActiveRecord`, `exportEcto`, `exportAlembic` — each `(measurements, rows, config)` → `{ success: true }` after triggering a named download. Re-exports the importers `fromDBML`, `fromPrisma`, `fromJSONSchema`, `fromMermaid`, `fromGraphQL`, `fromProtobuf`, `fromAvro`.
- **Dependencies:** `exportUtils.downloadBlob` plus the sibling generator modules.
- **Notes:** the pure generators live in the siblings; these thin wrappers exist only to plug them into the export menu, mirroring `exportUtils`' pattern. Callers that name their own files (e.g. `LiveDbTabs`) import the siblings directly.

### `src/utils/formats/baseType.js`
- **Purpose:** The shared base-type ladder every exporter in this folder uses.
- **Exports:** `BASES` (`int`, `bigint`, `float`, `boolean`, `decimal`, `string`, `text`, `date`, `datetime`, `time`, `uuid`, `json`, `binary` — the first four are the historical set and must never be renumbered), `sqlBase(sqlType)` → canonical base or `null`, `baseType(row)`.
- **Key internal logic:** two worlds feed these exporters — the PLC register model (`dtype` u16/i32/f32/bit0…, `itype`) and a live SQL database (a real `sqlType`). The PLC vocabulary is entirely numeric and cannot express text, dates or JSON, so **`sqlType` wins whenever present**; without it the original PLC ladder runs unchanged and existing behaviour is byte-identical. `sqlBase` matches longest-concept-first (`timestamp` before `time`, `bigint` before `int`) and puts exact decimals before floats so money never becomes a float.
- **Dependencies:** none.

### `src/utils/formats/fromRelational.js`
- **Purpose:** Adapter from the live relational model to the `{ measurements, rows }` shape every exporter in this folder consumes — the bridge that lets a **real** database reach the 30+ code/format generators.
- **Exports:** `relationalToModel(model, opts = {})`.
- **Key internal logic:** the pre-existing "Copy as PLC model" path produces the same shape but squashes real SQL types into PLC registers (`varchar` → `u16`) because the PLC vocabulary is numeric; here the true type is carried through on `sqlType`, which `baseType.js` prefers — so exports from a live database keep honest types. `fkRefFor(table, colName)` renders the first FK containing a column as `"refTable(refCol)"`, the ref string every generator parses. Tables are assigned stable palette colours.
- **Dependencies:** `relationalModel.isSystemSchema`. Covered by `test/liveTypeExports.test.mjs`.

### `src/utils/formats/dbml.js`
- **Purpose:** DBML (dbdiagram.io / DrawSQL) export **and** import.
- **Exports:** `toDBML(measurements, rows)` → DBML text; `fromDBML(text)` → `{ measurements, rows }`.
- **Key internal logic:** DBML identifiers allow only `[A-Za-z0-9_]`, so anything else folds to `_`; valid identifiers (the common case) pass through unchanged, which is what keeps round-trips stable. Round-trip goal: `toDBML(fromDBML(x))` preserves tables, columns, PKs and refs. `fromDBML`'s return shape is the reference contract for every other importer here: `measurements.id === rows.sub`, both lowercased; `pk`/`nn`/`uq` always present; `def`/`fk` only when set.
- **Dependencies:** `baseType`. Tested by `test/dbml.test.mjs`.
- **Notes:** the file contains a raw control byte, so ripgrep reports it as binary — use `grep -a` when searching it.

### `src/utils/formats/erdText.js`
- **Purpose:** Text-based ERD exports.
- **Exports:** `toMermaidERD(measurements, rows, config)`, `toPlantUML(measurements, rows, config)`. `config` is irrelevant to these formats and ignored.
- **Notes:** a measurement is a table when `objType` is `'table'` or undefined; views and routines are skipped and emitted as a comment. A column's FK ref `r.fk` is `"otherTable(col)"` or `"otherTable"`. PlantUML quoted labels neutralise a raw `"` to `'` to keep the syntax valid.
- **Dependencies:** `baseType`. Tested by `test/erdText.test.mjs`.

### `src/utils/formats/ormModels.js`
- **Purpose:** ORM / code model generators.
- **Exports:** `toPrisma`, `toTypeScript`, `toSQLAlchemy`, `toDjango` — each `(measurements, rows, config)` → code string; also re-exports `baseType` so the web codegen modules share one ladder.
- **Key internal logic:** `parseFk` accepts `"table(col)"`, `"table.col"` or bare `"table"` (column defaults to `id`).
- **Notes:** structural formats emit **tables only**; views/routines are skipped as a comment. Tested by `test/ormModels.test.mjs`.

### `src/utils/formats/jsonSchema.js`
- **Purpose:** Structured-schema exports — JSON Schema 2020-12 and OpenAPI 3.
- **Exports:** `toJSONSchema(measurements, rows)` (a document with `$defs` of per-table object schemas), `toOpenAPISchemas(measurements, rows)` (a `components.schemas` block).
- **Key internal logic:** `JSON_T` maps each base to a JSON type; unlisted bases fall through to `string`, the only JSON type that can safely hold an unknown rendering. FK metadata is irrelevant to a flat property list and is ignored.
- **Dependencies:** `baseType`. Tested by `test/jsonSchema.test.mjs`.

### `src/utils/formats/webCodegen.js`
- **Purpose:** Web/TypeScript code-model generators.
- **Exports:** `toGraphQL`, `toZod`, `toDrizzle`.
- **Key internal logic:** `ident()` prefixes a leading digit with `_` (identifiers can't start with a digit); `jsStr()` escapes for a single-quoted JS literal; table names are PascalCased for GraphQL type and Zod schema names.
- **Dependencies:** `ormModels.baseType` (so every format agrees on the ladder). Tested by `test/webCodegen.test.mjs`.

### `src/utils/formats/backendModels.js`
- **Purpose:** Backend model generators.
- **Exports:** `toPydantic` (pydantic `BaseModel`), `toJavaJPA` (`jakarta.persistence` entities), `toGoGORM` (Go GORM structs).
- **Key internal logic:** a character-valid identifier can still be a language keyword (`class`, `int`) and be rejected as a bare declaration name, so those are suffixed with `_`.
- **Dependencies:** `baseType`. Tested by `test/backendModels.test.mjs`.

### `src/utils/formats/dataFormats.js`
- **Purpose:** Data-interchange schema generators.
- **Exports:** `toAvro` (a valid JSON array of Avro record schemas), `toProtobuf` (proto3 messages), `toMarkdownDict` (a Markdown data dictionary — the only one here that lists views, with a note).
- **Dependencies:** `baseType`. Tested by `test/dataFormats.test.mjs`.

### `src/utils/formats/nodeOrms.js`
- **Purpose:** Node ORM / migration generators.
- **Exports:** `toSequelize` (Node models), `toTypeORM` (TS entities), `toKnexMigration` (a Knex migration with `up`/`down`).
- **Key internal logic:** names are escaped for a JS/TS single-quoted literal, since a name may contain a quote, a backslash or a line terminator — all illegal raw inside `'…'`.
- **Dependencies:** `baseType`. Tested by `test/nodeOrms.test.mjs`.

### `src/utils/formats/polyglotOrms.js`
- **Purpose:** Polyglot ORM / migration generators.
- **Exports:** `toEFCore` (C#), `toActiveRecord` (Rails `schema.rb`), `toEcto` (Elixir), `toAlembic` (Python migration).
- **Dependencies:** `baseType`. Tested by `test/polyglotOrms.test.mjs`.

### `src/utils/formats/fromPrisma.js`
- **Purpose:** Prisma schema import.
- **Exports:** `fromPrisma(text)` → `{ measurements, rows }`, mirroring `fromDBML`'s return shape.
- **Notes:** `modelType` is deliberately lossy — the PLC model is register-centric, so non-numeric Prisma scalars collapse to `{ dtype: 'i32', itype: 'integer' }`. Tested by `test/fromPrisma.test.mjs`.

### `src/utils/formats/fromJSONSchema.js`
- **Purpose:** JSON Schema / OpenAPI import.
- **Exports:** `fromJSONSchema(text)` → `{ measurements, rows }`.
- **Responsibilities:** accepts three inputs — this app's `toJSONSchema` output (a document with `$defs` of per-table object schemas), a single top-level object schema (one table, name from `title`), or OpenAPI-style `components.schemas`.
- **Notes:** plain JSON Schema carries no FK information, so `fk` is left unset. Type mapping is lossy for the same register-centric reason as `fromPrisma`. Tested by `test/fromJSONSchema.test.mjs`.

### `src/utils/formats/fromMermaid.js`
- **Purpose:** Parse a Mermaid `erDiagram` back into the model — the reverse of `toMermaidERD`.
- **Exports:** `fromMermaid(text)`; also the default export.
- **Key internal logic:** entity blocks give columns (type plus a PK marker); relationship lines `A ||--o{ B : "col"` give `B.col` a FK referencing `A`. Keeps the invariant `measurements.id === rows.sub` (both lowercased). Tested by `test/fromMermaid.test.mjs`.

### `src/utils/formats/fromQuickDBD.js`
- **Purpose:** QuickDBD plain-text shorthand import.
- **Exports:** `fromQuickDBD(text)` → `{ measurements, rows, notes }`.
- **Dialect:** a bare identifier line underlined by 3+ dashes starts a table; following lines are `name type modifiers`. Modifiers (case-insensitive): `PK`, `FK`, `UNIQUE`, `NULLABLE`, `AUTOINCREMENT`, `INDEX`, `default=<value>`, and the relationship markers `>-` (many-to-one, FK here), `-<` (one-to-many, FK on the other side), `-` (one-to-one, FK here) and `>-<` (many-to-many — noted and skipped, junction tables are the user's job). QuickDBD columns are nullable by default, so `nn` is true only for a PK. `#` comments (whole-line or inline tails) are ignored.
- **Failure modes:** **never throws** — malformed input yields whatever parsed plus human-readable `notes`. Tested by `test/fromQuickDBD.test.mjs`.

### `src/utils/formats/moreImporters.js`
- **Purpose:** Reverse parsers for GraphQL SDL, proto3 and Avro.
- **Exports:** `fromGraphQL(text)`, `fromProtobuf(text)`, `fromAvro(text)` — each returns the same shape `fromDBML` produces, with the invariant `measurements.id === rows.sub`, both lowercased.
- **Documented design calls:** *GraphQL* — an object-typed field (`author: User`) is kept as a column and given `fk = "user(id)"`; a list or `!` sets `nn`. This app's own `toGraphQL` emits scalar fields only, so a round-trip through it recovers columns but no FK; the FK path is exercised by hand-written SDL. *Proto3* — top-level messages only (the lazy `}` match will not descend into nested messages), `repeated` fields are skipped, proto3 has no nullability so `nn` is always false, and proto carries no FK. *Avro* — accepts a single record, an array of records, or this app's `toAvro` output; a `["null", T]` union means nullable (`nn: false`); Avro carries no FK.
- **Failure modes:** malformed input never throws — it yields the empty model `{ measurements: [], rows: [] }`. Tested by `test/moreImporters.test.mjs`.

---

## Learn (`src/learn/`)

The SQL curriculum, concepts, quizzes and graders as **data plus pure functions**. Nothing here touches the DOM or the network; `LearnPanel.jsx` and its sibling views render it and `server/routes/{learn,sandbox,practice}.js` execute against the seeded teaching database (`data/learn.db`, built by `scripts/seed-learn-db.mjs`).

| File | Purpose | Notes |
|---|---|---|
| `lessonsFoundations.js` | `foundationLessons` — the zero-knowledge half (Foundations + Querying tracks) | Assumes nothing; every term defined where it first appears |
| `lessons.js` | `lessons` — the original progressive curriculum (Beginner / Intermediate / Advanced / Hands-on) | Hands-on lessons are **writable** (`sandbox: true`) |
| `lessonsAdvanced.js` | `advancedLessons` — Aggregation · Relationships · Design · Operations | Teaches judgement, not just syntax |
| `concepts.js` | `concepts` — plain-language explainers | `body` is plain text (`\n` separates paragraphs), rendered as text, never HTML |
| `conceptsDeep.js` | `deepConcepts` — the "understand it, don't just do it" half | Each carries `summary`, `sections` (with `example`), `misconception`, and `inTools` |
| `quizzes.js` | `quizzes` — one multiple-choice quiz per track | `{ track, title, pass, questions:[{id,q,options,answer,explain}] }` |
| `walkthroughs.js` | `walkthroughs` — guided "build one query" sequences | Every `step.sql` is a complete runnable read-only `SELECT` returning ≥1 row |
| `practiceTasks.js` | `quoteId`, `generatePracticeTasks(tables)` | Auto-generates graded read-only tasks from an introspected schema |
| `checkResult.js` | `compareResults(userRows, expectedRows, opts)` | The result grader |
| `quizScore.js` | `scoreQuiz(quiz, answers)` | The quiz scorer |
| `reviewQueue.js` | `getMissedLessons`, `getMissedQuestions` | Resurfaces what the learner got wrong |
| `progressIO.js` | `buildExport`, `parseImport`, `mergeProgress` | Portable progress backup / transfer |

### `src/learn/lessons.js`, `lessonsFoundations.js`, `lessonsAdvanced.js`
- **Purpose:** The curriculum as data. Each lesson: `{ id, track, title, concept, task, starter?, solutionSql, hints[] }`.
- **Hands-on (writable) lessons** add `sandbox: true`, a `solutionSql` that is the **write** statement(s) rather than a `SELECT`, and a `verifySql` — a `SELECT` reflecting the write's effect. The grader runs `verifySql` after the learner's writes and after the solution's writes in two separate fresh in-memory databases and compares the two result sets, so INSERT/UPDATE/DELETE/DDL are graded by effect and thrown away.
- **Teaching schema:** `categories(id,name)` · `customers(id,name,email,city,country,signup_date)` · `products(id,name,category_id→categories.id,price,stock)` · `orders(id,customer_id→customers.id,order_date,status,total)` · `order_items(id,order_id→orders.id,product_id→products.id,quantity,unit_price)`.
- **Failure modes:** every `solutionSql` is executed against `data/learn.db` by `test/lessonsSql.test.mjs`, so a lesson whose SQL rots fails the build rather than the student. Track ordering for display is `LearnPanel`'s `TRACK_ORDER`, not source order.

### `src/learn/concepts.js` / `src/learn/conceptsDeep.js`
- **Purpose:** Concept explainers. `concepts` is the original five; `deepConcepts` is the richer set — each with a one-line `summary` a beginner can hold, `sections` that build from nothing, an `example` where a worked case beats prose, the specific `misconception` people arrive with, and `inTools` so the idea transfers to DBeaver, DataGrip, pgAdmin, DbSchema and Valentina.
- **Notes:** `body` is **plain text** (newlines separate paragraphs) and is rendered as text, never HTML — which is what makes it safe to author freely. `LearnPanel` concatenates both lists; a concept whose `id` has an entry in `components/conceptVisuals` also renders its interactive visual.

### `src/learn/quizzes.js`
- **Purpose:** Multiple-choice quizzes, one per difficulty track; `track` ties a quiz to the matching lesson track so `LearnPanel` renders it under that header and gates its "passed" tick.
- **Shape:** `{ track, title, pass, questions: [{ id, q, options, answer, explain }] }` — `id` must be unique **within** a quiz (`scoreQuiz` maps answers by it, and duplicates would make options share one radio group); `answer` is the 0-based index of the correct option; `pass` is the percent needed (defaults to 70 in `quizScore`); `explain` is shown after submit.
- **Notes:** not every track needs a quiz — `LearnPanel` only shows a Quiz entry for tracks that appear here.

### `src/learn/walkthroughs.js`
- **Purpose:** Guided walkthroughs that assemble a single query one clause at a time so the learner watches it grow.
- **Shape:** `{ id, title, goal, steps: [{ title, explain, sql }] }`.
- **Notes:** every `step.sql` is a **complete**, runnable read-only `SELECT` against `data/learn.db` that adds exactly one new idea to the previous step and returns ≥1 row — which is what makes `WalkthroughView`'s line-set diff meaningful. Tested by `test/walkthroughs.test.mjs`.

### `src/learn/practiceTasks.js`
- **Purpose:** Auto-generate graded, **read-only** practice tasks from an introspected schema (for a learner's own uploaded database).
- **Exports:** `quoteId(name)` — double-quotes an identifier and doubles embedded `"`, so any table/column name (spaces, reserved words, embedded quotes) is safe in SQL; `generatePracticeTasks(tables)` where `tables = [{ name, columns:[{name,type}], rowCount }]`.
- **Key internal logic:** `PER_TABLE_CAP = 3`, `TOTAL_CAP = 12`. Column selection uses SQLite affinity heuristics — `isNumeric`, `isTextish` (an empty/undeclared type is text-usable), `isBlob` (skipped).
- **Guarantees:** every generated `solutionSql` starts with `SELECT` and touches exactly one table. Pure and dependency-free; tested by `test/practiceTasks.test.mjs`.

### `src/learn/checkResult.js`
- **Purpose:** Pure result comparison for grading SQL lessons.
- **Exports:** `compareResults(userRows, expectedRows, opts)` → `{ correct, reason }`; `opts.orderMatters` selects ordered vs set comparison.
- **Key internal logic:** `canonValue` collapses null/undefined to `''` and folds numeric-looking values to their `Number` form, so `"10"`, `10` and `"10.0"` all match — the difference between a driver's string and a number is not the learner's mistake. Rows are canonicalised against the expected key order, so column order does not matter but column **set** does. Row-count mismatch reports the counts.
- **Dependencies:** none. Tested by `test/checkResult.test.mjs`. Also imported server-side by `server/routes/sandbox.js`, so the same grader runs on both sides.

### `src/learn/quizScore.js`
- **Purpose:** Pure scorer for multiple-choice quizzes.
- **Exports:** `scoreQuiz(quiz, answers = {})` → `{ correct, total, percent, passed, threshold, results:[{ id, chosen, correct, isCorrect }] }`; also the default export.
- **Key internal logic:** `PASS_PCT = 70` default; `correctIndex` accepts `answer` as either an option index or the literal option value. `chosen` is `null` when unanswered (which scores wrong), and `correct` is `-1` when `answer` matches no option — surfacing bad quiz data rather than silently marking everything wrong.
- **Dependencies:** none. Tested by `test/quizScore.test.mjs`.

### `src/learn/reviewQueue.js`
- **Purpose:** Pure helpers for the Learn "Review" feature.
- **Exports:** `getMissedLessons(lessons, reviewIds)` — lessons whose id is in the review set (a `Set` or array), in `lessons[]` order; `getMissedQuestions(quizzes, quizResults)` — quiz questions answered wrong, resolved to full question objects as `[{ track, question }]`.
- **Key internal logic:** `idOf` falls back `id → slug → title`; `quizResults` is read as `{ [track]: { perQuestion:[{id, correct}] } }` and missing or odd data yields an empty list rather than throwing.
- **Dependencies:** none. Tested by `test/reviewQueue.test.mjs`.

### `src/learn/progressIO.js`
- **Purpose:** Export / import / merge of a learner's Learn progress, so it can be backed up, moved between machines or shared.
- **Exports:** `buildExport({ progress, quizResults, review }, at)` → the portable object (`app: 'plc-schema-learn'`, `version: 1`); `parseImport(data)` → validated and normalised to plain arrays/object; `mergeProgress(current, incoming)`.
- **Key internal logic:** progress lives in three localStorage keys (completed lessons, quiz results, review queue) and is moved as one file; `toArray` accepts a `Set` or an array either way.
- **Failure modes:** `parseImport` throws `Error('Not a valid progress file')` on anything whose `app` marker isn't ours.
- **Dependencies:** none. Tested by `test/progressIO.test.mjs`.

---

## Server (`server/`) — additional entries

### `server/proxyTunnel.js`
- **Purpose:** Reach a database through a SOCKS5 / SOCKS4a / HTTP proxy. Same seam as `sshTunnel.js` — open a local listener, forward everything through the proxy to the real `host:port`, and hand the driver a local endpoint, so **every driver works unchanged and none of them know what a proxy is**.
- **Exports:**
  - `PROXY_TYPES` — `['', 'socks5', 'socks4', 'http']`.
  - `proxyEnabled(conn)` → boolean (a non-blank supported type **and** a proxy host).
  - `buildProxyConfig(conn)` → `{ type, host, port, username, password }` — pure; reads snake_case (a DB row) or camelCase (a form body); port defaults to 8080 for `http`, else 1080.
  - `connectThroughProxy(cfg, host, port)` → `Promise<{ socket, leftover }>` — dials the real target through the proxy and resolves the connected socket.
  - `openProxyTunnel(conn)` → `Promise<{ host: '127.0.0.1', port, close }>` — mirrors `openTunnel`'s contract so `withConn` treats both the same way.
- **Key internal logic:** the handshakes are short, exact byte protocols, so they are implemented here and tested against real local proxies rather than pulled in as a dependency. `makeReader(socket)` is an incremental reader (`need(n)`, `until(marker)`, `rest()`) because a proxy reply can be split across packets — "the next 2 bytes" is never a single `data` event. SOCKS5 offers user/password auth only when a username is set, always sends the **hostname** (ATYP `0x03`) so the proxy resolves it (the database name may only resolve on the proxy's side of the network), and consumes the bound address from the reply so the first database byte isn't eaten with it; `SOCKS5_ERRORS` maps reply codes to plain-English causes. SOCKS4a signals "hostname follows" with the invalid `0.0.0.1` address. HTTP uses `CONNECT` with optional Basic `Proxy-Authorization`. `openProxyTunnel` **fails fast** — it proves the proxy works now with a probe connection rather than at the first query — and replays any `leftover` bytes the proxy sent past its own reply, because those belong to the database.
- **Dependencies:** `net` (Node built-in) only.
- **Failure modes:** a 15s handshake timeout; any handshake error destroys the socket and rejects with a specific message ("Not a SOCKS5 proxy", "The proxy rejected the username or password", "Proxy refused the connection: host unreachable", …); a per-connection failure inside the listener destroys just that client. Tested by `test/proxyTunnel.test.mjs`.

### `server/aiProviders.js`
- **Purpose:** Multi-provider AI adapter — a pure request builder and response parser for Anthropic, OpenAI, Google Gemini and OpenRouter. The network call itself lives in `routes/ai.js`, so these functions are unit-tested.
- **Exports:**
  - `PROVIDERS` — `{ anthropic, openai, gemini, openrouter }`, each `{ label, defaultModel, envKey }` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`).
  - `isValidProvider(p)` — own-property check, so prototype keys can't pass.
  - `buildRequest(provider, { apiKey, model, system, messages, maxTokens = 4096 })` → `{ url, headers, body }`.
  - `parseResponse(provider, json)` → assistant text.
  - `parseError(provider, json, status)` → best-effort provider error message, falling back to `Request failed (HTTP <status>)`.
- **Key internal logic:** each provider's shape is handled explicitly — OpenAI/OpenRouter take the system prompt as a leading `system` message and a bearer token (OpenRouter also gets an `X-Title`); Gemini takes the key in the **query string**, a `systemInstruction`, and maps `assistant` → `model`; Anthropic uses `x-api-key` + `anthropic-version: 2023-06-01` and a top-level `system`. Anthropic defaults when the provider is unknown.
- **Dependencies:** none. Tested by `test/aiProviders.test.mjs`.

---

## Server — engine drivers (`server/drivers/`)

Per-engine modules lazily imported by `server/drivers.js` (`case 'odbc': return import('./drivers/odbc.js').then(m => m.testOdbc(conn))`, and likewise for exec and introspect). Every one returns the shared envelope — `{ success: true, … }` or `{ success: false, error }` — so a missing npm package surfaces as an error string the shared `classifyConnectionError` maps to `DRIVER_MISSING` instead of crashing module load.

### `server/drivers/odbc.js`
- **Purpose:** Generic ODBC driver — the "any database" escape hatch. Every other driver speaks one engine's native protocol; this one speaks to the **operating system's ODBC driver manager**, so the workbench can reach any database with an installed ODBC driver: DB2, Informix, Teradata, Sybase, SAP HANA, Firebird, Progress, Access, Excel, dBase, CSV — plus vendor drivers for engines already supported natively.
- **Exports:** `odbcError(err)`, `ODBC_MASK`, `maskOdbcSecret(cs)`, `hasOdbcSecret(cs)`, `unmaskOdbcSecret(incoming, stored)`, `odbcConnectionString(conn)`, `testOdbc(conn)`, `execOdbc(conn, sql, readOnly, params)`, `introspectOdbc(conn)`.
- **Key internal logic:** connection is by **DSN or a full connection string**, because ODBC has no host/port convention — each driver defines its own keywords; `conn.connectionString` is used verbatim (the power-user path), otherwise `conn.database`/`filepath` is treated as a DSN with `UID`/`PWD` appended only when supplied (many file-based drivers take no credentials). `odbcError` reads `err.odbcErrors` rather than `err.message` — without it every failure reads "Error connecting to the database" — and appends a **bitness** note for `IM002`, by far the most common cause (a 64-bit Node process cannot load a 32-bit driver, and the driver manager reports that as a bare "Data source name not found"). Introspection uses the ODBC **catalog calls** (`tables()`, `columns()`, `primaryKeys()`) that every conforming driver implements, which is what makes it generic; columns are grouped in one pass rather than a call per table, system objects are skipped, and `primaryKeys()` is best-effort because not every driver implements it.
- **Security:** a connection string can carry the password inline (`PWD=secret`), so it is a secret field like any other — encrypted at rest and only ever leaving the server masked. The mask **round-trips**: a client that saves back the masked string means "password unchanged", and `unmaskOdbcSecret` splices stored passwords back in order while keeping any the user actually retyped.
- **Failure modes:** a timeout setting is retried without it when the driver rejects `SQLSetConnectAttr` with `IM006` — file-based drivers (Text/Excel/dBase/Access) do, and treating that as fatal would make them unusable. Every path closes the connection in `finally`. Read-only is enforced upstream (ODBC has no portable read-only session flag). Tested by `test/odbc.test.mjs`.

### `server/drivers/duckdb.js`
- **Purpose:** DuckDB — the analytical local-file engine, the OLAP counterpart to SQLite. Like SQLite it is a file (or `:memory:`) with no host/port; unlike SQLite it speaks a PostgreSQL-flavoured dialect and has a real catalog.
- **Exports:** `duckdbFile(conn)` (blank path → `:memory:`, a legitimate scratch target), `testDuckdb(conn)`, `execDuckdb(conn, sql, readOnly, params, cancelToken, registerCancel)`, `introspectDuckdb(conn)`.
- **Key internal logic:** one process may hold only **one instance per database file**, so instances come from DuckDB's own cache (`DuckDBInstance.fromCache`) — opening the same file twice otherwise fails with "Could not set lock on file". Connections are cheap and opened/closed per call. `getRowObjectsJson()` renders DuckDB's rich values (BIGINT, HUGEINT, DECIMAL, INTERVAL, LIST, STRUCT) JSON-safe — big integers come back as strings rather than `BigInt`, which would throw on serialization. `runUntilLast` executes every statement but the last and returns the last prepared, which is what makes a multi-statement script and bind values work together (the values belong to the final statement). Introspection reads `duckdb_tables/views/columns/constraints/indexes/functions()`, groups them in one pass, and counts rows for real in **one `UNION ALL`** because `estimated_size` is a planner estimate (0 on a freshly written table) and a DuckDB count is a metadata read, not a scan — note double quotes are *identifiers* in DuckDB, so the label needs `quotedString`. Auto-increment is inferred from a `nextval(` default, since DuckDB has sequences rather than a flag.
- **Failure modes:** `testDuckdb` refuses a missing file rather than silently **creating** the database (which would not be a successful test of an existing one). DuckDB can interrupt a running statement, so `execDuckdb` registers `c.interrupt()` against the cancel token and reports the resulting error as `{ cancelled: true, error: 'Query cancelled' }` so the UI shows no red failure for something the user asked for. A table that can't be read leaves its count null. DuckDB does not expose referential actions, so `onDelete`/`onUpdate` are null. Tested by `test/duckdb.test.mjs`.

### `server/drivers/jdbc.js`
- **Purpose:** Talk to **any** JDBC driver, through a Java sidecar — the module that opens the whole JDBC ecosystem: Db2, Informix, Teradata, Sybase, SAP HANA, Snowflake, Vertica, Netezza, Presto/Trino, Hive, Impala, Cassandra, Firebird, Ingres, MaxDB — anything that ships a `.jar`.
- **Exports:** `stopJdbcBridge()`, `jdbcJars(conn)`, `jdbcConfig(conn)`, `testJdbc(conn)`, `execJdbc(conn, sql, readOnly, params)`, `introspectJdbc(conn)`.
- **Connection fields:** `jdbcUrl` (`jdbc:…`, required), `jdbcJars` (`;`/`,`/newline-separated paths, required — `;` is the Windows habit), `jdbcDriver` (driver class, optional — the jar usually declares it), `username`, `password`.
- **Key internal logic:** a Node process cannot load a Java driver, so `server/jdbc/Bridge.java` does it and this module speaks **one JSON object per line** to it over stdin/stdout. The JVM is started once and **kept alive**, because each driver is cached in its own class loader there: restarting per query would load a second copy of an embedded engine (H2, Derby, HSQLDB) which then fights the first for the database file lock. Requests are answered in order through a `queue`; only lines that look like JSON are consumed, so a driver that logs to stdout cannot desynchronise the protocol, and stderr is drained separately so driver warnings never enter it. `call()` carries a 60s timeout (120s for introspect).
- **Failure modes:** an uncompiled bridge raises `"The JDBC bridge is not compiled. Run: javac -d server/jdbc server/jdbc/Bridge.java"`; a missing JVM (`ENOENT`) becomes `"Java was not found on PATH. JDBC connections need a Java runtime (JDK 17+)."`; a bridge exit rejects every pending request with `"The JDBC bridge stopped unexpectedly."`; malformed output rejects that one request. `jdbcConfig` validates the URL prefix and that at least one jar is given.
- **Notes:** `testJdbc` returns `info: "<product> <version> via <driver>"` — naming the product proves the driver really answered rather than merely connected. Introspection filters `SYSTEM_SCHEMA` (INFORMATION_SCHEMA, SYS, SYSCAT, SYSIBM, PG_CATALOG, MSDB, …) and returns tables, columns and primary keys but **not** FKs or indexes: JDBC exposes them, but per-table round trips are slow on a wide schema, and the SQL editor reaches them meanwhile. Tested by `test/jdbc.test.mjs`.

### `server/drivers/snowflake.js`
- **Purpose:** Snowflake driver, mirroring the result shapes and error handling of the pg/mysql/mssql drivers in `../drivers.js`.
- **Exports:** `testSnowflake(conn)` → `{ success, error?, serverVersion? }`; `execSnowflake(conn, sql, readOnly, params)` → `{ success, rows?, fields?, rowCount?, ms?, error? }`.
- **Field mapping:** `account` ← `conn.host`, `username`, `password`, `database`, `schema` (default `PUBLIC`), `warehouse` ← `conn.warehouse || conn.subsystem`, `role` optional.
- **Key internal logic:** `snowflake-sdk` is callback-based, so `connectAsync`/`executeAsync`/`destroyAsync` wrap the three primitives in Promises; `destroyAsync` never rejects because it is only used in `finally`. `fields` prefers the statement's column metadata and falls back to the first row's keys (matching `execPostgres`/`execSqlite`); for a write with no rows, `getNumUpdatedRows()` supplies the affected count. Snowflake upper-cases unquoted aliases, so `SELECT CURRENT_VERSION() AS v` is read back as `row.V`.
- **Notes:** `readOnly` is advisory — the SDK exposes no per-session read-only mode, so the flag is accepted for API parity and is a deliberate no-op; enforcement stays upstream. The package is lazy-imported so an absent dependency never crashes the server at startup, and the import's "Cannot find module/package" message is returned verbatim for the classifier.
- **Caveat:** **live path unverified** — no Snowflake account in this environment; best-effort against the documented `snowflake-sdk` API.

### `server/drivers/bigquery.js`
- **Purpose:** Google BigQuery driver, mirroring the shared driver result shape.
- **Exports:** `testBigQuery(conn)`, `execBigQuery(conn, sql, readOnly, params)`.
- **Field mapping:** `projectId` ← `conn.database || conn.host`; credentials come from `conn.password`, which holds **either** a filesystem path to a service-account keyfile **or** pasted service-account JSON — a value starting with `{` is `JSON.parse`d and passed as `credentials`, anything else is passed verbatim as `keyFilename`, and empty falls back to Application Default Credentials / `GOOGLE_APPLICATION_CREDENTIALS`. `location` (`conn.subsystem`, e.g. `US`, `EU`, `asia-northeast1`) is **not** part of the client config — BigQuery takes it per query, so it is resolved separately by `bigQueryLocation()`; `undefined` lets BigQuery resolve it from the referenced datasets.
- **Key internal logic:** `bigQueryConfig` may throw on invalid JSON, so callers invoke it **inside** their try block and the throw surfaces as `{ success: false, error }`. Column names come from the first row's keys, falling back to the job's result schema so an empty result set still reports its columns.
- **Notes:** `readOnly` is advisory — there is no per-session read-only switch to flip as pg/mysql have; data access is governed by the service account's IAM role, and the code branches on the flag so future enforcement has a home. Param binding is deliberately simple: BigQuery handles named (`@name`) vs positional (`?`) parameters differently from the SQL-wire drivers, so a caller may need per-query adjustment.
- **Caveat:** **live path unverified** — no BigQuery project in this environment.

### `server/drivers/databricks.js`
- **Purpose:** Databricks SQL warehouse driver.
- **Exports:** `testDatabricks(conn)`, `execDatabricks(conn, sql, readOnly, params)`.
- **Field mapping:** `host` ← `conn.host` (server hostname, **no** `https://` scheme), `path` ← `conn.httpPath || conn.subsystem` (e.g. `/sql/1.0/warehouses/xxxx`), `token` ← `conn.password` (personal access token), catalog ← `conn.database` and schema ← `conn.schema`, applied via `USE CATALOG` / `USE SCHEMA` when present.
- **Key internal logic:** `runStatement` runs one statement to completion (`executeStatement({ runAsync: true })` → `fetchAll()` → `close()`, with `close()` guaranteed); `quoteIdent` backtick-quotes and doubles embedded backticks; `applyScope` is advisory — harmless on a fresh session and skipped entirely when neither catalog nor schema is given. Positional `?` binds are attached as `ordinalParameters` only when values are present (a driver version lacking the option simply ignores it). Session and client are **always** closed, in that order.
- **Notes:** `readOnly` is advisory — access is governed by Unity Catalog and the token's grants, and the JS driver exposes no session-level read-only toggle. `@databricks/sql` is lazy-imported inside the try so a missing dependency becomes a plain `{ success: false, error }` for the classifier.
- **Caveat:** **live path unverified** — no Databricks workspace in this environment.

---

## Server — JDBC bridge (`server/jdbc/`)

### `server/jdbc/Bridge.java`
- **Purpose:** A tiny JDBC sidecar. JDBC is a Java API and a Node process cannot load a `.jar` driver, so the workbench talks to this instead and the JVM does the part only a JVM can: load an arbitrary JDBC driver and speak to it.
- **Protocol:** one JSON object per line in, one out, over stdin/stdout.
  - `{"op":"test", "url":…,"user":…,"password":…,"jars":[…],"driverClass":…}` → `{"ok":true,"product":…,"version":…,"driver":…}`
  - `{"op":"query", …,"sql":"…","maxRows":N}` → `{"ok":true,"fields":[…],"rows":[…]}` or `{"ok":true,"affected":N,"fields":[],"rows":[]}`
  - `{"op":"introspect", …}` → `{"ok":true,"tables":[{name,schema,type,columns:[…],primaryKey:[…]}]}`
  - any failure → `{"ok":false,"error":"…"}` carrying the **root cause** message (`rootCause` unwraps the exception chain, since the useful message is almost always at the bottom).
- **Key internal logic:** **nothing here names a driver** — the jar path and driver class come from the request, and each driver is loaded in its **own `URLClassLoader`**, which is what makes the whole JDBC ecosystem reachable without two drivers ever colliding. Loaders are cached in `DRIVERS` for the life of the process, keyed by jars + class: a fresh loader per request would create a second copy of an embedded engine (H2, Derby, HSQLDB) which then fights the first for the database file lock. With no `driverClass` given it asks the jar itself via its `ServiceLoader` registration. Introspection is driven entirely by `DatabaseMetaData` (`getTables` for TABLE/VIEW, `getColumns`, `getPrimaryKeys`), so it works against any conforming driver. The inner `Json` class is just enough JSON for this protocol — flat objects in, scalars and arrays out — with `Json.str` escaping control characters and `Json.val` keeping numbers and booleans native, rendering a `byte[]` as `<N bytes>`.
- **Failure modes:** a missing jar → `"Driver jar not found: <path>"`; a jar with no registered driver → `"No JDBC driver found in the given jar(s) - name the driver class explicitly."`; a `NoClassDefFoundError` (most drivers need companion jars — slf4j, protobuf, an auth library) is rewritten to name the missing class, because the fix is "add that jar too"; a driver that returns null for the URL → `"The driver rejected this URL - check the jdbc: prefix matches the driver."`; `getPrimaryKeys` failing is swallowed so the table still lists. Every op closes its `Connection` in `finally`.
- **Build:** `javac -d server/jdbc server/jdbc/Bridge.java`, producing the checked-in `Bridge.class` and `Bridge$Json.class` that `drivers/jdbc.js` looks for. Needs a JDK 17+ runtime on `PATH`.

---

## Server — routes (`server/routes/`) — additional entries

### `server/routes/data.js`
- **Purpose:** Row-level data access for the grid — browse, edit, insert, delete, bulk insert and cross-connection transfer. Mounted at `/api/data`.
- **Endpoints:** `POST /rows` (paginated / sorted / filtered browse), `POST /update`, `POST /insert`, `POST /delete`, `POST /bulk-insert`, `POST /transfer`.
- **Public interface (also imported by sibling routes):** `loadConnection(connectionId)` (row with secrets decrypted), `withDatabase(conn, database)`, `quoteIdent(kind, name)`, `qualifiedTable(kind, schema, table)`, `makeBinder(kind)`.
- **Security:** **values are always parameterized**; only object names are quoted, and each dialect's own quote char is doubled/escaped (`` ` `` → ``` `` ```, `]` → `]]`, `"` → `""`) so a crafted name cannot break out. `ORDER BY` quotes the column and whitelists the direction to `ASC`/`DESC`. Paging is dialect-specific (`OFFSET … FETCH NEXT` on mssql, with a `ORDER BY (SELECT NULL)` no-op when none was given because OFFSET/FETCH requires one; `LIMIT/OFFSET` elsewhere) with validated integers, and `pageSize` is clamped to 1000.
- **Key internal logic:** `runMutation(sessionId, …)` routes a write either standalone (`executeQuery(target, sql, { readOnly: false, params })`) or **inside an open manual-commit session** (`txnExec`). The SQL and params are built identically either way, so transaction mode reuses the same dialect-safe parameterized statements — nothing is re-implemented as string SQL on the client. `affectedOf` normalises the affected count (`txnExec` reports it directly; `executeQuery` needs per-engine normalizing). `database` optionally retargets a sibling database on the same server, mirroring `/api/schema` and `/api/query`.
- **Dependencies:** `db.getDb`, `drivers.{executeQuery,executeTransaction,resolveKind,txnExec}`, `crypto.decryptConnSecrets`, `connectionErrors.classifyConnectionError`.
- **Failure modes:** missing `connectionId`/`table` → 400; unknown connection → 404; driver failures return HTTP 200 with `{ success: false, error, diagnostics }` so the UI can render `Diagnostics`.

### `server/routes/txn.js`
- **Purpose:** Manual-commit transaction sessions (DataGrip's transaction mode). Mounted at `/api/txn`.
- **Endpoints:** `POST /begin` → acquire a dedicated connection and `BEGIN`; `POST /exec` → run a statement inside it; `POST /end` → `commit` or `rollback`.
- **Key internal logic:** the dedicated connection stays open and **in transaction between requests**. Abandoned sessions are rolled back by the driver-side idle timer, so a client that vanishes cannot hold locks forever. `database` optionally retargets a sibling database.
- **Security:** a **router-level** write gate refuses everything with 403 `READ_ONLY` unless `ALLOW_DB_WRITES === '1'` — checked before any connection is acquired, and read at request time rather than module load. An open transaction exists only to commit DML, so there is nothing to allow in read-only mode.
- **Dependencies:** `db.getDb`, `drivers.{openTxnSession,txnExec,txnEnd}`, `crypto.decryptConnSecrets`.

### `server/routes/admin.js`
- **Purpose:** DBA surface — sessions, catalog views, health metrics and maintenance. Mounted at `/api/admin`.
- **Endpoints:** `POST /sessions` (list server-side sessions), `POST /kill` (terminate one), `POST /catalog` (read-only catalog views — PostgreSQL: `roles`, `extensions`, `tablespaces`, `locks`, `settings`), `POST /metrics` (one server-health snapshot), `POST /maintenance` (VACUUM / ANALYZE / OPTIMIZE / REINDEX).
- **Security:** `/maintenance` gates on `ALLOW_DB_WRITES === '1'` **first**, before a connection is even loaded (403 `READ_ONLY`). Each allowed action maps to a **hard-coded SQL template** — the action string is never interpolated — and lookup goes through an `Object.prototype.hasOwnProperty` guard so prototype keys (`constructor`, …) cannot pass the whitelist. Table names are data: schema and table are quoted **separately** via `quoteIdent` and never concatenated raw, so `public.users` and `audit.users` are addressed exactly rather than resolved by `search_path`. `/kill` inlines only a strictly-validated integer pid (KILL statements don't take binds). Catalog and metrics queries are fixed strings run read-only — no injection surface.
- **`MAINTENANCE` whitelist:** postgres → `vacuum`, `vacuum-analyze`, `analyze`, `reindex-table` (table required); mysql → `analyze`, `optimize` (both table-required); sqlite → `vacuum`, `analyze`, `reindex`. Maintenance runs as a plain single-statement exec, never wrapped in a transaction (VACUUM forbids one), and mysql's `ANALYZE`/`OPTIMIZE` result table is surfaced as `detail` from its `Msg_text` values.
- **Key internal logic:** `/metrics` probes with the version query first, so a dead server yields one classified failure instead of a success envelope full of nulls; then every stat runs in **its own guarded query** (`statRows` returns null on any failure), so a permission-denied system view nulls that one field rather than sinking the snapshot. `unsupported()` returns a stable `UNSUPPORTED` envelope for engines without a collector (single-user SQLite etc.) instead of an error. `toNum`/`toStr` normalise driver values (string/bigint/number).
- **Dependencies:** `db.getDb`, `drivers.{ENGINES,executeQuery,resolveKind}`, `data.quoteIdent`, `crypto.decryptConnSecrets`, `connectionErrors.classifyConnectionError`.

### `server/routes/search.js`
- **Purpose:** Search across every table's text columns on a connection (DBeaver's "search in tables"). Mounted at `/api/search`.
- **Endpoint:** `POST /` — `{ connectionId, term, database?, perTable?, maxTables? }`.
- **Key internal logic:** introspects the connection, then probes every column whose type matches `TEXTISH` (`char|text|uuid|json|enum|clob|xml|inet|cidr|name|string`). `perTable` is clamped to 1–200 (default 20) and `maxTables` to 1–2000 (default 300); the term is capped at 500 characters. PostgreSQL and DuckDB use `ILIKE` because their `LIKE` is case-sensitive; the others already fold ASCII case. Errors on individual tables are counted rather than aborting the sweep.
- **Security:** values are **always** parameterized; only object names are quoted, via the shared helpers imported from `data.js`. Scoped to engines with clean positional binds plus `LIMIT` — `SUPPORTED = { postgres, mysql, sqlite }`; anything else gets an HTTP 200 `UNSUPPORTED` envelope pointing the user at the SQL editor. Mounted without `auditMutations` (it is a read path) but behind `requireAuth`.
- **Dependencies:** `drivers.{executeQuery,resolveKind,introspectSchema}`, `connectionErrors.classifyConnectionError`, `data.{loadConnection,withDatabase,quoteIdent,qualifiedTable,makeBinder}`.

### `server/routes/history.js`
- **Purpose:** Query history for the SQL editor. Mounted at `/api/history`.
- **Endpoints:** `POST /` records one executed query (`connectionId`, `sql`, `database`, `ms`, `rowCount`, `success`) into the `query_history` table and returns its id; `GET /?connectionId=` returns the newest-first list capped at `HISTORY_CAP = 200`; `DELETE /` clears it.
- **Failure modes:** missing `connectionId`/`sql` → 400; any storage error → 500 `{ success: false, error }`.
- **Dependencies:** `db.getDb`.

### `server/routes/scripts.js`
- **Purpose:** Saved SQL scripts — named, reusable queries for the SQL editor. Mounted at `/api/scripts`.
- **Endpoints:** `GET /` (all scripts, newest-updated first; optional `?connectionId=` returns that connection's scripts **plus** connection-agnostic ones), `POST /` (`{ name, sql, connectionId? }`), `PUT /:id`, `DELETE /:id`.
- **Notes:** stored in the app DB (`saved_scripts`), not the target database, so scripts persist across sessions and survive switching connections. `clampName` trims and caps the name at 200 characters; a blank name is refused. No secrets involved — plain CRUD.
- **Dependencies:** `db.getDb`.

### `server/routes/vfk.js`
- **Purpose:** Virtual / logical foreign keys — user-declared relationships the live database does not enforce, merged into the ERD and FK navigation. Mounted at `/api/vfk`.
- **Endpoints:** `GET /?connectionId=&database=` → `{ success, vfks[] }`; `POST /` (`{ connectionId, database?, fromTable, fromColumn, toTable, toColumn }`) → `{ success, id }`; `DELETE /:id`.
- **Key internal logic:** stored in the app DB's `virtual_fks` table and scoped to `(connection_id, database)`, so the same physical server can carry different logical models per database. `POST` is **idempotent** — an identical relationship returns the existing id with `duplicate: true` rather than creating a second row.
- **Failure modes:** a non-numeric `connectionId` or any missing endpoint field → 400.
- **Dependencies:** `db.getDb`.

### `server/routes/users.js`
- **Purpose:** User and role administration over the model already in `auth.js`. Mounted at `/api/users`.
- **Endpoints:** `GET /` (users without password hashes, **plus** the valid `ROLES` set so the UI's role picker stays in sync with the backend), `POST /` (`{ username, password, role }`), `PUT /:id/role`, `PUT /:id/password`, `DELETE /:id`.
- **Security:** a `requireAdmin` middleware on every route — when `REQUIRE_AUTH=1` it requires an admin/owner session (`requireAuth` has already populated `req.user`), returning 403 `"Administrator role required"` otherwise. When auth is disabled (the default single-user desktop mode) there is no session and these routes are open, which is the same trust model as the rest of the API in that mode. Passwords must be ≥8 characters and are hashed with `auth.hashPassword`; roles are validated with `isValidRole`.
- **Dependencies:** `db.getDb`, `auth.{hashPassword,authEnabled,canAdmin,isValidRole,ROLES}`.

### `server/routes/backup.js`
- **Purpose:** Native backup via the database vendor's own dump tool (`pg_dump` / `mysqldump`). Mounted at `/api/backup`.
- **Endpoint:** `POST /native`.
- **Security:** secrets go through the **environment** (`PGPASSWORD` / `MYSQL_PWD`), never argv; arguments are a fixed array with **no shell**, so there is no injection surface. Captured output is capped at `MAX_BYTES = 64MB` so a huge dump cannot exhaust memory (the response reports `truncated`).
- **Failure modes:** `spawn` `ENOENT` → `{ ok: false, code: 'TOOL_MISSING' }`, surfaced as a clear message rather than an opaque failure — the app's portable in-JS backup (`utils/sqlDumpExport.js`) is the substitute, and this route says so. Other spawn errors → `SPAWN_ERROR`.
- **Notes:** produces a full-fidelity dump but requires the binary on the server's `PATH`.
- **Dependencies:** `child_process.spawn`, `db.getDb`, `drivers.resolveKind`, `crypto.decryptConnSecrets`.

### `server/routes/learn.js`
- **Purpose:** Read-only SQL sandbox for the in-app Learn tutorials. Mounted at `/api/learn` — deliberately **without** `requireAuth`, since it touches nothing but the teaching file.
- **Endpoint:** `POST /query` — `{ sql }` → `{ success, rows, fields, rowCount }` or `{ success: false, error }`.
- **Security:** `data/learn.db` is opened `{ readonly: true, fileMustExist: true }`, so writes are impossible; on top of that only statements matching `/^\(*\s*(select|with)\b/i` are accepted — defence in depth, and it produces a clearer message than a driver error. The handle is opened once and cached.
- **Dependencies:** `better-sqlite3`.

### `server/routes/sandbox.js`
- **Purpose:** Writable, disposable SQL sandbox for the hands-on lessons (INSERT/UPDATE/DELETE/CREATE/ALTER/transactions). Mounted at `/api/sandbox`.
- **Endpoint:** `POST /grade` — `{ userSql, solutionSql, verifySql, orderMatters? }` → `{ success, correct, reason, userRows, userFields, expectedRows, expectedFields, error? }`.
- **Key internal logic:** **stateless and isolated** — every request spins up fresh `:memory:` databases seeded with identical data (`scripts/seed-learn-db.mjs`'s `seedDatabase`, whose local seeded LCG makes the data byte-identical every call), applies the SQL, then discards them. Grading is by **effect**: the learner's SQL and the solution run against separate fresh databases and `verifySql` is then compared across the two with the shared `src/learn/checkResult.compareResults` — the same grader the client uses.
- **Security:** writes can never touch real data and no state leaks between users or requests. `ATTACH` is blocked outright, since it is the only way `:memory:` SQL could reach the filesystem.
- **Dependencies:** `better-sqlite3`, `scripts/seed-learn-db.mjs`, `src/learn/checkResult.js`.

### `server/routes/practice.js`
- **Purpose:** "Practice on your own data" — a learner uploads their own SQLite file and runs read-only SQL against it. Mounted at `/api/practice`.
- **Endpoints:** `POST /import` (raw body, `express.raw({ limit: '64mb' })`), `POST /query`, `GET /schema/:practiceId`, `DELETE /:practiceId`.
- **Security:** uploads are stored per-id under `data/practice/` and **every** handle is opened `{ readonly: true }`, so writes are impossible; SQL is further restricted to `SELECT`/`WITH` (`READ_RE`) for a clearer message than a driver error. Ids must match a strict UUID shape (`ID_RE`) and the filesystem path is derived **only after** that validation, so no traversal reaches the fs. The upload is verified against the 16-byte `SQLite format 3\0` header before being accepted. Table and column names come from the uploaded file, so identifiers are escaped (`quoteId` doubles `"`) before interpolation.
- **Quota:** `MAX_DBS = 50`, `DB_TTL_MS = 24h`, swept lazily on every import (no background timer) — expired files are dropped, then the oldest are evicted until the incoming file fits. `ponytail:` fixed caps plus evict-oldest could evict a database still in active use, but the TTL and cap keep that rare; add per-client rate limiting or auth if abused.
- **Dependencies:** `better-sqlite3`, `crypto.randomUUID`, `node:fs`.

---

## Styles & assets

- **CSS Modules** — one `<Component>.module.css` beside almost every component (54 stylesheets in `src/components/`). The pairing is 1:1 with a handful of deliberate exceptions: `EditTableModal.module.css` is shared by `RelationshipModal` and `SqlPreviewModal`; `TableEditorTabs.module.css` is shared by `TableEditorTabs`, `LiveDbTabs` and `UserGuide`; `SqlPreviewModal.jsx`, `RelationshipModal.jsx`, `CommandPalette.jsx`, `LiveDbTabs.jsx`, `UserGuide.jsx` and `editMeasurement.js` therefore own no stylesheet of their own. Vite compiles CSS Modules natively, so `styles.foo` resolves to a real class string inside the vitest component run too — no test configuration is needed for them.
- **`src/index.css`** — the global stylesheet: CSS custom properties for both themes (the single-accent palette), resets, and the shared `.btn` / `.input` / `.select` primitives that the modules compose with (`className={`btn ${styles.act}`}`).
- **`src/assets/`** — static assets referenced by the app shell: `hero.png`, `react.svg`, `vite.svg`.

---

## Build / tooling — additional entries

- **`vitest.config.js`** — component tests only: `jsdom` environment, `test/ui/setup.js` setup file, `include: ['test/ui/**/*.test.jsx']`. The node:test suites under `test/**/*.test.mjs` are run by `npm test` and are deliberately **not** matched here.
- **`test/ui/`** — 5 vitest component suites (`AchievementsPanel`, `LiveColumnGrid`, `RecordForm`, `ResultChart`, `ReviewView`) plus `setup.js`.
- **`scripts/generate-docs.cjs`** — renders `docs/USER_GUIDE.html` to `docs/USER_GUIDE.pdf` (headless puppeteer, A4, backgrounds on) and to `.docx` via the `docx` package.
- **`scripts/make-sample-db.cjs`** — generates a realistic relational SQLite database for verifying the discovery and ERD paths end to end. `node scripts/make-sample-db.cjs [outPath]`, default `data/sample-shop.db`.
- **`scripts/seed-learn-db.mjs`** — seeds the deterministic e-commerce teaching dataset. `seedDatabase(db)` populates **any** better-sqlite3 handle — the on-disk `data/learn.db` for read-only lessons and fresh in-memory databases for the writable sandbox — with byte-identical data every call (a local seeded LCG), which is exactly what makes the sandbox grader's user-effect vs solution-effect comparison fair. Regenerate with `node scripts/seed-learn-db.mjs`.
- **`scripts/verify-*.cjs`** — 14 puppeteer harnesses that drive the **real running app** and screenshot the result: `verify-advisor`, `verify-aimodal`, `verify-askai`, `verify-connections`, `verify-data`, `verify-drag`, `verify-dropfk`, `verify-edit`, `verify-erd`, `verify-explorer`, `verify-multiselect`, `verify-persist`, `verify-relationship`, `verify-tabs`. Each takes `URL` (default `http://localhost:5188`) and `OUT` (default a temp PNG) from the environment and drives the UI by visible text.
- **`scripts/benchmark/`** — `generate-schema.mjs` (synthetic large-schema generator) and `bench.md` (recorded results).

---

## Corrections to existing entries

_All items previously listed here have been applied to the entries above (engine counts 14→20, `drivers.js` per-engine modules + proxy routing, `erdLayout` components/rotation/display modes, the `DataModal` rewrite, the full `api.js` registry, build/tooling counts, dead CSS references, `AIFeatures`). Verified 2026-09-05 against the source.

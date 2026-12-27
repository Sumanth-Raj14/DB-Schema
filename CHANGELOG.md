# Changelog

All notable changes to PLC Schema Editor will be documented in this file.
Format follows Keep-a-Changelog. Deep detail per area lives in `docs/audit/` and the
mandatory docs (`FEATURE_CATALOG.md`, `MODULE_REFERENCE.md`, `ARCHITECTURE.md`, etc.).

## [3.0.0] - 2026-06-28

Native relational database workbench release — DBeaver/DataGrip-class tooling added alongside the existing PLC register editor. 158 automated tests (`node --test`, up from 102); build green (Vite); lint clean on all touched files.

### Added

**Native Relational Model — root-cause fix**
- Introduced `src/utils/relationalModel.js` (`buildRelationalSchema`, `computeRelationships`, `allTables`, `schemaStats`, `formatType`) as the canonical live-DB data model. The explorer and Live ERD render directly from introspection results — no lossy "import to PLC" conversion step. The PLC register editor is untouched and fully operational alongside this new model.

**Engine coverage: 12 → 14**
- Added **Oracle** (`introspectOracle` via lazy `oracledb`, USER_* catalog → shared mapper) and **MongoDB** (`inferMongoSchema`, pure — sampled-doc field-type inference, collections→tables) to the engine registry (`server/ENGINES`, `src/utils/engines.js`). All prior wire-protocol engines retained (Postgres, MySQL, MariaDB, SQL Server, SQLite, CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora PG/MySQL, Azure Synapse).

**Multi-schema enriched discovery (`server/drivers.js` + mappers)**
- **SQLite**: composite FKs, ON DELETE/UPDATE rules, UNIQUE constraints, view definitions, autoincrement, row counts, schema namespacing (fully live-verified).
- **Postgres**: rewritten to multi-schema, set-based catalog queries (`pg_class`/`pg_constraint`/`pg_index`/`pg_enum`/`pg_extension`) — eliminates N+1 queries and `public`-only restriction. Discovers all user schemas, composite FK cascade rules, uniques, indexes, sequences, materialized views, row-count estimates, autoincrement, enums, and extensions.
- **MySQL**: FK cascade rules + composite grouping, uniques, row counts, schema tag, autoincrement.
- **SQL Server**: rewritten to set-based `sys.*` multi-schema queries — composite FK cascade rules, uniques, indexes, identity columns, row counts.
- Engine-agnostic catalog mapper `server/introspectPg.js` (`mapPostgresCatalog` / alias `mapCatalog`) shared by Postgres, SQL Server, and Oracle.

**Live ER Diagram (`src/components/LiveDiagram.jsx`)**
- Renders connected database directly from the relational model — real SQL types, real FK relationships, no PLC conversion.
- Force-directed auto-layout with gravity and box-aware no-overlap, deterministic seeding (`src/utils/erdLayout.js`).
- Draggable nodes with manual layout persisted per (engine, database, schema) in localStorage; auto-arrange, grid-snap, lock.
- Multi-select (shift-click), lasso selection (shift-drag on background), group drag, "N selected" badge.
- Viewport culling (`visibleNodeIds`) — only on-screen cards and edges are rendered; handles thousands of tables.
- Pan/zoom (cursor- and center-anchored), minimap, fit-to-screen, FK crow's-foot cardinality markers, optional dashed relationships, PK/FK/unique/nullable indicators, row-count badges, type display toggle, table search, legend.
- Relationship drag-to-create: drag a column's FK handle to a target table → `RelationshipModal`.
- Double-click a table card → `EditTableModal`.

**Tree Explorer (`src/components/SchemaTree.jsx` + `src/utils/schemaTree.js`)**
- Hierarchy: Server → Database → Schema → {Tables, Views, Procedures, Functions, Triggers, Sequences, Enums} + Extensions; table children include Columns, Indexes, and Foreign Keys.
- Virtualized rows, lazy child materialization (thunks), search/filter with auto-expand on match, expand-all/collapse-all, per-object-type icons.
- Right-click context menu: View data, Show in diagram, Copy SELECT / column list / name / definition.
- Hosted in a split-pane layout (tree | diagram | right dock).

**Connection system overhaul (`src/components/ConnectionManager.jsx`, `server/routes/connections.js`, `server/db.js`)**
- Full CRUD: create, edit, duplicate (server-side, copies encrypted secret), delete, test, connect.
- Favorites (star), Recent, and Groups/folders sections (`src/utils/connectionPrefs.js`, localStorage).
- SSL/TLS toggle + verify-cert option + configurable connect timeout (wired into pg/mysql/mssql drivers).
- SSH tunnel: host/port/user/password/private-key fields; `server/sshTunnel.js` (`buildTunnelConfig` pure + `openTunnel` via lazy `ssh2` port-forward); `withConn` wrapper routes test/exec/introspect through the tunnel; secrets encrypted at rest and stripped from all API responses (`crypto.decryptConnSecrets`).
- Environment-variable substitution (`${VAR}`) in connection fields resolved at connect time (`server/connEnv.js`).
- Connection pooling with auto-reconnect (opt-in via `conn.pooled`): `server/pool.js` keyed registry with idle eviction; `pg.Pool` / mysql pool. Default per-request path unchanged.
- Classified error diagnostics (`server/connectionErrors.js`): AUTH_FAILED, CONN_REFUSED, DNS_FAILURE, TIMEOUT, HOST_UNREACHABLE, SSL_REQUIRED, SSL_ERROR, DB_NOT_FOUND, PERMISSION_DENIED, DRIVER_MISSING (names the absent package), FILE_NOT_FOUND, READ_ONLY, SQL_ERROR, UNKNOWN — each with title, recovery hints, and raw detail. Surfaced via `src/components/Diagnostics.jsx` in test, introspect, query, and run-migration failures.

**AI: Natural-language → SQL + schema explain (`src/components/AskAiPanel.jsx`, `src/utils/aiSql.js`, `aiProvider.js`)**
- NL→SQL over the live schema (schema serialized as prompt context); SQL extraction; read-only Run → results grid; Copy. Dialect-aware.
- "Explain schema" mode returns a markdown description of the database.
- Reuses the existing multi-provider proxy (Anthropic / OpenAI / Gemini / OpenRouter) and locally stored keys from `aiProvider.js`.
- Docked in the Database tab right pane, sharing the dock with the Schema Advisor.

**Schema Advisor (`src/components/AdvisorPanel.jsx`, `src/utils/schemaAdvisor.js`)**
- Local, AI-free review: NO_PK, UNINDEXED_FK, MISSING_FK (detected via `*_id` column naming), ORPHAN_TABLE — each with suggested SQL, Copy, and Apply (write-mode, gated by `ALLOW_DB_WRITES`).

**In-diagram editing, relationship management, and migration apply (`EditTableModal`, `RelationshipModal`, `src/utils/ddlGenerate.js`, `applyMigration.js`)**
- In-diagram editing: rename table, rename/retype columns, toggle NOT NULL, add/drop columns → live ALTER migration preview with dialect-aware DDL (Postgres / MySQL / SQLite / SQL Server). Existing FKs can be dropped inline. Changes are never auto-applied.
- Relationship creation including composite (multi-column) FKs with ON DELETE/UPDATE rules.
- Apply migrations (write-back): statement splitting + two-click confirmation, gated by server `ALLOW_DB_WRITES=1`. Verified live on SQLite.
- Schema SQL export: full CREATE TABLE + FK ALTER script (`schemaToSQL`), copyable via `SqlPreviewModal.jsx`.
- DDL utilities: `diffTableToDDL`, `foreignKeyDDL`, `dropForeignKeyDDL`, `createTableDDL`, `schemaToSQL`, `dataQuery`, `splitStatements`.

**Data browser (`src/components/DataModal.jsx`)**
- Right-click table → "View data" → paginated row grid. Dialect-aware LIMIT/OFFSET via `dataQuery`. Prev/Next pagination, nulls rendered as ∅, Esc-close.

**Multiple tabs (`src/components/DatabaseBrowser.jsx`)**
- Per-connection tabs with per-connection introspection cache (instant switch between open connections). Close tab. Refresh forces re-introspection.

### Improved

- `AIFeatures.jsx`: resolved undefined CSS-module class references (`modalHeader`, `closeBtn`) that left AI modals unstyled; migrated inline styles to `Modals.module.css` shared utility classes (116 → 75 inline style properties).
- Design tokens (Blackbox lime/orange; dark + light modes) standardized via `src/index.css`.

### Fixed

1. `DatabaseBrowser` crashed with a temporal dead zone error on `DB_LABELS` whenever saved connections existed on the Databases tab.
2. Editing a connection wiped its password — the PUT handler re-encrypted a blank value; password is now preserved when the field is left empty.
3. Connection Manager could not be opened from the landing view once connections existed — added a Manage button to that view.
4. ERD zoom was anchored to the canvas origin so content slid away from the cursor; zoom is now cursor- and center-anchored.
5. `AIFeatures` modals were unstyled due to undefined CSS-module class names (`modalHeader`, `closeBtn`).
6. `AI_MODELS` undefined caused the AI modal header to crash after an API key was set.
7. `SQLImportModal` threw a ReferenceError on SQL import because the `rows` prop was not passed.
8. The error classifier did not recognize Node ESM "Cannot find package" messages, causing driver-missing errors to be mislabeled as UNKNOWN.
9. Force-layout flung FK-less nodes approximately 30,000 px away from the canvas — resolved by adding gravity and a sane spring constant `k`.

### Technical Notes

- **SQLite**: fully verified end-to-end — live introspection, data browser, `CREATE INDEX` apply with `ALLOW_DB_WRITES=1`.
- **Postgres, MySQL, SQL Server**: pure-core logic unit-tested with fixtures; live connect/query paths written and lint- and build-clean but not run against real servers in the CI environment (no Docker/DB available at build time).
- **Oracle / MongoDB / SSH tunnel / pooling**: lazy-load pattern — graceful `DRIVER_MISSING` diagnostic when `oracledb`, `mongodb`, or `ssh2` is not installed. Pooling is opt-in (`conn.pooled`). These paths are fixture- and logic-verified only; live verification requires the respective npm packages and a reachable server.
- UI flows verified via Puppeteer screenshot tests: ERD, tree explorer, connection manager + diagnostics, drag, multi-select, edit modal, relationship modal, data browser, SQL export, and multiple tabs.
- Read-only access is enforced at both the application and driver layers; write operations are gated by the `ALLOW_DB_WRITES` environment variable.
- Test coverage: 102 → **158 passing** tests. New suites: `relationalModel`, `erdLayout`, `schemaTree`, `connectionErrors`, `connectionPrefs`, `introspectPg`, `introspectMssql`, `aiSql`, `schemaAdvisor`, `ddlGenerate`, `connEnv`, `introspectMongo`, `sshTunnel`, `pool`.

## [2.1.0] - 2026-06-13

Hardening, DB DevOps, AI assist, and enterprise-foundation release. 58 automated tests; build green.

### Added
- **Drift detection** — compare a live DB against the working model → reconciliation migration (`src/utils/introspectNormalize.js`, DatabaseBrowser "Detect Drift").
- **DB-A-vs-DB-B compare** — diff two live connections (`compareIntrospections`, "Compare DB…").
- **Views & materialized views** modeling — `objType`/`viewSql`; multi-dialect `CREATE [MATERIALIZED] VIEW`; view-aware diff/migration.
- **Stored procedures / functions / triggers** modeling — verbatim-DDL definition objects; reverse-engineered from PG/MySQL/SQLite.
- **8 new DB engines** (4→12) via wire-protocol reuse: MariaDB, CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora (PG/MySQL), Azure Synapse.
- **Exports**: SVG diagram, PDF diagram (print), DBML, Mermaid ERD; **DBML import**; Flyway + Liquibase (YAML/XML) migration changelogs.
- **AI**: NL→schema generation; rule-based normalization checker, index advisor, relationship suggestions; schema **health score** (Architecture/Performance/Security/Maintainability).
- **Multi-provider AI** — the `/api/ai` route now supports **Anthropic, OpenAI (ChatGPT), Google Gemini, and OpenRouter** via direct `fetch` (no new SDK deps). Per-provider env keys (`ANTHROPIC_/OPENAI_/GEMINI_/OPENROUTER_API_KEY`) or BYO key; provider/model picker in AI settings (`server/aiProviders.js`, 7 tests).
- **Auth/RBAC** (flag-gated `REQUIRE_AUTH`): scrypt sessions, login UI, roles (owner/admin/architect/dba/developer/editor/viewer); **audit log** with reason capture.
- **Server-side schema version store** + continuous working-state sync; restore-specific-version UI; duplicate table; explicit FK cardinality labels (1:1 / 1:N).
- **Test suite** (`node --test`, zero deps) — 58 tests across utils + server routes + auth.
- Benchmark harness (`scripts/benchmark/`); QA checklist (`docs/QA_CHECKLIST.md`); full audit (`docs/audit/`).
- `start.bat` — single all-in-one Windows launcher (menu: run web+API / web only / Electron / build / test / lint / docs / install). Replaces `run.bat` and `generate-docs.bat`.

### Improved
- **Command palette (Ctrl/⌘-K)** — "search everywhere": fuzzy-search and run any action (navigate tabs,
  open tools, apply/undo, toggle theme) or jump to any table. Keyboard-first power-user workflow
  (`CommandPalette.jsx`, `commandFilter.js`; 6 tests).
- Top toolbar no longer overflows (horizontal scroll, non-shrinking controls).
- **Sidebar object navigation** — filter/search box, object-type badges (VIEW/PROC/etc.), ARIA roles; cleaned unused code.
- Diagram performance: viewport culling (boxes + FK edges) + rAF-coalesced pan.
- Connection secrets encrypted at rest (AES-256-GCM); passwords never returned to client.
- Schema-diff engine: NOT NULL/DEFAULT/UNIQUE changes emitted; ClickHouse ENGINE; escaped defaults; duplicate-key warnings.

### Fixed
- **Top toolbar overflow** — `rightControls` now scrolls horizontally (non-shrinking buttons) instead of overflowing the window (`TopNav.module.css`).
- **Electron desktop API crash** (`ERR_DLOPEN_FAILED` / NODE_MODULE_VERSION mismatch) — `electron/main.js` now starts the API under **system Node** (matching the `better-sqlite3` ABI) instead of Electron's bundled Node, with a `fork()` fallback.
- `start.bat` parse failure — CRLF line endings + removed a `)` inside an `if (...)` block.
- SqlEditor missing React `key`s (used non-existent `r.id`/`c.id`) in the schema tree and preview tables — fixed (caught by browser E2E QA).
- `diffSchemas` false positives: `false`-vs-absent flags; PLC `w` (register width) wrongly driving SQL ALTERs.
- `exportUtils`/`schemaDiff` default-value escaping (`isNaN` pitfalls); bigint→i16 import narrowing; QueryBuilder alias collisions, WHERE-vs-HAVING, dangling FK joins.
- React: Diagram auto-layout stale closure; TableEditor shift-range selection; SchemaContext autosave timer reset; `migrateSchema` side-effect-in-render.

### Security
- Electron hardening: `sandbox:true`, production CSP, navigation/window-open guards.
- Server bound to loopback; CORS restricted to localhost; read-only SQL guard + session-level read-only enforcement; MSSQL parameterized introspection; server-side AI key; optional API token + mandatory auth path.

### Technical Notes
- Canonical model still localStorage between saves (server versioning/sync additive). See `OPEN_ITEMS.md`.
- Live-DB paths implemented + logic-tested but require a real-DB smoke test (`docs/QA_CHECKLIST.md` §3).

## [2.0.0] - 2026-05-11

### Added
- 🤖 **AI Schema Assistant** - Chat interface for help with data types, schema design, SQL import
- ⚡ **Quick Start Wizard** - Beginner-friendly step-by-step guide with pre-built templates
- 📥 **SQL Import** - Import CREATE TABLE statements to generate schema fields
- 👥 **Team Collaboration** - Share links, version snapshots, export options
- 📄 **Documentation Generator** - Generate PDF, DOCX, HTML, Markdown

### Templates Added
- Temperature Monitoring (8 fields)
- Production Line (12 fields)
- Quality Control (10 fields)
- Equipment Maintenance (6 fields)

### Updated
- Improved in-app guide with new feature documentation
- BBF (Blackbox Factories) branding applied consistently
- UI improvements for better usability

---

## [1.0.0] - 2026-03-28

### Added
- Initial release
- Visual schema editor with spreadsheet interface
- ERD diagram visualization
- SQL editor with syntax highlighting
- 12+ export formats (PostgreSQL, MySQL, InfluxDB, MongoDB, etc.)
- Undo/redo functionality
- Auto-save feature

---

### Migration Notes

Upgrade from 1.x to 2.x:
- No migration needed - data is backward compatible
- All existing schemas will work in V2
- New features are opt-in

---

/// Blackbox Factories — Industrial Automation Solutions
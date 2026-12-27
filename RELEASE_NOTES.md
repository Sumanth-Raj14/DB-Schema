# RELEASE_NOTES.md

Full chronological detail: [`CHANGELOG.md`](CHANGELOG.md). Validation: [`docs/QA_CHECKLIST.md`](docs/QA_CHECKLIST.md).

---

## v3.0.0 — 2026-06-28

**Theme:** Native relational database workbench — a DBeaver/DataGrip-class DB workbench added
alongside the existing PLC register editor. The live database is now a **first-class, native
relational model** rendered directly by the explorer and live ERD — no lossy "Import to PLC"
step required. Additive: all existing PLC editor features are untouched.

### Major features

- **Native relational model** (`relationalModel.js`): `buildRelationalSchema`, `computeRelationships`,
  `allTables`, `schemaStats`, `formatType` — the ERD and tree explorer render this directly from
  live introspection, not a PLC conversion.
- **14 database engines** (up from 12): Oracle (`oracledb`, lazy) and MongoDB (schema sampling) added
  alongside all prior wire-protocol engines (Postgres, MySQL, MariaDB, SQL Server, SQLite,
  CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora PG/MySQL, Azure Synapse).
- **Multi-schema enriched discovery**: Postgres rewritten to set-based `pg_class`/`pg_constraint`
  catalog queries (all user schemas, composite FKs + cascade rules, enums, extensions, sequences,
  materialized views, row-count estimates). SQL Server rewritten to `sys.*` multi-schema. SQLite,
  MySQL similarly enriched (composite FKs, UNIQUE, ON DELETE/UPDATE, row counts, autoincrement).
- **Interactive live ERD** (`LiveDiagram.jsx`): force-directed auto-layout with gravity + no-overlap
  (`erdLayout.js`); draggable nodes with manual layout persisted per (engine, database, schema) in
  localStorage; auto-arrange, grid-snap, lock; multi-select (shift-click), lasso (shift-drag),
  group drag, "N selected" badge; viewport culling (`visibleNodeIds`) for thousands of tables;
  pan/zoom (cursor- and center-anchored), minimap, fit-to-screen; FK crow's-foot cardinality,
  optional dashed relationships, PK/FK/unique/nullable indicators, row-count badges, type toggle,
  table search, legend.
- **Tree explorer** (`SchemaTree.jsx`): Server → Database → Schema → {Tables, Views, Procedures,
  Functions, Triggers, Sequences, Enums} + Extensions; table children = columns, Indexes, Foreign
  Keys. Virtualized rows, lazy child materialization, search/filter with auto-expand, expand/collapse
  all, per-object icons, right-click context menu (View data, Show in diagram, Copy SELECT/columns/
  name/definition). Hosted in a split-pane layout (tree | diagram | right dock).
- **Connection system** (full overhaul): create, edit, duplicate (server-side, copies encrypted
  secret), delete, test, connect; favorites (star) + Recent + Groups/folders sections
  (`connectionPrefs.js`); SSL/TLS toggle + verify-cert + configurable timeout; SSH tunnel (host/port/
  user/password/private-key, lazy `ssh2`, secrets encrypted at rest + stripped from API responses);
  environment-variable substitution `${VAR}` in connection fields; connection pooling + auto-reconnect
  (opt-in `conn.pooled`, pg.Pool/mysql pool, idle eviction); classified error diagnostics
  (`connectionErrors.js`): AUTH_FAILED, CONN_REFUSED, DNS_FAILURE, TIMEOUT, HOST_UNREACHABLE,
  SSL_REQUIRED, SSL_ERROR, DB_NOT_FOUND, PERMISSION_DENIED, DRIVER_MISSING, FILE_NOT_FOUND,
  READ_ONLY, SQL_ERROR, UNKNOWN — each with title + recovery hints surfaced via `Diagnostics.jsx`.
- **AI natural-language → SQL** (`AskAiPanel.jsx`): NL query over the live schema (schema serialized
  as prompt context), extract SQL, Run (read-only) → results grid, Copy; Explain schema mode
  (markdown description). Reuses existing multi-provider proxy (Anthropic/OpenAI/Gemini/OpenRouter).
- **Schema advisor** (`AdvisorPanel.jsx`): local, AI-free — NO_PK, UNINDEXED_FK, MISSING_FK,
  ORPHAN_TABLE, each with suggested SQL + Copy + Apply (write-mode gated).
- **Data browser** (`DataModal.jsx`): right-click table → View data → paginated row grid
  (dialect-aware LIMIT/OFFSET), Prev/Next, nulls shown as ∅.
- **In-diagram editing + relationship management**: double-click a table → `EditTableModal`
  (rename table/columns, retype, toggle NOT NULL, add/drop columns → live ALTER migration preview,
  dialect-aware pg/mysql/sqlite/mssql); relationship drag-to-create via FK handle → `RelationshipModal`
  (composite multi-column FKs, ON DELETE/UPDATE); drop existing FKs; never auto-applied.
- **Apply-to-DB migrations**: split statements + execute (two-click confirm), gated by server
  `ALLOW_DB_WRITES=1`. Verified live on SQLite.
- **Schema SQL export**: full CREATE TABLE + FK ALTER script (`schemaToSQL`), copyable via
  `SqlPreviewModal.jsx`.
- **Multiple connection tabs** (`DatabaseBrowser.jsx`): per-connection introspection cache (instant
  switch), close tab, Refresh forces re-introspect.

### Improvements

- Postgres/SQL Server/MySQL discovery rewrites: set-based catalog queries, composite FK grouping,
  multi-schema support — eliminates N+1 queries and `public`-only limitation.
- Engine-agnostic catalog mapper (`introspectPg.js`: `mapPostgresCatalog`/`mapCatalog`) reused by
  Postgres, SQL Server, and Oracle.
- `AIFeatures.jsx` crash fixes: undefined CSS-module classes (`modalHeader`, `closeBtn`) now defined
  in `Modals.module.css`; `AI_MODELS` undefined crash resolved; `SQLImportModal` missing `rows` prop
  resolved.
- ERD zoom now cursor- and center-anchored (content no longer slides away on zoom).
- Force-layout gravity added — FK-less nodes no longer flung ~30,000px away.
- 158 passing tests (up from 102); 14 new test suites covering all new server + client utilities.

### Fixes

1. `DatabaseBrowser` crashed on TDZ of `DB_LABELS` on Databases tab when saved connections existed.
2. Editing a connection wiped its password (PUT re-encrypted blank) — now preserved when blank.
3. Couldn't open connection manager from landing view once connections existed — Manage button added.
4. ERD zoom anchored to origin — now cursor/center-anchored.
5. `AIFeatures` modals unstyled (undefined `modalHeader`/`closeBtn` CSS-module classes).
6. `AI_MODELS` undefined → AI modal header crashed once an API key was set.
7. `SQLImportModal` missing `rows` prop → ReferenceError on SQL import.
8. Error classifier didn't recognize Node ESM "Cannot find package" → driver-missing mislabeled.
9. Force-layout flung FK-less nodes ~30,000px away (added gravity + sane `k`).

### Breaking changes

- **None to existing PLC features.** All changes are strictly additive; the PLC register editor,
  localStorage schema model, and all prior export formats are untouched.
- New optional server columns (`ssl`, `ssl_reject_unauthorized`, `timeout`, `ssh_*`) are added via
  idempotent `ALTER TABLE … ADD COLUMN IF NOT EXISTS` migrations in `server/db.js` — existing
  connection rows are unaffected.

### Migration notes

- **DB migration**: `server/db.js` auto-applies idempotent migrations on startup. New columns added
  to the connections table: `ssl`, `ssl_reject_unauthorized`, `timeout`, `ssh_host`, `ssh_port`,
  `ssh_user`, `ssh_password`, `ssh_private_key`. No manual SQL required; existing rows default to
  `null`/off.
- **Optional packages** for new engines — install only what you need:
  ```
  npm install oracledb       # Oracle support
  npm install mongodb        # MongoDB support
  npm install ssh2           # SSH tunnel support
  ```
  Without these packages the app starts normally; affected engines report `DRIVER_MISSING` with
  install instructions.
- **Write gating unchanged**: `ALLOW_DB_WRITES=1` is still required for any DDL apply (ALTER, CREATE,
  DROP). Read-only mode is the default.
- All prior env vars (`REQUIRE_AUTH`, `API_TOKEN`, `DB_PATH`, `HOST`, `ANTHROPIC_API_KEY`, etc.)
  continue to work unchanged.

### Upgrade instructions

1. Pull the latest code.
2. Run `npm install` (installs updated dependencies; optional engine packages listed above are
   separate).
3. Start the app: `npm run dev:all` (or `start.bat` on Windows).
4. The server applies DB migrations automatically on first start — no manual steps.
5. **SQLite** is fully verified end-to-end (introspect, data browser, apply migrations with
   `ALLOW_DB_WRITES=1`). Other engines (Postgres, MySQL, SQL Server, Oracle, MongoDB, SSH, pooling)
   are unit-tested with fixtures and build-clean, but require live servers to validate in your
   environment.

---

## v2.1.0 — 2026-06-14

**Theme:** Database DevOps, AI-assisted design, and the enterprise foundation — with a full
zero-dependency test suite (58 tests) and an evidence-based audit (`docs/audit/`).

### Major features
- **Drift detection** and **DB-A-vs-DB-B compare** with auto-generated reconciliation migrations.
- **Full object catalog**: views, materialized views, stored procedures, functions, triggers — modeled,
  exported, diffed, diagrammed, and reverse-engineered (PG/MySQL/SQLite).
- **12 database engines** (up from 4) via wire-protocol reuse.
- **AI assistance**: natural-language → schema generation; rule-based normalization checker, index advisor,
  relationship suggestions; a 0–100 **schema health score**.
- **Migration interop**: Flyway and Liquibase (YAML/XML) changelog export.
- **New diagram/interop formats**: SVG, PDF, DBML (import + export), Mermaid ERD.
- **Enterprise foundation** (opt-in via `REQUIRE_AUTH`): authentication, RBAC, login UI, and an audit log;
  server-side schema version store with restore + continuous working-state sync.

### Improvements
- Diagram performance (viewport culling + rAF-coalesced pan); encrypted credentials at rest; hardened
  schema-diff engine (constraints, ClickHouse engine, escaping, warnings).

### Fixes
- Numerous diff/export/React correctness fixes (alias collisions, WHERE/HAVING, default escaping,
  bigint narrowing, stale-closure layout, selection mapping). See `CHANGELOG.md`.

### Security
- Electron sandbox + CSP + navigation guards; loopback bind + localhost CORS; read-only SQL enforcement
  (app + driver layers); server-side AI key. See `docs/audit/SECURITY.md`.

### Breaking changes
- None. All changes are additive and backward-compatible with v2.0 schemas.

### Migration / upgrade notes
- No data migration required; existing localStorage schemas load unchanged.
- New env vars (all optional): `REQUIRE_AUTH`, `API_TOKEN`, `DB_PATH`, `HOST`, `ALLOW_DB_WRITES`,
  `ANTHROPIC_API_KEY`. Defaults preserve prior single-user, no-auth behavior.
- Existing install DBs auto-migrate (idempotent schema upgrades in `server/db.js`).

### Known limitations (see `OPEN_ITEMS.md`)
- Live-DB paths require a real-database smoke test before production reliance (`docs/QA_CHECKLIST.md` §3).
- No SSL/TLS or SSH tunnel; no real-time collaboration / SSO; canonical model still localStorage.

---

## v2.0.0 — 2026-05-11
AI assistant (chat), Quick Start wizard, SQL import, share links + version snapshots, documentation
generator, schema templates. (See `CHANGELOG.md`.)

## v1.0.0 — 2026-03-28
Initial release: visual schema editor, ERD, SQL editor, 12+ export formats, undo/redo, auto-save.

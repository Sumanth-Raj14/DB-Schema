# FEATURE_CATALOG.md — Master Feature Documentation

Single source of truth for every feature. Status: ✅ working · 🟡 partial · ❌ absent.
Cross-refs: [`ARCHITECTURE.md`](ARCHITECTURE.md) · [`MODULE_REFERENCE.md`](MODULE_REFERENCE.md) ·
[`SYSTEM_WORKFLOW.md`](SYSTEM_WORKFLOW.md) · [`OPEN_ITEMS.md`](OPEN_ITEMS.md).

> **Read this first: there are TWO data models, not one.** Earlier revisions of this file
> declared the register model as universal, which is wrong and made §1-9 read as though the
> PLC editor were the whole product. It is one of two lanes.
>
> | | Live database lane (the default) | PLC / InfluxDB lane |
> |---|---|---|
> | Model | `RelationalSchema` — `{schemas:[{tables,views}], relationships, enums, stats}` from `src/utils/relationalModel.js` | `measurement` = an object (`{id,label,color,objType?,viewSql?}`); `row` = a field (`{sub,key,dtype,itype,w,pk,nn,uq,fk,ai,chk,def,tag}`) |
> | Source | introspected from a real connection | authored in the app |
> | Persistence | server SQLite — connections (encrypted), history, scripts, users, audit, vfks | `localStorage` (canonical) + optional server version store |
> | Where | Databases tab; **Database** lane of Table Editor and Diagram | **PLC model** lane of Table Editor and Diagram |
>
> `editorLane` (`SchemaContext`) selects the lane and defaults to the database whenever a
> connection is active. `itype`/`w` are register interpretation and bit width — they have no
> meaning for a live database. Converting a live schema INTO the register shape is lossy; see
> §10.1.
>
> Sections 1-9 below are the original PLC-era catalogue and use its vocabulary throughout.
> Sections 10-16 describe the database workbench. Where the two disagree, **10-16 are current** —
> §11 supersedes the engine counts in §3.1 and §10.2, and §13 supersedes §10.9.
>
> `localStorage` now holds only per-user view state: ERD layout, grid preferences, saved
> filters/layouts/forms, Learn progress and AI keys.

See also `OPEN_ITEMS.md`.

---

## 1. Schema Modeling

### 1.1 Table editor — ✅
- **Category:** Modeling. **Purpose:** create/edit tables & columns. **Value:** core authoring.
- **Roles:** all (viewer read-only when auth on). **Inputs:** user edits. **Outputs:** model state.
- **UI:** Table tab (`TableEditor.jsx`). **Backend:** none (client). **Validation:** key required; dup-key warning.
- **Edge cases:** sort/filter + shift-select mapping (fixed); drag-reorder. **Status:** working.
- **Future:** bulk cross-table edit, copy/paste columns.

### 1.2 Object types: tables, views, materialized views, procedures, functions, triggers — ✅
- **Purpose:** model the full object catalog. **Inputs:** `objType` + `viewSql` (definition body).
- **Outputs:** dialect DDL (`CREATE [MATERIALIZED] VIEW … AS`; routines emitted verbatim).
- **Modules:** `Modals.jsx` (MeasurementModal), `exportUtils.js`, `schemaDiff.js`, `Diagram.jsx` badges.
- **Edge cases:** matview degrades to view on engines lacking it. **Future:** routine body parsing for deps.

### 1.3 Keys & constraints — 🟡
- PK ✅, FK 🟡 (single-column `"table.col"` string; **composite ❌**), unique ✅, not-null ✅,
  default ✅ (escaped), auto-increment ✅, index 🟡 (via `tag`), check 🟡 (raw expression).
- **Security:** unescaped CHECK expression is a known low-risk gap (`OPEN_ITEMS.md`).

### 1.4 Duplicate table — ✅
- **Module:** `SchemaContext.duplicateMeasurement` + MeasurementModal button. Copies table + columns under a unique id.

---

## 2. Diagram (ER Visualization)

### 2.1 Interactive ER diagram — ✅
- **Module:** `Diagram.jsx`. **Features:** zoom/pan, minimap, zoom-to-fit, grid auto-layout, drag,
  PNG export, per-table colour, paradigm switch (relational/graph/document/time-series).
- **Performance:** viewport culling (boxes + FK edges) + rAF-coalesced pan. **Inputs:** measurements/rows/positions.
- **Missing:** orthogonal routing, grid snap/alignment, layers, multiple diagrams.

### 2.2 FK edges + cardinality — ✅
- Crow's-foot edges with `1:1` (unique/PK source) vs `1:N` labels. **Edge case:** culled when both endpoints off-screen.

---

## 3. Database Connectivity

### 3.1 Connections — ✅ ~~(12 engines)~~ → **20, see §11**
- **Purpose:** connect to live DBs. **Engines:** PostgreSQL, MySQL, MariaDB, SQLite, SQL Server,
  CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora (PG/MySQL), Azure Synapse (wire-reuse).
- **UI:** `ConnectionManager.jsx`. **Backend:** `/api/connections` (`routes/connections.js`), `drivers.js`.
- **DB tables:** `connections` (SQLite). **Security:** passwords AES-256-GCM at rest (`crypto.js`); never returned to client (`hasPassword` flag).
- **Validation:** type ∈ `ENGINES`. ~~**Missing:** SSL/TLS, SSH tunnel, Oracle/Mongo/Snowflake live connect.~~ **All shipped: SSL/TLS, SSH tunnel, SOCKS5/SOCKS4/HTTP proxy, and Oracle / MongoDB / Snowflake drivers. See section 11.**

### 3.2 Query execution — ✅
- **UI:** `SqlEditor.jsx` → `/api/query`. **Security:** read-only guard (sanitizer + keyword-anywhere +
  multi-statement reject) + **session-level read-only** (PG `default_transaction_read_only`, MySQL
  `SET SESSION TRANSACTION READ ONLY`, MSSQL txn-rollback, SQLite readonly). Client cannot grant writes.

### 3.3 Reverse engineering — ✅ (tables/views/relationships + routines)
- **Module:** `drivers.js introspect*`. Tables, columns, PK/FK, indices; **procedures/functions/triggers**
  for PG/MySQL/SQLite (best-effort, grant-tolerant; MSSQL routines = follow-up).
- **Output:** model objects (`introspectNormalize.js`, DatabaseBrowser Import-to-Editor).

---

## 4. Database DevOps

### 4.1 Schema diff & migration — ✅
- **Module:** `schemaDiff.js`. Diff model-vs-model; forward + rollback migration in 5 dialects;
  views (`CREATE OR REPLACE`), routines (recreate/DROP), constraint changes, ClickHouse ENGINE, warnings.
### 4.2 Drift detection — ✅ (live DB vs model) · 4.3 DB-A-vs-DB-B compare — ✅
- `introspectNormalize.js` `computeDrift` / `compareIntrospections` → diff + reconciliation migration.
### 4.4 Migration interop — ✅
- `migrationExport.js`: Flyway `V__/U__` scripts, Liquibase YAML + XML (with rollback).
- **Missing:** migration runner (apply/verify), Git/CI integration, drift monitoring daemon.

---

## 5. Import / Export

- **Export (~15):** SQL (PG/MySQL/SQLite/MSSQL/ClickHouse), InfluxDB line protocol, MongoDB, Cypher,
  Redis, Cassandra CQL, MQTT, JSON, CSV, Vector, **SVG**, **PDF**, **DBML**, **Mermaid**, HTML/Word docs.
- **Import:** CSV, JSON, schema JSON, **SQL DDL**, **DBML**, line protocol, live reverse-engineering.
- **Modules:** `exportUtils.js`, `diagramExport.js`, `formats/index.js`, `Modals.jsx` (RevEngModal, the Import schema window).

---

## 6. Validation, Health & AI

### 6.1 Validation + health score — ✅
- **Module:** `schemaHealth.js` `analyzeSchema`. Checks: missing PK, orphan/missing FK, circular refs,
  duplicate columns, invalid-type defaults, unindexed FKs, wide tables, PII heuristic, no-constraint tables.
- **Output:** issues + 0–100 score across Architecture/Performance/Security/Maintainability. **UI:** ValidatorModal.

### 6.2 AI suggestions (rule-based, no key) — ✅
- Normalization (1NF repeating groups, 3NF derived columns), index advisor, relationship suggestions (`*_id`→FK).

### 6.3 AI schema generation (NL→schema) — 🟡 (needs Anthropic key)
- **Module:** `aiSchema.js` + AIAssistantModal "Generate". Strict-JSON contract → merged tables. **Backend:** `/api/ai` (server-side key supported).

---

## 7. Versioning & Collaboration

### 7.1 Versioning — ✅
- Local snapshots + **server version store** (`/api/schemas`, `routes/schemas.js`); save/list/restore-specific;
  continuous working-state sync (debounced) when enabled. **UI:** CollaborationModal Versions tab.
### 7.2 "Collaboration" — 🟡
- Share-link (base64 URL) + JSON export. **Real-time multi-user/presence ❌** (CRDT — see OPEN_ITEMS).

---

## 8. Enterprise: Auth, RBAC, Audit — 🟡 (flag-gated)

- **Auth:** `REQUIRE_AUTH=1` → scrypt sessions, login UI (`AuthGate.jsx`), `/api/auth`.
- **RBAC:** owner/admin/architect/dba/developer/editor/viewer; viewer read-only enforced.
- **Audit:** append-only `audit_log` (actor/action/status/reason) on all mutations; owner-gated viewer.
- **Missing:** SSO/SAML/LDAP/SCIM, approval workflow, multi-tenant workspaces, per-route fine-grained RBAC.

---

## 9. Auxiliary
Test-data generator, line-protocol import, beginner wizard, config, keyboard shortcuts, theme toggle,
undo/redo, toasts — all ✅ (`Modals.jsx`, `SchemaContext.jsx`).

---

## 10. Database Workbench (v3.0.0) — Native Relational Model

> Added in v3.0.0 (2026-06-28). Sits alongside the existing PLC register editor; neither replaces the
> other. The live database is a first-class native relational model rendered directly — no lossy
> "Import to Editor" step required. ~~158 tests pass~~ **937 tests pass (`node --test`) plus 37 component tests (`vitest`)
> as of 2026-09-06. PostgreSQL and MongoDB are now live-verified against real servers
> (`npm run verify:live`).** SQLite, MySQL, MariaDB,
> SQL Server, the NoSQL engines and the time-series databases are live-verified too, each by its own
> `scripts/verify-*.mjs`. Oracle is unit-tested with fixtures only.

### 10.1 Native Relational Schema Model — ✅
- **Category:** Core data model. **Purpose:** represent a live DB as a first-class relational graph
  (tables, columns, FKs, relationships) without converting to the PLC register shape.
- **Business value:** enables the explorer, live ERD, advisor, and editing features to all work from
  one canonical, lossless model — eliminating the lossy "Import to Editor" root-cause bug.
- **User roles:** all authenticated roles (read); write-mode features gated by `ALLOW_DB_WRITES`.
- **Inputs:** raw introspection rows from any engine driver.
- **Outputs:** `RelationalSchema` object (`{tables, relationships, enums, extensions, stats}`).
- **Dependencies:** none external (pure JS). Called by every driver after introspection.
- **Related modules:** `src/utils/relationalModel.js` — exports `buildRelationalSchema`,
  `computeRelationships`, `allTables`, `schemaStats`, `formatType`.
- **UI screens:** consumed by LiveDiagram, SchemaTree, AdvisorPanel, EditTableModal.
- **Backend services:** drivers populate; model lives client-side in React state.
- **DB tables:** none (computed from introspection, not persisted).
- **APIs:** returned via `/api/schema` introspect response.
- **Validation rules:** normalizes nullable/PK/FK flags across engines; deduplicates composite FK groups.
- **Edge cases:** engines without schema namespacing (SQLite, MySQL) are tagged with a synthetic schema;
  MongoDB infers types from sampled docs (best-effort).
- **Security:** model is read-only by default; mutations only with `ALLOW_DB_WRITES=1` server env.
- **Status:** ✅ SQLite live-verified; other engines fixture-verified.
- **Future:** streaming large schemas incrementally; diff two RelationalSchema snapshots natively.

### 10.2 Multi-Engine Enriched Discovery — ✅ ~~(14 engines)~~ → **20, see §11**
- **Category:** Database connectivity. **Purpose:** introspect full catalog (tables, columns, PKs,
  composite FKs + cascade rules, uniques, indexes, views, routines, triggers, sequences, row counts,
  autoincrement, enums, extensions) across all supported engines.
- **Business value:** DBeaver-class metadata richness; no more `public`-schema-only or N+1 queries.
- **User roles:** any connected user (subject to DB grants).
- **Inputs:** active connection object (engine type + credentials).
- **Outputs:** `RelationalSchema` (via `buildRelationalSchema`).
- **Dependencies:** `pg`, `mysql2`, `mssql`, `better-sqlite3` (always available); `oracledb`,
  `mongodb`, `ssh2` (lazy — graceful `DRIVER_MISSING` error when absent).
- **Related modules:** `server/drivers.js`, `server/introspectPg.js` (`mapPostgresCatalog` / `mapCatalog`
  alias, reused by Postgres + SQL Server + Oracle), `server/introspectMongo.js`.
- **UI screens:** DatabaseBrowser → introspection result populates SchemaTree + LiveDiagram.
- **Backend services:** `/api/schema` route.
- **DB tables:** `connections` (reads engine type + credentials).
- **APIs:** `GET /api/schema?connectionId=…`.
- **Engine-specific notes:**
  - **SQLite:** composite FKs, ON DELETE/UPDATE, UNIQUE, view defs, autoincrement, row counts,
    schema namespacing. ✅ fully live-verified.
  - **Postgres:** set-based `pg_class`/`pg_constraint`/`pg_index`/`pg_enum`/`pg_extension` queries;
    multi-schema, composite FKs + cascade, materialized views, sequences, row-count estimates,
    **enums**, **extensions**. ✅ live-verified (PostgreSQL 18, TimescaleDB).
  - **MySQL:** FK cascade rules + composite grouping, uniques, row counts, schema tag, autoincrement.
    ✅ live-verified (`scripts/verify-mysql.mjs`: MySQL and MariaDB).
  - **SQL Server:** set-based `sys.*` multi-schema queries (composite FK + rules, identity, row counts,
    indexes, uniques, computed columns, comments, sequences, routines). ✅ live-verified
    (`scripts/verify-mssql.mjs`).
  - **Oracle:** `introspectOracle` via lazy `oracledb`; USER_* catalog → shared `mapCatalog` mapper.
    ✅ logic-verified; live-unverified; `DRIVER_MISSING` when `oracledb` absent.
  - **MongoDB:** `inferMongoSchema` samples documents → collections as tables, inferred field
    types/nullability. ✅ live-verified (`scripts/verify-nosql.mjs mongodb`).
  - Wire-compat engines (CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora PG/MySQL, Azure Synapse,
    MariaDB): use Postgres or MySQL driver as appropriate.
- **Validation rules:** engine must be in `ENGINES` registry; missing lazy driver → classified
  `DRIVER_MISSING` error (names the package).
- **Edge cases:** `oracledb`, `mongodb` and `ssh2` come with `npm install`;
  app remains usable without them.
- **Security:** connection secrets decrypted server-side, never forwarded to client
  (`crypto.decryptConnSecrets`); read-only enforced at driver layer.
- **Status:** ✅ SQLite live-verified; Postgres/MySQL/MSSQL/Oracle/MongoDB fixture-verified, live-pending.
- **Future:** Snowflake, BigQuery, DynamoDB drivers; streaming large catalogs.

### 10.3 Live ER Diagram — ✅
- **Category:** Visualization. **Purpose:** interactive ERD rendered directly from the live relational
  model — real SQL types, real FKs, no PLC conversion.
- **Business value:** instant visual map of any connected database; editable in-diagram.
- **User roles:** all (editing requires `ALLOW_DB_WRITES`).
- **Inputs:** `RelationalSchema` + persisted layout (localStorage).
- **Outputs:** SVG canvas; edited schema state; migration DDL preview.
- **Dependencies:** `src/utils/erdLayout.js` (force-directed layout), `src/utils/relationalModel.js`.
- **Related modules:** `src/components/LiveDiagram.jsx` + `LiveDiagram.module.css`,
  `src/utils/erdLayout.js`.
- **UI screens:** Database tab → LiveDiagram canvas, EditTableModal, RelationshipModal.
- **Backend services:** none for rendering; edit actions hit `/api/schema/migrate`.
- **DB tables:** none (layout persisted to localStorage keyed by engine+database+schema).
- **APIs:** layout writes: localStorage; migrations: `POST /api/schema/migrate`.
- **Features:**
  - Force-directed auto-layout (gravity + box-aware no-overlap, deterministic seed).
  - Draggable nodes + manual layout; auto-arrange, grid-snap, lock toggle.
  - Layout persisted per (engine, database, schema) in localStorage.
  - Multi-select (shift-click), lasso (shift-drag background), group drag, "N selected" badge.
  - Viewport culling (`visibleNodeIds`) — only renders on-screen cards/edges (handles 1000+ tables).
  - Pan/zoom: cursor-anchored and center-anchored; fit-to-screen.
  - Minimap, FK crow's-foot cardinality, optional dashed relationships.
  - PK/FK/unique/nullable indicators, row-count badges, type toggle, table search, legend.
  - Relationship drag-to-create: drag a column FK handle → RelationshipModal.
  - Double-click table → EditTableModal.
- **Validation rules:** layout coordinates sanitized on load; FK target must exist in schema.
- **Edge cases:** FK-less nodes previously flung off-screen (fixed: gravity + sane spring constant);
  zoom previously anchored to origin (fixed: cursor/center-anchored).
- **Security:** diagram is read-only by default; edit modals gated by write-mode.
- **Status:** ✅ SQLite live-verified; Puppeteer-verified for drag, multi-select, edit modal,
  relationship modal, zoom.
- **Future:** orthogonal edge routing, diagram layers, multiple saved diagrams, export to SVG/PNG.

### 10.4 Tree Explorer — ✅
- **Category:** Navigation. **Purpose:** hierarchical browser of the full DB object catalog with
  search, lazy expansion, and context actions.
- **Business value:** DBeaver-style tree navigation; instant access to any DB object.
- **User roles:** all.
- **Inputs:** `RelationalSchema` from introspection.
- **Outputs:** user navigation; triggers View data / Show in diagram actions.
- **Dependencies:** `src/utils/schemaTree.js` (tree node builder + lazy thunks).
- **Related modules:** `src/components/SchemaTree.jsx` + `SchemaTree.css`.
- **UI screens:** Database tab → left pane split.
- **Backend services:** none (renders from in-memory relational model).
- **DB tables:** none.
- **APIs:** none (data already loaded via introspect).
- **Tree hierarchy:** Server → Database → Schema → {Tables, Views, Procedures, Functions, Triggers,
  Sequences, Enums, Extensions}; table children = Columns + Indexes + Foreign Keys.
- **Features:**
  - Virtualized rows (handles large catalogs without DOM bloat).
  - Lazy child materialization (thunks expand on demand).
  - Search/filter with auto-expand to matches.
  - Expand-all / collapse-all controls.
  - Per-object type icons.
  - Right-click context menu: View data, Show in diagram, Copy SELECT / columns / name / definition.
- **Validation rules:** search is case-insensitive substring match.
- **Edge cases:** empty schemas show placeholder; objects without definition (e.g. MySQL routines)
  hide the "Copy definition" item.
- **Security:** context menu actions are read-only; "View data" opens DataModal (paginated read).
- **Status:** ✅ fixture-verified; Puppeteer-verified.
- **Future:** drag-to-diagram from tree, inline rename, object dependency graph.

### 10.5 Connection System — ✅
- **Category:** Database connectivity. **Purpose:** full lifecycle management of DB connections
  including CRUD, favorites, groups, SSL/TLS, SSH tunnels, env-var substitution, pooling, and
  classified diagnostics.
- **Business value:** enterprise-grade connection management matching DBeaver/DataGrip capability.
- **User roles:** all (create/edit/delete own connections; admin sees all when auth on).
- **Inputs:** connection form fields (host, port, user, password, database, SSL, SSH, timeout, etc.).
- **Outputs:** persisted encrypted connection record; live connection handle.
- **Dependencies:** `pg`, `mysql2`, `mssql`, `better-sqlite3`; `ssh2` (lazy); `server/crypto.js`.
- **Related modules:** `src/components/ConnectionManager.jsx`, `server/routes/connections.js`,
  `server/db.js` (schema: ssl/ssl_reject_unauthorized/timeout/ssh_* columns), `server/crypto.js`,
  `server/connEnv.js`, `server/sshTunnel.js`, `server/pool.js`,
  `server/connectionErrors.js`, `src/components/Diagnostics.jsx`,
  `src/utils/connectionPrefs.js`, `src/utils/api.js`.
- **UI screens:** ConnectionManager modal (landing + Database tab manage button).
- **Backend services:** `/api/connections` (CRUD + test + duplicate).
- **DB tables:** `connections` (`id`, `name`, `type`, `host`, `port`, `user`, `password_enc`,
  `database`, `ssl`, `ssl_reject_unauthorized`, `timeout`, `ssh_host`, `ssh_port`, `ssh_user`,
  `ssh_password_enc`, `ssh_key_enc`, `pooled`).
- **APIs:** `GET/POST/PUT/DELETE /api/connections`, `POST /api/connections/:id/test`,
  `POST /api/connections/:id/duplicate`.
- **Features:**
  - Create, edit (password preserved when field left blank), duplicate (server-side, copies encrypted
    secret), delete, test, connect.
  - Favorites (star) + Recent + Groups/folders sections (localStorage via `connectionPrefs.js`).
  - SSL/TLS toggle + verify-cert option + configurable timeout (wired into pg/mysql/mssql drivers).
  - SSH tunnel: host/port/user/password/private-key fields; `sshTunnel.js` builds config (pure) and
    opens port-forward via lazy `ssh2`; `withConn` wrapper routes test/exec/introspect through tunnel.
  - Environment-variable substitution: `${VAR}` in any connection field resolved at connect time
    (`connEnv.js`).
  - Connection pooling + auto-reconnect (opt-in `conn.pooled`): `pool.js` keyed registry + idle
    eviction; pg.Pool / mysql pool. Default per-request path unchanged when pooling off.
  - Classified error diagnostics: `connectionErrors.js` maps raw errors to codes (AUTH_FAILED,
    CONN_REFUSED, DNS_FAILURE, TIMEOUT, HOST_UNREACHABLE, SSL_REQUIRED, SSL_ERROR, DB_NOT_FOUND,
    PERMISSION_DENIED, DRIVER_MISSING, FILE_NOT_FOUND, READ_ONLY, SQL_ERROR, UNKNOWN); each has title
    + recovery hints + raw detail; surfaced in `Diagnostics.jsx` component (test + introspect +
    query failures).
- **Validation rules:** type must be in `ENGINES`; SSH fields validated only when SSH enabled;
  timeout must be positive integer.
- **Edge cases:** blank password on PUT preserves stored ciphertext; env-var substitution happens
  server-side at connect time (vars never stored); DRIVER_MISSING names the exact npm package needed.
- **Security:** passwords and SSH credentials AES-256-GCM encrypted at rest (`crypto.js`);
  `decryptConnSecrets` called only in server request handlers; API responses strip secrets (return
  `hasPassword`/`hasSshPassword`/`hasSshKey` booleans); SSH secrets never logged.
- **Status:** ✅ CRUD/SSL/env-var fixture-verified; SSH/pooling logic-verified, live-pending
  (needs `ssh2` pkg + real server).
- **Future:** connection import/export, test-on-save option, team-shared connection vault.

### 10.6 AI NL→SQL and Explain Schema (AskAiPanel) — 🟡 (needs AI provider key)
- **Category:** AI assistance. **Purpose:** natural-language SQL generation over the live schema;
  schema explanation in plain English.
- **Business value:** reduces time-to-query for non-SQL users; onboarding aid for unfamiliar DBs.
- **User roles:** any user with an AI provider key configured.
- **Inputs:** natural-language question + live `RelationalSchema` (serialized as prompt context);
  or "Explain schema" mode.
- **Outputs:** SQL query (extracted, copyable, runnable); or markdown schema description.
- **Dependencies:** `src/utils/aiProvider.js` (multi-provider proxy: Anthropic/OpenAI/Gemini/
  OpenRouter); `src/utils/aiSql.js` (prompt builder + SQL extractor).
- **Related modules:** `src/components/AskAiPanel.jsx` + `.css`, `src/utils/aiSql.js`,
  `src/utils/aiProvider.js`.
- **UI screens:** Database tab → right dock (shares dock with AdvisorPanel).
- **Backend services:** reuses existing `/api/ai` proxy (server-side key supported) or direct
  client-side key path.
- **DB tables:** none (keys in localStorage).
- **APIs:** `POST /api/ai` or direct provider API.
- **Features:**
  - NL→SQL: schema-aware prompt with dialect hint; SQL extracted from model response; Run (read-only)
    → results grid; Copy button.
  - Explain schema: full markdown description of tables, relationships, and purpose.
  - Dialect-aware prompting (matches connected engine).
- **Validation rules:** SQL run through read-only guard before execution (same as 3.2).
- **Edge cases:** large schemas truncated in prompt context to stay within token limit; no key →
  friendly "configure a key" message.
- **Security:** AI-generated SQL runs read-only (gated same as query execution in 3.2);
  schema context sent to provider — do not use with sensitive connection details if provider is
  external.
- **Status:** 🟡 logic-verified; requires configured AI provider key; live NL→SQL tested manually.
- **Future:** multi-turn conversation, chart generation from query results, query history.

### 10.7 Schema Advisor — ✅ (local, AI-free)
- **Category:** Schema quality. **Purpose:** local lint of the relational schema; suggests concrete
  SQL fixes; optionally applies them.
- **Business value:** automated schema hygiene without requiring an AI key; instant actionable SQL.
- **User roles:** all (apply requires `ALLOW_DB_WRITES`).
- **Inputs:** `RelationalSchema`.
- **Outputs:** list of findings with suggested SQL; Apply action.
- **Dependencies:** `src/utils/schemaAdvisor.js` (pure, no network).
- **Related modules:** `src/components/AdvisorPanel.jsx` + `.css`, `src/utils/schemaAdvisor.js`.
- **UI screens:** Database tab → right dock (shares dock with AskAiPanel).
- **Backend services:** Apply hits `/api/schema/migrate`.
- **DB tables:** none.
- **APIs:** `POST /api/schema/migrate` (for Apply action only).
- **Lint rules:**
  - `NO_PK` — table has no primary key; suggests `ADD PRIMARY KEY`.
  - `UNINDEXED_FK` — foreign key column has no index; suggests `CREATE INDEX`.
  - `MISSING_FK` — column named `*_id` with no declared FK; suggests `ADD FOREIGN KEY`.
  - `ORPHAN_TABLE` — table referenced by no FK and references no FK.
- **Validation rules:** advisor runs entirely client-side; Apply uses the same two-click confirm +
  `ALLOW_DB_WRITES` gate as EditTableModal migrations.
- **Edge cases:** advisor findings are advisory — no auto-apply without explicit user action.
- **Security:** Apply gated by `ALLOW_DB_WRITES=1`; read-only by default.
- **Status:** ✅ unit-tested; fixture-verified with SQLite sample DB.
- **Future:** additional rules (wide columns, duplicate indexes, redundant uniques, naming conventions),
  severity levels, suppression/ignore list.

### 10.8 In-Diagram Editing & Migration Generation — ✅ (SQLite live; others fixture-verified)
- **Category:** Schema editing + DevOps. **Purpose:** edit tables/columns/relationships directly in
  the ERD; preview dialect-aware ALTER/DDL migrations; apply or export.
- **Business value:** schema refactoring without leaving the visual editor; safe two-step apply flow.
- **User roles:** editor and above (apply requires `ALLOW_DB_WRITES` server env).
- **Inputs:** user edits in EditTableModal or RelationshipModal; existing `RelationalSchema`.
- **Outputs:** migration DDL preview; applied schema change; exported SQL.
- **Dependencies:** `src/utils/ddlGenerate.js`, `src/utils/applyMigration.js`.
- **Related modules:** `src/components/EditTableModal.jsx` + `.css`,
  `src/components/RelationshipModal.jsx`, `src/components/SqlPreviewModal.jsx`,
  `src/utils/ddlGenerate.js`, `src/utils/applyMigration.js`.
- **UI screens:** LiveDiagram → double-click table → EditTableModal; drag FK handle → RelationshipModal;
  Apply/Export → SqlPreviewModal.
- **Backend services:** `POST /api/schema/migrate` (split statements + execute).
- **DB tables:** none (applies directly to connected live DB).
- **APIs:** `POST /api/schema/migrate`.
- **Features (EditTableModal):**
  - Rename table, rename/retype columns, toggle NOT NULL, add/drop columns.
  - Live ALTER migration preview (pg/mysql/sqlite/mssql dialect-aware via `ddlGenerate.js`).
  - Drop existing FKs (generates `DROP CONSTRAINT` DDL).
  - Never auto-applied — always preview first.
- **Features (RelationshipModal):**
  - Create FK relationships including composite (multi-column) FKs.
  - ON DELETE / ON UPDATE action selection.
  - DDL preview before apply.
- **DDL utilities** (`ddlGenerate.js`): `diffTableToDDL`, `foreignKeyDDL`, `dropForeignKeyDDL`,
  `createTableDDL`, `schemaToSQL`, `dataQuery`, `splitStatements`.
- **Schema SQL export** (`SqlPreviewModal.jsx`): full `CREATE TABLE` + FK `ALTER` script via
  `schemaToSQL`; copyable to clipboard.
- **Apply flow:** `splitStatements` → execute each sequentially → two-click confirm UI →
  `ALLOW_DB_WRITES` gate enforced server-side.
- **Validation rules:** column type must be non-empty; table name must be unique; FK target table/
  column must exist in schema.
- **Edge cases:** SQLite `ALTER TABLE RENAME COLUMN` requires SQLite ≥3.25; older versions get a
  recreate migration. Composite FK requires all columns selected; partial selection blocked.
- **Security:** `ALLOW_DB_WRITES=1` must be set on server; client cannot bypass; DDL is previewed
  before execution; no implicit auto-apply.
- **Status:** ✅ SQLite live-verified (apply CREATE INDEX, rename column). Postgres/MySQL/MSSQL
  DDL generation unit-tested; live apply pending.
- **Future:** rollback migration generation, migration history log, dry-run against shadow schema.

### 10.9 Data Browser — ✅ ~~(read-only, paginated)~~ → **superseded by §13**
- **Category:** Data inspection. **Purpose:** paginated read-only view of table rows from any
  connected engine.
- **Business value:** quick row inspection without leaving the workbench; no separate SQL needed.
- **User roles:** all.
- **Inputs:** selected table + connection; page number.
- **Outputs:** paginated row grid (read-only).
- **Dependencies:** `src/utils/ddlGenerate.js` (`dataQuery` for dialect-aware LIMIT/OFFSET SQL).
- **Related modules:** `src/components/DataModal.jsx` + `.css`.
- **UI screens:** SchemaTree context menu → "View data" → DataModal overlay.
- **Backend services:** `POST /api/query` (read-only path).
- **DB tables:** none (queries live DB).
- **APIs:** `POST /api/query`.
- **Features:** Prev/Next pagination, null values shown as ∅, Esc-to-close, dialect-aware paging
  (LIMIT/OFFSET for PG/MySQL/SQLite; `FETCH NEXT … ROWS ONLY` for MSSQL).
- **Validation rules:** query is always read-only (same guard as 3.2); no write operations exposed.
- **Edge cases:** tables with no rows show empty state; very wide tables scroll horizontally.
- **Security:** read-only enforced at driver layer (same as feature 3.2); no data exported
  automatically.
- **Status:** ✅ SQLite live-verified; Puppeteer-verified.
- **Future:** column sorting/filtering, CSV export from data browser, row count in header.

### 10.10 Multiple Connection Tabs — ✅
- **Category:** UX / session management. **Purpose:** maintain several active DB connections
  simultaneously with instant switching and per-connection introspection cache.
- **Business value:** compare databases side-by-side; avoid re-introspecting on switch.
- **User roles:** all.
- **Inputs:** "Connect" action on any saved connection.
- **Outputs:** tab strip; per-tab LiveDiagram + SchemaTree + dock state.
- **Dependencies:** none external.
- **Related modules:** `src/components/DatabaseBrowser.jsx` (tabs + per-tab introspection cache).
- **UI screens:** Database tab → tab strip at top; each tab = independent connection session.
- **Backend services:** none beyond per-connection introspect/query calls.
- **DB tables:** none.
- **APIs:** cached per tab; Refresh forces re-`GET /api/schema`.
- **Features:** open tab per connection, close tab (×), Refresh re-introspects, per-connection cache
  (instant switch without re-query).
- **Validation rules:** duplicate connections allowed (two tabs to same DB for comparison).
- **Edge cases:** closing last tab returns to landing/connection manager view.
- **Security:** each tab uses its own connection credentials; no cross-tab data leakage.
- **Status:** ✅ Puppeteer-verified.
- **Future:** tab rename, tab reorder, session restore on reload, detachable tab windows.

---

## 11. Live Database Connectivity — ✅ (20 engines)

> Supersedes the counts in 3.1 ("12 engines") and 10.2 ("14 engines"), both stale. The registry is
> `src/utils/engines.js` (client, 20 entries) kept in step with `server/drivers.js` `ENGINES`
> (server, `kind` + `dialect` per engine); `test/engineCoverage.test.mjs` and `test/engines.test.mjs`
> hold the two in agreement. 3.1's "Missing: SSL/TLS, SSH tunnel, Oracle/Mongo/Snowflake live
> connect" is obsolete on every count.

- **Category:** Database connectivity. **Purpose:** reach any database, however it is hidden —
  native protocol, ODBC driver manager, JDBC jar, bastion host, or proxy.
- **Value:** the tool is only as useful as the databases it can open; ODBC and JDBC turn a fixed
  engine list into "anything with a driver", and the tunnel/proxy layer makes a locked-down
  production network reachable without a VPN client.
- **Roles:** all (create/edit own connections; admin sees all when auth on). Secrets are never
  returned to any role.
- **Inputs:** connection form (engine, host/port or file path or DSN or JDBC URL, credentials,
  database, SSL, timeout, SSH, proxy, pooling, workspace, environment).
- **Outputs:** encrypted connection record; a live connection handle; classified diagnostics on
  failure.
- **UI:** `ConnectionManager.jsx` — engines presented in seven family groups (`ENGINE_GROUPS`) so
  the breadth is visible in the closed select; engine chip codes, favourites, Recent, collapsible
  workspace groups, test / duplicate / edit / delete; `Diagnostics.jsx` renders every failure.
- **Backend:** `server/drivers.js` (`withConn` wraps every call: env-var resolution → SSH or proxy
  tunnel → driver), `server/drivers/{duckdb,odbc,jdbc,snowflake,bigquery,databricks}.js`,
  `server/sshTunnel.js`, `server/proxyTunnel.js`, `server/pool.js`, `server/connEnv.js`,
  `server/crypto.js`, `server/connectionErrors.js`.
- **APIs:** `GET/POST/PUT/DELETE /api/connections`, `POST /api/connections/:id/test`,
  `POST /api/connections/:id/duplicate`, `POST /api/schema/introspect`,
  `POST /api/schema/databases`, `POST /api/schema/comment`.
- **DB tables:** `connections` — plus the additive columns this section adds: `connection_string`
  (ODBC), `jdbc_url` / `jdbc_jars` / `jdbc_driver`, `proxy_type` / `proxy_host` / `proxy_port` /
  `proxy_user` / `proxy_password`, `workspace`, `environment` (each migrated with its own guarded
  `ALTER TABLE` so a partially-migrated install self-heals).
- **Engines (20):**
  - **PostgreSQL family** — PostgreSQL, CockroachDB, YugabyteDB, TimescaleDB, Amazon Redshift,
    Aurora (PostgreSQL). **MySQL family** — MySQL, MariaDB, Aurora (MySQL).
    **SQL Server** — SQL Server, Azure Synapse.
  - **File-based** — SQLite, DuckDB. **Enterprise & NoSQL** — Oracle, MongoDB.
  - **Cloud warehouses** — Snowflake, Google BigQuery, Databricks.
  - **Any other database** — ODBC (any installed driver), JDBC (any driver jar).
- **ODBC — the "any database" escape hatch** (`server/drivers/odbc.js`):
  - Talks to the OS ODBC driver manager, so DB2, Informix, Teradata, Sybase, SAP HANA, Firebird,
    Progress, Access, Excel, dBase and CSV become reachable with no driver code here.
  - Connect by DSN or a full connection string (ODBC has no host/port convention — each driver
    defines its own keywords), stored in `connection_string`.
  - `odbcError` reads `err.odbcErrors` (where ODBC actually puts its diagnostics) instead of the
    useless generic `err.message`, and names the most common cause explicitly: a 64-bit Node process
    cannot load a 32-bit driver, which the driver manager reports as "Data source name not found".
  - Secrets inside the connection string are masked on the way out and re-merged on the way in
    (`ODBC_MASK`, `maskOdbcSecret`, `hasOdbcSecret`, `unmaskOdbcSecret`), so editing a connection
    never round-trips a password through the browser.
  - Windows ships a driver manager; Linux/macOS need unixODBC.
- **JDBC — any driver jar, via a Java sidecar** (`server/drivers/jdbc.js`, `server/jdbc/Bridge.java`):
  - A Node process cannot load a Java driver, so `Bridge.java` does and the two speak JSON over
    stdin/stdout. Opens Db2, Informix, Teradata, Sybase, SAP HANA, Vertica, Netezza, Trino/Presto,
    Hive, Impala, Cassandra, Firebird — anything shipping a `.jar`.
  - Fields: `jdbcUrl` (required), `jdbcJars` (`;`- or `,`-separated paths, required), `jdbcDriver`
    (optional — the jar usually declares it), username/password.
  - The JVM is started once and kept alive: each driver is cached in its own class loader there, so
    restarting per query would load a second copy of an embedded engine (H2, Derby, HSQLDB) and the
    two would fight over the database file lock. `stopJdbcBridge` shuts it down.
  - Only JSON lines from the bridge are parsed — Java prints warnings on its own schedule.
  - Requires a JVM on the machine running the server; build the bridge with `npm run jdbc:build`
    (`javac -d server/jdbc server/jdbc/Bridge.java`).
- **DuckDB** (`server/drivers/duckdb.js`): bundled dependency (`@duckdb/node-api`), so it needs no
  install step. A file path, or blank for `:memory:`. Instances come from DuckDB's own instance
  cache — a process may hold only one instance per database file, and opening the same file twice
  otherwise fails with "Could not set lock on file". Dialect is PostgreSQL-flavoured.
- **SSH tunnel** (`server/sshTunnel.js`, lazy `ssh2`): host/port/user/password/private key; a local
  port-forward is opened, the driver is handed the local endpoint, and the tunnel is always closed in
  a `finally`. When both SSH and a proxy are configured **SSH wins** — a bastion is the outer hop, and
  the proxy would otherwise be dialled from the wrong side of the network.
- **Proxy tunnelling** (`server/proxyTunnel.js`) — absent from earlier sections entirely:
  - SOCKS5 (with username/password auth; the hostname is sent as ATYP `0x03` so the *proxy* resolves
    it, since the database name may only resolve on its side of the network), SOCKS4/4a, and HTTP
    `CONNECT` with Basic auth.
  - Same seam as the SSH tunnel — a local listener forwards every connection through the proxy — so
    every driver works unchanged and none of them know what a proxy is.
  - Handshakes are implemented directly rather than pulled in as a dependency, with an incremental
    socket reader, because a proxy reply is not guaranteed to arrive in one `data` event.
  - Fails fast: the proxy is proven with a probe connection at open time, not at the first query.
  - Bytes the proxy sent past its own reply belong to the database and are replayed to the client.
- **SSL/TLS:** `ssl` + `ssl_reject_unauthorized` per connection, wired into pg/mysql/mssql.
  `sslmode=prefer` semantics match psql and DBeaver: `pgConnectPrefer` / `mysqlConnectPrefer` retry
  once in plaintext **only** on the specific "server does not support SSL" refusal, never on a
  certificate error. Pools cannot retry per connection, so `pgEffectiveSsl` / `mysqlEffectiveSsl`
  probe once and downgrade only for that same refusal.
- **Pooling + auto-reconnect** (`server/pool.js`, opt-in `pooled`): keyed registry
  (`type|host|port|database|username`), one pool per logical connection, 5-minute idle eviction on an
  `unref`'d timer. pg.Pool and mysql2 pools transparently reconnect dropped clients, so pooling gives
  auto-reconnect for free. Default per-request path is unchanged when pooling is off.
- **Environment / production guard** (`src/utils/environment.js`): a connection is tagged
  `''` / `dev` / `staging` / `production`. The tag changes nothing about execution, but
  `confirmProduction` gates every schema-changing or destructive action behind typing the
  connection's name — an OK button trains people to click through, so it deliberately breaks
  autopilot. Unmarked/dev/staging connections are never interrupted. Callers include the Database
  lane's Apply, the query builder's writes, and the data grid's mutations.
- **Validation:** engine must be in `ENGINES`; SSH fields validated only when SSH is enabled; proxy
  type must be one of `socks5` / `socks4` / `http` and a proxy host is required (`buildProxyConfig`
  throws otherwise); a proxied connection needs a host and port; timeout is seconds, clamped to
  1s–120s; `${VAR}` substitution in any field is resolved server-side at connect time (`connEnv.js`)
  so the variables themselves are never stored.
- **Security:** passwords, SSH credentials and proxy passwords AES-256-GCM at rest
  (`server/crypto.js`); `decryptConnSecrets` runs only inside request handlers; responses carry
  `hasPassword` / `hasSshPassword` / `hasSshKey` booleans, never the secret; blank password on PUT
  preserves the stored ciphertext; API is bound to loopback with localhost-only CORS and an optional
  `API_TOKEN` bearer gate.
- **Edge cases:** a failed hop is named as the hop (`SSH_TUNNEL_FAILED` / `PROXY_FAILED`) rather than
  classified as the database refusing the connection — otherwise the diagnostic tells you to check a
  server that was never reached. `oracledb`, `mongodb`, `odbc` and `@duckdb/node-api` are bundled but
  imported lazily, and so are `redis`, `cassandra-driver` and `neo4j-driver`. Two warehouse SDKs
  (`snowflake-sdk`, `@google-cloud/bigquery`) are optional dependencies: an install that skipped them
  returns a `DRIVER_MISSING` diagnostic naming the exact package. Databricks, Elasticsearch, OpenSearch
  and the time-series databases are asked over HTTP and need no package. The server warms `tedious` / `oracledb` / `mongodb` / `pg` / `mysql2` / `better-sqlite3`
  two seconds after boot because a cold import of the heavy ones costs 10–20s and would otherwise be
  paid by the first connection test.
- **Status:** ✅ SQLite and DuckDB live-verified (`test/duckdb.test.mjs` runs the real driver against
  a throwaway file). Proxy SOCKS5/SOCKS4/HTTP verified byte-for-byte against real local proxies
  (`test/proxyTunnel.test.mjs`). ODBC pure helpers + `connection_string` round-trip verified
  (`test/odbc.test.mjs`); its native module loads only when a connection is opened, so the live path
  needs an installed driver. JDBC config helpers verified, live path exercised only when a JVM and
  the compiled bridge are present (`test/jdbc.test.mjs`). SSH config logic-verified
  (`test/sshTunnel.test.mjs`), live-pending. Snowflake/BigQuery/Databricks 🟡 — drivers written to
  the documented SDK APIs, live path unverified, SDKs not bundled.
- **Future:** connection import/export, a team-shared connection vault, bundling the cloud-warehouse
  SDKs behind an optional install, per-connection default schema.

---

## 12. The Database Lane (Table Editor + Diagram) — ✅

- **Category:** Schema editing. **Purpose:** give the Table Editor and Diagram perspectives a
  second lane that works on the *real* tables of a live database instead of the PLC register model.
- **Value:** this is the fix for the framing 1.1 and 2.1 still describe. `editorLane` is
  `'plc' | 'db'` and resolves to `'db'` whenever a connection is active
  (`src/App.jsx`, `TableEditor.jsx`, `DiagramTabs.jsx`), so clicking Table Editor or Diagram with a
  database connected shows the database — not a register model that has to be imported into.
- **Roles:** all (read); Apply requires `ALLOW_DB_WRITES=1` server-side.
- **Inputs:** active connection + database; introspected `RelationalSchema`; user edits.
- **Outputs:** a draft edit map → generated DDL → applied statements; exports.
- **UI:** `TableEditor.jsx` / `DiagramTabs.jsx` lane switch (shared state, so switching lane in one
  perspective is not undone by the other) → `LiveTableEditor.jsx` with sub-tabs
  **Schema · Info · Commands · Guide**; `LiveColumnGrid.jsx`, `LiveProperties.jsx`,
  `LiveDbTabs.jsx` (`LiveInfoView` / `LiveCommandsView`), `UserGuide.jsx`.
- **Backend:** `POST /api/schema/introspect` to load; `POST /api/query` with `allowWrite: true`,
  one statement at a time, to apply (`src/utils/api.js applyMigration`, `src/utils/applyMigration.js`)
  — note this is the real apply path, not the `/api/schema/migrate` route 10.7/10.8 name.
- **Schema → By table:**
  - Table/view list with colour dots and a search box; **New table** (`createTableDDL`),
    **Browse data** (opens the data grid, §13), add column, per-column type/flag edits.
  - Drop-column is a toggle, not an immediate action: the row is struck through and the DDL grows a
    `DROP COLUMN`, so it can be reverted before Apply.
  - A pending-change count per table (`countChanges`), **Revert**, and **Apply to database** with a
    generated `ALTER` preview from `diffTableToDDL` + `splitStatements`.
  - Apply runs statements sequentially and reports `notRun` on the first failure, so a half-applied
    migration is visible rather than silent; a `READ_ONLY` refusal is surfaced as the server's
    default mode, not as an error. Production connections must be confirmed by name first.
- **Schema → All columns** (`LiveColumnGrid.jsx`): every column in the database in one flat editable
  grid — searchable, with a type-conflict warning chip and a counts bar. The per-table editor answers
  "what is in this table"; this answers "where is that column", which is the question you actually
  have at 200 tables. Edits write through the **same** draft map, so the DDL generator, pending
  badges and apply flow are untouched, and a column edited here is applied from its own table.
- **Properties rail** (`LiveProperties.jsx`): select a column → type, flags, its foreign key and the
  indexes it participates in; with nothing selected, the table's own summary. Read-only by design —
  the grid owns the draft and the DDL, and a panel that also edited would be a second path to the
  same change. Clicking an FK follows it.
- **Info** (`LiveInfoView`): schema metadata (total columns, largest table, tables/views), a
  constraints panel (PK / FK / NN / UQ / AI / CHECK / indexes), a `CREATE TABLE` code preview, type
  distribution, a tables overview, largest-by-row-count, widest-by-column-count and most-common
  column types.
- **Commands** (`LiveCommandsView`) — **32 export formats** in five groups, superseding 5's
  "Export (~15)":
  - **Schema (SQL)** (5): PostgreSQL, MySQL, SQLite, SQL Server, Oracle `CREATE TABLE` scripts.
  - **Documentation** (3): interactive HTML docs (`dbDocsGenerate.js`), Markdown data dictionary,
    SQL dump of schema + data (`sqlDumpExport.js`).
  - **Diagrams** (3): DBML, Mermaid ERD, PlantUML.
  - **ORM & code** (16): Prisma, TypeScript, Drizzle, Zod, Sequelize, TypeORM, Knex, SQLAlchemy,
    Django, Pydantic, Alembic, Java JPA, Go GORM, EF Core, ActiveRecord, Ecto.
  - **Contracts & data** (5): JSON Schema (2020-12), OpenAPI component schemas, GraphQL SDL, Avro,
    Protobuf.
  - The SQL, docs and dump generators consume the `RelationalSchema` natively; every other format
    goes through `relationalToModel()`, which carries real SQL types so a live database exports
    honest types instead of PLC registers (`test/liveTypeExports.test.mjs`).
- **Guide** (`UserGuide.jsx`): 13 numbered sections covering connecting, ODBC vs JDBC, the data grid,
  reports and the Learn curriculum. The numbering and its claims are asserted by
  `test/userGuide.test.mjs`, so the guide fails the build rather than the reader when it drifts.
- **Validation:** column type must be non-empty; table names unique; system schemas filtered
  (`isSystemSchema`); a stale connection cannot paint the wrong schema (key-tagged loads + a sequence
  guard against out-of-order introspection replies).
- **Edge cases:** views are read-only in the editor (no add-column); an engine with no schema
  namespacing gets the synthetic schema from 10.1; Apply is never automatic — the DDL is always shown
  first.
- **Status:** ✅ SQLite live-verified end to end (edit → DDL → apply). Postgres/MySQL/SQL Server DDL
  generation unit-tested (`test/ddlGenerate.test.mjs`); `LiveColumnGrid` covered by the Vitest UI
  suite (`test/ui/LiveColumnGrid.test.jsx`).
- **Future:** rename table from the grid, index editing in the lane, multi-table apply ordering by
  dependency.

---

## 13. The Data Grid — ✅ (writes require `ALLOW_DB_WRITES=1`)

> Supersedes 10.9 entirely. 10.9 described a "paginated read-only view" whose future work was
> "column sorting/filtering, CSV export, row count in header"; all of that shipped, and read-only is
> now a server *mode*, not a property of the grid.

- **Category:** Data editing and inspection. **Purpose:** browse, filter, edit, import, export,
  transfer, compare and report on the rows of any table on any connected engine.
- **Value:** the daily work of a database tool. Everything here is one screen away from the schema,
  so inspecting a column's real values never means writing SQL by hand.
- **Roles:** all can read; every mutation additionally requires the server started with
  `ALLOW_DB_WRITES=1`, and a production-marked connection requires typed confirmation.
- **Inputs:** table + connection (+ optional database and an initial filter); user edits; CSV/JSON
  files; a target connection for transfers.
- **Outputs:** rows on screen or in a form; committed row changes; CSV/JSON/Excel/XML/Parquet files;
  a printable report; inserted or transferred rows.
- **UI:** `DataModal.jsx` (the grid, filter row, toolbar, selection bar), `RecordForm.jsx` (form view
  + designer), `CellViewer.jsx`, `ImportDataModal.jsx`, `DataTransferModal.jsx`, `MockDataModal.jsx`,
  `DataCompareModal.jsx`, `ReportModal.jsx`.
- **Backend:** `server/routes/data.js` — `POST /rows` (paged/sorted/filtered browse), `/update`,
  `/insert`, `/delete`, `/bulk-insert`, `/transfer`; `server/routes/txn.js` — `/begin`, `/exec`,
  `/end`.
- **Browsing:** rows stream in chunks of 25/50/100/250/500/1000 (server caps `pageSize` at 1000) into
  a virtualized viewport with a hard 200,000-row buffer ceiling; the filtered `COUNT(*)` is a second
  full query, so it is requested on the first page only (`withCount: false` afterwards) instead of
  once per chunk.
- **Filtering and sorting:** a filter row under the column headings — `LIKE` for text-ish types,
  `=` for the rest; click a heading to sort. Both are executed server-side with the column quoted per
  dialect and the direction whitelisted.
- **Saved filters and column layouts** (`src/utils/gridPrefs.js`): named filter sets (with their
  sort) and named column layouts — show, hide, reorder — saved per table. The scope key is
  `connectionId␟schema␟table` joined on ASCII unit separator, so the same table name in two databases
  is two tables and no pair of names can collide. Named entries upsert case-insensitively.
- **Form view and form designer** (`RecordForm.jsx`, `src/utils/formLayout.js`): one record at a
  time, with first/prev/next/last navigation. The default form is derived from the table itself
  (`inferControl` picks text / textarea / number / checkbox / date / datetime / select from the SQL
  type, longest concept first so `timestamp` is never read as `time`), so every table has a usable
  form before anyone designs one — designing is an edit of that default, not a blank page. Fields can
  be reordered, relabelled, re-controlled and set half- or full-width, and layouts save by name.
- **Editing:** inline cell edit, Add row, per-row delete with confirm. Server-side every mutation is
  parameterized — values are always bound, only identifiers are quoted, and each dialect's own quote
  character is doubled so a crafted name cannot break out (`quoteIdent`, `qualifiedTable`,
  `makeBinder`). `UPDATE` and `DELETE` are keyed on the primary key.
- **Bulk operations:** tick rows → delete selected (two-click confirm), set one column on every
  selected row, or export the selection as CSV.
- **Manual-commit transactions:** the **Txn** toggle opens a session over a dedicated connection held
  `IN TRANSACTION` between requests; a badge counts changes not yet visible to anyone else, and
  Commit / Roll back closes it. The same dialect-safe parameterized statements are reused inside the
  session as outside it — transaction mode re-implements nothing as client-side string SQL.
  Abandoned sessions are rolled back by a driver-side idle timer, so a vanished client cannot hold
  locks forever. The whole router is write-mode gated before anything is acquired.
- **Foreign keys:** click an FK value to jump to the referenced row; FK cells offer a lookup dropdown
  built from at most 200 rows of the referenced table with a guessed label column. Virtual FKs (§15)
  participate.
- **Cell viewer** (`CellViewer.jsx`): expands one cell as pretty-printed JSON, formatted XML, an
  image (sniffed and shown via a data URI), or a hex dump. No `eval`, no `new Function`, no
  `innerHTML` / `dangerouslySetInnerHTML` anywhere — every helper only builds strings that are
  rendered as React children.
- **Geometry preview** (`src/utils/geometry.js`): a spatial cell arrives as WKB/EWKB hex (what PostGIS
  returns from a plain `SELECT`), WKT/EWKT, or GeoJSON; all three normalise to a GeoJSON geometry and
  flatten to SVG path data. Pure — the viewer composes real SVG elements from the path strings, so
  nothing here can inject markup.
- **Stats panel:** aggregates / calculations over the loaded rows.
- **Import CSV/JSON** (`ImportDataModal.jsx`): its own CSV state machine (quoted fields, embedded
  commas and newlines, `""` escapes, CRLF and LF identical), a 20-row preview, file→table column
  auto-matching on a normalized name, and 1000-row chunks to `/api/data/bulk-insert` driving a
  progress bar.
- **Transfer to another database** (`DataTransferModal.jsx`): pick target connection → database →
  table, auto-map columns by name, optional truncate and row limit, then `/api/data/transfer`.
- **Mock data** (`MockDataModal.jsx`): dependency-free generators (names, companies, cities,
  countries, emails, lorem, dates, numbers) up to 100,000 rows, with a small null rate applied only
  to Auto columns that are nullable.
- **Data compare & sync** (`DataCompareModal.jsx`): row-level diff against another table with
  dialect-aware quoting and generated sync SQL; capped at 5,000 rows per side and 1,000 rendered diff
  entries so a huge diff cannot lock up the DOM.
- **Export loaded rows:** CSV, JSON, Excel (`exportUtils.js`, first 65,000 rows), XML (one element per
  row, nulls marked `xsi:nil`, control characters XML 1.0 cannot carry stripped) and Parquet
  (`hyparquet-writer`, per-column type inference) — both in `src/utils/rowExport.js`, pure and
  DOM-free. Serialising more than 50,000 rows asks first.
- **Report:** hands the loaded rows to the report designer (§14).
- **Validation:** `connectionId` and `table` required; `pageSize` clamped to 1–1000; `orderDir`
  whitelisted; MSSQL paging supplies a stable no-op `ORDER BY` because `OFFSET/FETCH` requires one;
  the row count is best-effort and never fails the request.
- **Edge cases:** the buffer stops auto-fetching at 200,000 rows rather than growing unbounded; Stats
  and every export cover the *loaded* rows, not the whole table; very wide tables scroll
  horizontally on fixed column widths so geometry cannot be re-derived from whichever rows happen to
  be mounted; a table with no primary key cannot be edited by key.
- **Status:** ✅ SQLite live-verified. `gridPrefs`, `formLayout`, `rowExport`, `geometry` and the data
  grid layout maths are unit-tested; `RecordForm` covered by the Vitest UI suite.
- **Future:** export and aggregate the whole table rather than the loaded buffer; compare beyond the
  5,000-row cap; editable views where the engine allows it.

---

## 14. Reports, Labels & Barcodes — ✅

- **Category:** Output / reporting. **Purpose:** turn a data-grid or query result into something you
  can hand over — a printed report, a PDF, or a sheet of labels.
- **Value:** the last mile the tool used to be missing; a result that cannot leave the screen is not
  an answer to anyone outside the room.
- **Roles:** all (read-only feature — it consumes rows already on screen).
- **Inputs:** `{ title, notes, columns[], rows[], layout, groupBy, aggregates, page, barcode }`.
- **Outputs:** one self-contained, printable HTML document — inline CSS, inline SVG, no network,
  because a printed report that needs the network is a report that prints blank on the day it
  matters. Print / Save as PDF via the browser, or download the HTML.
- **UI:** `ReportModal.jsx` — reachable from the data grid and from a query result. Column picker,
  title and notes, layout switch, group-by, per-column aggregate, page setup, barcode column, live
  preview (capped at 500 rows).
- **Backend:** none — `src/utils/reportBuild.js` is pure (no DOM, no fetch, no clock of its own; the
  caller stamps the date) and `src/utils/barcode.js` needs no canvas.
- **Features:**
  - **Layouts:** `table` (rows in a grid) or `labels` (one card per row — labels, tags, badges).
  - **Grouping:** group the table layout by a column, with per-group counts and subtotals plus grand
    totals; aggregates per column are `sum` / `avg` / `min` / `max` / `count`.
  - **Page setup:** A4 / Letter / A5, portrait or landscape.
  - **Barcodes from a column** — six symbologies: **Code 128, Code 39, EAN-13, UPC-A, ITF-14, QR.**
    Encoding comes from JsBarcode's *object* renderer, which returns raw module bits and needs no
    DOM; bars are drawn from those bits as SVG here, so the library owns the symbol tables and the
    report stays testable outside a browser. QR is library-backed (`qrcode`) and asynchronous, so it
    is pre-rendered per distinct value into a cache and injected through the caller's `svgFor` hook
    rather than pretending to be synchronous.
- **Validation:** every value HTML-escaped (`escapeHtml`); `barcodeBits` refuses an empty value; the
  fixed-length symbologies reject a value they cannot encode.
- **Edge cases:** QR cells render blank until their async encode lands; the preview is capped at 500
  rows while the built document contains every row passed in; Excel-bound reports inherit the same
  65,000-row sheet ceiling as the grid's Excel export.
- **Status:** ✅ unit-tested — `test/reportBuild.test.mjs` (grouping, aggregates, layouts, escaping)
  and `test/barcode.test.mjs` (module bits → SVG for every linear symbology).
- **Future:** saved report templates, page headers/footers with page numbers, multi-column label
  sheets sized to stock.

---

## 15. Live ER Diagram — detail, views, virtual FKs, export — ✅

> Extends 10.3, whose "Future: … multiple saved diagrams, export to SVG/PNG" has shipped. 2.1
> describes the PLC diagram only; the Diagram perspective is `DiagramTabs.jsx`, which hosts both
> engines behind the lane switch of §12.

- **Category:** Visualization. **Purpose:** read a whole database as a diagram at any level of
  detail, annotate it, carve it into subject areas, declare relationships the database does not
  enforce, and get the picture out.
- **Value:** how a 200-table schema becomes legible. Detail level, named views and search are the
  three things that separate a usable ERD from a wall of boxes.
- **Roles:** all (editing gated as in 10.8; virtual FKs are app-side metadata and need no DB grant).
- **Inputs:** `RelationalSchema`; persisted positions and meta; virtual FK records.
- **Outputs:** the on-screen SVG canvas; PNG and SVG files; virtual FK records; a diagram embedded in
  generated documentation.
- **UI:** `LiveDiagram.jsx` (+ `.module.css`), `EditTableModal.jsx`, `RelationshipModal.jsx`.
- **Backend:** `GET/POST/DELETE /api/vfk` (`server/routes/vfk.js`); rendering needs no backend.
- **DB tables:** `virtual_fks` (`connection_id`, `database`, `from_table`, `from_column`,
  `to_table`, `to_column`) — scoped per database so one physical server can carry a different logical
  model per database. Positions, notes, colours and named views persist in `localStorage` under
  `erd_pos:` / `erd_meta:` keyed by (engine, database, schema).
- **Features:**
  - **Detail levels** — **All** (every column) · **Keys** (primary, foreign and unique key columns
    only) · **Entity** (table names alone), plus a Types toggle (disabled at Entity level).
  - **Zoom-driven detail:** full column cards at/above 0.55×, legible map tiles below; range
    0.12×–2.2×; first render frames the densest cluster of nodes at 0.30× so a 100-table schema opens
    looking at where the action is, not at empty gutters.
  - **Search** across table *and* column names, with a match count and the matched row highlighted.
  - **Named views (subject areas):** save the current set of tables, colours, notes and position
    overrides under a name; switch between them or back to "All tables". Edits made inside a view
    stay inside it.
  - **Sticky notes and table colours:** draggable notes with editable text, and a four-tint palette
    (green / orange / red / accent) resolved from theme tokens, applied per table.
  - **Virtual (logical) foreign keys:** drag from a column handle to declare a relationship the
    database does not enforce. Stored server-side, merged into the model, and drawn as ordinary edges
    tagged `virtual` so they lay out and route identically; click the edge to delete. Creation is
    idempotent — the same relationship twice returns the existing record. They also drive FK
    navigation in the data grid (§13).
  - **Layout:** orthogonal (Manhattan) connectors from `erdLayout.js` `edgePath`, crow's-foot
    cardinality oriented per anchor side, a corner loop for self-referential FKs (a box-to-same-box
    connector degenerates to nothing), auto-arrange, 16px grid snap, position lock, multi-select and
    lasso, minimap with click-to-jump, viewport culling.
  - **Export:** **PNG** via `html2canvas` over a full-diagram render pass with culling disabled, so
    the whole diagram is captured rather than the visible viewport; **SVG** built from the same node
    positions and edge geometry the component renders, with the active theme's CSS custom properties
    resolved to literal colours so the downloaded file is self-contained.
  - **The diagram inside generated documentation** (`src/utils/erdSvg.js` `buildSchemaSvg`): a second,
    *pure* renderer — no DOM, a deliberately literal print palette because documentation is read on
    white, geometry from the same `layoutSchema` as the screen, and every table name a link target so
    the diagram and the table list agree. Embedded by `dbDocsGenerate.js` in the HTML docs of §12.
- **Validation:** loaded coordinates are sanitized; an FK target must exist in the schema; a virtual
  FK requires all four of from-table/column and to-table/column.
- **Edge cases:** `localStorage` writes are wrapped for quota/unavailability, and meta that is empty
  removes its key rather than storing `{}`; switching visible schema reloads meta and drops the
  active view; a card past ~18 columns shows "+N more columns" on screen and in the SVG export.
- **Status:** ✅ live-verified on SQLite; `erdLayout` and `erdSvg` unit-tested
  (`test/erdLayout.test.mjs`, `test/erdSvg.test.mjs`); documentation embedding covered by
  `test/dbDocsGenerate.test.mjs`.
- **Future:** print-paginated diagram output, diagram layers, exporting a single named view as its
  own document.

---

## 16. Learn — Interactive SQL Curriculum — ✅

- **Category:** Education. **Purpose:** teach databases from zero to professional inside the tool,
  against real SQL that really runs.
- **Value:** the reason the product exists in the form it does — the workbench is also the classroom,
  so what you learn is executed by the same engine you will use afterwards.
- **Roles:** none. Learn needs no connection and no login: `/api/learn`, `/api/sandbox` and
  `/api/practice` are mounted outside the auth gate.
- **Inputs:** learner SQL; quiz answers; optionally the learner's own SQLite file.
- **Outputs:** graded results with explanations; progress, quiz results and a review queue; an
  exportable progress file.
- **UI:** `LearnPanel.jsx` (lesson rail, editor, result grid) with `QuizView.jsx`,
  `WalkthroughView.jsx`, `ReviewView.jsx`, `PracticeView.jsx`, `AchievementsPanel.jsx`,
  `SqlCheatSheet.jsx`, `UserGuide.jsx`, and the animated explainers in `components/conceptVisuals/`.
- **Backend:** `server/routes/learn.js` (read-only tutorial sandbox), `server/routes/sandbox.js`
  (writable, disposable, grade-by-effect), `server/routes/practice.js` (the learner's own uploaded
  SQLite file, read-only).
- **DB tables:** `data/learn.db` (seeded by `scripts/seed-learn-db.mjs`: categories, customers,
  products, orders, order_items) and per-upload files under `data/practice/`. Progress, review set and
  quiz results live in `localStorage`.
- **Curriculum — 81 lessons across ten tracks** (`TRACK_ORDER` in `LearnPanel.jsx`):
  Foundations 10 · Beginner 14 · Querying 13 · Intermediate 8 · Aggregation 8 · Relationships 6 ·
  Advanced 6 · Design 5 · Operations 4 · Hands-on 7.
  - **Foundations** assumes nothing — every term is defined where it first appears, on the promise
    that somebody who has never seen a database can finish and be useful.
  - **Aggregation** covers COUNT variants, conditional aggregation, window functions and CTEs;
    **Relationships** every join, anti-joins, self joins and set operations; **Design** normal forms,
    deliberate denormalization, constraints and index cost; **Operations** transactions, ROLLBACK as a
    safety net, EXPLAIN and SQL injection.
  - Every `solutionSql` is executed against `data/learn.db` by `test/lessonsSql.test.mjs`, so a
    lesson whose SQL rots fails the build rather than the student.
- **Hands-on lessons are writable and graded by effect:** the learner's SQL and the reference
  solution each run against a *separate*, freshly seeded in-memory database, then a verify `SELECT`
  is run on both and the result sets are compared (`src/learn/checkResult.js compareResults`). Every
  request builds and discards its own databases, so INSERT/UPDATE/DELETE/DDL and transactions are
  safe, nothing touches real data and no state leaks between requests.
- **11 concept explainers:** five core ones — primary & foreign keys, joins, indexes, normalization,
  transactions — each paired with an animated visual, plus six deep ones: *How Indexes Actually
  Work*, *SQL Join Types*, *Transactions and ACID*, *Normalization (1NF/2NF/3NF)*, *How a Query
  Runs*, *Data Types and Their Traps*. Each deep concept carries a one-line summary a beginner can
  hold, a worked example, the specific misconception people arrive with, and an `inTools` note so the
  idea transfers to DBeaver, DataGrip, pgAdmin, DbSchema and Valentina. Bodies are plain text
  rendered as text — never HTML.
- **Quizzes:** four multiple-choice quizzes, one per difficulty track (Beginner, Intermediate,
  Advanced, Hands-on), scored by the pure `quizScore.js` against a per-quiz pass threshold
  (default 70%), with a per-question explanation shown after submit. A track only shows a Quiz entry
  if it has one.
- **Walkthroughs:** guided "build one query" sequences where each step is a *complete*, runnable
  read-only `SELECT` that adds exactly one new idea to the previous step and returns at least one
  row — so the learner watches a query grow instead of reading a finished one.
- **Review:** lesson ids answered incorrectly are collected and resurfaced for re-practice, then
  cleared on a later pass; missed quiz questions are gathered the same way (`reviewQueue.js`).
- **Practice on your own data:** upload a SQLite file, have it introspected, and get graded
  read-only tasks generated from its actual schema (`practiceTasks.js`: at most 3 tasks per table and
  12 in total, identifiers double-quoted and escaped, every solution a single-table `SELECT`).
- **Also:** achievements panel, SQL cheat sheet, and progress export / import / merge
  (`progressIO.js`).
- **Validation:** the tutorial sandbox accepts only statements beginning `SELECT` or `WITH`;
  the hands-on sandbox additionally blocks `ATTACH`, the only way `:memory:` SQL could reach the
  filesystem; practice uploads are quota-enforced on disk.
- **Security:** `data/learn.db` and every practice upload are opened `{ readonly: true }` — writes
  are impossible, and the statement guard exists on top of that only to give a clearer message than a
  driver error. The writable sandbox is in-memory and per-request, so it has nothing durable to
  damage.
- **Edge cases:** a hands-on lesson can be graded correct by a different statement than the reference
  one, because grading compares effects rather than SQL text; a practice upload with no tables yields
  no tasks; unanswered quiz questions score wrong.
- **Status:** ✅ 81 lessons SQL-verified against `data/learn.db`; `lessons`, `lessonsSql`,
  `walkthroughs`, `quizScore`, `checkResult`, `practiceTasks`, `progressIO` and `reviewQueue` all
  unit-tested; `QuizView`, `ReviewView` and `AchievementsPanel` covered by the Vitest UI suite.
- **Future:** spaced-repetition scheduling for the review queue, lessons that run against the
  learner's own live connection (Practice is read-only today), tracks for engine-specific dialects.


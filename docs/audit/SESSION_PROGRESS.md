# Implementation Progress (post-audit execution log)

The audit (Phases 1–12, deliverables 1–10) is complete in this folder. After it, the
roadmap was **executed** — this log records what shipped so the other docs are read in
context. Every item below was verified (runnable test and/or green build).

## Shipped since the audit

### Security (SECURITY.md → S1, S2 closed)
- Electron hardening: `sandbox:true`, production **CSP**, navigation guards
  (`will-navigate` + `setWindowOpenHandler`) — `electron/main.js`.
- AI key moved server-side (prefers `ANTHROPIC_API_KEY`, client key only as fallback) —
  `server/routes/ai.js`.
- *(Earlier pass: encrypted credentials at rest, loopback bind, localhost CORS, read-only
  SQL guard + session-level enforcement, MSSQL parameterized introspection, optional
  `API_TOKEN`.)*

### Database DevOps (DEVOPS_AND_AI.md §1)
- **Drift detection** — `src/utils/introspectNormalize.js` + DatabaseBrowser "Detect
  Drift" action: introspect live DB → `diffSchemas` → reconciliation migration. The
  audit's highest-ROI item; now live.
- **Flyway / Liquibase export** — `src/utils/migrationExport.js`: Flyway `V__/U__`
  scripts, Liquibase YAML + XML changelogs (with rollback). Wired into the Schema Diff
  modal.
- Fixed **two real `diffSchemas` bugs** found via drift work: boolean-`false`-vs-absent
  false positives, and `w` (PLC register width) wrongly driving SQL ALTERs.

### Database support (DATABASE_COMPATIBILITY.md)
- Connectable engines **4 → 12** via wire-protocol reuse + a driver registry
  (`server/drivers.js` `ENGINES`, `resolveKind`): added MariaDB, **CockroachDB**,
  **YugabyteDB**, **TimescaleDB**, **Redshift**, **Aurora (PG/MySQL)**, **Azure Synapse**.
- Connections table CHECK constraint relaxed + idempotent migration for existing installs;
  API-layer type validation; shared engine list (`src/utils/engines.js`) drives the UI.

### Modeling (FEATURE_INVENTORY.md §B — Views were ❌, now ✅)
- **Views & materialized views**: `objType` + `viewSql` on measurements; modal UI;
  multi-dialect `CREATE [MATERIALIZED] VIEW` export; **view-aware diff/migration**
  (`CREATE OR REPLACE VIEW`, drop, rollback); reverse-engineered views tagged
  automatically; `VIEW`/`MVIEW` badge in the diagram.

### Table-stakes batch (partial)
- **SVG diagram export** — `exportSVGString` (pure, grid-layout vector ER diagram with FK
  edges + escaping; added to the Exports grid). **`npm test` → 50 passing.**
- **Duplicate table** — `duplicateMeasurement` in SchemaContext (copies table + columns
  under a unique id) + a Duplicate button in the edit modal.
- **diagram→PDF** (`exportDiagramPDF`, print-to-PDF wrapping the SVG renderer) — added to
  Exports grid.
- **Correction:** column drag-reorder was already implemented (TableEditor rows are
  `draggable` → `moveRow`); restore-specific-version UI is also done (Versions tab).
- **Not yet done**: SSL/TLS + SSH tunnel (need live-DB validation), grid snap/alignment,
  explicit cardinality.
- **Explicitly out of scope for now** (need live-DB validation, multi-week): Data Migration
  between DBs, Data Explorer + relational data editor.

### Reverse-engineer routines (this batch)
- Procedures/functions/triggers introspected from PG/MySQL/SQLite (best-effort,
  grant-tolerant; MSSQL's callback path left as a follow-up) and added to the
  introspection result as `routines`. `normalizeIntrospection` + Import-to-Editor map them
  to definition objects (objType + viewSql) so they round-trip through export/diff/diagram.
  1 mapping test. **`npm test` → 58 passing.**
- **SSL/TLS**: not wired into the inline driver configs yet (9 edit points, unverifiable
  without a live TLS DB). **SSH tunnel**: needs the `ssh2` dependency. **Composite FKs**:
  deferred — a core `fk`-string → object refactor across QueryBuilder/export/diff/diagram
  with real regression risk; should be done as a dedicated, carefully-tested change.

### Pro features + quality polish (this batch)
- **DB-A-vs-DB-B diff**: `compareIntrospections` (pure, 2 tests) + a "Compare DB…" picker in
  DatabaseBrowser that introspects another connection and shows the A→B change-set +
  migration (reuses the drift panel).
- **RBAC granularity**: role model expanded to owner/admin/architect/dba/developer/editor/
  viewer with `canWrite`/`canAdmin`/`isValidRole` helpers (viewer read-only enforced).
- **Audit "why"**: `audit_log.reason` column (guarded migration); captured from
  `x-audit-reason` header or body `reason`; shown in the Activity viewer.
- **Explicit cardinality**: FK edge labels now show 1:1 (unique/pk source) vs 1:N.
- **`npm test` → 57 passing.**

### AI — Schema Generation / Natural-Language Design (differentiator)
- `src/utils/aiSchema.js`: strict-JSON prompt contract + `parseSchemaResponse` (pure, 5 tests)
  turning an LLM reply into `{measurements, rows}`. Wired into AIAssistantModal as a
  "Generate" action that merges generated tables into the model. Reuses the existing
  `/api/ai` route (no new infra). **`npm test` → 49 passing.**
- **Normalization checker + index advisor** (rule-based, in `analyzeSchema` as a separate
  `suggestions` list): 1NF repeating-group detection, 3NF derived-column flags, FK +
  common-filter-column index recommendations. Shown in the Validator/Health modal.
- **Relationship suggestions**: `<entity>_id` columns lacking an FK get a suggested target
  (singular/plural matched, e.g. `user_id → users.id`). **`npm test` → 55 passing.**

### Validation + Schema Health Score (table-stakes "Validation" + differentiator)
- `src/utils/schemaHealth.js` `analyzeSchema` — pure, tested: missing PK, orphan/missing-target
  FK, **circular FK references** (cycle detection), duplicate columns, invalid-type defaults,
  unindexed FKs, wide tables, PII heuristic, no-constraint tables. Produces a 0–100
  **health score** across Architecture/Performance/Security/Maintainability. ValidatorModal
  rebuilt to show the score + dimension bars. 6 tests. **`npm test` → 44 passing.**

### Interop — DBML import (round-trips the DBML export)
- `src/utils/diagramImport.js` `parseDBML` parses tables/column-settings/`Ref` relationships
  into the importer shape; wired into the SQL Import modal via a SQL|DBML toggle. Fixed the
  importer dropping all FKs (`fk:''`) — relationships now carry through. 3 tests incl.
  export→import round-trip. **`npm test` → 38 passing.**

### Modeling — routines (FEATURE_INVENTORY.md §B — Triggers/Procedures/Functions were ❌)
- **Stored procedures, functions, triggers** as first-class objects: `objType` extended
  to `procedure`/`function`/`trigger` with a definition body (in `viewSql`). The views
  machinery was generalized to "definition objects" (`isDefinitionObject`,
  `createObjectDDL`, `dropObjectDDL`).
- **Modal**: object-type dropdown + a definition textarea (views = SELECT; routines =
  full DDL authored verbatim).
- **Export**: emits routine DDL verbatim (cross-dialect routine syntax is too varied to
  templatize); views still get `CREATE [MATERIALIZED] VIEW … AS`.
- **Diff/migration**: routine body/type change → recreate; rollback emits
  `DROP {PROCEDURE|FUNCTION|TRIGGER} IF EXISTS`. Views regression-tested intact.
- **Diagram**: `PROC`/`FUNC`/`TRIG` (and `VIEW`/`MVIEW`) header badges.

### Interop (FEATURE_INVENTORY.md §E, MISSING_FEATURES.md)
- **DBML** (dbdiagram.io) and **Mermaid ERD** export — `src/utils/diagramExport.js`,
  added to the Exports grid. (Export breadth now ~15 formats.)

### Backend model — Epic 1 (in progress)
- **Server-side schema version store**: `schemas` + `schema_versions` tables
  (`server/db.js`), `/api/schemas` routes (`server/routes/schemas.js`), client methods
  (`src/utils/api.js`). HTTP-tested end-to-end.
- **SchemaContext BackendAdapter**: `backendSync` flag + `loadFromServer` (boot-time
  hydration from latest server version, localStorage stays as offline cache) +
  `commitToServer`; boot effect resumes from server when enabled.
- **UI**: Collaboration → Versions tab has a "Sync with server" toggle and "Load Latest
  from Server" button; "Create New Version" commits a durable server snapshot (falls back
  to localStorage offline).
- **Continuous working-state sync**: server `working_doc` (mutable, distinct from
  versions) with PUT/GET `/api/schemas/:name/working`; SchemaContext debounce-pushes the
  live model (1.5s) when sync is on, `loadFromServer` prefers the working doc over the
  latest version, and an echo-guard avoids re-saving a freshly-hydrated doc. HTTP-tested.
- **Authentication + RBAC (server-side)**: `users` + `sessions` tables, scrypt password
  hashing (built-in crypto, no deps), token sessions, `/api/auth` (register/login/logout/
  me). `requireAuth` gates all data routes and enforces a basic role model (viewer =
  read-only) — **enforced only when `REQUIRE_AUTH=1`** so the desktop/dev flow is
  unaffected by default. First registered user = owner. Client attaches a stored bearer
  token. 7 auth tests (incl. enforcement, RBAC, logout). **`npm test` → 34 passing.**
- **Login UI** (`src/components/AuthGate.jsx`): wraps the app; checks `/auth/me`, shows a
  sign-in/register screen only when `REQUIRE_AUTH=1` and no session, otherwise renders
  normally. Token stored client-side and auto-attached to requests.
- **Audit log**: append-only `audit_log` table + `auditMutations` middleware on all
  mutating routes (records actor + action + status; reads excluded) + owner-gated
  `GET /api/audit`. **`npm test` → 35 passing.**
- **Still open**: per-route fine-grained RBAC, SSO/SAML/LDAP/SCIM, password reset / user
  management UI, and real-time *multi-user* CRDT merge (current sync is last-writer-wins).

### Testing (TECH DEBT A7 — "no test suite" — partially closed)
- Added a **zero-dependency test suite** using Node's built-in runner (`node --test`),
  `npm test` → **22 passing**. Covers the pure logic shipped this session: `schemaDiff`
  (diff/migration/views/routines/defaults/warnings), `introspectNormalize` (type map +
  drift), `migrationExport` (Flyway/Liquibase), `diagramExport` (DBML/Mermaid), `engines`.
- **Server routes** also covered (`test/server.test.mjs`): spawns the API against a
  throwaway DB (`DB_PATH` env override) and asserts schema-version save/list/latest,
  working-doc round-trip, connection type validation, passwords-never-returned, and the
  read-only query guard. **`npm test` → 27 passing.**
- Locks in behavior previously verified only via throwaway scripts. (React UI components
  remain untested — would need a DOM test runner + deps.)

### Performance (PERFORMANCE.md → P1, P2 addressed)
- **Viewport culling** of diagram boxes and FK edges (render O(visible), not O(total)).
- **rAF-coalesced pan** using the latest pointer position (one update/frame).
- Benchmark harness shipped earlier (`scripts/benchmark/`).

## Status deltas (vs. original audit scorecard)

| Area | Audit | Now |
|---|---|---|
| Live DB connectivity | ~20% (4) | ~45% (12 engines) |
| Reverse engineering | ~25% | ~35% (views tagged) |
| Relational object modeling | ~35% | ~50% (views/matviews first-class) |
| DB DevOps | ~20% | ~55% (drift + Flyway/Liquibase) |
| Export breadth | ~95% | ~98% (+DBML, +Mermaid) |
| Performance at scale | ~30% | ~55% (culling + rAF pan) |
| Security (desktop) | hardened | S1/S2 closed |

## Still open (unchanged from audit — the big rocks)
- **Backend schema model / off-localStorage** (Epic 1) — gates collaboration, server
  versioning, RBAC, audit, multi-tenant. **Not started.**
- **Real-time collaboration, SSO/SCIM, RBAC, audit log** — blocked on Epic 1.
- **Full canvas/WebGL diagram rewrite** (Epic 2) — culling is the interim mitigation.
- **Triggers / procedures / functions / sequences** modeling.
- **Monaco SQL editor**, manual join editor, AI-acts-on-model suite.
- **More connectors**: Oracle, SAP HANA, MongoDB(connect), Snowflake, BigQuery, etc.

See `ROADMAP.md` for prioritization and `IMPLEMENTATION_TASKS.md` for the epic breakdown.

# TESTING_AND_VALIDATION.md

Cross-refs: [`docs/QA_CHECKLIST.md`](docs/QA_CHECKLIST.md) (manual live-DB QA),
[`docs/audit/PERFORMANCE.md`](docs/audit/PERFORMANCE.md), [`OPEN_ITEMS.md`](OPEN_ITEMS.md).

---

## 1. Test strategy

- **Automated, zero-dependency** unit + server tests via Node's built-in runner (`node --test`).
- **Pure logic** (export, diff, health, import, AI parse, engines, relational model, ERD layout, schema
  tree, connection utilities, DDL generation, error classification) is exhaustively unit-tested.
- **Server routes** are integration-tested by spawning the real Express app against a throwaway SQLite
  (`DB_PATH` override) and asserting over HTTP `fetch`.
- **Live-DB paths** (real Postgres/MySQL/SQL Server/Oracle/MongoDB connect/query/introspect) are not proven by
  `npm test` alone: see the live checks in §4 and the **manual QA checklist**. This is the primary validation gap
  (see §9).
- **SQLite** is fully live-verified end-to-end: introspect, data browser, apply `CREATE INDEX` with
  `ALLOW_DB_WRITES=1` (see §9).
- **UI verification** is performed via purpose-built Puppeteer scripts (see §5b).
- **Build verification:** `npm run build` (Vite) must succeed; ESLint run on all changed files.

Run: `npm test` · `npm run build` · `npm run lint`.

---

## 2. Unit tests (`test/*.test.mjs`)

### 2a. Pre-existing suites (PLC editor + shared utilities)

| Suite | Covers |
|---|---|
| `schemaDiff.test.mjs` | diff add/modify/identical, `sqlDefault` escaping, NOT NULL/DEFAULT emission, ClickHouse ENGINE, views CREATE-OR-REPLACE + rollback, routine verbatim/DROP, duplicate-key warning |
| `schemaHealth.test.mjs` | missing PK, FK integrity, circular refs, PII, score clamp, normalization (1NF/3NF), index advisor, relationship suggestions |
| `introspectNormalize.test.mjs` | type mapping, view tagging, routine mapping, drift in-sync/missing-table, DB-A-vs-DB-B compare |
| `migrationExport.test.mjs` | Flyway V/U, Liquibase YAML + XML |
| `diagramExport.test.mjs` | DBML, Mermaid, SVG (escaping/edges), `readableType` |
| `importSchema.test.mjs`, `dbml.test.mjs` | Every reader of the Import schema window, DBML round-trip, a second import adds nothing |
| `aiSchema.test.mjs` | NL→schema parse, fenced JSON, identifier sanitization, invalid rejection |
| `engines.test.mjs` | engine list, default ports, file-based, labels (now includes Oracle + MongoDB) |
| `commandFilter.test.mjs` | RTK/proxy command filter rules |
| `aiProviders.test.mjs` | multi-provider key storage, selection, proxy routing |
| `audit.test.mjs` | audit-log write + retrieval |

### 2b. New suites added in v3.0.0 (database workbench)

| Suite | Covers |
|---|---|
| `relationalModel.test.mjs` | `buildRelationalSchema`, `computeRelationships`, `allTables`, `formatType`; composite FK grouping, multi-schema normalization |
| `erdLayout.test.mjs` | force-directed layout (gravity, box-aware no-overlap), deterministic output, FK-less node containment, grid-snap helpers |
| `schemaTree.test.mjs` | tree node construction (server→db→schema→tables/views/routines/enums/extensions→columns/indexes/FKs), search/filter match logic, lazy-thunk expansion |
| `connectionErrors.test.mjs` | all 14 error classes (AUTH_FAILED, CONN_REFUSED, DNS_FAILURE, TIMEOUT, HOST_UNREACHABLE, SSL_REQUIRED, SSL_ERROR, DB_NOT_FOUND, PERMISSION_DENIED, DRIVER_MISSING, FILE_NOT_FOUND, READ_ONLY, SQL_ERROR, UNKNOWN); Node ESM "Cannot find package" → DRIVER_MISSING |
| `connectionPrefs.test.mjs` | favorites/star toggle, recents FIFO eviction, groups/folder CRUD, localStorage round-trip |
| `introspectPg.test.mjs` | `mapPostgresCatalog` / `mapCatalog` shared mapper: multi-schema pg_class/pg_constraint/pg_index/pg_enum/pg_extension fixture → normalized RelationalSchema |
| `introspectMssql.test.mjs` | set-based `sys.*` fixture → normalized RelationalSchema; composite FK+cascade grouping, identity, row counts |
| `aiSql.test.mjs` | NL→SQL extraction (fenced + bare), dialect hints, schema serialization as prompt context, invalid/empty rejection |
| `schemaAdvisor.test.mjs` | NO_PK, UNINDEXED_FK, MISSING_FK (`*_id` naming heuristic), ORPHAN_TABLE rules; suggested SQL shape |
| `ddlGenerate.test.mjs` | `diffTableToDDL`, `foreignKeyDDL`, `dropForeignKeyDDL`, `createTableDDL`, `schemaToSQL`, `splitStatements`; pg/mysql/sqlite/mssql dialect matrix |
| `connEnv.test.mjs` | `${VAR}` substitution in connection fields at connect time; missing-var error; no-op passthrough |
| `introspectMongo.test.mjs` | `inferMongoSchema` pure function: sampled-doc → collections→tables, inferred field types, nullability |
| `sshTunnel.test.mjs` | `buildTunnelConfig` pure: host/port/user/password/private-key assembly; invalid-config rejection |
| `pool.test.mjs` | keyed registry keying, idle eviction timing, pg.Pool / mysql pool opt-in path, `conn.pooled` flag |

---

## 3. Integration tests (server)

| Suite | Covers |
|---|---|
| `server.test.mjs` | schema version save/list/latest, working-doc round-trip, connection type validation, **passwords never returned**, **read-only guard blocks DROP**, `ALLOW_DB_WRITES` gate for write paths |
| `auth.test.mjs` | unauthenticated 401, owner bootstrap, login success/failure, duplicate→409, short-password→400, editor write, logout invalidation |

---

## 4. System / regression tests

- Full suite run after every change: `npm test` (node:test) and `npm run test:ui` (component and screen
  tests); `npm run test:all` runs both, and CI runs both with lint and build. No totals are written
  here: they go out of date with the next change.
- `test/ui/PlcSaveUndo.test.jsx` is the end-to-end save and undo check: the real app against a real
  server, two edits, autosave, a reopen with an empty browser cache, then undo and redo.
- **Live-server checks** (not in the default gate — they start real servers and are slow):
  `npm run verify:live` runs all four: `verify:pg` (a real PostgreSQL on 55432 in a temp datadir),
  `verify:mongo` (a real mongod), `verify:driver` (downloads H2 from Maven Central and
  connects through JDBC) and `verify:debug` (driving the script debugger against a real
  database). Each starts its own throwaway server and never touches one the user is running.
  `node scripts/verify-ssh.mjs` checks the SSH tunnel against the SSH library's own server, with a
  real PostgreSQL and MongoDB behind it; `node scripts/verify-odbc.mjs` checks ODBC with the
  PostgreSQL ODBC driver, which must be installed. Oracle and real cloud accounts (AWS, Azure, Google,
  Snowflake, BigQuery, Databricks) cannot be proven here and have no live check.
- **Protocol-level servers in `test/helpers/`** stand in where no embeddable database exists:
  a RESP server for Redis and an LDAP server for directory sign-in. They verify OUR driver against
  the real wire protocol and claim nothing about the products themselves.
- Regression guard: schema-diff/migration behavior locked by tests (views regression verified when
  routines added). New v3 tests lock: relational model normalization, ERD layout stability, DDL
  dialect matrix, error classifier completeness, env-var substitution, SSH config assembly.

---

## 5. Performance tests

- Static analysis + a runnable harness (`scripts/benchmark/generate-schema.mjs` + `bench.md`) to
  measure load time / pan FPS / heap at 10 / 100 / 1 000 / 10 000 tables.
  **Numbers not yet captured** — run the harness against the running app.
- Mitigations shipped in v3: **viewport culling** (`visibleNodeIds` — only on-screen cards/edges
  rendered), **rAF pan**, **virtualized tree rows**, **lazy child materialization** (thunks),
  **per-connection introspection cache** (instant tab switch).

---

## 5b. UI verification via Puppeteer

Purpose-built Puppeteer scripts in `scripts/` verify visual and interactive correctness against the
running dev server. Each script captures screenshots and exits non-zero on assertion failure.

The **SQLite sample database** (`data/sample-shop.db`) is created by `scripts/make-sample-db.cjs`
(products / orders / order_items / customers schema with FK relationships and seed data) and is the
live target for all UI verification runs.

| Script | Verifies |
|---|---|
| `scripts/verify-erd.cjs` | ERD renders — tables appear as cards, FK edges drawn with crow's-foot cardinality, fit-to-screen, pan/zoom |
| `scripts/verify-explorer.cjs` | Schema tree — server→db→schema→tables expand, column children visible, context menu appears |
| `scripts/verify-connections.cjs` | Connection manager + classified diagnostics — create/test/connect flow, Diagnostics panel shows on failure |
| `scripts/verify-drag.cjs` | Node drag + persist — drag a table card, reload, assert position restored from localStorage |
| `scripts/verify-multiselect.cjs` | Multi-select — shift-click selects multiple nodes, "N selected" badge shown, group drag moves all |
| `scripts/verify-askai.cjs` | AI Ask panel — NL prompt submitted, SQL extracted and displayed in result grid |
| `scripts/verify-advisor.cjs` | Schema advisor — advisor panel lists at least one finding (UNINDEXED_FK / NO_PK), suggested SQL present |
| `scripts/verify-edit.cjs` | Edit modal — double-click table opens EditTableModal, rename field accepts input, migration preview shown |
| `scripts/verify-data.cjs` | Data browser — right-click → "View data" opens DataModal, rows paginated, nulls shown as ∅ |
| `scripts/verify-tabs.cjs` | Multiple tabs — open two connections, switch tabs, each tab retains its own introspection cache |
| `scripts/verify-dropfk.cjs` | Drop FK — EditTableModal "drop existing FK" option present; DDL preview contains DROP CONSTRAINT |

Run all UI scripts: `node scripts/verify-erd.cjs && node scripts/verify-explorer.cjs` … (or wrap in
`scripts/verify-all.sh`). Requires `npm run dev` running and `PUPPETEER_EXEC_PATH` set if Chromium
is not on `PATH`.

---

## 6. Security tests

- Covered by `server.test.mjs` (read-only guard, password non-exposure) + `auth.test.mjs` (RBAC/sessions).
- `ALLOW_DB_WRITES=1` gate tested at integration level — write paths blocked by default.
- Secrets (`password`, `ssh_password`, `ssh_private_key`) stripped by `decryptConnSecrets` before API
  responses; verified in `server.test.mjs` (passwords never returned).
- Manual: Electron CSP/sandbox/nav guards (verify in packaged build); full report `docs/audit/SECURITY.md`.

---

## 7. Test coverage (qualitative)

| Area | Coverage |
|---|---|
| `src/utils/*` pure logic (relational model, ERD layout, schema tree, DDL gen, advisor, aiSql, connEnv, connectionPrefs) | **High** — exhaustive unit tests |
| Server routes (schema CRUD, auth, connections, query, introspect) | **High** — integration tests with real Express + SQLite |
| Error classifier (`connectionErrors.js`) | **High** — all 14 classes unit-tested |
| Server introspect mappers (Postgres catalog, MSSQL sys.*, MongoDB sample) | **High** — fixture-based unit tests |
| SSH tunnel config (`sshTunnel.js` pure layer) | **High** — unit-tested; `openTunnel` live path untested |
| Connection pool registry (`pool.js`) | **High** — unit-tested; live pg.Pool/mysql pool path untested |
| React components and screens | `test/ui/` (vitest, jsdom); layout and drawing by the Puppeteer scripts |
| Live-DB driver execution (Postgres/MySQL/SQL Server/Oracle/MongoDB) | **None in CI** — manual QA checklist |
| SQLite live path | **Verified** — end-to-end via Puppeteer + `ALLOW_DB_WRITES=1` apply test |

---

## 8. Validation

```
npm run test:all   # node:test, then the vitest component and screen tests
npm run lint
npm run build
```

Pre-existing lint debt in untouched PLC-editor files is tracked in `OPEN_ITEMS.md` and is not a
blocker for the database workbench features.

---

## 9. Known limitations / validation gaps

### SQLite — fully live-verified
- Introspect (enriched: composite FKs, ON DELETE/UPDATE, UNIQUE, views, autoincrement, row counts,
  schema namespacing).
- Data browser (paginated rows, null display).
- Apply migration: `CREATE INDEX` executed successfully with `ALLOW_DB_WRITES=1`.
- All Puppeteer UI scripts run against `data/sample-shop.db`.

### Postgres / MySQL / SQL Server — logic + fixture verified only
- Multi-schema catalog queries (pg_class/pg_constraint/pg_index/pg_enum; sys.*) unit-tested with
  representative fixtures in `introspectPg.test.mjs` and `introspectMssql.test.mjs`.
- Live connect/query/introspect paths are written, lint-clean, and build-clean but **have not been
  run against real servers** (no Docker/DB environment in build). Validate via
  `docs/QA_CHECKLIST.md` §3 before production reliance.

### Oracle — lazy-load; DRIVER_MISSING without `oracledb`
- `introspectOracle` lazy-requires `oracledb`. When the package is absent the error classifier
  returns `DRIVER_MISSING` with the package name and recovery hints.
- Live path unverified. Install `oracledb` and run `docs/QA_CHECKLIST.md` §3 (Oracle section)
  before production reliance.

### MongoDB — pure inference; DRIVER_MISSING without `mongodb`
- `inferMongoSchema` (pure, unit-tested) samples documents and infers field types. The live
  connection path lazy-requires `mongodb`; absent → `DRIVER_MISSING`.
- Live path unverified.

### SSH tunnels — verified against the SSH library's own server
- `scripts/verify-ssh.mjs`: password, key and passphrase-protected key, PostgreSQL and MongoDB behind the
  tunnel. Not run against OpenSSH or another real SSH server.

### Connection pooling — registry verified; live pool objects unverified
- `pool.js` keyed registry + idle eviction is unit-tested. Actual `pg.Pool` / `mysql` pool
  creation paths (which require a live DB) are not exercised in CI. Opt-in via `conn.pooled`.

### UI / E2E — no captured performance baseline
- No Playwright suite. Screens are tested in jsdom (`test/ui/`); what needs a real layout relies on
  the Puppeteer scripts in §5b.
- Performance harness exists (`scripts/benchmark/`) but baseline numbers are not yet captured;
  run it against the live app before shipping to production at scale.

### Write-back migrations — SQLite only verified
- `applyMigration` / DDL execute paths tested on SQLite. Postgres/MySQL/SQL Server ALTER/DROP
  paths are logic-tested (`ddlGenerate.test.mjs`) but not run end-to-end against live engines.
  Exercise with care; always preview the migration SQL before applying.

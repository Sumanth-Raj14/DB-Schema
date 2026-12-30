# OPEN_ITEMS.md — Bugs, Debt, Risks, Backlog

Living tracker. Cross-refs: [`docs/audit/`](docs/audit/) (full analysis),
[`FEATURE_CATALOG.md`](FEATURE_CATALOG.md), [`TESTING_AND_VALIDATION.md`](TESTING_AND_VALIDATION.md).
Last updated: 2026-09-05.

---

## Recently resolved (v3.0.0)

Items below were open in v2.x and are now closed.

- ✅ **Live-DB visualization** — live ERD now renders connected DBs directly from the native relational
  model (`relationalModel.js`); no lossy "import to PLC" step required.
- ✅ **Connection reliability + meaningful diagnostics** — classified error system (`connectionErrors.js`)
  with AUTH_FAILED / CONN_REFUSED / DNS_FAILURE / TIMEOUT / SSL_ERROR / DRIVER_MISSING etc., each with
  recovery hints. Surfaced via shared `Diagnostics.jsx` in test, introspect, and query failures.
- ✅ **Multi-schema discovery** — Postgres, MySQL, SQL Server now fully multi-schema with enriched catalog
  queries (set-based, no N+1). Discovers all user schemas, composite FKs, cascade rules, uniques, indexes,
  row-count estimates, autoincrement.
- ✅ **MSSQL routine/enriched discovery** — rewritten to set-based `sys.*` multi-schema queries;
  procedures, functions, triggers in the tree.
- ✅ **Postgres enums + extensions** — discovered via `pg_enum`/`pg_extension` and surfaced in the tree.
- ✅ **FK ON DELETE/UPDATE rules** — composite FKs with cascade rules now modeled and displayed.
- ✅ **Composite FKs** — multi-column foreign keys supported end-to-end (discovery → model → ERD →
  RelationshipModal).
- ✅ **In-diagram editing** — double-click a table → EditTableModal; rename table/columns, retype, toggle
  NN, add/drop columns → dialect-aware ALTER migration preview before apply.
- ✅ **Relationship drag-to-create** — drag a column FK handle to another table → RelationshipModal
  (supports composite FKs + ON DELETE/UPDATE).
- ✅ **Multiple tabs** — per-connection tabs with per-connection introspection cache; instant switch;
  Refresh forces re-introspect.
- ✅ **SSL options** — SSL/TLS toggle, verify-cert, configurable timeout wired into pg/mysql/mssql.
- ✅ **SSH tunnel** — `sshTunnel.js` implemented (buildTunnelConfig pure + openTunnel via lazy `ssh2`);
  `withConn` routes test/exec/introspect through tunnel; secrets encrypted at rest.
- ✅ **Connection pooling** — opt-in (`conn.pooled`): `pool.js` keyed registry with idle eviction;
  pg.Pool / mysql pool. Default per-request path unchanged.
- ✅ **Data explorer / browser** — right-click table → paginated row grid (dialect-aware LIMIT/OFFSET),
  nulls shown as ∅, Prev/Next paging.

---

- ✅ **RESOLVED 2026-09-28 — "read-only unless ALLOW_DB_WRITES=1" was not true on every path.**
  The switch was checked route by route, and several write routes (row edit/insert/delete, bulk
  insert, row transfer, column comments, session kill, scheduled jobs, the script debugger) had no
  check; the export ran its snapshot in a writable transaction. The switch now lives in the driver
  layer (`server/writeGate.js`), consulted by every function that can write to a user database, so no
  route can skip it. Read-only transaction sessions are `READ ONLY` at the engine and run one
  statement per call. Proved by `test/readOnlyGate.test.mjs` (real server + SQLite; mutation-checked)
  and `npm run verify:readonly` (real PostgreSQL: database byte-identical, bystander session alive),
  both with a writes-on positive control.

  A second, adversarial review of that fix found more ways out, now also closed: a read-only
  transaction stopped protecting anything once the script's own `COMMIT` ran (PostgreSQL, MySQL), so
  a read-only session refuses transaction-control and session-setting statements; PostgreSQL reads go
  through the extended protocol, which carries one statement rather than a script; SQL Server joins
  the engines whose read-only cannot be trusted to the engine; Mongo `$out`/`$merge` are refused in an
  aggregation; Neo4j read-only sessions are opened in the driver's READ mode instead of resting on a
  keyword list; init SQL may no longer change whether the session is read-only; `PRAGMA` is treated as
  session state, not a read. Still NOT claimed: this is a second line of defence over SQL text, not a
  parser for every dialect — a database login with only SELECT rights is the airtight control.

## Known bugs / not-yet-verified

- 🟡 **Live verification: partly done (2026-09-06).** No Docker here, so the verified engines are
  the ones with a real embeddable server:
  - ✅ **SQLite** — end to end (introspect, data browser, migrations with `ALLOW_DB_WRITES=1`).
  - ✅ **PostgreSQL** — `npm run verify:pg` starts a real PostgreSQL (embedded-postgres, port 55432,
    temp datadir, torn down after) and runs **31 checks**: DDL, enum types, FK/CHECK/UNIQUE, views,
    indexes, comments, sequences, JOIN+GROUP BY, bigint-as-string, and error classification. This
    exercises the driver shared by all six Postgres-family engines — though *not* the dialect
    differences of CockroachDB / YugabyteDB / TimescaleDB / Redshift / Aurora themselves.
  - ✅ **MongoDB** — `npm run verify:mongo` against a real mongod (mongodb-memory-server).
  - ✅ **JDBC** — live-proven earlier against H2 2.2.224 and sqlite-jdbc 3.45.3.
  - ❌ **Still unverified: MySQL, SQL Server, Oracle, the cloud warehouses, ODBC, SSH tunnel and
    connection pooling.** These have no embeddable server, so they need a real host or Docker.
    Validate via `docs/QA_CHECKLIST.md` §3 when one is available.
- 🟡 **Oracle / MongoDB / SSH require their npm packages** — `oracledb`, `mongodb`, and `ssh2` are
  lazy-loaded. When the package is absent the engine returns a classified `DRIVER_MISSING` error naming
  the missing package. They are **not bundled** in the default install.
- ✅ **RESOLVED 2026-09-06 — the packaged `file://` path, finally smoke-tested.** It was broken, in
  three stacked ways, each hidden by the one before it:
  1. `vite.config.js` had no `base`, so the build emitted `<script src="/assets/…">`. Over `file://`
     a leading slash means the **filesystem root** — the packaged window came up blank. Now `./`.
  2. `api.js` used a bare `/api`, which under `file://` resolves to `file:///api`; every request
     failed before leaving the renderer. It now uses an absolute API URL when there is no origin.
  3. The API's CORS allow-list rejected the renderer. Chromium sends the literal Origin `file://`
     (measured by logging it, not assumed — the spec-ish `null` is what other engines send); both
     are now accepted, everything else still rejected.
  Verified by loading `dist/index.html` over `file://` in Chromium: renders, **zero failed requests,
  zero page errors**. Locked by `test/packaging.test.mjs` (6 tests).
- 🟡 **Electron + native modules** — `better-sqlite3` loads under system Node (ABI match). A packaged
  Electron build on a machine without Node requires `@electron/rebuild` against Electron's ABI
  (build-pipeline task).
- 🟢 Unescaped CHECK expression in generated DDL (low; needs expression validation).
- 🔴 **The shipped standalone guide is two major versions behind the in-app one.**
  `src/components/UserGuide.jsx` is 1307 lines and current (live DBs, JDBC, forms, reports, the
  81-lesson curriculum). `docs/USER_GUIDE.html` — the hand-maintained source that
  `scripts/generate-docs.cjs` turns into the PDF/DOCX — is 32KB of v2.0 PLC-only material and
  mentions none of it. Anyone reading the shipped PDF gets a guide to a product that no longer
  exists. Fixing it properly means making the in-app guide the single source and rendering the
  HTML from it, rather than maintaining the same guide twice.
  (The in-app guide's own badge counts are now locked by `test/guideNumbers.test.mjs` — they had
  drifted to "17 Engines" and a "37 Export Formats" claim three lines above a "12" table.)

## Technical debt

- 🔴 **localStorage is the canonical store for the PLC model** — the PLC register shape
  `{measurements, rows, config}` still lives exclusively in localStorage; caps schema size; blocks true
  multi-user. Server versioning/sync is additive. (Root cause of most enterprise gaps in the PLC editor.)
  The live-DB model is native and separate; this debt is PLC-editor-specific.
- 🟡 **Inline-style long-tail in untouched PLC tabs** — `TableEditor`, `Diagram`, `QueryBuilder`, and
  `SqlEditor` were not touched in v3.0.0 and retain their pre-existing inline styles. Cosmetic; no
  functional impact.
- ✅ **RESOLVED 2026-09-05 — repo-wide ESLint debt.** `npx eslint .` now reports zero problems
  across the whole repo, not just touched files. `react/jsx-no-undef` was added because core
  `no-undef` does not treat `<Foo />` as a reference to `Foo` — an icon used but never imported
  passed both lint and build, then crashed the app at runtime.
- 🟡 No E2E tests in the PLC editor (zero-dep tradeoff). Live-DB paths have Puppeteer screenshot
  coverage, **566 Node unit tests** (72 files) and **37 jsdom component tests** (5 files, `vitest`).
- 🟢 Imperative `window.__confirm*`/`window.__importedSchema` globals; `config.tags` CSV string.

## Missing functionality (prioritized)

✅ **RESOLVED 2026-09-06 — the ERD backlog (all seven).** Verified in a browser against a
throwaway SQLite schema, not just built:
- **align / distribute / grid** — six align modes, equal-GAP distribution (not equal centres, which
  looks wrong when boxes differ in size), and grid packing. `src/utils/erdArrange.js`, 16 tests.
- **alignment guides while dragging** — nearest edge per axis only; a guide per near-miss turns the
  canvas into graph paper. Single-node drags only: snapping one member of a group would shear it.
- **layout undo/redo** — Ctrl+Z / Ctrl+Shift+Z and toolbar buttons, bounded 50-deep, whole-snapshot
  (a diff stack can desynchronise). A click that does not move anything leaves no undo entry.
  *Measured live: align moved a table 665px→80px, undo put it back to 665px.*
- **right-click context menu** — edit/DDL/browse data/select related/align/pack.
- **DDL from the diagram** — copy CREATE TABLE for one table, the selection, or the whole diagram.
- **notation switching** — crow's foot / IDEF1X / UML / Chen, `src/utils/erdNotation.js`, 11 tests
  including one asserting the four render *differently* rather than being restyled defaults.
  *Measured live: crow's foot 0 text labels, UML 6, IDEF1X 3 filled circles.*
- **print / PDF** — prints the exported SVG, not the viewport, so every table is on the page at true
  size regardless of pan/zoom; "Save as PDF" then yields a real vector PDF.
- **visual schema comparison** — `src/utils/erdCompare.js` (9 tests) paints a `compareSchemas` diff
  onto the existing diagram via its own colour channel, with a legend bar and a Clear button. The
  overlay is deliberately not persisted: it describes a comparison, not the schema.

**Undecided:** "publish the active database into `SchemaContext`" was an open item from the v3 work.
The `browserAction` request channel (`SchemaContext.requestBrowserAction`) plus `editorLane` now
cover the cases it was meant for, so it is probably obsolete — needs a decision, not code.

**Medium (dep or live-DB):**
- ✅ **RESOLVED 2026-09-06 — MongoDB query execution.** `server/drivers/mongoQuery.js` accepts a
  command document (`{"find":"customers","limit":20}`) or shell-style shorthand
  (`db.customers.find({}).limit(20)`), supporting find/aggregate/count/distinct/indexes plus the
  write ops, which the read-only session guard refuses unless writes are enabled. The shorthand is
  parsed by scanning delimiters and never evaluates its input — there is a test proving an injected
  expression does not run. BSON (ObjectId/Long/Decimal128/Binary/Date) is flattened for the grid, and
  a Long past 2^53 keeps every digit. The same live run also found that **collection indexes were
  never read**; they are now surfaced, promoted to `uniques`, and set `isUnique` on the column.
- Oracle SQL-execution untested live (driver lazy-loaded; result mapping unverified against real data).
- Git integration (commit/PR), branching/merge for PLC schemas.
- Physical + logical model views; live DSL editor; schema-sync auto-apply.
- Hosted doc portal; object-level comments.

✅ **RESOLVED 2026-09-06 — the twelve market gaps vs DBeaver / DataGrip / Valentina / DbSchema.**
All twelve built, each with tests; the ones that could be exercised against something real were.

| # | Gap | Where it lives | Proof |
|---|---|---|---|
| 7 | JDBC driver manager | `server/jdbcCatalog.js`, `DriverManagerModal.jsx` | downloaded H2 from Maven Central and connected through it (`npm run verify:driver`) |
| 3 | SQL inspections + quick-fixes | `src/utils/sqlInspect.js` | 29 tests; masks comments/literals so a keyword inside them never fires |
| 2 | Rename / find-usages / extract CTE | `src/utils/sqlRefactor.js` | 21 tests; own masking, because identifier quotes must stay visible |
| 4 | Git + local script history | `server/vcs.js` | 16 tests incl. one proving a nested repo never writes to its parent |
| 5 | Scheduled jobs + CLI | `server/cron.js`, `server/scheduler.js`, `bin/dbwb.mjs` | 30 tests; CLI driven against a throwaway SQLite |
| 6 | Logical vs physical model | `src/utils/logicalModel.js`, `LogicalModelModal.jsx` | 27 tests incl. a round trip |
| 8 | Redis / Elasticsearch / Cassandra / Neo4j | `server/drivers/nosql.js` | 11 unit + 8 against a real RESP server |
| 1 | Script debugger | `server/debugSession.js` | 24 tests + 21 live checks against a real database (`npm run verify:debug`) |
| 10 | Multi-user web mode | `server/webMode.js` | 14 tests; refuses to start public-without-auth, verified by running it |
| 11 | LDAP / OIDC sign-in | `server/ssoAuth.js` | 30 unit + 9 against a real LDAP server, incl. injection bypass attempts |
| 12 | Collaboration server and script presence | `server/collab.js`, `server/collabSocket.js`, `src/hooks/useScriptPresence.js` | Server: tests over real WebSockets and fuzzed interleavings. On screen: only "who else has this saved script open", checked with two signed-in browsers. Shared typing is not built. |
| 9 | Cloud discovery (AWS/GCP/Azure) | `server/cloudExplorer.js` | 19 tests; read-only by design, asserted |

Bugs this work uncovered in existing code: **JDBC never read foreign keys** (so the ERD drew no
relationships for any JDBC database), and the Redis driver hung for ever on an unreachable host.

Opt-in switches, all off by default: `SCHEDULER=1`, `COLLAB=1`, `WEB_MODE=1`. `npm run lan` turns `COLLAB` on (`COLLAB=0` keeps it off).

**Still genuinely absent:** MySQL / SQL Server / Oracle / the cloud warehouses / ODBC / SSH tunnel
remain unverified against real servers — no embeddable option exists for them on this machine.
The cloud SDKs and `openid-client` are optional and not installed here, so those paths are
tested by contract rather than against a live account.

**Large (multi-week/infra):** shared typing in the editor (the server can carry it; no screen sends or draws it), SAML/SCIM, multi-tenant
workspaces, data migration tooling, 100+ connectors, production drift monitoring, AI query-performance
analyzer (needs live EXPLAIN), AI architect assistant.

## Risks

- **Non-SQLite live paths** — code is written and tested with fixtures but no integration coverage against
  real servers. First live-DB deployment for Postgres/MySQL/MSSQL should go through QA_CHECKLIST §3.
- **Oracle / MongoDB / SSH package install** — users must `npm install oracledb` / `mongodb` / `ssh2`
  manually; absent packages give a clear DRIVER_MISSING diagnostic but no auto-install.
- Native `better-sqlite3` complicates cross-platform Electron packaging (rebuild per platform).
- AI generation depends on a user-supplied API key (Anthropic/OpenAI/Gemini/OpenRouter) + network.
- Write-back migrations (`ALLOW_DB_WRITES=1`) are irreversible without a backup; two-click confirm is
  the only guard.

## Blockers

- Full live-DB validation (Postgres/MySQL/MSSQL/Oracle/MongoDB/SSH/pooling) requires a real database
  server (and, for SSH, `ssh2` installed) — cannot complete headlessly. No current blocker for SQLite.

## Assumptions

- Single-user desktop usage by default (auth off unless `REQUIRE_AUTH=1`).
- PG-wire engines (CockroachDB, YugabyteDB, Redshift, TimescaleDB, Aurora-PG, Azure Synapse) behave
  compatibly with the Postgres driver — labeled and discovery-mapped but not all live-tested.
- `ALLOW_DB_WRITES=1` is opt-in and disabled by default; destructive DDL requires explicit operator
  action.

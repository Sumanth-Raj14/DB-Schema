# ARCHITECTURE.md — Technical Architecture

Canonical architecture reference. Deep audit/tech-debt: [`docs/audit/ARCHITECTURE_AND_TECH_DEBT.md`](docs/audit/ARCHITECTURE_AND_TECH_DEBT.md).
Diagrams & flows: [`SYSTEM_WORKFLOW.md`](SYSTEM_WORKFLOW.md). File map: [`MODULE_REFERENCE.md`](MODULE_REFERENCE.md).

## 1. System architecture

Three tiers inside an Electron desktop shell (unchanged from v2):

1. **Renderer** — React 19 + Vite 8 SPA. Global state in one Context (`SchemaContext`); 5 lazy-loaded
   tabs; pure logic in `src/utils/*`. **Dual data model** (see §4):
   - PLC register model `{measurements, rows, config}` — localStorage, drives the existing Schema Editor.
   - Native **RelationalSchema** model — introspected live from real databases (`src/utils/relationalModel.js`),
     rendered directly by the Tree Explorer and Live ERD without any lossy PLC conversion step.
2. **Local API** — Express 4 on loopback (:3042). Stores connections + schema versions + users/sessions/
   audit in SQLite (`better-sqlite3`). Proxies DB drivers and the AI provider proxy.
3. **Desktop shell** — Electron 42 forks the API and hosts the renderer (sandbox + CSP + nav guards).

In dev, the renderer reaches the API via the Vite proxy (`/api` → :3042); the browser never hits :3042 directly.

## 2. Design patterns

- **Single source of truth** (Context) for app state.
- **Adapter/registry**: `ENGINES` + `resolveKind` dispatch **20** engines to wire drivers (six via lazily-imported sibling modules; `odbc` and `jdbc` reach anything else); persistence
  adapter (localStorage ↔ server) behind `SchemaContext`.
- **Pure-function core**: pure, framework-free, unit-tested modules —
  `relationalModel`, `erdLayout`, `schemaTree`, `ddlGenerate`, `schemaAdvisor`, `aiSql`,
  `connEnv`, `sshTunnel`, `pool` — covering discovery normalisation, layout, DDL generation, advisor
  rules, AI prompt construction, env-var substitution, tunnel config, and pool management.
- **Engine-agnostic catalog mapper**: `server/introspectPg.js` exports `mapCatalog` (aliased
  `mapPostgresCatalog`) — one shared normaliser reused by the Postgres, SQL Server, and Oracle drivers.
- **Lazy-loaded optional drivers**: `oracledb`, `mongodb`, and `ssh2` are `require()`-d at call
  time, not at startup. Missing packages surface a classified `DRIVER_MISSING` diagnostic (names the
  package) instead of crashing.
- **`withConn` wrapper**: resolves env-var substitutions (`${VAR}`) at connect time (`connEnv.js`),
  opens an SSH tunnel if `ssh_host` is set (`sshTunnel.js`), then passes the resolved connection to
  the driver — keeping tunnel and env logic out of every individual route.
- **Definition objects**: views/matviews/procedures/functions/triggers share one code path (`isDefinitionObject`).
- **Middleware pipeline**: CORS → `requireAuth` → `auditMutations` → route.
- **Command/history**: undo/redo via state snapshots; refs avoid stale closures in timers.
- **Force-directed layout + viewport culling**: `erdLayout.js` runs a gravity-aware force simulation
  with box-no-overlap; the diagram only renders cards/edges whose bounding box intersects the current
  viewport (`visibleNodeIds`) — handling thousands of tables without a canvas rewrite.
- **Virtualized tree**: `SchemaTree.jsx` renders only visible rows (thunk-based lazy child
  materialisation) so large multi-schema databases stay responsive.

## 3. Technology stack

| Layer | Tech |
|---|---|
| UI | React 19, Vite 8, lucide-react, animejs, html2canvas |
| State | React Context + localStorage (+ IndexedDB candidate) |
| API | Express 4, better-sqlite3 |
| Drivers (bundled) | pg, mysql2, tedious, better-sqlite3 |
| Drivers (optional, lazy) | oracledb, mongodb, ssh2 |
| Desktop | Electron 42 (contextIsolation, sandbox, CSP) |
| AI | Multi-provider proxy — Anthropic / OpenAI / Gemini / OpenRouter (server-side key) |
| Docs/export | docx; SVG/PDF generated in-app |
| Tests | Node built-in `node --test` (zero-dep) — 158 passing as of v3.0.0 |

## 4. Database architecture

- **App store (SQLite):** `connections` (secrets AES-256-GCM, including SSH credentials),
  `schemas` + `schema_versions` (+ mutable `working_doc`), `users`, `sessions`, `audit_log`.
  Idempotent migrations in `db.js` add `ssl`, `ssl_reject_unauthorized`, `timeout`, and
  `ssh_host / ssh_port / ssh_user / ssh_password / ssh_private_key` columns without breaking
  existing installs. `DB_PATH` overridable.
- **PLC register model (v1/v2):** in-memory `{measurements, rows, config}`, persisted to
  localStorage / server versions. Drives the Schema Editor tab — untouched.
- **Native RelationalSchema model (v3):** `buildRelationalSchema` + `computeRelationships` in
  `src/utils/relationalModel.js` normalise raw introspection into a typed, relationship-graphed
  structure (`allTables`, `schemaStats`, `formatType`). The Tree Explorer and Live ERD render this
  model directly from introspection — no PLC conversion.
- **Target databases:** connected via `withConn` (env resolve → SSH tunnel → driver connect →
  exec → close). Default path is per-request; opt-in pooling (`conn.pooled`) uses
  `server/pool.js` (keyed registry, idle eviction, pg.Pool / mysql pool). Read-only enforced at
  app layer and driver session level; writes gated by `ALLOW_DB_WRITES=1` in the driver layer itself
  (`server/writeGate.js`, consulted by `executeQuery`, `executeTransaction`, `openTxnSession`,
  `mongoOp` and `redisTypeOp`), so a route cannot reach a user database without passing the gate.
- **Multi-schema discovery:** Postgres and SQL Server use set-based catalog queries
  (pg_class / sys.*) across all user schemas; Oracle reads USER_* catalog; MySQL reads the
  target database; SQLite supports schema namespacing.

## 5. API architecture

REST under `/api`: `connections`, `query`, `schema` (introspect), `schemas` (versions/working),
`ai`, `auth`, `audit`, `health`. JSON envelope `{ success, ... }`. Auth optional (`REQUIRE_AUTH`),
bearer-token sessions. Mutations audited.

Key v3 additions:

- **`/schema/introspect`** returns the native RelationalSchema shape: tables with columns, PKs,
  FKs (composite + cascade rules), indexes, uniques, row counts, autoincrement; plus `enums`,
  `extensions`, `sequences`, views, procedures, functions, triggers.
- **`/query`** accepts `allowWrite` flag (server enforces it only when `ALLOW_DB_WRITES=1`).
- **`/connections`** supports `duplicate` (server-side copy with re-encrypted secret), `edit`
  (blank password = preserve existing), SSL/TLS fields, SSH tunnel fields, env-var fields.
  Secrets (`password`, SSH credentials) are decrypted internally and **stripped from all API
  responses** via `crypto.decryptConnSecrets`.

See `MODULE_REFERENCE.md` for per-route detail.

## 6. Security architecture

- Secrets encrypted at rest (AES-256-GCM), including SSH private keys and passwords; never
  returned to the client (`decryptConnSecrets` strips before serialisation).
- Loopback bind + localhost-only CORS; optional API token; flag-gated auth + RBAC + audit.
- **Read-only default**: SQL guard at app layer + session-level read-only at driver layer;
  parameterised introspection queries throughout.
- **`ALLOW_DB_WRITES` gate**: every write to a user database is rejected server-side unless the env
  flag is set — opt-in, not opt-out. It lives at the driver chokepoints, not in each route (a route-by-
  route gate had been missed on several write routes). Read-only transaction sessions (export
  snapshots, plans, the debugger with writes off) are `READ ONLY` at the engine and run one statement
  per call. Engines without a native read-only session (DuckDB, ODBC, JDBC, the warehouses, Oracle)
  accept only a single plainly-read statement. Locked by `test/readOnlyGate.test.mjs` (real server,
  SQLite) and `npm run verify:readonly` (real PostgreSQL), each with a writes-on positive control.
- **SSH tunnelling**: credentials encrypted at rest; tunnel opened inside `withConn` and torn
  down after the request; private-key material never logged.
- **Env-var indirection**: connection fields may use `${VAR}` — resolved at connect time from
  `process.env`, keeping credentials out of the database when desired.
- **Classified error diagnostics**: `connectionErrors.js` maps all failure modes
  (AUTH_FAILED, DRIVER_MISSING, SSL_ERROR, PERMISSION_DENIED, …) to user-facing titles + recovery
  hints; raw error detail logged server-side only.
- Electron: `sandbox:true`, production CSP, navigation/window-open guards, server-side AI key.
- Full report: [`docs/audit/SECURITY.md`](docs/audit/SECURITY.md).

## 7. Deployment architecture

- **Desktop:** `npm run electron` (forks API, loads built renderer). Native `better-sqlite3`
  requires per-platform rebuild. Optional drivers (`oracledb`, `mongodb`, `ssh2`) installed
  separately; absence is handled gracefully via `DRIVER_MISSING`.
- **Dev:** `npm run dev:all` (Vite + API).
- **Env vars:** `PORT`, `HOST`, `DB_PATH`, `API_TOKEN`, `REQUIRE_AUTH`, `ALLOW_DB_WRITES`,
  `ANTHROPIC_API_KEY` (and equivalent keys for OpenAI/Gemini/OpenRouter).

## 8. Scalability & reliability

- **Large-schema performance**: viewport culling (`visibleNodeIds`) in the Live ERD renders only
  on-screen nodes/edges; the Tree Explorer virtualises rows and lazily materialises children —
  both handle thousands of tables without a canvas rewrite.
- **Connection pooling**: opt-in `conn.pooled` activates `server/pool.js` (pg.Pool / mysql pool,
  keyed registry, idle eviction, auto-reconnect). Default per-request path unchanged.
- **Persistence ceiling**: localStorage caps PLC schema size — key scalability limit for the
  register model; the native RelationalSchema path avoids this by living in memory.
- **API:** single-process, per-request connections — fine for single-user desktop; pooling path
  is now available for heavier workloads.
- **Reliability:** error boundary, classified diagnostics on every failure surface, best-effort
  audit/sync, offline-tolerant client.

## 9. Future architecture roadmap

1. Live verification of all non-SQLite engines (Postgres, MySQL, SQL Server, Oracle, MongoDB,
   SSH tunnelling, pooling) against real servers in CI.
2. Full Oracle write ops + MongoDB write ops (currently metadata/read-only via lazy driver).
3. Backend-owned schema model (workspaces → projects → schemas → versions) — unblocks
   multi-user/governance.
4. Real-time collaboration (CRDT/Yjs + websocket).
5. Canvas/WebGL diagram engine (current culling approach scales to ~thousands of tables;
   canvas is the endgame for very large schemas).
6. Identity federation (SSO/SAML/SCIM); connector expansion; migration runner + Git/CI integration.
7. Resolve inline-style long-tail in untouched PLC tabs; clear pre-existing repo lint debt in
   untouched files.

See [`docs/audit/ROADMAP.md`](docs/audit/ROADMAP.md) and [`docs/audit/IMPLEMENTATION_TASKS.md`](docs/audit/IMPLEMENTATION_TASKS.md).

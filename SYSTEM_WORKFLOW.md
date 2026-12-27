# SYSTEM_WORKFLOW.md — End-to-End Operation Guide

How the platform works, beginning to end. Cross-refs: [`ARCHITECTURE.md`](ARCHITECTURE.md),
[`MODULE_REFERENCE.md`](MODULE_REFERENCE.md), [`FEATURE_CATALOG.md`](FEATURE_CATALOG.md).

**Version: 3.0.0 (2026-06-28)**

---

## 1. System architecture

The platform now carries **two first-class models**:

| Model | Owner | Storage | Purpose |
|---|---|---|---|
| **PLC register model** (`{measurements, rows, config}`) | SchemaContext + localStorage | localStorage | Original PLC tag / register editor; export to CSV, JSON, Flyway, etc. |
| **Native relational model** (`RelationalSchema`) | DatabaseBrowser + per-connection cache | memory + localStorage (layout only) | Live database introspection → tree explorer + live ERD, no conversion step. |

```mermaid
flowchart TB
  subgraph Electron["Electron shell (electron/main.js)"]
    subgraph Renderer["Renderer — React 19 + Vite"]
      App["App.jsx — 5 tabs"]
      Ctx["SchemaContext (PLC model)"]
      LS[("localStorage — PLC canonical\n+ ERD layout cache")]
      App --> Ctx --> LS

      DBB["DatabaseBrowser.jsx\n(relational workbench)"]
      Cache["per-connection\nintrospection cache (memory)"]
      DBB --> Cache
    end

    subgraph API["Express API (server/index.js) — loopback"]
      Conn["/api/connections"]
      Query["/api/query"]
      Schema["/api/schema (introspect)"]
      Schemas["/api/schemas (versions/working)"]
      Auth["/api/auth"]
      Audit["/api/audit"]
      AI["/api/ai"]
      Migrate["/api/migrate (apply DDL)"]
      DB[("SQLite — connections, schemas,\nschema_versions, users, sessions, audit_log")]
    end

    Renderer -->|fetch /api| API
    API --> DB

    subgraph Drivers["server/drivers.js + introspect*"]
      PG["Postgres / CockroachDB / YugabyteDB\nTimescaleDB / Redshift / Aurora PG"]
      MY["MySQL / MariaDB / Aurora MySQL"]
      TDS["SQL Server / Azure Synapse"]
      SQ["SQLite"]
      ORA["Oracle (lazy oracledb)"]
      MG["MongoDB (lazy mongodb)"]
    end

    Query --> Drivers
    Schema --> Drivers
    Drivers -->|connect| LiveDB[("Live databases (20 engines)")]

    SSH["sshTunnel.js\n(lazy ssh2)"]
    Pool["pool.js\n(opt-in keyed pool)"]
    Drivers --> SSH
    Drivers --> Pool

    AI -->|HTTPS| MultiAI["Anthropic / OpenAI /\nGemini / OpenRouter"]
  end
```

---

## 2. Module interactions

- **Renderer ↔ API:** all calls via `src/utils/api.js` (`request()` attaches bearer token if present).
- **PLC state:** `SchemaContext` holds `measurements/rows/config`; components read via `useSchema()`.
- **Relational state:** `DatabaseBrowser` maintains a `Map<connId, RelationalSchema>` in-memory cache; layout (node positions) persisted to localStorage keyed by `(engine, database, schema)`.
- **Pure logic** (`src/utils/*`) is framework-free and unit-tested: export, diff, health, import, AI parse, relationalModel, erdLayout, schemaTree, aiSql, schemaAdvisor, ddlGenerate, applyMigration, connectionPrefs.
- **API → drivers:** routes resolve a connection, decrypt its secrets (`crypto.decryptConnSecrets`), resolve env vars (`connEnv.js`), optionally open SSH tunnel (`sshTunnel.js`), dispatch by engine (`resolveKind`).

---

## 3. Request lifecycle (API)

```mermaid
sequenceDiagram
  participant R as Renderer (api.js)
  participant A as Express (index.js)
  participant M as requireAuth / auditMutations
  participant H as Route handler
  participant D as drivers.js / SQLite

  R->>A: fetch /api/* (+ Bearer token)
  A->>M: CORS(localhost) → requireAuth (if REQUIRE_AUTH) → auditMutations
  M->>H: req.user attached; viewer blocked on writes
  H->>D: query / introspect / persist
  D-->>H: rows / schema / ok
  H-->>R: { success, ... }
  Note over M: on finish → audit_log (mutations only)
```

---

## 4. Key user journeys — PLC editor (unchanged)

### 4.1 Model → export
Edit tables in Table tab → Apply (Ctrl+S, persists to localStorage) → Commands/Exports → pick format → file downloaded (`exportUtils`/`diagramExport`).

### 4.2 Connect → reverse-engineer → drift
```mermaid
flowchart LR
  C["Create connection"] --> T["Test"] --> I["Introspect (drivers.js)"]
  I --> N["normalizeIntrospection → model snapshot"]
  N --> D{"Detect Drift?"}
  D -->|model| Drift["computeDrift → reconciliation migration"]
  D -->|other DB| Cmp["compareIntrospections → A→B migration"]
  I --> Imp["Import to Editor → tables + routines into PLC model"]
```

### 4.3 NL → schema (AI, PLC mode)
User types description → AIAssistantModal "Generate" → `/api/ai` (Anthropic) → `parseSchemaResponse` (strict JSON) → tables merged into PLC model.

### 4.4 Versioning / sync
Apply → debounced PUT `/api/schemas/default/working` (if sync on). "Create Version" → immutable row in `schema_versions`. Boot → resume from working doc → latest version → localStorage.

---

## 5. Key user journeys — Native relational workbench (v3.0.0)

### 5.1 Connect → discover → visualize

#### Overview
```mermaid
flowchart TB
  U["User: select saved connection\n(or create/edit one)"] --> CM["ConnectionManager\nresolve + decrypt secrets"]
  CM --> ENV["connEnv.js\nenv-var substitution\n\${VAR} in all fields"]
  ENV --> SSH{"SSH tunnel\nconfigured?"}
  SSH -->|yes| TUN["sshTunnel.js\nopenTunnel() → local port\n(lazy ssh2)"]
  SSH -->|no| DRV
  TUN --> DRV["drivers.js\nresolveKind → engine driver\n(pg / mysql2 / tedious /\nbetter-sqlite3 / oracledb / mongodb)"]
  DRV --> CAT["catalog queries\n(engine-specific introspect*)"]
  CAT --> MAP["mapCatalog / mapPostgresCatalog\n(introspectPg.js)\n→ tables, columns, FKs, indexes,\nenums, extensions, row counts"]
  MAP --> RM["relationalModel.js\nbuildRelationalSchema\ncomputeRelationships\nschemaStats"]
  RM --> CACHE["per-connection cache\nMap<connId, RelationalSchema>"]
  CACHE --> TREE["SchemaTree.jsx\nvirtualized tree explorer"]
  CACHE --> ERD["LiveDiagram.jsx\nlive ERD (no PLC conversion)"]
```

#### withConn wrapper (server/db.js)
Every introspect / query / test call goes through `withConn`:

```mermaid
sequenceDiagram
  participant H as Route handler
  participant WC as withConn
  participant ENV as connEnv.js
  participant SSH as sshTunnel.js
  participant DRV as engine driver
  participant DB as Live database

  H->>WC: withConn(conn, fn)
  WC->>ENV: resolveEnvVars(conn) → conn′
  WC->>SSH: openTunnel(conn′) if ssh_host set → { localPort }
  WC->>DRV: driver.connect(conn′ with localPort override)
  DRV->>DB: TCP / TLS connection
  DB-->>DRV: ready
  DRV-->>WC: client / pool handle
  WC->>H: fn(client) — route logic runs
  H-->>WC: done / error
  WC->>DRV: client.end() / release
  WC->>SSH: tunnel.close() if opened
  Note over WC: cleanup always runs (try/finally)
```

#### Introspection detail (per engine)
| Engine | Catalog source | Notable extras |
|---|---|---|
| Postgres / Aurora PG / CockroachDB… | `pg_class`, `pg_constraint`, `pg_index`, `pg_enum`, `pg_extension` | Multi-schema, enums, extensions, materialized views, row-count estimates |
| MySQL / MariaDB / Aurora MySQL | `information_schema` | FK cascade rules, composite FKs, row counts, autoincrement |
| SQL Server / Azure Synapse | `sys.*` multi-schema set-based | Composite FKs + cascade, identity, uniques, indexes |
| SQLite | `PRAGMA foreign_key_list/index_list/table_info` | Composite FKs, ON DELETE/UPDATE, UNIQUE, views, autoincrement, namespacing |
| Oracle | `USER_*` catalog via lazy `oracledb` | Shared mapper; DRIVER_MISSING when pkg absent |
| MongoDB | sampled documents via lazy `mongodb` | Collections → tables, inferred field types/nullability |

---

### 5.2 Live ERD interaction

```mermaid
flowchart TB
  subgraph Init["Initial render"]
    RS["RelationalSchema\n(from cache)"] --> AL["erdLayout.js\nforce-directed auto-layout\n(gravity + box-aware no-overlap,\ndeterministic seed)"]
    AL --> LP{"Layout in\nlocalStorage?"}
    LP -->|yes — keyed by engine+db+schema| LOAD["restore saved positions"]
    LP -->|no| AL2["use computed positions"]
  end

  subgraph Render["Render loop"]
    VC["visibleNodeIds\nviewport culling"] --> CARDS["render on-screen\ntable cards + FK edges only"]
    CARDS --> RAF["requestAnimationFrame\ncoalesced pan/zoom"]
  end

  subgraph Interact["User interactions"]
    DRAG["drag table node\n→ update position"] --> PERSIST["persist layout\nto localStorage"]
    SHIFT["shift-click table\n→ add to selection\n('N selected' badge)"] --> GD["group drag\nall selected nodes"]
    LASSO["shift-drag background\n→ lasso select\n(rect intersection)"] --> GD
    ZOOM["scroll / pinch\n→ cursor-anchored zoom"] --> VC
    PAN["drag background\n→ pan"] --> VC
    FIT["fit-to-screen button"] --> VC
    LOCK["lock toggle\n→ freeze positions"] --> DRAG
    SNAP["grid-snap toggle"] --> DRAG
    ARRANGE["auto-arrange button\n→ re-run erdLayout"] --> PERSIST
  end
```

**Viewport culling:** on every pan/zoom the renderer computes `visibleNodeIds` (which table cards intersect the viewport rect) and only instantiates DOM nodes for those cards and their edges. This keeps large schemas (thousands of tables) interactive.

---

### 5.3 AI NL→SQL

```mermaid
sequenceDiagram
  participant U as User (AskAiPanel)
  participant AS as aiSql.js
  participant AP as aiProvider.js
  participant PX as /api/ai (server proxy)
  participant LLM as Anthropic / OpenAI / Gemini / OpenRouter
  participant Q as /api/query

  U->>AS: askAi(question, relationalSchema, dialect)
  AS->>AS: serializeSchemaForPrompt(relationalSchema)\n→ compact table+FK text (dialect-aware)
  AS->>AP: getProvider() → { provider, model, apiKey }
  AP->>PX: POST /api/ai { prompt, provider, model }
  PX->>LLM: HTTPS (key from env or client header)
  LLM-->>PX: response text
  PX-->>AP: { text }
  AP-->>AS: raw LLM response
  AS->>AS: extractSql(response) → SQL string
  AS-->>U: { sql, explanation }
  U->>U: display SQL + "Run" button
  U->>Q: POST /api/query { connId, sql } (read-only enforced)
  Q-->>U: { rows, columns }
  U->>U: render results grid + Copy button
```

**Modes:**
- **NL→SQL**: generates and runs a SELECT.
- **Explain schema**: produces a markdown narrative of the DB structure (no SQL execution).

---

### 5.4 In-diagram edit / relationship create → migration → apply

```mermaid
flowchart TB
  subgraph Trigger["Trigger"]
    DBL["double-click table card\n→ EditTableModal"] 
    RDR["drag column FK handle\nto target table\n→ RelationshipModal"]
  end

  subgraph EditTable["EditTableModal"]
    E1["rename table"] --> DDL1
    E2["rename / retype column"] --> DDL1
    E3["toggle NOT NULL"] --> DDL1
    E4["add / drop column"] --> DDL1
    DDL1["ddlGenerate.js\ndiffTableToDDL\n(dialect-aware: pg/mysql/sqlite/mssql)\n→ ALTER statements"]
    E5["drop existing FK"] --> DDL2["ddlGenerate.js\ndropForeignKeyDDL"]
  end

  subgraph RelModal["RelationshipModal"]
    R1["select FK columns\n(supports composite multi-column)"]
    R2["ON DELETE / ON UPDATE action"]
    R1 & R2 --> DDL3["ddlGenerate.js\nforeignKeyDDL\n→ ALTER TABLE ADD CONSTRAINT"]
  end

  DDL1 & DDL2 & DDL3 --> PREV["SqlPreviewModal\nDDL preview\n(read-only, never auto-applied)"]

  PREV --> GATE{"ALLOW_DB_WRITES\n= 1 ?"}
  GATE -->|no| COPY["copy-only\n(safe default)"]
  GATE -->|yes| CONFIRM["two-click confirm\napplyMigration.js\nsplitStatements()\n→ execute one statement at a time\n→ /api/migrate"]
  CONFIRM --> REFRESH["force re-introspect\n→ update RelationalSchema cache\n→ re-render ERD + tree"]
```

**Write gate:** The server checks `ALLOW_DB_WRITES=1` on every `/api/migrate` call. Without it, the route returns 403. The client also hides the Apply button when the flag is absent (checked via `/api/query` `allowWrite` field).

---

### 5.5 Schema advisor

```mermaid
flowchart LR
  RS["RelationalSchema\n(from cache)"] --> SA["schemaAdvisor.js\nanalyzeSchema()\n(local, no AI, no network)"]
  SA --> RULES["rules:\nNO_PK — table missing primary key\nUNINDEXED_FK — FK column with no index\nMISSING_FK — *_id column with no FK constraint\nORPHAN_TABLE — no FK in or out"]
  RULES --> PANEL["AdvisorPanel.jsx\nfindings list with severity"]
  PANEL --> SQL["suggested SQL per finding\n(dialect-aware)"]
  SQL --> COPY["Copy"]
  SQL --> APPLY["Apply (write-mode,\nroutes through applyMigration)"]
```

---

### 5.6 Data browser

```mermaid
sequenceDiagram
  participant U as User (SchemaTree / ERD context menu)
  participant DM as DataModal.jsx
  participant Q as /api/query

  U->>DM: right-click table → "View data"\n(or context menu → View data)
  DM->>Q: POST /api/query\n{ connId, sql: dataQuery(table, dialect, limit, offset) }
  Note over DM: dataQuery → dialect-aware\nLIMIT/OFFSET (pg/mysql/sqlite/mssql)
  Q-->>DM: { rows, columns }
  DM->>U: paginated row grid\nnulls shown as ∅\nPrev / Next buttons
  U->>DM: Esc or close → unmount
```

---

### 5.7 Multiple tabs / per-connection cache

```mermaid
flowchart TB
  subgraph DBB["DatabaseBrowser.jsx"]
    TABS["tab bar\n(one tab per active connection)"]
    TABS --> ACTIVE["active tab → render\nSchemaTree + LiveDiagram + right dock"]
    TABS --> CLOSE["× → remove tab + evict cache entry"]
  end

  subgraph Cache["introspection cache (Map)"]
    KEY["key: connId"]
    VAL["value: RelationalSchema\n(full introspection result)"]
  end

  CONNECT["user clicks Connect"] --> HIT{"cache hit?"}
  HIT -->|yes| INSTANT["instant switch\n(no network call)"]
  HIT -->|no| INTRO["POST /api/schema\n→ introspect → buildRelationalSchema\n→ store in cache"]
  INTRO --> INSTANT
  INSTANT --> TABS

  REFRESH["Refresh button\n(or after Apply migration)"] --> EVICT["evict cache entry"]
  EVICT --> INTRO
```

---

### 5.8 Error handling / diagnostics

```mermaid
flowchart TB
  ERR["Driver error / network error\n(test, introspect, query, migrate)"] --> CE["server/connectionErrors.js\nclassifyConnectionError(err)"]
  CE --> CLS["error class:\nAUTH_FAILED · CONN_REFUSED · DNS_FAILURE\nTIMEOUT · HOST_UNREACHABLE · SSL_REQUIRED\nSSL_ERROR · DB_NOT_FOUND · PERMISSION_DENIED\nDRIVER_MISSING · FILE_NOT_FOUND\nREAD_ONLY · SQL_ERROR · UNKNOWN"]
  CLS --> DIAG["diagnostics object\n{ code, title, hints[], raw }"]
  DIAG --> API["route returns\n{ success:false, diagnostics }"]
  API --> DX["Diagnostics.jsx\nexpandable panel:\ntitle + hint bullets + raw detail toggle"]

  subgraph DriverMissing["DRIVER_MISSING (special case)"]
    DM["oracledb / mongodb / ssh2\nnot installed"] --> PKG["error message includes\npackage name"]
    PKG --> CE
    CE --> HINT["hint: npm install <pkg>"]
  end
```

**Surfaces:** Test connection modal, introspect on connect, query/run failures in AskAiPanel, apply migration failures — all route through the same `Diagnostics.jsx` component.

---

### 5.9 Connection pooling (opt-in)

```mermaid
flowchart TB
  CONN["connection with\nconn.pooled = true"] --> PR["pool.js\ngetPool(connId)"]
  PR --> HIT2{"pool exists\nin registry?"}
  HIT2 -->|yes| BORROW["borrow connection\nfrom existing pool"]
  HIT2 -->|no| CREATE["create pool\n(pg.Pool / mysql pool)\nstore in registry keyed by connId"]
  CREATE --> BORROW

  BORROW --> EXEC["execute query / introspect"]
  EXEC --> RELEASE["release back to pool\n(not destroyed)"]

  subgraph Eviction["idle eviction"]
    IDLE["idle timer per pool\n(default: 5 min)"] --> DESTROY["pool.destroy(connId)\nremove from registry"]
  end

  subgraph AutoReconnect["auto-reconnect"]
    DROPERR["connection dropped error"] --> RETRY["pool.js retry:\ndestroy stale pool\ncreate fresh pool\nre-execute"]
  end

  subgraph Default["default path (conn.pooled = false)"]
    PER["per-request connect/exec/end\n(withConn)"]
  end
```

---

## 6. State transitions (working model)

**PLC editor:** `loaded → edited (pendingChanges>0) → applied (lastSaved updated, localStorage written) → [autosave 30s] → committed (server version)`. Discard → restore from `lastSaved`.

**Relational workbench:** `disconnected → connecting (withConn opens) → introspecting (catalog queries) → cached (RelationalSchema in memory) → [tab switch: instant] → [Refresh: evict → introspecting]`.

---

## 7. Error & recovery flow

- **API errors** → `{ success:false, error }` or `{ success:false, diagnostics }`; `api.request()` throws; UI shows a toast or `Diagnostics.jsx` panel.
- **Classified connection errors** → see §5.8; each class has recovery hints.
- **DRIVER_MISSING** → hints user to install the missing npm package (`oracledb`, `mongodb`, `ssh2`).
- **Offline** → server calls fail silently; localStorage cache keeps the PLC editor working; sync resumes when reachable.
- **Render error** → `AppErrorBoundary` (main.jsx) shows a recovery screen (reset/reload).
- **Auditing** is best-effort and never throws.
- **Write-gated errors** → 403 from `/api/migrate` when `ALLOW_DB_WRITES` is unset; UI hides Apply button proactively.

---

## 8. Auth flow (when REQUIRE_AUTH=1)

```mermaid
flowchart LR
  Boot --> Me["GET /api/auth/me"]
  Me -->|authRequired & no user| Login["AuthGate: login/register"]
  Login -->|token stored| App["App mounts"]
  Me -->|user or not required| App
```

---

## 9. Background / event flows

- **Auto-save (PLC):** 30s interval in `SchemaContext` (ref-guarded; persists if pending).
- **Working-state sync:** 1.5s debounce on PLC model change (when sync enabled).
- **Toasts:** transient, auto-dismiss 2s.
- **ERD pan/zoom:** `requestAnimationFrame`-coalesced; viewport culling recomputed on each frame.
- **ERD layout persistence:** written to localStorage on every drag-end, keyed by `(engine, database, schema)`.
- **Pool idle eviction:** timer per pool entry in `pool.js`; fires cleanup when pool has been idle.

---

## 10. Integration flow

- **Databases (20 engines):** lazy-loaded drivers (`import()`); default path = per-request connect/exec/end via `withConn`; opt-in pooling via `pool.js`.
- **SSH tunnels:** lazy `ssh2` import; `buildTunnelConfig` (pure) + `openTunnel` (side-effect); secrets encrypted at rest, stripped from API responses.
- **AI:** server-side proxy (`/api/ai`), multi-provider (Anthropic/OpenAI/Gemini/OpenRouter); key from env or client-provided header.
- **Migration tools:** Flyway/Liquibase changelog files generated client-side for external apply (PLC export). In-diagram DDL migrations applied directly via `/api/migrate` (write-gated).

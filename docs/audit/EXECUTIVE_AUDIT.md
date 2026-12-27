# Executive Audit Report

**Product:** PLC Schema Editor v2.0.0 (`package.json:3`)
**Stack:** React 19 + Vite 8 (renderer), Express 4 + better-sqlite3 (local helper API),
Electron 42 (desktop shell). Verified in `package.json`, `src/App.jsx`, `server/index.js`,
`electron/main.js`.
**Audited against:** DbSchema, DBeaver Enterprise, Navicat Data Modeler, dbdiagram.io,
DrawSQL, ERBuilder.

---

## 1. Honest verdict

This is a **well-built single-user schema *designer*** with a genuinely broad **export**
capability and a clean, themeable UI. As a *modeling platform for an enterprise*, it is
**early**: the foundational assumptions (local-only state, single schema, no identity)
are incompatible with the collaboration, governance, and scale that Fortune-500
architects evaluate for.

The product's real, defensible strength is **multi-paradigm export** — it emits DDL/data
for relational (PG/MySQL/SQLite/MSSQL/ClickHouse), time-series (InfluxDB line protocol,
MQTT), document (Mongo), graph (Neo4j Cypher), wide-column (Cassandra CQL), and KV
(Redis) targets from one model (`src/utils/exportUtils.js`). **No mainstream competitor
spans that range** — that is the wedge worth pressing, and it is consistent with the
product's PLC/industrial-telemetry origin (the data model literally calls tables
"measurements" and fields carry register types like `i16`/`u16`/`bit`, see
`src/utils/seedData.js`).

## 2. The seven things most wrong (ranked)

1. **The source of truth is `localStorage`.** The canonical schema (`measurements`,
   `rows`, `config`) is held in React Context and persisted to the browser's
   `localStorage` (`src/contexts/SchemaContext.jsx`, `loadJSON`/`saveJSON` on
   `LS_KEYS`). The Express server stores only *connection records* in SQLite
   (`server/db.js`). **Consequence:** no multi-user, no server-side versioning, a hard
   ~5–10 MB ceiling on schema size, and data loss risk on cache clear. This single fact
   blocks Phases 6, 7, and most of 12.

2. **"Collaboration" is not collaboration.** `CollaborationModal`
   (`src/components/AIFeatures.jsx:540`) generates a `btoa(encodeURIComponent(JSON))`
   share link in the URL hash and saves up to 20 versions to `localStorage`
   (`bbf_schema_versions`). There is no server, no real-time editing, no presence, no
   merge. The feature name overstates a single-machine export. (Anti-pattern: dumping a
   whole schema into a URL also breaks at large sizes and leaks the model into clipboard
   history.)

3. **The diagram engine has no virtualization.** Every table renders as live DOM
   (required by the `html2canvas` PNG path, `src/components/Diagram.jsx:4,536`), and the
   minimap/viewport recomputes on every pan/zoom (`Diagram.jsx:835` deps include
   `positions, zoom, panX, panY`). This is fine at demo scale and will not survive the
   1,000–10,000-table targets in Phase 9.

4. **Only 4 databases are "real"; the rest is export-only.** Live connection +
   reverse-engineering exists for Postgres/MySQL/SQL Server/SQLite
   (`server/drivers.js`). Oracle, Snowflake, BigQuery, Redshift, MongoDB-as-a-source,
   etc. are **absent as connectors** — even where the product can *emit* their syntax.
   DBeaver/DbSchema connect to dozens.

5. **No identity, no governance.** No auth (only an *optional* bearer token added in a
   prior hardening pass, off by default — `server/index.js`), no RBAC, SSO, LDAP, audit
   log, or change attribution. These are table-stakes for enterprise procurement.

6. **"DevOps" stops at SQL text generation.** `src/utils/schemaDiff.js` produces a
   forward/rollback migration *string* across 5 dialects (recently improved), but there
   is no drift detection against a *live* database, no migration history/state table, no
   Git/CI integration, no apply/verify loop. It is a generator, not a pipeline.

7. **Documentation overstates the product.** `docs/FEATURE_MATRIX.md` and friends
   describe capabilities (collaboration, versioning) that are local stubs. An enterprise
   evaluator who tests the claims will lose trust. See `DOCUMENTATION_AUDIT.md`.

## 3. Core strategic gap

> The product is architected as a **document editor** (one user, one local file) but is
> being pitched as a **platform** (many users, shared governed models). Every enterprise
> gap downstream is a symptom of that mismatch.

You cannot incrementally bolt collaboration onto a localStorage app. The unlock is a
**backend-owned schema model** (projects → schemas → objects, versioned) with a thin
sync layer. Once the model lives server-side, versioning, sharing, comments, RBAC,
audit, and drift detection become *features* rather than *rewrites*.

## 4. Positioning recommendation

Two viable paths; they are not equally good:

- **(Recommended) "The polyglot schema studio."** Lean into the unique export breadth
  and the industrial/IoT origin. Win teams who model **relational + time-series +
  document + graph** together (Industry 4.0, telemetry, IoT platforms) — a niche
  DbSchema/DrawSQL do **not** serve. Add a real backend + light collaboration to make it
  team-usable. Differentiated, defensible, smaller TAM.
- **(Riskier) "Another ER tool."** Compete head-on with dbdiagram/DrawSQL/DbSchema on
  general relational modeling. You would be entering late against mature incumbents and
  would need to out-execute on collaboration and connectivity — exactly the areas where
  the product is weakest today.

## 5. Competitor feature matrix

Legend: ✅ solid · 🟡 partial/stub · ❌ absent. "Industry standard" = capability present
in the majority of the six benchmarked tools.

| Capability | This project | Industry standard | Gap |
|---|---|---|---|
| Visual ER diagram | ✅ zoom/pan/minimap/auto-grid (`Diagram.jsx`) | ✅ | Minor — no orthogonal routing/smart layout/layers |
| Table/column editor | ✅ (`TableEditor.jsx`) | ✅ | — |
| Views / Materialized views | ❌ | ✅ | **Missing object types** |
| Triggers / Procedures / Functions | ❌ | ✅ (DBeaver/Navicat) | **Missing** |
| Reverse-engineer live DB | 🟡 PG/MySQL/MSSQL/SQLite only (`drivers.js`) | ✅ (dozens) | **Few engines** |
| Forward-engineer DDL | ✅ 5 SQL dialects + 8 non-SQL (`exportUtils.js`) | ✅ relational only | **Project leads here** |
| DB connections | 🟡 4 engines | ✅ 20–40+ | **Connector gap** |
| Schema diff / migration | 🟡 text gen, 5 dialects (`schemaDiff.js`) | ✅ + apply/drift | **No live drift/apply** |
| Real-time collaboration | ❌ (URL-hash share only) | ✅ (DrawSQL/dbdiagram) | **Missing** |
| Comments / review / approval | ❌ | 🟡 (DrawSQL comments) | **Missing** |
| Version history / branching | 🟡 20 local snapshots | 🟡 (varies) | **Not server-backed** |
| RBAC / SSO / LDAP / audit | ❌ | ✅ (enterprise tiers) | **Missing — procurement blocker** |
| Git / CI-CD integration | ❌ | 🟡 (DBeaver/Liquibase ecosystem) | **Missing** |
| AI assist | 🟡 chat proxy (`ai.js`, `AIFeatures.jsx`) | 🟡 emerging | **Shallow; opportunity** |
| Large-schema performance | 🟡 no virtualization | ✅ (canvas/native) | **Scale ceiling** |
| Multi-paradigm targets (TS/doc/graph/KV) | ✅ unique | ❌ | **Project's moat** |
| Desktop app | ✅ Electron | 🟡 (DbSchema/DBeaver/Navicat yes; web tools no) | — |

## 6. What to do in the next 90 days (preview — full plan in ROADMAP.md)

1. **Backend schema model + migration off localStorage** (unblocks everything).
2. **Diagram virtualization** (canvas or windowed SVG) to clear the scale ceiling.
3. **Reverse-engineering parity** for the 4 supported engines feeding the diff engine →
   real **drift detection**.
4. **Honest docs pass** — stop claiming collaboration/versioning until server-backed.
5. **Pick the positioning** (recommend "polyglot schema studio") and align the roadmap.

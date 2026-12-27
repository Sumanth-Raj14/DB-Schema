# PLC Schema Editor V2 — Engineering & Product Audit

> Grounded in a full read of the actual source tree (`src/`, `server/`, `electron/`, config).
> Findings are marked **[verified]** (read in code / tested), **[inferred]** (strong code evidence,
> not runtime-tested), or **[needs measurement]** (requires instrumentation not yet run).
> This is an honest baseline, not a marketing matrix.

---

## 1. Architecture Report

**Stack [verified]:** React 19 SPA + Vite 8; single Context store (`SchemaContext`); CSS Modules + global tokens;
Express backend (`server/`) with `better-sqlite3` for connection storage and `pg` / `mysql2` / `tedious`
drivers for live DBs; Electron 42 desktop wrapper; `localStorage` for all schema persistence; 12 export
format generators in `exportUtils.js`; lazy-loaded route tabs.

**Design patterns [verified]:** lazy code-splitting (`React.lazy` per tab), provider/context state,
schema-version migration on load, optimistic localStorage autosave, driver abstraction per DB type.

### Anti-patterns & technical debt
| # | Issue | Evidence | Impact |
|---|-------|----------|--------|
| A1 | **God context** — one `SchemaContext` holds all state; every consumer re-renders on any change | `SchemaContext.jsx` single `useMemo` value | Re-render storms at scale |
| A2 | **Deep-clone undo history** — `JSON.parse(JSON.stringify())` snapshot on every mutation, ×50 history | `pushHistory`, `undo`, `redo` | O(n) per keystroke; memory blow-up at 1k+ rows |
| A3 | **No virtualization** — TableEditor & Diagram render all rows/nodes | TableEditor/Diagram | Jank past a few hundred rows **[needs measurement]** |
| A4 | **No TypeScript** — `.jsx`/`.js` only; shapes enforced by ad-hoc validators | whole tree | Refactor risk, runtime type bugs |
| A5 | **Zero automated tests** | no test files, no test script | No regression safety net |
| A6 | **Scattered inline styles** — hundreds of inline style objects | App/Modals/AIFeatures | Inconsistency, no theming for those, perf churn |
| A7 | **49 ESLint errors** (pre-existing) | `npm run lint` | Latent bugs (empty blocks, exhaustive-deps) |
| A8 | **localStorage as system of record** | `LS_KEYS` | 5–10MB ceiling; no multi-device; data loss on clear |

---

## 2. Feature Inventory

| Feature | Status | Completeness | Gaps |
|---------|--------|-------------|------|
| Visual table/field editor | Working | ~80% | No bulk edit, no find/replace, no column reorder DnD verified |
| ERD diagram | Working | ~65% | Relationships inferred from FK strings; no orthogonal routing, no auto-layout algorithm, no minimap verified |
| SQL editor | Working | ~60% | Validation depth unknown; no autocomplete from schema |
| Query builder | Working | ~50% | Limited; needs review |
| Multi-format export (12) | **Working [verified]** | ~90% | All 12 implemented and real |
| SQL import | Working (just hardened) | ~70% | No ALTER, no FK relationship import, non-numeric types coerced |
| AI assistant | **Now real [verified]** | ~60% | Conversational only — no tool-use to mutate schema, no streaming |
| Undo/redo + autosave | Working | ~85% | Deep-clone perf (A2) |
| Team collaboration | **Facade** | ~15% | localStorage share link only; no server, no multi-user |
| Live DB browse/query | Working (4 DBs) | ~40% | Only PG/MySQL/MSSQL/SQLite |
| Docs generation | Working | ~80% | HTML/PDF/DOCX/MD |
| Desktop (Electron) | Fixed | ~70% | No packaging/installer config |

---

## 3. Database Support

**Design + export targets [verified]:** PostgreSQL, MySQL, SQLite, SQL Server, ClickHouse, InfluxDB (LP),
MongoDB, Neo4j (Cypher), Redis, Cassandra (CQL), MQTT topics, Vector DB. (12 generators, all real.)

**Live connections (introspect + query) [verified]:** PostgreSQL, MySQL/MariaDB, SQL Server, SQLite — **4 only.**

| Category | Requested | Live-supported | Missing live connector |
|----------|-----------|----------------|------------------------|
| Relational | 11 | 4 | Oracle, CockroachDB, Aurora/RDS (work via PG/MySQL wire), YugabyteDB, SAP HANA |
| NoSQL | 5 | 0 | MongoDB, Cassandra, DynamoDB, CouchDB, Redis (export only, no live driver) |
| Warehouse | 5 | 0 | Snowflake, BigQuery, Redshift, Databricks, Synapse |
| Graph | 2 | 0 | Neo4j (export only), ArangoDB |
| Time-series | 2 | 0 | InfluxDB (export only), TimescaleDB (works via PG) |

**Reverse engineering:** present for the 4 live SQL DBs (`drivers.js` introspect*). None for NoSQL/warehouse/graph.

---

## 4. Security Findings

| Sev | Finding | Location | Fix |
|-----|---------|----------|-----|
| 🔴 High | **DB passwords stored plaintext** | `server/db.js` `password TEXT` | Encrypt at rest (OS keychain / AES with app key) |
| 🔴 High | **No auth on backend API** — anyone on localhost can query connected prod DBs | all `server/routes/*` | Local token / bind 127.0.0.1 / per-session secret |
| 🟠 Med | **SQL injection in MSSQL introspection** — string-interpolated table names | `drivers.js` introspectMssql | Parameterize |
| 🟢 Low (fixed) | Write/DDL queries unguarded | `query.js` | ✅ read-only guard added |
| 🟢 Info | AI key in localStorage | acceptable (user's own key, never sent to us) | document |

---

## 5. Performance — bottlenecks identified from code [needs measurement]

No benchmarks run yet. Code-evident bottlenecks, ranked:
1. **Undo deep-clone (A2)** — full `JSON.parse(JSON.stringify(rows))` on every edit. At 1k rows this is the first wall. *Fix: structural sharing / immer / patch-based history.*
2. **God-context re-render (A1)** — every keystroke re-renders all tabs. *Fix: split contexts, `useSyncExternalStore`, or zustand/jotai.*
3. **No row/node virtualization (A3)** — DOM grows linearly. *Fix: `@tanstack/react-virtual` for TableEditor; canvas/WebGL or culling for Diagram.*
4. **localStorage JSON serialize on every change** — synchronous main-thread write. *Fix: debounce + IndexedDB.*

A proper 10/100/1k/10k-table FPS+memory benchmark harness does not exist and should be built (see roadmap).

---

## 6. UX Review (high-level)

- **Inconsistent accents fixed** — brand tokens now unify the palette (was generic blue vs hardcoded olive).
- **Inline-style density** makes spacing uneven across modals; migrate to CSS modules/tokens.
- **No command palette / keyboard-first workflow** (industry standard in DbSchema/DBeaver).
- **No minimap, no auto-layout** in the diagram — manual positioning only.
- **No bulk operations** (multi-row edit, find/replace) — every field edited individually.
- Wizard step 3 was unreachable (fixed); share link was broken (fixed).

---

## 7. Documentation Gaps

Present: `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `USER_GUIDE.*`, `LICENSE`.
Missing: `ARCHITECTURE.md`, `API.md` (backend endpoints), `DEVELOPER_GUIDE.md`, `ROADMAP.md` (now added),
`FEATURE_MATRIX.md`, `SECURITY.md`. This file (`AUDIT.md`) is the baseline.

---

## 8. Honest Competitive Position

This is today a **single-user, local-first PLC/InfluxDB-oriented schema designer with broad export** — genuinely
strong at multi-format export and the PLC register model. It is **not** yet competitive with DbSchema / DBeaver /
Navicat on: enterprise (multi-user, RBAC, SSO, audit), live DB breadth, schema diff/migration DevOps, large-schema
performance, or visual modeling depth (views, triggers, procedures, auto-layout). Those are the roadmap.

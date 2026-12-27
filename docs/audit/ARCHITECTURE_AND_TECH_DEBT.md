# Architecture & Technical-Debt Report

## 1. Current architecture

```
┌────────────────────────── Electron shell (electron/main.js) ──────────────────────────┐
│  • forks the Express server as a child process (fork, env PORT=3042)                    │
│  • BrowserWindow: contextIsolation:true, nodeIntegration:false, preload.js              │
│  • dev → loads http://localhost:5173 ; prod → loadFile(dist/index.html)                 │
│                                                                                          │
│  ┌──────────────── Renderer (React 19 + Vite) ────────────────┐   ┌──── Express API ───┐│
│  │  App.jsx                                                    │   │ server/index.js     ││
│  │   ├─ Sidebar / TopNav (5 tabs)                              │   │  loopback bind      ││
│  │   ├─ <main> lazy tab: Table | Diagram | SQL | QB | Database │   │  /api/connections   ││
│  │   ├─ PropertiesPanel (right)                                │──▶│  /api/query         ││
│  │   ├─ Modals (≈17 modal types)                               │   │  /api/schema        ││
│  │   └─ SchemaContext (single global store)                    │   │  /api/ai            ││
│  │         state: measurements[], rows[], config{}             │   │                     ││
│  │         persistence: window.localStorage  ◀─── SOURCE OF    │   │ drivers.js (pg/mysql││
│  │         (LS_KEYS in SchemaContext.jsx)         TRUTH        │   │  /tedious/sqlite)   ││
│  └─────────────────────────────────────────────────────────────┘   │ better-sqlite3:     ││
│                                                                      │  connections only   ││
│                                                                      └─────────────────────┘│
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

### Layers & responsibilities

| Layer | Where | Responsibility | Notes |
|---|---|---|---|
| Desktop shell | `electron/main.js`, `preload.js` | Window, menu, server lifecycle | Sandbox not enabled; no CSP (see SECURITY) |
| UI / state | `src/App.jsx`, `src/contexts/SchemaContext.jsx` | All app state, undo/redo, toasts, persistence | **localStorage is canonical** |
| Feature views | `src/components/*` | 5 tabs + panels + modals | Lazy-loaded tabs (`React.lazy`) ✅ |
| Pure logic | `src/utils/*` | export (13 formats), schema diff, seed, api client | Good separation ✅ |
| Local API | `server/*` | Connection CRUD, query exec, introspection, AI proxy | Stores connections only |

### Data model (verified in `seedData.js`, `SchemaContext.jsx`)

- **`measurements`**: the "tables" — `{ id, label, color, regStart, regEnd, ... }`. The
  name reflects the InfluxDB/PLC origin.
- **`rows`**: the "columns/fields" — `{ sub (table id), key (col name), dtype (i16/u16/
  i32/bit…), itype (integer/float), pk, nn, uq, fk, ai, chk, def, tag, w, off, reg }`.
- **`config`**: export/bucket/org/tag settings.
- Relationships are encoded as a **string** on a field: `fk = "table.column"`
  (`QueryBuilder.jsx`, `exportUtils.js`). There is **no first-class relationship object**.

## 2. Design patterns used (the good)

- **Single source of truth via Context** — coherent global state, clean prop-free reads.
- **Lazy route/tab splitting** (`App.jsx:9-13`) — smaller initial bundle.
- **Pure util modules** — `exportUtils`, `schemaDiff` are framework-free and testable.
- **Command-style undo/redo** + keyboard shortcuts (`App.jsx:72`, SchemaContext).
- **Lazy driver loading** server-side (`drivers.js` dynamic `import()`), so unused DB
  drivers don't load.
- **Refs to dodge stale closures** for autosave (`applyRef`, `pendingChangesRef`).

## 3. Anti-patterns & technical debt

| # | Issue | Evidence | Impact | Fix |
|---|---|---|---|---|
| A1 | **localStorage as system-of-record** | `SchemaContext.jsx` LS_KEYS | Caps size; blocks multi-user, server versioning, audit | Move canonical model to backend (see IMPLEMENTATION_TASKS Epic 1) |
| A2 | **Relationships as `"table.col"` strings** | `fk` field everywhere | No composite FKs, no on-delete/update, fragile parsing | Promote to relationship objects `{from{table,cols[]}, to{table,cols[]}, onDelete}` |
| A3 | **Imperative globals for confirm dialogs** | `window.__confirmMsg/__confirmCb` (`App.jsx`/`TopNav`/`TableEditor`) | Race-prone, untestable, not reentrant | Promise-based modal service in Context |
| A4 | **Whole-schema serialize on every apply** | `saveJSON` of full arrays | O(n) write cost; jank at scale | Incremental/debounced persistence; structural sharing |
| A5 | **Diagram couples render to PNG export** | DOM nodes for `html2canvas` (`Diagram.jsx:536`) | Forces non-virtualized DOM | Decouple: virtualized render + offscreen canvas export |
| A6 | **Animation library on hot paths** | `animejs` mount anims (`App.jsx`, `TopNav`) | Extra main-thread work; dated dep (animejs v3) | Reserve for non-critical surfaces; consider CSS |
| A7 | **No test suite** | no test runner in `package.json` | Regressions invisible; the two improved utils have zero coverage | Add Vitest + RTL; unit-test `schemaDiff`/`exportUtils` first |
| A8 | **No TypeScript** | `.jsx`, `@types/*` only for React | Data model (`rows` shape) is implicit and drift-prone | Incremental TS or JSDoc + `checkJs` |
| A9 | **`config.tags` parsed as CSV string** | `exportUtils.js:74` | Stringly-typed config | Structured config object |
| A10 | **Mixed terminology (measurement/table)** | pervasive | Onboarding friction for non-PLC users | Alias in UI; keep internal name |
| A11 | **No error boundary** | `App.jsx` has none | One render throw blanks the app | Add React error boundary per tab |
| A12 | **better-sqlite3 native dep** | `package.json` | Electron rebuild/packaging pain across platforms | Document rebuild; CI matrix |

## 4. Scalability risks

- **Schema size ceiling (hard):** localStorage quota (~5–10 MB) bounds the largest model
  regardless of UI. A 10,000-table model cannot be stored. *(A1)*
- **Render scaling (soft → hard):** non-virtualized DOM diagram + per-pan minimap
  recompute degrade超 linearly. *(A5; see PERFORMANCE.md)*
- **Single-process API:** the Express helper opens a fresh DB connection per request
  (`drivers.js` connect→query→end). Fine for one desktop user; no pooling for any
  multi-user future.
- **No concurrency model:** two windows editing the same localStorage will silently
  clobber. No locking, no CRDT.

## 5. Performance risks (summary; detail in PERFORMANCE.md)

- Full re-render of all diagram nodes on layout/zoom/pan.
- `html2canvas` export is O(DOM) and main-thread-blocking.
- Whole-array localStorage writes on each apply.
- No memoization boundaries around large lists (`TableEditor` rows, diagram boxes).

## 6. Target architecture (north star)

```
Client (web + Electron)  ──sync──▶  API (auth, RBAC)  ──▶  Postgres (projects, schemas,
  • CRDT/OT doc per schema                                   objects, versions, comments,
  • virtualized canvas diagram                               audit_log, memberships)
  • offline cache (was localStorage)                       ──▶  Object store (exports, snapshots)
                                                            ──▶  Worker pool (introspection,
                                                                  diff, drift, AI)
```

Migration sequence is in `IMPLEMENTATION_TASKS.md` Epic 1 (it can be incremental — start
by writing the same model to the server behind a flag while keeping localStorage as an
offline cache).

# Architecture

## Overview
PLC Schema Editor V2 is a **local-first single-page app** with an optional Node backend for live DB
connectivity and AI, packaged for the desktop via Electron.

```
┌────────────────────────── Electron (optional desktop shell) ──────────────────────────┐
│  React 19 SPA (Vite)                          Express backend (port 3042)              │
│  ┌──────────────┐   /api proxy   ┌──────────────────────────────────────────┐         │
│  │ SchemaContext │◀────fetch────▶│ routes: connections, query, schema, ai     │         │
│  │ (global store)│               │ drivers.js → pg / mysql2 / tedious / sqlite │         │
│  └──────┬───────┘               │ db.js → better-sqlite3 (connection store)   │         │
│   tabs (lazy):                   └──────────────────────────────────────────┘         │
│   Table · Diagram · SQL · QueryBuilder · DatabaseBrowser                                │
│   utils: exportUtils (12 formats) · schemaDiff · api · seedData                          │
│  persistence: localStorage (schema, versions, theme, AI key)                            │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

## Frontend
- **Framework:** React 19 + Vite 8. JSX/JS (no TypeScript).
- **State:** single `SchemaContext` provider — `measurements`, `rows`, `config`, UI state, undo/redo
  history, toasts, theme, DB connection. Persists to `localStorage` on change; 30s autosave.
- **Routing:** tab state in context; tab components are `React.lazy` code-split.
- **Styling:** CSS Modules per component + global tokens in `index.css` (dark/light + Blackbox brand).
- **Undo/redo:** snapshot stack (max 50) via deep clone — see technical debt A2 in `AUDIT.md`.

## Backend (`server/`)
- **Express** app, `/api/*` routes, CORS open, JSON body limit 10mb.
- **Connection store:** `better-sqlite3` at `data/connections.db` (WAL mode).
- **Drivers** (`drivers.js`): lazy-loaded `pg`, `mysql2`, `tedious`, `better-sqlite3`. Provides
  `testConnection`, `executeQuery`, `introspectSchema` per dialect.
- **Routes:** `connections` (CRUD + test), `query` (execute, read-only guarded), `schema` (introspect),
  `ai` (Anthropic proxy using `@anthropic-ai/sdk`).
- **Vite dev proxy** forwards `/api` → `localhost:3042`.

## Desktop (`electron/`)
- `main.js` forks the server, opens a `BrowserWindow`. Dev loads Vite URL; prod loads `dist/`.

## Data model
A schema = `{ measurements[], rows[], config }`.
- **measurement:** `{ id, label, regStart, regEnd, color }` (a table).
- **row (field):** `{ sub, reg, off, key, dtype, itype, w, pk, fk, nn, uq, def, tag, ai, chk, desc }`.
- **dtype:** `u16|i16|u32|i32|f32|bit0..bit15|lobyte|hibyte`; **itype:** `integer|float`.

## Design patterns
- Provider/context state; lazy code-splitting; driver strategy per DB; schema-version migration on load;
  optimistic localStorage persistence; pure export/diff utilities (no side effects beyond download).

## Known architectural risks
See `AUDIT.md` §1 — god-context re-renders, deep-clone undo, no virtualization, no TypeScript, no tests,
localStorage as system-of-record. Remediation tracked in `ROADMAP.md`.

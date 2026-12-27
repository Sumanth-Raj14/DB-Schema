# Manual QA Checklist — PLC Schema Editor

Run top-to-bottom. Each item has **Steps** and **Expected**. The 🔴 items are the
critical live-DB paths that automated tests could not cover. Check the box when it passes.

> Setup: from the project root, `npm install` (first time), then `npm run dev:all`
> (starts Vite on :5173 + API on :3042). Open http://localhost:5173.
> For Electron: `npm run electron:dev` (dev) or `npm run electron` (packaged path).

---

## 0. Smoke test
- [ ] **App loads** — Steps: open the URL. Expected: the editor renders with the seed PLC
      schema (measurements like `plc_heartbeat`, `plc_io`); no blank screen, no console errors.
- [ ] **Automated suite** — Steps: `npm test`. Expected: **all tests pass** (58+).
- [ ] **Production build** — Steps: `npm run build`. Expected: build succeeds, `dist/` created.
- [ ] **Electron packaged path** — Steps: `npm run build` then `npm run electron`. Expected:
      desktop window opens and loads the built app (validates the `file://` + loopback path).

## 1. Core modeling (no DB needed)
- [ ] **Create table** — TopNav → Table tab → add a measurement via the modal. Expected: appears in list + diagram.
- [ ] **Add/edit/delete columns** — edit a table's fields; toggle PK/NN/UQ/FK/AI; set a default. Expected: changes persist after Apply (Ctrl+S).
- [ ] **Duplicate table** — open a table's edit modal → **Duplicate**. Expected: a `*_copy` table with all columns appears.
- [ ] **Column reorder** — drag a row in the Table editor. Expected: order changes; "Row moved" toast.
- [ ] **Views/procedures/triggers** — new measurement → set Object Type to View / Procedure / Trigger, enter a definition. Expected: definition field appears; saved; diagram shows VIEW/PROC/TRIG badge.
- [ ] **Undo/redo** — make a change, Ctrl+Z / Ctrl+Y. Expected: reverts/reapplies.

## 2. Diagram
- [ ] **Zoom / pan / minimap / fit / auto-layout** — exercise toolbar buttons + scroll-zoom + drag-pan. Expected: smooth; minimap reflects viewport.
- [ ] **Large-schema sanity** — generate a big model: `node scripts/benchmark/generate-schema.mjs 300 12 0.3 > /tmp/big.json`, import it (Collaboration/Import). Expected: diagram still pans without freezing (viewport culling active).
- [ ] **FK edges + cardinality** — a table with an FK column. Expected: edge drawn with `1:N` (or `1:1` if the FK column is unique) label.

## 3. 🔴 Live database connections (the critical untested paths)
> Use a throwaway dev Postgres/MySQL/SQL Server, or a local SQLite file.
- [ ] **Create + test connection** — Databases tab → New Connection → fill host/port/db/user/pass (or a SQLite filepath) → Test. Expected: "Connection successful". Try each engine you use.
- [ ] **Credentials not leaked** — `curl -s http://127.0.0.1:3042/api/connections`. Expected: each connection has `"hasPassword":true` and **no `password` field**.
- [ ] **Introspect** — click a connection. Expected: its tables + columns + PK/FK list within a few seconds.
- [ ] **Reverse-engineer routines** — against a DB that has a view/procedure/trigger, click Import to Editor. Expected: routines imported as VIEW/PROC/TRIG objects (toast shows "+N routines").
- [ ] **Run a query** — SQL Editor → `SELECT 1` (or a real table) on the active connection. Expected: results render.
- [ ] **Read-only guard** — SQL Editor → `DROP TABLE something`. Expected: **rejected** ("blocked in read-only mode"); the table is NOT dropped.
- [ ] **Drift detection** — Databases → Detect Drift (model vs live). Expected: a diff panel + reconciliation migration in the chosen dialect; "in sync" if they match.
- [ ] **DB-A-vs-DB-B compare** — with ≥2 connections, "Compare DB…" → pick another. Expected: A→B change-set + migration.

## 4. SQL generation, export, import
- [ ] **Export DDL** — Commands/Exports → PostgreSQL/MySQL/etc. Expected: a `.sql` file with `CREATE TABLE`s (+ `CREATE VIEW`/routine bodies where applicable).
- [ ] **Diagram export** — PNG, **SVG**, **PDF** (PDF opens a print dialog → Save as PDF). Expected: each produces a valid file/print.
- [ ] **DBML / Mermaid export** — Expected: valid `.dbml` / `.md` ER text.
- [ ] **DBML import round-trip** — Import modal → DBML tab → paste the `.dbml` you exported → Parse → Import. Expected: tables + relationships recreated.
- [ ] **Schema diff → migration tooling** — Schema Diff modal → compare a saved version → **Flyway** / **Liquibase YAML / XML** buttons. Expected: downloadable changelogs with rollback.

## 5. Validation, health, AI suggestions
- [ ] **Validate / Health** — open the Validator. Expected: a **0–100 health score** + 4 dimension bars; issues listed; **💡 Suggestions** (normalization / index / relationship) shown.
- [ ] **AI schema generation** (needs Anthropic key) — AI Assistant → settings → paste key → type "a CRM with customers, leads, invoices" → **Generate**. Expected: new tables merged into the model. *(Skip if no key.)*

## 6. Versioning & persistence
- [ ] **Local persistence** — make changes, Apply, reload the page. Expected: changes survive (localStorage).
- [ ] **Server version** — Collaboration → Versions → enable "Sync with server" → **Create New Version**. Expected: "saved to server"; appears in **Server Versions** list.
- [ ] **Restore version** — change the model, then **Restore** an earlier server version. Expected: model reverts to that snapshot.
- [ ] **Cross-reload resume** — with sync on, reload. Expected: app resumes from the latest server working doc.

## 7. 🔴 Auth & audit (only if enabling REQUIRE_AUTH)
> Restart the API with `REQUIRE_AUTH=1` (e.g. `REQUIRE_AUTH=1 npm run server`).
- [ ] **Gate** — load the app. Expected: a **sign-in screen** (not the editor).
- [ ] **Register/login** — register the first user. Expected: becomes **owner**; editor loads; refresh stays logged in.
- [ ] **Audit log** — make a few changes → Collaboration → **Activity**. Expected: mutating actions listed (actor · status · time); GETs not listed.
- [ ] **Sign out** — Expected: returns to sign-in; protected calls 401 afterward.

## 8. Known gaps (expected to be absent — not bugs)
- SSL/TLS + SSH tunnel connection options · composite/multi-column FKs · real-time
  multi-user collaboration · SSO/SAML/LDAP · data explorer/editor · data migration ·
  100+ connectors · MSSQL routine reverse-engineering. See `docs/audit/SESSION_PROGRESS.md`.

---

### Result
- All §0–§2, §4–§6 green → **ready as a local schema-design + export tool.**
- All §3 (live DB) green → **ready as a DB DevOps tool.**
- §7 green → **auth-gated deployments OK.**
- Record failures with the engine/step so they can be fixed against a real DB.

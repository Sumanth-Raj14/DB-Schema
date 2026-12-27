# Implementation Tasks — Epic → Feature → Story → Subtask

Backlog for the top roadmap items (`ROADMAP.md`). Security epics included for completeness but
**deferred** per current direction. Each story notes the concrete files involved.

---

## EPIC 1 — Performance Foundation (P1)
Goal: stay 60fps at 1,000+ tables.

- **Feature 1.1 — Patch-based undo/redo**
  - Story: Replace deep-clone snapshots with structural sharing.
    - Subtask: add `immer`; convert `pushHistory/undo/redo` in `SchemaContext.jsx` to produce/apply patches.
    - Subtask: cap patch log; benchmark memory at 1k rows.
- **Feature 1.2 — Split the global store**
  - Story: Stop whole-app re-renders on every keystroke.
    - Subtask: introduce `zustand` (or split contexts) for `rows` vs UI state.
    - Subtask: migrate consumers off the single `useMemo` value.
- **Feature 1.3 — Virtualized TableEditor**
  - Story: Render only visible rows.
    - Subtask: integrate `@tanstack/react-virtual` in `TableEditor.jsx`.
    - Subtask: preserve multi-select/range-select across virtualization.
- **Feature 1.4 — Benchmark harness**
  - Story: Measure FPS/memory/render at 10/100/1k/10k tables.
    - Subtask: seed generator; Playwright + `performance` API capture; CI report.

## EPIC 2 — Test & CI (P0, non-security)
- **Feature 2.1 — Unit tests**
  - Story: Cover pure utils first (`exportUtils`, `schemaDiff`, SQL-import parser).
    - Subtask: add Vitest; tests for diff/migration (the `_difftest` cases) and each export format.
- **Feature 2.2 — CI gate**
  - Story: Block merges on lint/build/test.
    - Subtask: GitHub Actions: `npm ci && npm run lint && npm run build && npm test`.
    - Subtask: fix the 49 pre-existing ESLint errors incrementally.

## EPIC 3 — Database DevOps (P1) — *diff/migration shipped; extend*
- **Feature 3.1 — Drift detection** ✶ recommended next
  - Story: Diff live DB (introspected) against the design.
    - Subtask: map `drivers.js` introspect output → `{measurements, rows}` shape.
    - Subtask: feed into `diffSchemas`; reuse DiffModal UI; label "live vs design".
- **Feature 3.2 — Migration validation**
  - Story: Sanity-check generated SQL.
    - Subtask: dry-run against SQLite in-memory; surface parse errors.
- **Feature 3.3 — Git integration**
  - Story: Commit schema snapshots + migrations to a repo.
    - Subtask: backend git wrapper; PR creation via provider APIs.

## EPIC 4 — AI Operator (P1)
- **Feature 4.1 — Tool-use schema editing**
  - Story: Let the assistant create/edit tables & fields via tool calls.
    - Subtask: define `add_measurement`, `add_field`, `modify_field` tools (input schemas).
    - Subtask: server `/api/ai/chat` → tool-runner loop; return tool calls to client.
    - Subtask: client executes calls against `SchemaContext` with a confirm gate.
- **Feature 4.2 — Generate schema from text**
  - Story: "Design a schema for X" → measurements+rows.
    - Subtask: structured-output (`output_config.format`) JSON schema for the data model.
- **Feature 4.3 — AI advisors**
  - Story: Suggest indexes, detect normalization issues, generate docs.

## EPIC 5 — Advanced Modeling (P2)
- **Feature 5.1 — First-class relationships** (replace FK-string)
  - Story: Relation objects with referential actions; diagram edges from them.
- **Feature 5.2 — Views / materialized views / triggers / procedures / functions**
  - Story: New object types in the data model + editors + per-dialect export.
- **Feature 5.3 — Index editor**; **5.4 — Composite-key UI**.

## EPIC 6 — Diagram Intelligence (P2)
- **Feature 6.1 — Auto-layout** (dagre/elk); **6.2 — Orthogonal routing**;
  **6.3 — Minimap**; **6.4 — Subject-area layers**.

## EPIC 7 — Live DB Breadth (P2)
- **Feature 7.1 — Oracle** (`oracledb`); **7.2 — MongoDB** (`mongodb`);
  **7.3 — Snowflake/BigQuery/Redshift** (warehouse connectors).
  - Story per DB: driver in `drivers.js` (test/query/introspect) + `type` enum + UI option.

## EPIC 8 — Enterprise (P3)
- **Feature 8.1 — Server-backed workspaces** (replace localStorage SoR).
- **Feature 8.2 — Live collaboration** (Yjs/CRDT over WebSocket).
- **Feature 8.3 — RBAC + SSO/LDAP**; **8.4 — Audit log + branching/merge**.

## EPIC 9 — Security (P0, DEFERRED per direction)
- Encrypt connection passwords; backend auth; parameterize MSSQL introspection. See `AUDIT.md` §4.

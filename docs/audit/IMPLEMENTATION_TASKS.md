# Implementation Tasks (Epic → Feature → Story → Subtask)

Implementation-grade breakdown of the highest-priority initiatives, with concrete files,
data models, libraries, and API shapes. Story sizing: XS/S/M/L.

---

## EPIC 1 — Backend schema model (migrate off localStorage)

*The gating initiative. Makes versioning, collaboration, RBAC, and drift possible.*

**Strategy:** introduce an API-owned model; keep the renderer's Context API identical so
UI code barely changes; localStorage becomes an offline cache (move to IndexedDB for
quota). Roll out behind a `PERSIST_BACKEND` flag.

### Feature 1.1 — Persistence service & data model
- **Story 1.1.1 (M)** Design Postgres schema:
  ```sql
  workspaces(id, name, created_at)
  projects(id, workspace_id, name)
  schemas(id, project_id, name, current_version_id)
  schema_versions(id, schema_id, parent_version_id, author_id, created_at, message,
                  doc JSONB)   -- doc = { measurements, rows, config }
  memberships(workspace_id, user_id, role)         -- owner|editor|reviewer|viewer
  audit_log(id, actor_id, action, object_ref, before JSONB, after JSONB, ts)
  ```
- **Story 1.1.2 (M)** New API service (extend `server/`): `routes/schemas.js` with
  `GET /api/schemas/:id` (latest version doc), `POST /api/schemas/:id/versions`
  (commit a new immutable version), `GET /api/schemas/:id/versions`,
  `GET /api/versions/:a/diff/:b` (reuse `schemaDiff`).
- **Story 1.1.3 (S)** Repository layer over Postgres (`pg`), connection pool
  (replace per-request connect in a new pooled module).

### Feature 1.2 — Renderer migration
- **Story 1.2.1 (M)** Abstract persistence in `SchemaContext.jsx` behind a
  `persistence` adapter interface (`load()/save()/listVersions()`); implement
  `LocalStorageAdapter` (current) and `BackendAdapter` (new). UI unchanged.
- **Story 1.2.2 (S)** Replace `localStorage` with **IndexedDB** offline cache
  (`idb`) for the desktop/offline path; sync to backend when online.
- **Story 1.2.3 (S)** Debounced, structural-sharing saves (fixes PERFORMANCE P3).
- **Story 1.2.4 (S)** Migration tool: import existing localStorage model → first
  backend version.

### Feature 1.3 — Auth & RBAC (rides on E1)
- **Story 1.3.1 (M)** Session auth (email magic-link or OIDC via `openid-client`);
  `requireAuth` middleware replacing optional `API_TOKEN`.
- **Story 1.3.2 (S)** RBAC middleware keyed on `memberships.role`.
- **Story 1.3.3 (S)** Append-only `audit_log` writer wrapping all mutations.

---

## EPIC 2 — Diagram virtualization & export decoupling

*Clears the scale ceiling (PERFORMANCE P1/P2/P4).*

### Feature 2.1 — Virtualized renderer
- **Story 2.1.1 (L)** Replace DOM box rendering in `Diagram.jsx` with a canvas scene
  graph (`konva`/`pixi`) or windowed SVG (render only viewport-intersecting nodes).
- **Story 2.1.2 (S)** `requestAnimationFrame`-coalesce pan/zoom; debounce minimap redraw
  (fixes the `Diagram.jsx:835` recompute-on-every-move).
- **Story 2.1.3 (M)** Spatial index (quadtree) for hit-testing & viewport culling.

### Feature 2.2 — Export decoupling
- **Story 2.2.1 (M)** Off-screen render path for PNG/**SVG**/**PDF** export independent of
  the live scene (remove the html2canvas-forces-DOM coupling).
- **Story 2.2.2 (S)** Move layout/diff/serialize into a **web worker**.

---

## EPIC 3 — Reverse-engineering parity + Drift Guard

*Highest ROI; pieces already exist.*

### Feature 3.1 — Normalize introspection to model shape
- **Story 3.1.1 (S)** Map each `introspect*` result (`drivers.js`) into the
  `{measurements, rows}` snapshot shape (a `normalizeIntrospection()` util).
### Feature 3.2 — Drift detection
- **Story 3.2.1 (S)** `POST /api/schema/drift {connectionId, schemaId}` →
  `diffSchemas(liveSnapshot, modelSnapshot)` → return structured drift.
- **Story 3.2.2 (S)** UI: "Compare with live DB" in DatabaseBrowser → drift report →
  one-click reconciliation migration (`generateMigration`).
- **Story 3.2.3 (M)** Scheduled drift checks + alerting (post-backend).

---

## EPIC 4 — Real DB DevOps

### Feature 4.1 — Migration runner
- **Story 4.1.1 (M)** `schema_migrations` state table per target; checksummed, ordered
  change-sets; apply in a transaction where supported; re-introspect to verify.
### Feature 4.2 — VCS/CI integration
- **Story 4.2.1 (M)** Emit **Liquibase** (XML/YAML) and **Flyway** (SQL) changelogs.
- **Story 4.2.2 (M)** Write migrations to a repo path; open PRs via GitHub/GitLab/Azure/
  Bitbucket REST APIs (token-based).
- **Story 4.2.3 (M)** CLI `plc-schema diff|generate|apply|drift` for pipelines (Node bin
  reusing `schemaDiff`/`drivers`).

---

## EPIC 5 — Collaboration

*Depends on Epic 1 + auth.*

### Feature 5.1 — Real-time co-editing
- **Story 5.1.1 (L)** Represent the schema doc as a **Yjs** document; websocket gateway
  (`y-websocket`); map Yjs updates ⇄ Context state.
- **Story 5.1.2 (M)** Presence/awareness (cursors, selections, avatars).
- **Story 5.1.3 (S)** Conflict-free because CRDT; add per-object soft locks for UX.
### Feature 5.2 — Comments & review
- **Story 5.2.1 (M)** `comments(object_ref, thread, author, body, resolved)`; anchor UI
  to tables/columns/diagram nodes.
- **Story 5.2.2 (M)** Change-set review: draft→review→approved→merged state machine over
  `schema_versions` + branch pointers.

---

## EPIC 6 — AI feature suite

*All mutations land as diff-preview-apply.*

### Feature 6.1 — Generation
- **Story 6.1.1 (M)** `POST /api/ai/generate-schema {prompt}` → LLM returns
  `{measurements, rows}` JSON (function-calling / JSON schema) → load as a diff preview.
- **Story 6.1.2 (S)** NL→SQL / NL→query into SqlEditor/QueryBuilder with model+dialect
  context.
### Feature 6.2 — Analysis
- **Story 6.2.1 (M)** Index/normalization/perf/PII analyzers (heuristics + LLM) →
  suggestions as applyable diffs.
- **Story 6.2.2 (S)** Auto-docs: extend `generateDocs` with LLM prose.
### Feature 6.3 — Hardening
- **Story 6.3.1 (S)** Move Anthropic key server-side; per-workspace key + rate limit;
  log scrubbing (SECURITY S1).

---

## Cross-cutting hygiene (parallelizable)

| Task | Size | Files |
|---|---|---|
| Vitest + RTL; unit-test `schemaDiff`/`exportUtils` first | M | `src/utils/*`, new `*.test.js` |
| Electron CSP + `sandbox:true` + nav/open guards | S | `electron/main.js` |
| Request validation (zod) on all `/api` routes | S | `server/routes/*` |
| CI: `npm audit`, lint, build, tests; Dependabot/SBOM | S | `.github/workflows/*` |
| Replace `window.__confirm*` with a modal service | S | `SchemaContext.jsx`, `App.jsx`, callers |
| React error boundary per tab | XS | `App.jsx` |
| Driver registry (`{type:{label,connect,introspect,exportDialect,capabilities}}`) | S | `server/drivers.js`, new `registry.js` |
| Relational-view column preset | XS | `TableEditor.jsx` |
| Command palette (Cmd-K) | S | new `CommandPalette.jsx` + Context actions |

## Dependency graph (top level)
```
Epic 1 ──┬─▶ Auth/RBAC/Audit ──▶ Epic 5 (collab) ──▶ review/approval, branch/merge
         ├─▶ Server versioning ─▶ branch/merge
         └─▶ (enables) SSO/SCIM, multi-tenant
Epic 3 (drift) ── independent, do now ──▶ feeds Epic 4 (DevOps)
Epic 2 (virtualization) ── independent, do now
Epic 6 (AI) ── independent; richer after Epic 1
```

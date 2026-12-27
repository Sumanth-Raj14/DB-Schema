# Documentation Audit

## Existing docs (in `docs/` and repo root)

| Doc | Exists | Accuracy vs code | Issue |
|---|---|---|---|
| `docs/ARCHITECTURE.md` | ✅ | ⚠️ verify | Predates the localStorage/backend discussion; confirm it states persistence is localStorage, not a DB |
| `docs/AUDIT.md` | ✅ | ⚠️ | Older self-audit; supersede with this `docs/audit/` set |
| `docs/FEATURE_MATRIX.md` | ✅ | ❌ likely overstates | Risk of claiming collaboration/versioning that are local stubs — **must reconcile with FEATURE_INVENTORY.md** |
| `docs/ROADMAP.md` | ✅ | ⚠️ | Supersede with `docs/audit/ROADMAP.md` |
| `docs/API.md` | ✅ | ⚠️ verify | Confirm it documents the 4 `/api/*` routers and the read-only/`allowWrite` semantics |
| `docs/IMPLEMENTATION_TASKS.md` | ✅ | ⚠️ | Supersede with `docs/audit/IMPLEMENTATION_TASKS.md` |
| `docs/USER_GUIDE.md` (+ .html/.docx/.pdf) | ✅ | ⚠️ | Verify screenshots/flows match current 5-tab UI; the .docx/.pdf are generated artifacts (`scripts/generate-docs.cjs`) |
| `README.md` | ✅ | ⚠️ | Confirm scripts (`dev:all`, `electron:dev`) and feature claims are current |
| `CHANGELOG.md` | ✅ | ⚠️ | Should record the two recent hardening/correctness passes |
| `CONTRIBUTING.md` | ✅ | — | Present |
| `CLAUDE.md` | ✅ | — | RTK tooling instructions (project-specific) |

## Missing docs (per Phase 11 + enterprise expectations)

| Doc | Priority | Should contain |
|---|---|---|
| `WORKFLOW.md` | High | End-to-end user workflows (model → diagram → export → connect → introspect → diff/migrate) |
| `DEVELOPER_GUIDE.md` | High | Local setup, architecture map, state model (`measurements`/`rows` shape), how to add an export dialect / a DB driver / a modal, test strategy |
| `SECURITY.md` (root) | High | Threat model, the verified fixes, responsible-disclosure contact, dependency policy |
| `DATA_MODEL.md` | High | Canonical definition of `measurements`/`rows`/`config`, field flags (pk/nn/uq/fk/ai/chk/def/tag), dtype semantics (i16/u16/i32/bit) |
| `EXPORT_FORMATS.md` | Medium | The 13 generators, their dialect rules and limitations |
| `DB_SUPPORT.md` | Medium | The compatibility matrix (link DATABASE_COMPATIBILITY.md) + how to add a connector |
| `MIGRATIONS.md` | Medium | What `schemaDiff` does and does not do; rollback semantics; per-dialect caveats |
| `DEPLOYMENT.md` | Medium | Electron packaging, native `better-sqlite3` rebuild, env vars (`API_TOKEN`, `ALLOW_DB_WRITES`, `HOST`) |
| `ACCESSIBILITY.md` | Low | Keyboard map, ARIA conventions, contrast targets |

## Accuracy actions (do before any enterprise demo)
1. **Reconcile `FEATURE_MATRIX.md` with reality** — mark collaboration/versioning/DevOps
   as partial/stub; cite this audit. Overclaiming is the fastest way to lose an evaluator.
2. **Document persistence honestly** — state that the model lives in localStorage today
   and the backend is on the roadmap.
3. **Regenerate USER_GUIDE** from the current UI (the generator exists:
   `scripts/generate-docs.cjs`); verify the 5 tabs and modals match.
4. **Add `DATA_MODEL.md`** — the implicit `rows` shape is the most important undocumented
   contract in the codebase and a barrier to new contributors.
5. **Record the recent security/correctness passes in `CHANGELOG.md`.**

## Doc tooling note
`scripts/generate-docs.cjs` already produces HTML/PDF/Word from markdown — extend it to
build the developer/data-model docs so they stay in sync.

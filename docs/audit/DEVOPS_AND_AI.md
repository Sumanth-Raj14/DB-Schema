# Database DevOps Audit + AI Roadmap

## Part 1 — Database DevOps (Phase 7)

### Current state

| Capability | Status | Evidence |
|---|---|---|
| Schema diff | 🟡 | `src/utils/schemaDiff.js` `diffSchemas()` — compares two in-memory snapshots (added/removed/changed tables & fields) |
| Schema compare (model vs model) | 🟡 | same; compares two app snapshots, **not** model-vs-live-DB |
| Migration generator | 🟡 | `generateMigration()` — forward DDL for pg/mysql/sqlite/mssql/clickhouse (constraint changes now emitted; prior fix) |
| Rollback generator | ✅ | `generateMigration(diff, dialect, {rollback:true})` |
| Migration validation | ❌ | no parse/dry-run/apply check |
| Drift detection | ❌ | introspection exists (`drivers.js`) but is **not wired** into the diff flow |
| Deployment pipeline | ❌ | no apply/verify/record loop; no migration state table |
| Git integration | ❌ | none |
| CI/CD (GitHub/GitLab/Azure/Bitbucket) | ❌ | none |

### What `schemaDiff` actually is

A solid **client-side DDL text generator**: given base and target snapshots it lists
table/field changes and prints per-dialect `CREATE/DROP/ALTER` plus a rollback script,
now including NOT NULL/DEFAULT/UNIQUE changes, ClickHouse `ENGINE`, escaped defaults, and
duplicate-key warnings. It is **not** a migration *runner* and has **no notion of a live
database's current state**.

### Gap to "real DB DevOps"

The missing half is the **operational loop**:
1. **Drift detection:** introspect the live DB (`introspectSchema`) → normalize to the
   same snapshot shape as the model → `diffSchemas(live, model)` → show drift. *The
   pieces exist; they're just not connected.* **This is the single highest-ROI DevOps
   feature and is days, not months, of work.**
2. **Migration state:** a `schema_migrations` table (id, checksum, applied_at, by) in the
   target DB; generate idempotent, ordered, checksummed change-sets.
3. **Apply + verify:** execute change-sets in a transaction (where the engine allows DDL
   transactions), re-introspect, confirm convergence, record state.
4. **VCS integration:** write migrations to a repo path; emit Liquibase/Flyway-compatible
   changelogs; open a PR via GitHub/GitLab/Azure/Bitbucket APIs.
5. **CI hooks:** a CLI (`plc-schema diff|generate|apply|drift`) usable in pipelines.

### Recommended target

```
model (server)  ──introspect──▶ live DB snapshot
       │                               │
       └────────── diffSchemas ────────┘
                       │
            change-set (forward+rollback, checksummed)
                       │
        ┌──────────────┼───────────────┐
     write to repo   apply+verify    open PR (gh/glab/az/bb)
        │                                  │
   Liquibase/Flyway                   CI status gate
```

### Interop to add
- **Liquibase** XML/YAML and **Flyway** SQL changelog export (huge enterprise adoption).
- **dbml** import/export (dbdiagram interop), **Prisma**/**SQLAlchemy**/**TypeORM**/
  **Django** model emit, **Mermaid**/**PlantUML** ER export.

## Part 2 — AI Roadmap (Phase 8)

### Current state
`server/routes/ai.js` proxies to Anthropic with a BYO key (model allow-list:
opus-4-8/sonnet-4-6/haiku-4-5); `AIFeatures.jsx` is a **chat** modal. AI does **not act
on the model** — it talks. Completeness ~15%.

### Design principle
> AI should be a **first-class actor on the schema**, not a chat box. Every AI output
> should land as a **diff preview** the user can apply/reject — reusing the existing
> `schemaDiff` + migration engine as the "apply" substrate.

### Capability roadmap (value-ordered)

| # | Capability | How it builds on existing code | Tier |
|---|---|---|---|
| 1 | **NL → schema** ("model an orders system") | LLM returns JSON in the `measurements`/`rows` shape → load into Context as a diff preview | Now |
| 2 | **NL → SQL / NL → query** | feed model context + connection dialect; emit into SqlEditor/QueryBuilder | Now |
| 3 | **Explain relationships / schema** | summarize FK graph from `rows` | Now |
| 4 | **Index suggestions** | static heuristics + LLM over columns/queries → propose `tag`/index rows | Next |
| 5 | **Normalization analysis** | detect repeating groups / partial deps → suggest splits as a diff | Next |
| 6 | **Performance review** | flag missing FKs/indexes, wide tables, type smells | Next |
| 7 | **Security review** | PII detection per column, suggest masking/encryption flags | Next |
| 8 | **AI-generated migrations** | NL intent → `schemaDiff` → migration; explain risk | Next |
| 9 | **Auto-documentation** | extend `generateDocs` with LLM prose per table/relationship | Next |
| 10 | **Generate API models** | emit Prisma/TypeORM/SQLAlchemy/OpenAPI from the model | Later |
| 11 | **Schema chat with retrieval** | embed the model; answer "where is customer email used?" | Later |

### Hardening (carry from SECURITY)
- Move the API key server-side (env/secret) instead of request body/localStorage; add
  per-workspace key + rate limiting; never log prompts containing schema if private.
- Make all AI mutations go through **diff-preview-apply** so nothing changes silently.

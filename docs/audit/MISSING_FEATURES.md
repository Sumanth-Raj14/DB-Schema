# Missing Features Report (consolidated)

> **Update:** several items below have since been implemented — see
> [SESSION_PROGRESS.md](SESSION_PROGRESS.md). Notably **done**: views/materialized views
> (modeling + export + diff + RE + diagram), drift detection, Flyway/Liquibase export,
> DBML + Mermaid export, 8 additional DB engines (12 total), diagram viewport culling +
> rAF pan, and the Electron/AI-key security fixes. The list below is the original audit
> snapshot; cross-reference SESSION_PROGRESS for current status.

Every notable absent or stubbed capability, gathered from the per-domain audits into one
gap list. Status: ❌ absent · 🟡 stub/partial. See linked docs for evidence (`file:line`).

## Modeling objects (see FEATURE_INVENTORY.md §B)
- ❌ Views, ❌ Materialized views
- ❌ Triggers, ❌ Stored procedures, ❌ Functions
- ❌ Sequences, ❌ Enums/domains, ❌ Schemas/namespaces
- 🟡 Foreign keys — single-column `"table.col"` string only; no composite, no ON DELETE/UPDATE
- 🟡 Indexes — implicit via `tag`; no composite/partial/unique-index editor
- 🟡 Check constraints — raw, unescaped expression interpolation

## Diagram / visual (FEATURE_INVENTORY §C, UX_REVIEW)
- ❌ Orthogonal/elbow edge routing, ❌ cardinality labels (crow's-foot)
- ❌ Smart/force layout, ❌ alignment guides/snapping
- ❌ Layers, ❌ multiple diagrams/subject areas, ❌ diagram templates
- ❌ SVG/PDF export, ❌ print
- 🟡 Virtualization (perf ceiling — PERFORMANCE P1)

## Productivity (FEATURE_INVENTORY §D)
- ❌ Clipboard ops (copy/paste objects), ❌ replace, ❌ cross-table bulk edit (delete-only)
- ❌ Global object search, ❌ command palette (Cmd-K), ❌ inline smart suggestions
- ❌ Column drag-reorder, ❌ duplicate table/column

## SQL editor / query builder
- ❌ Syntax highlighting/autocomplete (no Monaco/CodeMirror), ❌ schema-aware completion
- ❌ Query history, ❌ saved queries, ❌ multi-result tabs, ❌ result export, ❌ EXPLAIN viz
- ❌ Subqueries/unions/CTE authoring, ❌ manual join editor, ❌ run-from-builder

## Database connectivity (DATABASE_COMPATIBILITY.md)
- ❌ Connect/introspect for: Oracle, SAP HANA, MongoDB, Cassandra, DynamoDB, CouchDB,
  Redis, Snowflake, BigQuery, Databricks, Neo4j, ArangoDB, InfluxDB, ClickHouse
- 🟡 Unlabeled PG-wire family (Cockroach, Yugabyte, Redshift, Timescale, Aurora/RDS, Synapse)
- 🟡 MariaDB (works via MySQL, untested/unlabeled)

## Enterprise (ENTERPRISE_READINESS.md)
- ❌ Team collaboration, ❌ multi-user/live editing, ❌ presence
- ❌ Comments, ❌ reviews, ❌ approval flows
- ❌ RBAC, ❌ SSO/SAML, ❌ LDAP/AD, ❌ SCIM
- ❌ Audit logs, ❌ server-side change tracking
- 🟡 Version history (≤20 local snapshots), ❌ branching, ❌ merge requests
- ❌ Workspaces/projects, ❌ multi-tenancy
- ❌ Always-on auth (only optional `API_TOKEN`)

## DB DevOps (DEVOPS_AND_AI.md §1)
- ❌ Drift detection (pieces exist, unwired), ❌ migration validation/runner
- ❌ Migration state table, ❌ deployment pipeline
- ❌ Git integration, ❌ CI/CD (GitHub/GitLab/Azure/Bitbucket)
- ❌ Liquibase/Flyway changelog emit, ❌ CLI

## AI (DEVOPS_AND_AI.md §2)
- 🟡 Chat-only (BYO key); ❌ NL→schema, ❌ NL→SQL, ❌ index/normalization/perf/PII analysis,
  ❌ AI migrations, ❌ AI docs, ❌ API-model generation — none act on the model

## Interop / formats
- ❌ dbml (dbdiagram), ❌ Mermaid/PlantUML ER, ❌ Liquibase/Flyway
- ❌ Prisma/SQLAlchemy/TypeORM/Django model emit, ❌ OpenAPI/JSON-Schema/Avro/Protobuf

## Quality / platform
- ❌ Test suite (no Vitest/RTL), ❌ TypeScript, ❌ React error boundary
- ❌ Request validation on API, ❌ CI (audit/lint/build), ❌ SBOM
- 🟡 Electron hardening (no CSP/sandbox/nav-guard — SECURITY S2)

## Prioritization
This list is ranked and sequenced in **ROADMAP.md**; each high-priority item is broken
into Epic→Feature→Story→Subtask in **IMPLEMENTATION_TASKS.md**. The highest-ROI gaps to
close first: **drift detection**, **backend model (Epic 1)**, **diagram virtualization**,
**PG-wire engine labeling**, and the **Electron/AI-key security fixes**.

# Prioritized Roadmap

Ranking method: **business value × (1 / effort)**, with hard dependencies respected. Most
enterprise items depend on **Epic 1 (backend model)** — that dependency dominates the
sequencing.

Effort: XS(<1d) S(days) M(1–2wk) L(3–6wk) XL(quarter+).

## Quick wins (high value, low effort — do first)

| Initiative | Value | Effort | Why now |
|---|---|---|---|
| **Drift detection** = wire `introspectSchema` → `diffSchemas` | Critical | S | All pieces exist; flagship feature for ~days of work |
| **Electron CSP + sandbox + nav guard** (S2) | High | S | Security, pre-release blocker |
| **Server-side AI key** (S1) | High | S | Removes secret from client |
| **Label PG-wire engines** (Cockroach/Yugabyte/Redshift/Timescale/Aurora/RDS) | High | S | Big compatibility-matrix win, near-zero code |
| **MariaDB explicit profile** | Medium | XS | Trivial via MySQL driver |
| **Command palette (Cmd-K)** | High | S | Outsized UX uplift |
| **Honest docs reconciliation** (FEATURE_MATRIX) | High | S | Protects credibility in evals |
| **Relational-view column preset** (hide PLC cols) | Medium | XS | Broadens audience instantly |
| **Connection edit + folders/env tags** | Medium | S | Daily-use friction |

## Critical (must-have; mostly foundational)

| Initiative | Value | Effort | Depends on | Horizon |
|---|---|---|---|---|
| **Epic 1 — Backend schema model + migrate off localStorage** | Critical | XL | — | Now |
| **Diagram virtualization (canvas/windowed) + decoupled export** | Critical | L | — | Now |
| **AuthN + RBAC + audit log** | Critical | L | Epic 1 | Now→Next |
| **Server-side versioning (immutable versions + restore/compare)** | Critical | M | Epic 1 | Next |
| **Reverse-engineering parity feeding diff/drift** | High | M | — | Now |

## High

| Initiative | Value | Effort | Depends on | Horizon |
|---|---|---|---|---|
| Real SQL editor (Monaco + completion + history) | High | M | — | Next |
| Object types: views/materialized views | High | M | — | Next |
| Polyglot export *linter* (compatibility warnings) | High | M | — | Next |
| Liquibase/Flyway changelog emit + repo write | High | M | schemaDiff | Next |
| AI: NL→schema / NL→SQL with diff-preview-apply | High | M | — | Next |
| Multiple diagrams / subject areas | High | M | virtualization | Next |
| Real-time collaboration (Yjs) + presence | High | L | Epic 1, auth | Later |
| SSO/SAML/LDAP + SCIM | High | L | auth | Later |
| Snowflake + BigQuery connectors | High | L | driver registry | Later |

## Medium

| Initiative | Value | Effort |
|---|---|---|
| Triggers/procedures/functions modeling | Medium | L |
| Composite/relationship objects (replace `fk` string) | Medium | M |
| Comments + review/approval flows | Medium | L |
| Branch/merge for schemas | Medium | L |
| Orthogonal edge routing + cardinality + snapping | Medium | M |
| MongoDB connect + schema inference | Medium | M |
| dbml/Mermaid/PlantUML/Prisma/TypeORM interop | Medium | M |
| PII tagging + data-classification report | Medium | M |
| Vitest + RTL test suite (start with utils) | Medium | M |
| Web-worker layout/diff/export | Medium | M |

## Low / later

| Initiative | Value | Effort |
|---|---|---|
| Oracle, SAP HANA, Databricks, Synapse connectors | Medium-Low | L each |
| Bi-directional model⇄DB sync | High | XL (moonshot) |
| Cost/perf estimator for warehouses | Medium | L |
| NL querying grounded in model | Medium | L |
| TypeScript migration | Medium | L (incremental) |

## Do NOT build yet
- **Branch/merge & approval flows** before server versioning exists (E2) — wasted effort.
- **More export targets** before the **compatibility linter** — breadth without
  correctness erodes trust.
- **Real-time collaboration** before backend + auth (Epic 1/E1) — architecturally
  impossible on localStorage.
- **Niche connectors (Oracle/HANA)** before the driver registry + PG-wire labeling — do
  the cheap matrix wins first.

## Suggested horizons

- **Now (0–3 mo):** Epic 1 kickoff, diagram virtualization, drift detection, all quick
  wins, RE parity, security pre-release fixes.
- **Next (3–9 mo):** auth/RBAC/audit, server versioning, Monaco SQL editor, views,
  polyglot linter, Liquibase emit, AI generate/apply, warehouse connectors.
- **Later (9–18 mo):** real-time collaboration, SSO/SCIM, branch/merge, full object
  catalog, compliance suite, moonshots.

## North-star sequencing rationale
Epic 1 is the gravity well: it is expensive but unblocks ~60% of the enterprise backlog.
Run it in parallel with the cheap, independent wins (virtualization, drift, security,
matrix labeling) so the product keeps shipping visible value while the foundation is laid.

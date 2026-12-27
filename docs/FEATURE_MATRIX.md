# Feature Matrix — vs. Industry Leaders

Compares the current project against the **publicly documented** feature sets of DbSchema, DrawSQL,
dbdiagram.io, DBeaver Enterprise, Navicat Data Modeler, and ERBuilder. Status of *this* project is
**[verified]** against the actual code. Competitor columns reflect their published capabilities.

Legend: ✅ full · 🟡 partial · ❌ missing

## Core Modeling (Phase 5)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| Tables / entities | ✅ (as "measurements") | ✅ | Terminology is PLC-specific |
| Fields / columns | ✅ | ✅ | — |
| Primary keys | ✅ | ✅ | — |
| Composite keys | 🟡 (multiple PK flags) | ✅ | No explicit composite-key UI |
| Foreign keys | 🟡 (string `table.col`) | ✅ | Not first-class relations; no referential UI |
| Unique / Not-null / Check | ✅ flags | ✅ | Check is free-text, unvalidated |
| Views | ❌ | ✅ | Not modeled |
| Materialized views | ❌ | ✅ | Not modeled |
| Triggers | ❌ | ✅ (DBeaver/Navicat) | Not modeled |
| Stored procedures / functions | ❌ | ✅ | Not modeled |
| Indexes (explicit) | 🟡 (TAG → index on export) | ✅ | No index editor |
| Sequences / enums / domains | ❌ | ✅ | — |

## Visual / Diagram (Phase 4 & 5)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| ERD diagram | 🟡 | ✅ | FK-string inferred relations only |
| Auto / smart layout | ❌ | ✅ | Manual positioning |
| Orthogonal routing | ❌ | ✅ | — |
| Minimap | ❌ | ✅ | — |
| Zoom controls | 🟡 | ✅ | Verify completeness |
| Layers / subject areas | ❌ | ✅ (DbSchema) | — |
| Diagram templates | ❌ | ✅ | — |
| Color themes | ✅ (dark/light + brand) | ✅ | — |
| Notes / annotations | ✅ (Diagram notes) | ✅ | — |

## Productivity (Phase 5)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| Undo / redo | ✅ | ✅ | Deep-clone perf risk |
| Multi-select | ✅ | ✅ | — |
| Bulk edit | ❌ | ✅ | Per-field only |
| Clipboard copy/paste of objects | ❌ | ✅ | — |
| Search | 🟡 | ✅ | No global find |
| Replace | ❌ | ✅ | — |
| Smart suggestions | 🟡 (AI advisor) | 🟡 | Now real AI, no inline suggestions |

## Data / Connectivity (Phase 3)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| Live connect | 🟡 (PG/MySQL/MSSQL/SQLite) | ✅ (20+) | See DATABASE compat in AUDIT.md |
| Reverse engineer from live DB | 🟡 (4 DBs) | ✅ | — |
| SQL query runner | ✅ (read-only guard) | ✅ | No result editing/grid export verified |
| Data browsing/editing | 🟡 | ✅ | — |
| Export formats | ✅ (12!) | 🟡 | **Project advantage** — broader export than most |

## DevOps (Phase 7)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| Schema diff / compare | ✅ (just built) | ✅ | — |
| Migration generator | ✅ (PG/MySQL/SQLite/MSSQL) | ✅ | No validation step |
| Rollback generator | ✅ (just built) | 🟡 | **Project advantage** vs some |
| Drift detection (live vs design) | ❌ | ✅ | Next on roadmap |
| Git integration | ❌ | 🟡 | — |
| CI/CD hooks | ❌ | 🟡 | — |

## Enterprise (Phase 6)

| Feature | This project | Industry standard | Gap |
|---------|:-----------:|:-----------------:|-----|
| Multi-user / live collab | ❌ | ✅ (DrawSQL/DbSchema) | localStorage facade only |
| Comments / review / approvals | ❌ | ✅ | — |
| RBAC / SSO / LDAP | ❌ | ✅ (Enterprise tiers) | — |
| Audit logs / change tracking | ❌ | ✅ | — |
| Version history | 🟡 (localStorage) | ✅ | No branching/merge |
| Workspaces | ❌ | ✅ | — |

## AI (Phase 8) — where the product can leapfrog

| Capability | This project | Industry standard | Opportunity |
|------------|:-----------:|:-----------------:|-------------|
| Conversational schema assistant | ✅ (real model) | 🟡 (few have it) | **Lead here** |
| Generate schema from text | ❌ | 🟡 | High-value, tractable |
| AI tool-use to edit schema | ❌ | ❌ | **Category-leading if built** |
| Suggest indexes / normalization | ❌ | 🟡 | — |
| AI migration / doc generation | 🟡 (manual) | ❌ | — |

## Summary
**Strengths:** export breadth (12 formats), PLC/InfluxDB time-series niche, now real AI + schema diff/migration.
**Biggest gaps vs leaders:** enterprise collaboration, live DB breadth, advanced modeling (views/triggers/procedures),
large-schema performance, diagram intelligence (auto-layout/minimap).

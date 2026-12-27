# PLC Schema Editor — Gold-Standard Audit (2026-06)

This folder is a full, evidence-based audit of the product against industry leaders
(DbSchema, DBeaver, Navicat Data Modeler, dbdiagram.io, DrawSQL, ERBuilder).

**Method.** Every claim is grounded in the actual source (`file:line`), not in the
existing `docs/*.md` (which were treated as unverified marketing and corrected where
they overstate). Performance figures are **not fabricated** — Phase 9 is static
analysis plus a runnable benchmark harness (`scripts/benchmark/`) you execute to get
real numbers.

## Reading order

| # | File | Deliverable |
|---|------|-------------|
| 0 | [EXECUTIVE_AUDIT.md](EXECUTIVE_AUDIT.md) | Executive report + competitor matrix |
| 1 | [ARCHITECTURE_AND_TECH_DEBT.md](ARCHITECTURE_AND_TECH_DEBT.md) | Architecture report + technical-debt report |
| 2 | [FEATURE_INVENTORY.md](FEATURE_INVENTORY.md) | Feature inventory + modeling-feature audit |
| 3 | [DATABASE_COMPATIBILITY.md](DATABASE_COMPATIBILITY.md) | Database compatibility report |
| 4 | [UX_REVIEW.md](UX_REVIEW.md) | Screen-by-screen UX report |
| 5 | [ENTERPRISE_READINESS.md](ENTERPRISE_READINESS.md) | Enterprise gap analysis |
| 6 | [DEVOPS_AND_AI.md](DEVOPS_AND_AI.md) | DB DevOps audit + AI roadmap |
| 7 | [PERFORMANCE.md](PERFORMANCE.md) | Performance report (+ harness) |
| 8 | [SECURITY.md](SECURITY.md) | Security report |
| 9 | [DOCUMENTATION_AUDIT.md](DOCUMENTATION_AUDIT.md) | Documentation audit |
| 10 | [GOLD_STANDARD_FEATURES.md](GOLD_STANDARD_FEATURES.md) | Category-leader feature discovery |
| 11 | [ROADMAP.md](ROADMAP.md) | Prioritized roadmap (Critical→Low) |
| 12 | [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md) | Epic→Feature→Story→Subtask breakdown |
| ★ | [SESSION_PROGRESS.md](SESSION_PROGRESS.md) | **What's been implemented since the audit** — read for current status |

## One-paragraph verdict

The product is a **polished single-user, browser-localStorage schema *designer*** with
an unusually broad **export** surface (~13 formats) and a thin Electron+Express shell
that can introspect 4 live databases. It is **not** an enterprise data-modeling
*platform*: there is no shared persistence, no collaboration, no real version control,
no team/identity layer, and the diagram engine renders every node to the DOM with no
virtualization. The single most important architectural fact — and the root of most
enterprise gaps — is that the **canonical schema lives in `localStorage`**, not in a
server-side datastore. Closing the gap to DbSchema/DBeaver is less about adding
features and more about **moving the source of truth to a backend** and building the
collaboration/versioning/DevOps layers that become possible once it lives there.

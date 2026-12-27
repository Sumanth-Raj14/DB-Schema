# PLC Schema Editor V2 — Prioritized Roadmap

Ranked by **business value ÷ effort**. Grounded in `docs/AUDIT.md`.
Effort: S (≤1d), M (2–5d), L (1–3wk), XL (>3wk).

## P0 — Critical (correctness, security, foundation)
| Item | Why | Effort |
|------|-----|--------|
| Encrypt connection passwords at rest | High-sev security gap | M |
| Backend auth (local token / 127.0.0.1 bind) | Anyone on host can hit connected prod DBs | M |
| Parameterize MSSQL introspection | SQL injection smell | S |
| Add a test harness (Vitest) + CI lint/build | Zero tests today; protect all future work | M |
| Migrate localStorage → IndexedDB (debounced) | 5–10MB ceiling, sync main-thread writes | M |

## P1 — High (scale + the "real product" gaps)
| Item | Why | Effort |
|------|-----|--------|
| Patch-based undo (immer) replacing deep-clone | First perf wall at ~1k rows | M |
| Split `SchemaContext` / adopt zustand | Re-render storms | M |
| Virtualize TableEditor (+ Diagram culling) | Linear DOM growth | L |
| Build perf benchmark harness (10/100/1k/10k tables) | Can't optimize what you don't measure | M |
| Schema diff + migration generator | Core DevOps feature competitors have | L |
| AI tool-use (let assistant actually create/edit tables) | Turns AI from advisor into operator | L |

## P2 — Medium (breadth & modeling depth)
| Item | Effort |
|------|--------|
| Live connectors: Oracle, MongoDB, Snowflake, BigQuery, Redshift | XL |
| Modeling: views, materialized views, triggers, procedures, functions | L |
| Diagram: auto-layout, orthogonal routing, minimap | L |
| Bulk edit + find/replace across fields | M |
| Command palette (Cmd-K) | M |
| Git integration for schema versioning | L |

## P3 — Enterprise (the moat)
| Item | Effort |
|------|--------|
| Server-backed multi-user workspaces (replace localStorage facade) | XL |
| Live collaboration (CRDT/Yjs) | XL |
| RBAC + SSO/LDAP | XL |
| Audit logs + change tracking + branching/merge | XL |
| Comments / review / approval flows | L |

## Suggested first sprint (2 weeks)
1. P0 security trio (passwords, auth, MSSQL) — M+M+S
2. Vitest + CI — M
3. Patch-based undo — M

---

## Epic breakdown example — "Schema Diff & Migration" (P1)

**Epic:** Database DevOps — schema versioning and migration.
- **Feature: Schema snapshot & diff**
  - Story: Snapshot current schema to a versioned object (extend existing localStorage versions → IndexedDB).
  - Story: Diff two snapshots (added/removed/modified tables, fields, constraints).
    - Subtask: structural diff over `measurements`+`rows` keyed by id/key.
    - Subtask: render diff in existing `.diffAdd/.diffMod/.diffRem` modal styles (already in `Modals.module.css`).
- **Feature: Migration generation**
  - Story: Emit forward migration SQL per dialect from a diff (reuse `exportUtils` dialect logic).
  - Story: Emit rollback SQL.
  - Subtask: map diff ops → `ALTER TABLE` statements per dialect.
- **Feature: Live drift detection**
  - Story: Introspect a live connection (`drivers.js`) and diff against the design.

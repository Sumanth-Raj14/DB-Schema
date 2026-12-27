# Enterprise Readiness Report (gap analysis)

**Baseline reality:** the app is single-user with `localStorage` as the system of record
(`SchemaContext.jsx`) and no identity layer. Therefore **nearly every enterprise
capability is absent**, and each one is gated on the same prerequisite: *move the schema
model to an authenticated backend.*

Legend: ❌ absent · 🟡 stub.

| Capability | Status | Evidence | Prerequisite | Implementation approach |
|---|---|---|---|---|
| Team collaboration | ❌ | no server model | Backend model + auth | Projects/workspaces table; membership |
| Multi-user editing | ❌ | localStorage single store | Backend + sync | Per-schema CRDT (Yjs) or OT; websocket gateway |
| Live collaboration (presence/cursors) | ❌ | — | Multi-user editing | Yjs awareness over WS; presence avatars |
| Comments | ❌ | — | Backend model | `comments(object_ref, thread_id, author, body)` + UI anchors on diagram/columns |
| Reviews | ❌ | — | Versioning + identity | PR-style review on a schema change-set |
| Approval flows | ❌ | — | Reviews + RBAC | State machine: draft→review→approved→merged |
| Role-based access (RBAC) | ❌ | no auth | Auth | Roles: owner/editor/reviewer/viewer per workspace/project |
| SSO (SAML/OIDC) | ❌ | — | Auth | OIDC via `openid-client`; SAML via `@node-saml`; map IdP groups→roles |
| LDAP / AD | ❌ | — | Auth | `ldapjs` bind + group sync, or via SSO IdP |
| Audit logs | ❌ | — | Backend + identity | Append-only `audit_log(actor, action, object, before, after, ts)` |
| Change tracking | 🟡 | undo/redo (in-memory) + ≤20 local snapshots | Server versioning | Event-sourced change-sets per schema |
| Version history | 🟡 | `bbf_schema_versions` localStorage, max 20 (`AIFeatures.jsx:578`) | Server versioning | Immutable versions table + restore/compare |
| Branching | ❌ | — | Server versioning | Copy-on-write schema branches; branch pointer |
| Merge requests | ❌ | — | Branching + diff | Reuse `schemaDiff` to compute branch deltas; 3-way merge UI |
| Workspace management | ❌ | — | Backend + RBAC | Workspaces → projects → schemas hierarchy |
| Multi-tenancy | ❌ | — | Backend | Tenant isolation (row-level or schema-per-tenant) |
| Secrets management | 🟡 | AES-GCM at rest, key file (prior fix, `server/crypto.js`) | — | Upgrade to OS keychain / Vault / KMS for teams |
| Always-on auth | 🟡 | optional `API_TOKEN` only (`server/index.js`) | — | Mandatory auth once backend exists |
| Compliance (SOC2/GDPR hooks) | ❌ | — | Audit + RBAC + data residency | Audit log + data export/delete + region config |

## Sequenced implementation plan

**Phase E0 — Foundation (prerequisite for all):**
- Stand up an API service with a real database (Postgres recommended) and an
  authenticated session model. Define the hierarchy **Workspace → Project → Schema →
  Objects**, with `Schema` versions immutable.
- Migrate the renderer to read/write the schema through the API, keeping `localStorage`
  as an *offline cache* (see IMPLEMENTATION_TASKS Epic 1). This is the gating step.

**Phase E1 — Identity & access:**
- AuthN (email/OIDC) → AuthZ (RBAC per workspace) → audit log. Enables every governance
  feature and unblocks enterprise procurement.

**Phase E2 — Versioning & change management:**
- Server-side immutable versions; diff between versions via the existing `schemaDiff`
  engine; restore/compare UI. Then branching (copy-on-write) and merge requests.

**Phase E3 — Collaboration:**
- Real-time co-editing (Yjs document per schema over a websocket gateway), presence,
  comments anchored to objects, then review/approval flows on change-sets.

**Phase E4 — Enterprise integration:**
- SSO/SAML/LDAP group mapping, SCIM provisioning, fine-grained audit export, data
  residency config, SOC2 evidence hooks.

## Procurement-blocker checklist (what an F500 security review will ask)
- [ ] SSO/SAML + SCIM — **absent**
- [ ] RBAC with least privilege — **absent**
- [ ] Audit trail (who changed what, when) — **absent**
- [ ] Encryption at rest & in transit — **partial** (creds at rest ✅; no team transport story yet)
- [ ] Data export / deletion (GDPR) — **absent**
- [ ] SLA / on-prem / VPC deploy option — **absent** (Electron desktop only)
- [ ] Pen-test / vuln-management process — **absent**

Until Phase E0–E1 land, the product cannot pass enterprise procurement regardless of how
strong the modeling/export features are.

# Backend API Reference

Base URL: `/api` (Vite dev-proxies to `http://localhost:3042`). All responses are JSON with a
`success` boolean; errors carry `error`. **Note:** the API currently has no authentication — see
`AUDIT.md` §4 (deferred security work).

## Health
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/health` | — | `{ status:'ok', timestamp }` |

## Connections
| Method | Path | Body | Returns |
|--------|------|------|---------|
| GET | `/api/connections` | — | `{ success, connections[] }` |
| POST | `/api/connections` | `{ name, type, host, port, database, username, password, filepath, subsystem }` | `{ success, id }` |
| PUT | `/api/connections/:id` | same as POST | `{ success }` |
| DELETE | `/api/connections/:id` | — | `{ success }` |
| POST | `/api/connections/test/:id` | — | `{ success }` or `{ success:false, error }` |
| POST | `/api/connections/test` | full connection object | tests without saving |

`type` ∈ `sqlite | postgresql | mysql | mssql`. Passwords stored plaintext (security gap).

## Query
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/query` | `{ connectionId, sql, allowWrite? }` | `{ success, rows[], fields[], rowCount }` |

**Read-only guard:** INSERT/UPDATE/DELETE/DROP/TRUNCATE/ALTER/CREATE/REPLACE/MERGE/GRANT/REVOKE/RENAME
are rejected with **403** unless `allowWrite:true`. Comment-aware (strips `--` and `/* */`).

## Schema introspection
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/schema/introspect` | `{ connectionId }` | `{ success, tables[], database }` |

Each table: `{ name, type, columns[{name,type,nullable,default,isPk,isFk,fkRef}], primaryKey[], foreignKeys[], indices[] }`.

## AI (Anthropic proxy)
| Method | Path | Body | Returns |
|--------|------|------|---------|
| POST | `/api/ai/chat` | `{ apiKey, model, system, messages[] }` | `{ success, text, model }` |

- `model` ∈ `claude-opus-4-8 | claude-sonnet-4-6 | claude-haiku-4-5` (defaults to opus-4-8).
- 400 if `apiKey`/`messages` missing; 401 on invalid key; refusals return a safe message.
- Key is supplied per-request from the browser (stored in the user's localStorage), proxied to Anthropic.

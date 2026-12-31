# BBF Database Workbench

<p align="center">
  <img src="https://img.shields.io/badge/Version-3.0.0-b5bc38?style=flat" alt="Version" />
  <img src="https://img.shields.io/badge/License-MIT-5D5D5D" alt="License" />
  <img src="https://img.shields.io/badge/Framework-React%2019-61dafb" alt="React" />
  <img src="https://img.shields.io/badge/Backend-Node%20%2B%20Express-339933" alt="Node" />
  <img src="https://img.shields.io/badge/Tests-2900%2B%20passing-3fb950" alt="Tests" />
</p>

A **universal database workbench** by **Blackbox Factories** — connect, explore, design, compare, document, and *learn* databases, in the spirit of DBeaver / DataGrip / DbSchema. It began life as a PLC ⇄ InfluxDB register-schema editor for industrial automation; that editor is still here as a first-class perspective.

---

## Perspectives

| Tab | What it does |
|---|---|
| **Learn** | Interactive SQL school taking you from zero to professional: **81 auto-graded lessons across 10 tracks** (Foundations → Querying → Aggregation → Relationships → Design → Operations, plus a writable hands-on sandbox), **11 concept explainers** with worked examples (how indexes really work, picking the right join, ACID and isolation, normalization, how a query runs, data-type traps), guided query-building walkthroughs, quizzes, achievements, progress export, and Practice against your own database. |
| **Databases** | Connection manager (**176 engines** — 76 connect with the bundled drivers, 40 download their JDBC jar in one click, the rest pre-fill the vendor's URL and driver class; plus ODBC and JDBC for anything else) → live explorer: schema tree with row counts, **live ERD** (sticky notes, per-table colors, named views/subject areas, virtual FKs, drag-to-relate, PNG/SVG export), editable data grid (filter/sort/bulk ops/import/export/mock data/stats/cell viewer), **schema compare & sync** between connections, **data compare & sync**, full-text search, **data dictionary** (descriptions written back via `COMMENT ON`/extended properties, local overlay for SQLite), **interactive HTML docs** with SchemaSpy-style anomaly analysis, session monitor, user/role admin, server info, SQL & native backups. |
| **SQL Editor** | CodeMirror with schema-aware autocomplete, run / run-all with result tabs, query history, saved scripts, formatter, visual EXPLAIN plans, charts, report builder, AI explain, **query translation between any two of the 176 engines** (by rule between the main SQL engines, and between them and MongoDB, Elasticsearch, OpenSearch, Neo4j, Cassandra, Redis, InfluxDB, Prometheus, VictoriaMetrics, Graphite and OpenTSDB, both ways; between two engines without SQL much is refused; the grammar only for the other SQL engines; what an engine cannot do is refused by name, and the AI assistant can try that), 30+ result export formats. |
| **Query Builder** | **Visual SQL builder for any engine** — FK-aware join suggestions, aggregates with auto GROUP BY, filters, live dialect-correct SQL, read-only run. Switchable to the original PLC/InfluxDB model builder. |
| **Table Editor / Diagram** | Two lanes each, switchable in one click. **Database:** live schema editor (per-table and an all-columns grid with type-conflict detection), properties rail, Info/Commands/Guide, DDL preview + apply, and the **live ERD** with All/Keys/Entity detail levels. **PLC model:** the original register editor — spreadsheet-style editing (registers, bit-packing, data types), model ERD, schema advisor, migrations, versioning. |

## Engines

**Tested against real servers:** PostgreSQL · TimescaleDB · MySQL · MariaDB · SQL Server · MongoDB · Redis · Elasticsearch · OpenSearch · Cassandra · Neo4j · QuestDB · InfluxDB 1, 2 and 3 · Prometheus · VictoriaMetrics · GreptimeDB · Graphite · OpenTSDB (`scripts/verify-*.mjs`), and SQLite and DuckDB with real files (`test/`).

**Tested against stand-ins only:** Snowflake, BigQuery and Databricks, because a real test needs a paid account.

**Not tested one by one:** engines that reuse the protocol of one above, such as CockroachDB, YugabyteDB, Redshift and Aurora (PostgreSQL), TiDB and SingleStore (MySQL), Azure Synapse (SQL Server), Valkey (Redis), ScyllaDB (Cassandra), FerretDB (MongoDB), and Thanos, Cortex, M3DB and Grafana Mimir (Prometheus). Oracle has its own driver here and has not been tested against a server. The rest of the list connects through the vendor's JDBC or ODBC driver.

Every engine's connection failure is classified into actionable diagnostics.

## Interop

**Export (~37 formats):** SQL DDL (5 dialects), DBML, Mermaid, PlantUML, SVG/PNG/PDF, Prisma, TypeScript, Sequelize, TypeORM, Knex, Drizzle, Zod, GraphQL, SQLAlchemy, Django, Pydantic, Alembic, Java JPA, Go GORM, EF Core, ActiveRecord, Ecto, JSON Schema, OpenAPI, Avro, Protobuf, Markdown dictionary, HTML docs, Mongo, Cypher, Redis, CQL, Excel, CSV/JSON, Line Protocol…

**Import (9 formats):** SQL DDL (with FK recovery), DBML, Prisma, JSON Schema, Mermaid, GraphQL, Protobuf, Avro, QuickDBD shorthand.

## Reports, forms and projects

**Tools → Projects and forms** keeps queries, scripts, report files and data entry forms together, in this
browser or shared through the server.

- **Forms:** draw a form over a table, view, query or script; add subforms, filters, lists and parameters; write
  JavaScript or Python for its buttons and events. Open one from a terminal with `dbwb form "<name>" --param=id=5`.
- **Scripts run in the browser's sandbox**, not on the server: they have no network and no access to the page. Python
  includes its standard library and your own `.py` or pure-Python `.whl` files.
- **Starting programs** (PowerShell, bash, Python, Node, any command) works only in the desktop app, which shows the
  exact command and asks first.

**Languages:** Tools → Language offers French, German, Italian, Japanese, Korean, Polish, Russian, Spanish and
Ukrainian. The user guide, the lessons, the starter model, AI replies, and messages from
the server and databases stay in English. The note "Imported from …" on imported columns is saved in the language in use. The translations have not been
checked by native speakers; corrections go in `src/locales/<language>.json`, where the English text is the key.

**Sync between computers:** Databases → Sync keeps snippets, bookmarks and the connection list in a folder of Google
Drive, Dropbox or OneDrive. It needs the desktop app, Chrome or Edge. Passwords are never written there.

## Getting started

```bash
npm install
npm run dev:all        # web UI + API server
# UI:  http://127.0.0.1:5173  (this PC only)
# API: http://127.0.0.1:3042
```

### Use it from another PC

```bash
npm run lan            # or start.bat → option 9
```

This builds the app and serves it on `http://<this PC's address>:5175` (the address is printed),
with sign-in required. Create the **owner account** first, in a browser on this PC
(`http://localhost:5175`) — it cannot be created from another machine. After that nobody can sign
themselves up; you add people from the Users panel. Databases stay read-only.
Another port: `UI_PORT=5177 npm run lan`.
On a shared server only administrators can add or change connections, drivers, jobs and database roles,
restore a dump, delete a stored dump, or read the audit log. Changing somebody's password or role signs them out.
The connection is plain http unless you ask for HTTPS:

```bash
npm run lan -- --https     # or answer y at start.bat → option 9
```

The app then makes its own certificate and keeps it, with its private key, in `data/tls/` (ignored by
git). No browser knows that certificate, so **every computer that opens the app, this one included,
first shows a warning** such as "Your connection is not private". Compare the SHA-256 fingerprint the
browser shows for the certificate with the one printed where the app was started, then choose
*Advanced* and continue. The address must start with `https://`. To the browser it is a different
address from the `http://` one, so you sign in again and what the browser itself remembered there does
not carry over. A new certificate is made when this PC's network address changes or the old one is
about to run out (after about two years), and the warning then comes back.
If you have a certificate the computers already trust, set `TLS_CERT` and `TLS_KEY` (paths to PEM
files) instead; no warning then.
If the other PC cannot connect, allow Node.js through Windows Defender Firewall for the network type this PC is on (Private or Public).

Do not put the dev server (`npm run dev`) on the network instead: it has no sign-in
and serves the project's source files.

**Stored dumps:** Databases › More › *Stored dumps and restore* keeps SQL dumps on the server, in
`data/dumps/`. They contain your table data, so back that folder up and protect it like the database itself.

The API is **read-only by default**: nothing it does can change a connected database — no row edit,
import, transfer, restore, table operation, comment, session kill, scheduled job or debugger commit —
unless it is started in write mode:

```bash
ALLOW_DB_WRITES=1 npm run server
```

The switch is enforced once, in the driver layer (`server/writeGate.js`), so every route passes through
it. With writes off, exports and the script debugger still work, in read-only transactions. On the
command line, `dbwb query --write` is the equivalent opt-in for that one process.

Other useful env: `PORT` / `HOST` (API bind), `API_TOKEN` (bearer auth), `REQUIRE_AUTH=1` (login + roles + audit log).

Signing in with accounts you already have (both need `REQUIRE_AUTH=1`; create the owner account first, on the server PC):

- **Directory (LDAP / Active Directory):** `LDAP_URL`, `LDAP_BASE_DN`; `LDAP_ADMIN_GROUP` and `LDAP_WRITER_GROUP` decide roles, `LDAP_USER_FILTER` narrows who may sign in.
- **Single sign-on (OpenID Connect):** `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` (ends in `/api/auth/oidc/callback`); `OIDC_ADMIN_VALUE` / `OIDC_WRITER_VALUE` match the `OIDC_ADMIN_CLAIM` claim (default `groups`); `OIDC_ALLOW_CLAIM` and `OIDC_ALLOW_VALUE` limit who may sign in. Google and Microsoft Entra accept a plain `http://` redirect address only for localhost.

```bash
npm test               # unit and integration tests (node:test)
npm run lint           # eslint — clean
npm run build          # production build
npm run electron       # desktop shell
```

## Architecture

- **Frontend** `src/` — React 19 + Vite, CSS modules, one-accent design system, light/dark themes.
- **Backend** `server/` — Express (ESM); connection registry (secrets encrypted at rest), per-engine drivers with pooling, introspection, parameterized CRUD, read-only query guard, quotas on public sandboxes.
- **Learning sandboxes** — read-only tutorial DB (`data/learn.db`, deterministic seed) and throwaway in-memory graders; uploaded practice DBs are stored per-UUID, opened read-only, TTL-swept.
- **Pure cores** `src/utils/` — every generator/parser/differ (formats, schema compare, query build, docs, task generation) is a dependency-free, unit-tested pure module.

## License

MIT

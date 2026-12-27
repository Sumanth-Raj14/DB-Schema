# Setup — Cloud Warehouses & Native Backup

Most engines (PostgreSQL, MySQL/MariaDB, SQL Server, SQLite, and the Postgres/MySQL
wire-compatible variants: CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora,
Synapse) work out of the box. A few capabilities need an extra package or binary on
the **server** side because they can't be bundled. This guide activates them.

After installing any package or binary below, **restart the API server**
(`npm run server` or `npm run dev:all`).

---

## Cloud data warehouses

Snowflake, BigQuery, and Databricks are registered engines. They appear in the
connection dialog immediately, but connecting returns a clear *“install the SDK”*
message until the vendor package is installed. Once installed **and** the
connection fields are filled per the mapping below, connect + run SQL work.
(Structured schema introspection isn't wired yet — query `INFORMATION_SCHEMA` from
the SQL Editor. The driver code paths are best-effort and marked *unverified-live*.)

### Snowflake

```bash
npm install snowflake-sdk
```

| Connection field   | Snowflake value                                  |
|--------------------|--------------------------------------------------|
| Host               | account identifier (e.g. `xy12345.us-east-1`)    |
| Username           | user                                             |
| Password           | password                                         |
| Database           | database                                         |
| Group / Folder     | warehouse (e.g. `COMPUTE_WH`)                    |

Default schema is `PUBLIC`. (Role is read from `conn.role` if a future field adds it.)

### Google BigQuery

```bash
npm install @google-cloud/bigquery
```

| Connection field   | BigQuery value                                             |
|--------------------|-----------------------------------------------------------|
| Database           | GCP project id                                            |
| Password           | service-account **key JSON** (paste the whole JSON) — or a path to the key file |
| Group / Folder     | location (e.g. `US`, `EU`) — optional                     |

If Password is left blank, the driver falls back to Application Default
Credentials (`GOOGLE_APPLICATION_CREDENTIALS`).

### Databricks SQL

```bash
npm install @databricks/sql
```

| Connection field   | Databricks value                                          |
|--------------------|----------------------------------------------------------|
| Host               | workspace server hostname (no `https://`)                |
| Group / Folder     | SQL warehouse HTTP path (e.g. `/sql/1.0/warehouses/abc`) |
| Password           | personal access token                                    |
| Database           | catalog (optional)                                       |

---

## Native backup (pg_dump / mysqldump)

**Backup › SQL dump** in the app already produces a portable backup with no
external tools. For a full-fidelity vendor dump, install the client binaries and
use the native path (`POST /api/backup/native`):

- **PostgreSQL** — install the PostgreSQL client tools so `pg_dump` is on PATH.
- **MySQL/MariaDB** — install the MySQL client tools so `mysqldump` is on PATH.

If the binary isn't found, the API responds with a `TOOL_MISSING` diagnostic and
you can fall back to the in-app SQL-dump backup, which needs no external binary.

---

## Not in scope here

`pg_dump`/`mysqldump` binaries and the cloud SDKs above are the only pieces that
can't run in a stock install. Everything else — connect, explore, query (incl.
visual EXPLAIN), edit data (incl. bulk ops), live ERD (incl. virtual FKs and
create/alter/drop tables), migrations, session monitoring, user/role admin, and
workspaces — is built in and works without extra setup.

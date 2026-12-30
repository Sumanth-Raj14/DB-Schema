# Setup — Cloud Warehouses & Native Backup

Most engines (PostgreSQL, MySQL/MariaDB, SQL Server, SQLite, and the Postgres/MySQL
wire-compatible variants: CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora,
Synapse) work out of the box. This guide is for the rest: how to fill in the
connection of a cloud warehouse, and the vendor tools a native backup needs.

After installing a tool below, **restart the API server**
(`npm run server` or `npm run dev:all`).

---

## Cloud discovery

Listing the managed databases of an AWS region, a Google Cloud project or an Azure
subscription needs the providers' own libraries. `npm install` brings them as
*optional* dependencies (about 120 MB together); `npm install --omit=optional`
leaves them out, and discovery then says which package is missing. Credentials are
the ones each library already uses (environment, profile, instance role,
`az login`); nothing is stored. Azure lists PostgreSQL and MySQL flexible servers
and Azure SQL servers. Tested against stand-ins, **not against real accounts**.

---

## Cloud data warehouses

Snowflake, Google BigQuery and Databricks need nothing extra: `npm install` brings
the Snowflake and BigQuery clients (`snowflake-sdk`, about 105 MB, and
`@google-cloud/bigquery`, about 26 MB), and Databricks is reached over HTTPS
without one. The two clients are *optional* dependencies: when npm cannot
install one, the rest of the application still works, and connecting to that
warehouse says which package is missing. To leave them out on purpose, run
`npm uninstall snowflake-sdk @google-cloud/bigquery`.

The tree, the diagram, the data grid with its filters, and the SQL editor work for
all three. They were tested against local stand-ins that follow the documentation
of each service, **not against real accounts**.

For all three:

- SSH tunnels and proxies set on the connection do not work, because these services
  are reached by name over HTTPS.
- A running query cannot be cancelled from the application.
- An export of more than 5,000 rows is read with one query for each 5,000 rows. Give
  the query an `ORDER BY` on a unique column, or rows can repeat or go missing. Each
  of those queries is billed.
- On a read-only server only `SELECT` and other plain reads run. Give the account the
  application uses read-only permissions as well: that is the real protection.

### Snowflake

| Connection field   | Snowflake value                                  |
|--------------------|--------------------------------------------------|
| Account identifier | account identifier (`myorg-myaccount`, or `xy12345.us-east-1`), or the whole address |
| Username           | user                                             |
| Password           | password, or a programmatic access token (PAT)   |
| Database           | database. A name that is not all capitals needs its double quotes: `"MyDb"` |
| Warehouse          | e.g. `COMPUTE_WH`, optional: blank uses the user’s default |
| Role               | optional: blank uses the user’s default role             |
| Schema             | optional: blank uses `PUBLIC`                            |

Snowflake asks most people for a second factor when they sign in with a password.
Use a programmatic access token for them, or a service user. A token needs a network
policy that covers this server.

Init SQL (under Session settings) runs at the start of each session, before the query.

### Google BigQuery

| Connection field   | BigQuery value                                             |
|--------------------|-----------------------------------------------------------|
| Project ID         | project id                                                |
| Service-account key | the key **JSON** (paste the whole JSON), or the path of the key file on the server |
| Location           | e.g. `US`, `EU`, optional                                 |

If the key is blank, the server’s Application Default Credentials are used
(`GOOGLE_APPLICATION_CREDENTIALS`).

The account needs *BigQuery Job User* on the project and *BigQuery Data Viewer* on
the datasets. Row counts also need *BigQuery Metadata Viewer* on the project;
without it the tree has none.

Reading the tree runs queries on `INFORMATION_SCHEMA`, and every page of the grid is a
query too. BigQuery bills these by the data they read, and a `LIMIT` does not make a
query read less.

### Databricks SQL

| Connection field   | Databricks value                                          |
|--------------------|----------------------------------------------------------|
| Server hostname    | workspace address (`adb-….azuredatabricks.net`, `dbc-….cloud.databricks.com`) |
| HTTP path          | of a SQL warehouse (`/sql/1.0/warehouses/abc123`), or its id |
| Access token       | personal access token, or an OAuth access token          |
| Catalog            | optional: blank uses the workspace’s default             |
| Schema             | optional: blank uses `default`                           |

- Only SQL warehouses work, not all-purpose clusters.
- One result can hold 25 MiB; Databricks stops a larger one. Add a `LIMIT`.
- A stopped warehouse starts by itself, which can take minutes. Queries wait for it.
  The connection test waits 45 seconds.
- The tree needs Unity Catalog. The old `hive_metastore` catalog has no
  `information_schema`; query it from the SQL editor. Databricks does not list row
  counts or column defaults there.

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

The `pg_dump`/`mysqldump` binaries are the only pieces above that
can't run in a stock install. Everything else — connect, explore, query (incl.
visual EXPLAIN), edit data (incl. bulk ops), live ERD (incl. virtual FKs and
create/alter/drop tables), migrations, session monitoring, user/role admin, and
workspaces — is built in and works without extra setup.

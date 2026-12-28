# Database Compatibility Report

> An early audit, from before most of the engines below were built. For what connects today, see
> *Engines* in the [README](../../README.md).

Three independent axes are assessed per engine:
- **Connect** = live connection (`server/drivers.js` `testConnection`/`executeQuery`).
- **Introspect** = reverse-engineer schema from a live DB (`drivers.js` `introspect*`).
- **Export** = generate DDL/data for that target (`src/utils/exportUtils.js`).

Legend: ✅ implemented · 🟡 partial/aliasable · ❌ absent.

## Verified ground truth

`server/drivers.js` implements **exactly four** drivers — Postgres (`pg`), MySQL
(`mysql2`), SQL Server (`tedious`), SQLite (`better-sqlite3`) — each with `test*`,
`exec*`, and `introspect*`. `exportUtils.js` emits SQL for **5 dialects**
(postgresql/mysql/sqlite/mssql/clickhouse via `generateSQLByDialect`) plus 8 non-SQL
generators.

## Relational

| Engine | Connect | Introspect | Export | Notes / work needed |
|---|---|---|---|---|
| PostgreSQL | ✅ | ✅ | ✅ | Reference path |
| MySQL | ✅ | ✅ | ✅ | |
| MariaDB | 🟡 | 🟡 | 🟡 | Works via MySQL driver/dialect but **untested & unlabeled**; add explicit profile |
| SQLite | ✅ | ✅ | ✅ | |
| SQL Server | ✅ | ✅ | ✅ | Introspection parameterized (prior fix); read-only via txn-rollback |
| Oracle | ❌ | ❌ | ❌ | Needs `oracledb` driver + dialect (NUMBER, sequences, `DUAL`) |
| CockroachDB | 🟡 | 🟡 | 🟡 | PG wire-compatible — likely connects via `pg`; **verify & label**; export ≈ PG |
| Amazon Aurora (PG/MySQL) | 🟡 | 🟡 | 🟡 | Wire-compatible with PG/MySQL; add connection presets + IAM auth |
| Amazon RDS | 🟡 | 🟡 | 🟡 | Same engines; needs TLS/SSL + IAM token auth presets |
| YugabyteDB | 🟡 | 🟡 | 🟡 | PG-compatible; verify; export ≈ PG |
| SAP HANA | ❌ | ❌ | ❌ | Needs `@sap/hana-client` + column-store dialect |

## NoSQL

| Engine | Connect | Introspect | Export | Notes |
|---|---|---|---|---|
| MongoDB | ❌ | ❌ | ✅ (`exportMongo`) | Can emit collections/validators; **cannot connect or sample** — add `mongodb` driver + schema inference |
| Cassandra | ❌ | ❌ | ✅ (`exportCQL`) | Emits CQL; add `cassandra-driver` + keyspace introspection |
| DynamoDB | ❌ | ❌ | ❌ | Needs AWS SDK; model PK/SK + GSIs |
| CouchDB | ❌ | ❌ | ❌ | HTTP API; design docs |
| Redis | ❌ | ❌ | ✅ (`exportRedis`) | Emits key patterns; connect optional |

## Cloud data warehouses

| Engine | Connect | Introspect | Export | Notes |
|---|---|---|---|---|
| Snowflake | ❌ | ❌ | 🟡 | No driver; SQL ≈ ANSI but needs `VARIANT`, `CLUSTER BY`; add `snowflake-sdk` |
| BigQuery | ❌ | ❌ | ❌ | Needs `@google-cloud/bigquery`; standard-SQL dialect + nested/repeated types |
| Redshift | ❌ | ❌ | 🟡 | PG-wire; connect via `pg`; needs DISTKEY/SORTKEY dialect |
| Databricks | ❌ | ❌ | ❌ | Needs Databricks SQL connector; Delta/USING delta |
| Azure Synapse | ❌ | ❌ | 🟡 | T-SQL-ish; connect via `tedious`; needs distribution syntax |

## Graph

| Engine | Connect | Introspect | Export | Notes |
|---|---|---|---|---|
| Neo4j | ❌ | ❌ | ✅ (`exportCypher`) | Emits node/rel Cypher; add `neo4j-driver` + label/rel introspection |
| ArangoDB | ❌ | ❌ | ❌ | Multi-model; collections + edges |

## Time-series

| Engine | Connect | Introspect | Export | Notes |
|---|---|---|---|---|
| InfluxDB | ❌ | ❌ | ✅ (`exportTSDB` line protocol) | Origin format; add v2 client for connect/introspect (buckets/measurements) |
| TimescaleDB | 🟡 | 🟡 | 🟡 | PG extension — connects via `pg`; add hypertable awareness + `create_hypertable` export |
| ClickHouse | ❌ | ❌ | ✅ (`generateSQLByDialect`) | DDL emitted (MergeTree/ORDER BY); add `@clickhouse/client` for connect/introspect |

## Summary counts

- **Live connect:** 4 confirmed (PG, MySQL, MSSQL, SQLite) + ~5 wire-compatible-but-
  unlabeled (Cockroach, Yugabyte, Redshift, Timescale, Aurora/RDS PG·MySQL).
- **Introspect:** same 4.
- **Export targets:** 13 generators spanning relational + TS + document + graph + KV +
  docs — **broadest axis of the product**.

## Recommended connector roadmap (value-ordered)

1. **Label & test the PG-wire family** (Cockroach, Yugabyte, Redshift, Timescale,
   Aurora/RDS, Synapse via tedious) — *near-zero cost, big matrix win*. Add connection
   presets + a "compatibility" tag; most already work.
2. **MariaDB explicit profile** (MySQL driver) — trivial.
3. **Snowflake + BigQuery** — highest enterprise demand among warehouses.
4. **MongoDB connect + schema inference** — pairs with existing export; unlocks the
   document story.
5. **Oracle + SAP HANA** — required for many Fortune-500 RFPs.
6. **Neo4j / InfluxDB / ClickHouse connect** — completes the "polyglot" positioning
   (export already exists; add read side).

## Architectural note

`drivers.js` uses a clean `switch(conn.type)` dispatch with lazy `import()`. Adding an
engine = add one `test/exec/introspect` trio + one export branch. The pattern scales;
the gap is purely *coverage*, not *design*. Recommend a **driver registry** (`{type:
{label, connect, introspect, exportDialect, capabilities[]}}`) so the UI can render
supported engines and capability badges from one source.

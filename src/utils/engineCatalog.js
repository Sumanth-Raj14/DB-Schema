/**
 * engineCatalog.js — every database this tool can connect to, in one place.
 *
 * This used to be two hand-kept lists (src/utils/engines.js for the UI,
 * ENGINES in server/drivers.js for the dispatcher) that had to agree. They are
 * both derived from this file now, because adding an engine to one and not the
 * other produces a picker entry that cannot connect, which is worse than not
 * offering it.
 *
 * Three tiers, and the difference matters — `support` says which:
 *
 *   'native'  The bundled driver speaks this database's wire protocol. Works
 *             out of the box. Most of these are Postgres- or MySQL-compatible
 *             forks and services, which is why there are so many: CockroachDB,
 *             Supabase, Neon, TiDB and SingleStore are not re-implementations,
 *             they answer the same protocol.
 *   'driver'  JDBC, with the jar on Maven Central — Databases → Manage →
 *             Drivers downloads it in one click. `driverId` names the entry in
 *             server/jdbcCatalog.js. Needs a JVM.
 *   'byojar'  JDBC, but the vendor does not publish to Maven Central. The URL
 *             template and driver class are here so the user only has to supply
 *             the jar, not work out the syntax. Needs a JVM.
 *
 * `kind` picks the server's connect/exec/introspect implementation and
 * `dialect` picks DDL generation, exactly as before. A 'driver'/'byojar' engine
 * has kind 'jdbc'; its jdbcUrl/jdbcDriver pre-fill the connection form.
 */

// Wire protocol → the tint the connection chip uses, and the compatibility hint.
const PG = { kind: 'postgres', dialect: 'postgresql', wire: 'postgres' };
const MY = { kind: 'mysql', dialect: 'mysql', wire: 'mysql' };
const PROMQL = { kind: 'prometheus', dialect: 'promql', wire: 'prometheus' };
const TDS = { kind: 'mssql', dialect: 'mssql', wire: 'tds' };

/** Shorthand for the two JDBC tiers, so the rows below stay readable. */
const jdbc = (url, driverClass, driverId) => ({
  kind: 'jdbc', dialect: 'standard', wire: 'jdbc',
  support: driverId ? 'driver' : 'byojar',
  jdbcUrl: url, ...(driverClass ? { jdbcDriver: driverClass } : {}), ...(driverId ? { driverId } : {}),
});

export const CATALOG = [
  /* ── Relational: PostgreSQL wire ───────────────────────────────────────── */
  { type: 'postgresql', label: 'PostgreSQL', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'cockroachdb', label: 'CockroachDB', group: 'Relational', port: 26257, support: 'native', ...PG },
  { type: 'yugabytedb', label: 'YugabyteDB', group: 'Relational', port: 5433, support: 'native', ...PG },
  { type: 'aurora-postgresql', label: 'Aurora (PostgreSQL)', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'alloydb', label: 'Google AlloyDB', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'greenplum', label: 'Greenplum', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'neon', label: 'Neon', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'supabase', label: 'Supabase', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'xata', label: 'Xata', group: 'Relational', port: 5432, support: 'native', ...PG },
  // EnterpriseDB's Advanced Server listens on 5444 by default, not 5432.
  { type: 'enterprisedb', label: 'EnterpriseDB', group: 'Relational', port: 5444, support: 'native', ...PG },

  /* ── Relational: MySQL wire ────────────────────────────────────────────── */
  { type: 'mysql', label: 'MySQL', group: 'Relational', port: 3306, support: 'native', ...MY },
  { type: 'mariadb', label: 'MariaDB', group: 'Relational', port: 3306, support: 'native', ...MY },
  { type: 'aurora-mysql', label: 'Aurora (MySQL)', group: 'Relational', port: 3306, support: 'native', ...MY },
  { type: 'tidb', label: 'TiDB', group: 'Relational', port: 4000, support: 'native', ...MY },
  { type: 'singlestore', label: 'SingleStore', group: 'Relational', port: 3306, support: 'native', ...MY },
  { type: 'memsql', label: 'MemSQL', group: 'Relational', port: 3306, support: 'native', ...MY },
  { type: 'planetscale', label: 'PlanetScale', group: 'Relational', port: 3306, support: 'native', ...MY },

  /* ── Relational: SQL Server wire ───────────────────────────────────────── */
  { type: 'mssql', label: 'SQL Server', group: 'Relational', port: 1433, support: 'native', ...TDS },
  { type: 'azuresql', label: 'Azure SQL', group: 'Relational', port: 1433, support: 'native', ...TDS },

  /* ── Relational: own drivers ───────────────────────────────────────────── */
  { type: 'oracle', label: 'Oracle', group: 'Relational', port: 1521, support: 'native', kind: 'oracle', dialect: 'oracle', wire: 'oracle', driver: 'oracledb' },

  /* ── Relational: JDBC, jar on Maven Central ────────────────────────────── */
  { type: 'db2', label: 'IBM Db2', group: 'Relational', port: 50000, ...jdbc('jdbc:db2://{host}:{port}/{database}', 'com.ibm.db2.jcc.DB2Driver', 'db2') },
  { type: 'derby', label: 'Apache Derby', group: 'Relational', port: 1527, ...jdbc('jdbc:derby://{host}:{port}/{database}', 'org.apache.derby.jdbc.ClientDriver', 'derby') },
  { type: 'h2', label: 'H2', group: 'Relational', port: 0, ...jdbc('jdbc:h2:file:{database}', 'org.h2.Driver', 'h2') },
  { type: 'hsqldb', label: 'HSQLDB', group: 'Relational', port: 9001, ...jdbc('jdbc:hsqldb:hsql://{host}:{port}/{database}', 'org.hsqldb.jdbc.JDBCDriver', 'hsqldb') },
  { type: 'firebird', label: 'Firebird', group: 'Relational', port: 3050, ...jdbc('jdbc:firebirdsql://{host}:{port}/{database}', 'org.firebirdsql.jdbc.FBDriver', 'firebird') },
  { type: 'informix', label: 'Informix', group: 'Relational', port: 9088, ...jdbc('jdbc:informix-sqli://{host}:{port}/{database}:INFORMIXSERVER=server', 'com.informix.jdbc.IfxDriver', 'informix') },
  { type: 'saphana', label: 'SAP HANA', group: 'Relational', port: 39015, ...jdbc('jdbc:sap://{host}:{port}/?databaseName={database}', 'com.sap.db.jdbc.Driver', 'saphana') },
  { type: 'cubrid', label: 'CUBRID', group: 'Relational', port: 33000, ...jdbc('jdbc:cubrid:{host}:{port}:{database}:::', 'cubrid.jdbc.driver.CUBRIDDriver') },
  { type: 'monetdb', label: 'MonetDB', group: 'Relational', port: 50000, ...jdbc('jdbc:monetdb://{host}:{port}/{database}', 'org.monetdb.jdbc.MonetDriver') },
  { type: 'nuodb', label: 'NuoDB', group: 'Relational', port: 48004, ...jdbc('jdbc:com.nuodb://{host}:{port}/{database}', 'com.nuodb.jdbc.Driver', 'nuodb') },
  { type: 'ingres', label: 'Ingres', group: 'Relational', port: 21064, ...jdbc('jdbc:ingres://{host}:{port}/{database}', 'com.ingres.jdbc.IngresDriver') },
  { type: 'orientdb', label: 'OrientDB', group: 'Relational', port: 2424, ...jdbc('jdbc:orient:remote:{host}/{database}', 'com.orientechnologies.orient.jdbc.OrientJdbcDriver', 'orientdb') },
  { type: 'msaccess', label: 'Microsoft Access', group: 'Relational', port: 0, ...jdbc('jdbc:ucanaccess://{database}', 'net.ucanaccess.jdbc.UcanaccessDriver', 'ucanaccess') },

  /* ── Relational: JDBC, vendor-hosted jar ───────────────────────────────── */
  { type: 'sybase-ase', label: 'SAP Adaptive Server', group: 'Relational', port: 5000, ...jdbc('jdbc:sybase:Tds:{host}:{port}/{database}', 'com.sybase.jdbc4.jdbc.SybDriver') },
  { type: 'sqlanywhere', label: 'SQL Anywhere', group: 'Relational', port: 2638, ...jdbc('jdbc:sqlanywhere:host={host}:{port};dbn={database}', 'sap.jdbc4.sqlanywhere.IDriver') },
  { type: 'sapmaxdb', label: 'SAP MaxDB', group: 'Relational', port: 7210, ...jdbc('jdbc:sapdb://{host}:{port}/{database}', 'com.sap.dbtech.jdbc.DriverSapDB') },
  { type: 'intersystems-cache', label: 'InterSystems Caché', group: 'Relational', port: 1972, ...jdbc('jdbc:Cache://{host}:{port}/{database}', 'com.intersys.jdbc.CacheDriver') },
  { type: 'interbase', label: 'InterBase', group: 'Relational', port: 3050, ...jdbc('jdbc:interbase://{host}/{database}', 'interbase.interclient.Driver') },
  { type: 'tibero', label: 'Tibero', group: 'Relational', port: 8629, ...jdbc('jdbc:tibero:thin:@{host}:{port}:{database}', 'com.tmax.tibero.jdbc.TbDriver') },
  { type: 'mimer', label: 'Mimer SQL', group: 'Relational', port: 1360, ...jdbc('jdbc:mimer://{host}:{port}/{database}', 'com.mimer.jdbc.Driver') },
  { type: 'transbase', label: 'Transbase', group: 'Relational', port: 2024, ...jdbc('jdbc:transbase://{host}:{port}/{database}', 'transbase.jdbc.Driver') },
  { type: 'frontbase', label: 'FrontBase', group: 'Relational', port: 20020, ...jdbc('jdbc:FrontBase://{host}/{database}', 'com.frontbase.jdbc.FBJDriver') },
  { type: 'pointbase', label: 'PointBase', group: 'Relational', port: 9092, ...jdbc('jdbc:pointbase://{host}:{port}/{database}', 'com.pointbase.jdbc.jdbcUniversalDriver') },
  { type: 'daffodildb', label: 'DaffodilDB', group: 'Relational', port: 3456, ...jdbc('jdbc:daffodilDB://{host}:{port}/{database}', 'in.co.daffodil.db.rmi.RmiDaffodilDBDriver') },
  { type: 'pervasive', label: 'Pervasive / Actian Zen', group: 'Relational', port: 1583, ...jdbc('jdbc:pervasive://{host}:{port}/{database}', 'com.pervasive.jdbc.v2.Driver') },
  { type: 'filemaker', label: 'FileMaker', group: 'Relational', port: 2399, ...jdbc('jdbc:filemaker://{host}/{database}', 'com.filemaker.jdbc.Driver') },
  { type: 'snappydata', label: 'SnappyData', group: 'Relational', port: 1527, ...jdbc('jdbc:snappydata://{host}:{port}/', 'io.snappydata.jdbc.ClientDriver') },
  { type: 'dbf', label: 'DBF / FoxPro / xBase', group: 'Relational', port: 0, ...jdbc('jdbc:dbf:/{database}', 'com.hxtt.sql.dbf.DBFDriver') },
  { type: 'sqlbase', label: 'SQLBase', group: 'Relational', port: 2155, ...jdbc('jdbc:sqlbase://{host}:{port}/{database}') },
  { type: 'ctreeace', label: 'c-treeACE', group: 'Relational', port: 6597, ...jdbc('jdbc:ctree:{host}:{port}/{database}') },
  { type: 'jdatastore', label: 'JDataStore', group: 'Relational', port: 2508, ...jdbc('jdbc:borland:dsremote://{host}/{database}') },

  /* ── Time series ───────────────────────────────────────────────────────── */
  { type: 'timescaledb', label: 'TimescaleDB', group: 'Time series', port: 5432, support: 'native', ...PG },
  // PostgreSQL's protocol, its own SQL: no OFFSET, no transactions, no keys.
  { type: 'questdb', label: 'QuestDB', group: 'Time series', port: 8812, support: 'native', kind: 'questdb', dialect: 'postgresql', wire: 'questdb' },
  { type: 'greptimedb', label: 'GreptimeDB', group: 'Time series', port: 4003, support: 'native', ...PG },
  // Over HTTP, each in its own query language: server/drivers/timeseries.js.
  { type: 'influxdb', label: 'InfluxDB', group: 'Time series', port: 8086, support: 'native', kind: 'influxdb', dialect: 'influxql', wire: 'influxdb' },
  { type: 'prometheus', label: 'Prometheus', group: 'Time series', port: 9090, support: 'native', ...PROMQL },
  { type: 'victoriametrics', label: 'VictoriaMetrics', group: 'Time series', port: 8428, support: 'native', ...PROMQL },
  { type: 'thanos', label: 'Thanos', group: 'Time series', port: 10902, support: 'native', ...PROMQL },
  { type: 'mimir', label: 'Grafana Mimir', group: 'Time series', port: 8080, support: 'native', ...PROMQL },
  { type: 'cortex', label: 'Cortex', group: 'Time series', port: 80, support: 'native', ...PROMQL },
  { type: 'm3db', label: 'M3DB', group: 'Time series', port: 7201, support: 'native', ...PROMQL },
  { type: 'opentsdb', label: 'OpenTSDB', group: 'Time series', port: 4242, support: 'native', kind: 'opentsdb', dialect: 'opentsdb', wire: 'opentsdb' },
  { type: 'graphite', label: 'Graphite', group: 'Time series', port: 80, support: 'native', kind: 'graphite', dialect: 'graphite', wire: 'graphite' },
  { type: 'iotdb', label: 'Apache IoTDB / TimechoDB', group: 'Time series', port: 6667, ...jdbc('jdbc:iotdb://{host}:{port}/', 'org.apache.iotdb.jdbc.IoTDBDriver', 'iotdb') },
  { type: 'tdengine', label: 'TDengine', group: 'Time series', port: 6041, ...jdbc('jdbc:TAOS-RS://{host}:{port}/{database}', 'com.taosdata.jdbc.rs.RestfulDriver', 'tdengine') },
  { type: 'timestream', label: 'Amazon Timestream', group: 'Time series', port: 443, ...jdbc('jdbc:timestream://Region={host}', 'software.amazon.timestream.jdbc.TimestreamDriver') },
  { type: 'machbase', label: 'Machbase', group: 'Time series', port: 5656, ...jdbc('jdbc:machbase://{host}:{port}/{database}', 'com.machbase.jdbc.MachDriver') },
  { type: 'dolphindb', label: 'DolphinDB', group: 'Time series', port: 8848, ...jdbc('jdbc:dolphindb://{host}:{port}', 'com.dolphindb.jdbc.Driver') },
  { type: 'griddb', label: 'GridDB', group: 'Time series', port: 20001, ...jdbc('jdbc:gs://{host}:{port}/{database}', 'com.toshiba.mwcloud.gs.sql.Driver', 'griddb') },
  // KX's own driver. kdb+ has no usual port: it listens where -p says.
  { type: 'kdb', label: 'kdb+', group: 'Time series', port: 5001, ...jdbc('jdbc:q:{host}:{port}', 'com.kx.jdbc') },

  /* ── NoSQL & document ──────────────────────────────────────────────────── */
  { type: 'mongodb', label: 'MongoDB', group: 'NoSQL & document', port: 27017, support: 'native', kind: 'mongodb', dialect: 'mongodb', wire: 'mongodb', driver: 'mongodb' },
  // DocumentDB is wire-compatible with MongoDB 5.0, so the bundled driver works.
  { type: 'documentdb', label: 'Amazon DocumentDB', group: 'NoSQL & document', port: 27017, support: 'native', kind: 'mongodb', dialect: 'mongodb', wire: 'mongodb', driver: 'mongodb' },
  { type: 'redis', label: 'Redis', group: 'NoSQL & document', port: 6379, support: 'native', kind: 'redis', dialect: 'redis', wire: 'redis' },
  { type: 'elasticsearch', label: 'Elasticsearch', group: 'NoSQL & document', port: 9200, support: 'native', kind: 'elasticsearch', dialect: 'elasticsearch', wire: 'elasticsearch' },
  { type: 'cassandra', label: 'Cassandra', group: 'NoSQL & document', port: 9042, support: 'native', kind: 'cassandra', dialect: 'cql', wire: 'cassandra' },
  // ScyllaDB is a C* drop-in: same CQL protocol, same port.
  { type: 'scylladb', label: 'ScyllaDB', group: 'NoSQL & document', port: 9042, support: 'native', kind: 'cassandra', dialect: 'cql', wire: 'cassandra' },
  { type: 'neo4j', label: 'Neo4j', group: 'NoSQL & document', port: 7687, support: 'native', kind: 'neo4j', dialect: 'cypher', wire: 'neo4j' },
  // CrateDB answers the Postgres wire protocol on 5432.
  { type: 'cratedb', label: 'CrateDB', group: 'NoSQL & document', port: 5432, support: 'native', ...PG },
  { type: 'couchbase', label: 'Couchbase', group: 'NoSQL & document', port: 8093, ...jdbc('jdbc:couchbase://{host}:{port}') },
  { type: 'dynamodb', label: 'DynamoDB', group: 'NoSQL & document', port: 443, ...jdbc('jdbc:dynamodb:Region={host};') },
  { type: 'marklogic', label: 'MarkLogic', group: 'NoSQL & document', port: 8000, ...jdbc('jdbc:marklogic://{host}:{port}/{database}') },
  { type: 'tarantool', label: 'Tarantool', group: 'NoSQL & document', port: 3301, ...jdbc('jdbc:tarantool://{host}:{port}', 'org.tarantool.jdbc.SQLDriver') },
  { type: 'kafka', label: 'Kafka (ksqlDB)', group: 'NoSQL & document', port: 8088, ...jdbc('jdbc:ksql://{host}:{port}') },

  /* ── Cloud warehouses & analytics platforms ────────────────────────────── */
  { type: 'redshift', label: 'Amazon Redshift', group: 'Cloud warehouse', port: 5439, support: 'native', ...PG },
  { type: 'synapse', label: 'Azure Synapse', group: 'Cloud warehouse', port: 1433, support: 'native', ...TDS },
  { type: 'fabric-lakehouse', label: 'Fabric Lakehouse', group: 'Cloud warehouse', port: 1433, support: 'native', ...TDS },
  // Postgres-wire warehouses. Hologres fronts on 80.
  { type: 'hologres', label: 'Hologres', group: 'Cloud warehouse', port: 80, support: 'native', ...PG },
  { type: 'yellowbrick', label: 'Yellowbrick', group: 'Cloud warehouse', port: 5432, support: 'native', ...PG },
  { type: 'snowflake', label: 'Snowflake', group: 'Cloud warehouse', port: 443, support: 'native', kind: 'snowflake', dialect: 'snowflake', wire: 'snowflake', cloud: true, driver: 'snowflake-sdk' },
  { type: 'bigquery', label: 'Google BigQuery', group: 'Cloud warehouse', port: 443, support: 'native', kind: 'bigquery', dialect: 'bigquery', wire: 'bigquery', cloud: true, driver: '@google-cloud/bigquery' },
  { type: 'databricks', label: 'Databricks', group: 'Cloud warehouse', port: 443, support: 'native', kind: 'databricks', dialect: 'databricks', wire: 'databricks', cloud: true },
  { type: 'clickhouse', label: 'ClickHouse', group: 'Cloud warehouse', port: 8123, ...jdbc('jdbc:clickhouse://{host}:{port}/{database}', 'com.clickhouse.jdbc.ClickHouseDriver', 'clickhouse') },
  { type: 'trino', label: 'Trino', group: 'Cloud warehouse', port: 8080, ...jdbc('jdbc:trino://{host}:{port}/{database}', 'io.trino.jdbc.TrinoDriver', 'trino') },
  // Starburst is Trino: same driver, same URL scheme.
  { type: 'starburst', label: 'Starburst', group: 'Cloud warehouse', port: 8080, ...jdbc('jdbc:trino://{host}:{port}/{database}', 'io.trino.jdbc.TrinoDriver', 'trino') },
  { type: 'vertica', label: 'Vertica', group: 'Cloud warehouse', port: 5433, ...jdbc('jdbc:vertica://{host}:{port}/{database}', 'com.vertica.jdbc.Driver', 'vertica') },
  { type: 'exasol', label: 'Exasol', group: 'Cloud warehouse', port: 8563, ...jdbc('jdbc:exa:{host}:{port}', 'com.exasol.jdbc.EXADriver', 'exasol') },
  { type: 'spanner', label: 'Google Cloud Spanner', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:cloudspanner:/projects/{database}', 'com.google.cloud.spanner.jdbc.JdbcDriver', 'spanner') },
  { type: 'athena', label: 'Amazon Athena', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:athena://Region={host};S3OutputLocation={database};', 'com.amazon.athena.jdbc.AthenaDriver') },
  { type: 'firebolt', label: 'Firebolt', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:firebolt://{host}/{database}', 'com.firebolt.FireboltDriver') },
  { type: 'salesforce', label: 'Salesforce', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:salesforce://{host};') },
  { type: 'dataverse', label: 'Dataverse', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:dataverse://{host};') },
  { type: 'thoughtspot', label: 'ThoughtSpot', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:thoughtspot://{host}:{port}/{database}') },

  /* ── Analytics & big data ──────────────────────────────────────────────── */
  { type: 'hive', label: 'Apache Hive', group: 'Analytics & big data', port: 10000, ...jdbc('jdbc:hive2://{host}:{port}/{database}', 'org.apache.hive.jdbc.HiveDriver', 'hive') },
  // Impala speaks the HiveServer2 protocol, so the Hive driver reaches it.
  { type: 'impala', label: 'Apache Impala', group: 'Analytics & big data', port: 21050, ...jdbc('jdbc:hive2://{host}:{port}/{database};auth=noSasl', 'org.apache.hive.jdbc.HiveDriver', 'hive') },
  { type: 'hbase', label: 'Apache HBase (Phoenix)', group: 'Analytics & big data', port: 2181, ...jdbc('jdbc:phoenix:{host}:{port}', 'org.apache.phoenix.jdbc.PhoenixDriver', 'phoenix') },
  { type: 'ignite', label: 'Apache Ignite', group: 'Analytics & big data', port: 10800, ...jdbc('jdbc:ignite:thin://{host}:{port}/', 'org.apache.ignite.IgniteJdbcThinDriver', 'ignite') },
  { type: 'drill', label: 'Apache Drill', group: 'Analytics & big data', port: 2181, ...jdbc('jdbc:drill:zk={host}:{port}', 'org.apache.drill.jdbc.Driver', 'drill') },
  { type: 'druid', label: 'Apache Druid', group: 'Analytics & big data', port: 8082, ...jdbc('jdbc:avatica:remote:url=http://{host}:{port}/druid/v2/sql/avatica/', 'org.apache.calcite.avatica.remote.Driver', 'avatica') },
  { type: 'pinot', label: 'Apache Pinot', group: 'Analytics & big data', port: 8099, ...jdbc('jdbc:pinot://{host}:{port}', 'org.apache.pinot.client.PinotDriver', 'pinot') },
  { type: 'solr', label: 'Apache Solr', group: 'Analytics & big data', port: 8983, ...jdbc('jdbc:solr://{host}:{port}?collection={database}', 'org.apache.solr.client.solrj.io.sql.DriverImpl', 'solr') },
  { type: 'dremio', label: 'Dremio', group: 'Analytics & big data', port: 31010, ...jdbc('jdbc:dremio:direct={host}:{port}', 'com.dremio.jdbc.Driver') },
  { type: 'voltdb', label: 'VoltDB', group: 'Analytics & big data', port: 21212, ...jdbc('jdbc:voltdb://{host}:{port}', 'org.voltdb.jdbc.Driver', 'voltdb') },
  { type: 'teradata', label: 'Teradata', group: 'Analytics & big data', port: 1025, ...jdbc('jdbc:teradata://{host}/DATABASE={database}', 'com.teradata.jdbc.TeraDriver', 'teradata') },

  /* ── Embedded & file ───────────────────────────────────────────────────── */
  { type: 'sqlite', label: 'SQLite', group: 'Embedded & file', port: 0, support: 'native', kind: 'sqlite', dialect: 'sqlite', wire: 'file', fileBased: true },
  { type: 'duckdb', label: 'DuckDB', group: 'Embedded & file', port: 0, support: 'native', kind: 'duckdb', dialect: 'postgresql', wire: 'file', fileBased: true },
  { type: 'csvfiles', label: 'CSV files', group: 'Embedded & file', port: 0, ...jdbc('jdbc:relique:csv:{database}', 'org.relique.jdbc.csv.CsvDriver', 'csvjdbc') },

  /* -- More Postgres-wire engines --------------------------------------- */
  { type: 'materialize', label: 'Materialize', group: 'Analytics & big data', port: 6875, support: 'native', ...PG },
  { type: 'risingwave', label: 'RisingWave', group: 'Analytics & big data', port: 4566, support: 'native', ...PG },
  { type: 'cloudberry', label: 'Apache Cloudberry', group: 'Analytics & big data', port: 5432, support: 'native', ...PG },
  { type: 'greengage', label: 'Greengage', group: 'Analytics & big data', port: 5432, support: 'native', ...PG },
  { type: 'gaussdb', label: 'GaussDB', group: 'Relational', port: 8000, support: 'native', ...PG },
  { type: 'kingbase', label: 'Kingbase', group: 'Relational', port: 54321, support: 'native', ...PG },
  { type: 'fujitsu-postgres', label: 'Fujitsu Enterprise Postgres', group: 'Relational', port: 27500, support: 'native', ...PG },
  { type: 'aurora-dsql', label: 'Aurora DSQL', group: 'Relational', port: 5432, support: 'native', ...PG },
  { type: 'teiid', label: 'Teiid', group: 'Cloud warehouse', port: 35432, support: 'native', ...PG },
  { type: 'cloudsql', label: 'Google Cloud SQL', group: 'Cloud warehouse', port: 5432, support: 'native', ...PG },

  /* -- More MySQL-wire engines ------------------------------------------ */
  { type: 'oceanbase', label: 'OceanBase', group: 'Relational', port: 2881, support: 'native', ...MY },
  { type: 'starrocks', label: 'StarRocks', group: 'Analytics & big data', port: 9030, support: 'native', ...MY },
  { type: 'doris', label: 'Apache Doris', group: 'Analytics & big data', port: 9030, support: 'native', ...MY },
  { type: 'velodb', label: 'VeloDB', group: 'Analytics & big data', port: 9030, support: 'native', ...MY },
  { type: 'databend', label: 'Databend', group: 'Cloud warehouse', port: 3307, support: 'native', ...MY },

  /* -- More engines that reuse a bundled driver -------------------------- */
  // Babelfish answers the T-SQL wire protocol; that is the whole point of it.
  { type: 'babelfish', label: 'Babelfish for PostgreSQL', group: 'Relational', port: 1433, support: 'native', ...TDS },
  { type: 'ferretdb', label: 'FerretDB', group: 'NoSQL & document', port: 27017, support: 'native', kind: 'mongodb', dialect: 'mongodb', wire: 'mongodb', driver: 'mongodb' },
  { type: 'cosmosdb', label: 'Azure Cosmos DB (Mongo API)', group: 'NoSQL & document', port: 10255, support: 'native', kind: 'mongodb', dialect: 'mongodb', wire: 'mongodb', driver: 'mongodb' },
  { type: 'valkey', label: 'Valkey', group: 'NoSQL & document', port: 6379, support: 'native', kind: 'redis', dialect: 'redis', wire: 'redis' },
  { type: 'keyspaces', label: 'AWS Keyspaces', group: 'Cloud warehouse', port: 9142, support: 'native', kind: 'cassandra', dialect: 'cql', wire: 'cassandra' },
  { type: 'opensearch', label: 'OpenSearch', group: 'NoSQL & document', port: 9200, support: 'native', kind: 'elasticsearch', dialect: 'elasticsearch', wire: 'elasticsearch' },
  { type: 'opendistro-es', label: 'Open Distro Elasticsearch', group: 'NoSQL & document', port: 9200, support: 'native', kind: 'elasticsearch', dialect: 'elasticsearch', wire: 'elasticsearch' },
  // libSQL files are SQLite files - the bundled reader opens them unchanged.
  { type: 'libsql', label: 'libSQL', group: 'Embedded & file', port: 0, support: 'native', kind: 'sqlite', dialect: 'sqlite', wire: 'file', fileBased: true },
  // Oracle Autonomous is Oracle over TLS: the same driver, port 1522.
  { type: 'oracle-adw', label: 'Oracle Autonomous Data Warehouse', group: 'Cloud warehouse', port: 1522, support: 'native', kind: 'oracle', dialect: 'oracle', wire: 'oracle', driver: 'oracledb' },
  { type: 'oracle-atp', label: 'Oracle Autonomous Transaction Processing', group: 'Cloud warehouse', port: 1522, support: 'native', kind: 'oracle', dialect: 'oracle', wire: 'oracle', driver: 'oracledb' },
  { type: 'oracle-ajd', label: 'Oracle Autonomous JSON Database', group: 'Cloud warehouse', port: 1522, support: 'native', kind: 'oracle', dialect: 'oracle', wire: 'oracle', driver: 'oracledb' },

  /* -- More JDBC engines, jar on Maven Central --------------------------- */
  { type: 'presto', label: 'PrestoDB', group: 'Analytics & big data', port: 8080, ...jdbc('jdbc:presto://{host}:{port}/{database}', 'com.facebook.presto.jdbc.PrestoDriver', 'presto') },
  { type: 'spark-hive', label: 'Spark (Hive JDBC)', group: 'Analytics & big data', port: 10000, ...jdbc('jdbc:hive2://{host}:{port}/{database}', 'org.apache.hive.jdbc.HiveDriver', 'hive') },
  { type: 'kyuubi', label: 'Apache Kyuubi', group: 'Analytics & big data', port: 10009, ...jdbc('jdbc:hive2://{host}:{port}/{database}', 'org.apache.hive.jdbc.HiveDriver', 'hive') },
  { type: 'cloudera', label: 'Cloudera', group: 'Analytics & big data', port: 10000, ...jdbc('jdbc:hive2://{host}:{port}/{database}', 'org.apache.hive.jdbc.HiveDriver', 'hive') },
  { type: 'kylin', label: 'Apache Kylin', group: 'Analytics & big data', port: 7070, ...jdbc('jdbc:kylin://{host}:{port}/{database}', 'org.apache.kylin.jdbc.Driver', 'kylin') },
  { type: 'avatica', label: 'Apache Calcite Avatica', group: 'Analytics & big data', port: 8765, ...jdbc('jdbc:avatica:remote:url=http://{host}:{port}', 'org.apache.calcite.avatica.remote.Driver', 'avatica') },
  { type: 'h2gis', label: 'H2GIS', group: 'Embedded & file', port: 0, ...jdbc('jdbc:h2:file:{database}', 'org.h2.Driver', 'h2') },
  { type: 'flightsql', label: 'Arrow Flight SQL', group: 'Analytics & big data', port: 31337, ...jdbc('jdbc:arrow-flight-sql://{host}:{port}', 'org.apache.arrow.driver.jdbc.ArrowFlightJdbcDriver', 'flightsql') },
  { type: 'gizmosql', label: 'GizmoSQL', group: 'Analytics & big data', port: 31337, ...jdbc('jdbc:arrow-flight-sql://{host}:{port}', 'org.apache.arrow.driver.jdbc.ArrowFlightJdbcDriver', 'flightsql') },
  { type: 'virtuoso', label: 'Virtuoso', group: 'Relational', port: 1111, ...jdbc('jdbc:virtuoso://{host}:{port}', 'virtuoso.jdbc4.Driver') },
  { type: 'altibase', label: 'Altibase', group: 'Relational', port: 20300, ...jdbc('jdbc:Altibase://{host}:{port}/{database}', 'Altibase.jdbc.driver.AltibaseDriver') },
  { type: 'dameng', label: 'Dameng (DM8)', group: 'Relational', port: 5236, ...jdbc('jdbc:dm://{host}:{port}', 'dm.jdbc.driver.DmDriver', 'dameng') },
  { type: 'neptune', label: 'Amazon Neptune', group: 'Cloud warehouse', port: 8182, ...jdbc('jdbc:neptune:sparql://{host}:{port}', 'software.aws.neptune.NeptuneDriver') },

  /* -- More JDBC engines, vendor-hosted jar ------------------------------ */
  { type: 'netezza', label: 'IBM Netezza', group: 'Analytics & big data', port: 5480, ...jdbc('jdbc:netezza://{host}:{port}/{database}', 'org.netezza.Driver') },
  { type: 'iris', label: 'InterSystems IRIS', group: 'Relational', port: 1972, ...jdbc('jdbc:IRIS://{host}:{port}/{database}', 'com.intersystems.jdbc.IRISDriver') },
  { type: 'openedge', label: 'Progress OpenEdge', group: 'Relational', port: 20931, ...jdbc('jdbc:datadirect:openedge://{host}:{port};databaseName={database}', 'com.ddtek.jdbc.openedge.OpenEdgeDriver') },
  { type: 'sqream', label: 'SQream DB', group: 'Analytics & big data', port: 5000, ...jdbc('jdbc:Sqream://{host}:{port}/{database}', 'com.sqream.jdbc.SQDriver') },
  { type: 'heavydb', label: 'HeavyDB (OmniSci)', group: 'Analytics & big data', port: 6274, ...jdbc('jdbc:heavyai:{host}:{port}:{database}', 'ai.heavy.jdbc.HeavyAIDriver') },
  { type: 'ocient', label: 'Ocient', group: 'Analytics & big data', port: 4050, ...jdbc('jdbc:ocient://{host}:{port}/{database}', 'com.ocient.jdbc.JDBCDriver') },
  { type: 'denodo', label: 'Denodo', group: 'Cloud warehouse', port: 9999, ...jdbc('jdbc:vdb://{host}:{port}/{database}', 'com.denodo.vdp.jdbc.Driver') },
  { type: 'gbase8s', label: 'GBase 8s', group: 'Relational', port: 9088, ...jdbc('jdbc:gbasedbt-sqli://{host}:{port}/{database}', 'com.gbasedbt.jdbc.Driver') },
  { type: 'gemfirexd', label: 'GemFire XD', group: 'Analytics & big data', port: 1527, ...jdbc('jdbc:gemfirexd://{host}:{port}/', 'com.pivotal.gemfirexd.jdbc.ClientDriver') },
  { type: 'timeplus', label: 'Timeplus', group: 'Analytics & big data', port: 8463, ...jdbc('jdbc:timeplus://{host}:{port}/{database}', 'com.timeplus.jdbc.TimeplusDriver') },
  { type: 'jennifer', label: 'Jennifer APM', group: 'Analytics & big data', port: 7900, ...jdbc('jdbc:jennifer://{host}:{port}') },
  { type: 'couchdb', label: 'CouchDB', group: 'NoSQL & document', port: 5984, ...jdbc('jdbc:couchdb://{host}:{port}/{database}') },
  { type: 'etcd', label: 'etcd', group: 'NoSQL & document', port: 2379, ...jdbc('jdbc:etcd://{host}:{port}') },
  { type: 'bigtable', label: 'Google Bigtable', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:bigtable://{database}') },
  { type: 'firestore', label: 'Firestore', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:firestore://{database}') },
  { type: 'netsuite', label: 'Oracle NetSuite', group: 'Cloud warehouse', port: 1708, ...jdbc('jdbc:ns://{host}:{port};ServerDataSource=NetSuite.com', 'com.netsuite.jdbc.openaccess.OpenAccessDriver') },
  { type: 'salesforce-datacloud', label: 'Salesforce Data Cloud', group: 'Cloud warehouse', port: 443, ...jdbc('jdbc:salesforce-datacloud://{host}') },
  { type: 'raima', label: 'Raima', group: 'Embedded & file', port: 21553, ...jdbc('jdbc:raima:rdm://{host}:{port}/{database}', 'com.raima.rdm.jdbc.RDMDriver') },
  { type: 'wmi', label: 'Windows Management Instrumentation', group: 'Embedded & file', port: 0, ...jdbc('jdbc:wmi://{host}/root/cimv2') },

  /* ── The escape hatches ────────────────────────────────────────────────── */
  { type: 'odbc', label: 'ODBC (any driver)', group: 'Any driver', port: 0, support: 'anydriver', kind: 'odbc', dialect: 'standard', wire: 'odbc', dsnBased: true },
  { type: 'jdbc', label: 'JDBC (any driver)', group: 'Any driver', port: 0, support: 'anydriver', kind: 'jdbc', dialect: 'standard', wire: 'jdbc', jdbcBased: true },
];

/** Kinds whose query text is not SQL, so nothing can be wrapped around it. Their drivers page a table themselves. */
export const NOT_SQL = new Set(['mongodb', 'redis', 'elasticsearch', 'cassandra', 'neo4j', 'influxdb', 'prometheus', 'opentsdb', 'graphite']);

export const CATALOG_BY_TYPE = Object.fromEntries(CATALOG.map((e) => [e.type, e]));

/**
 * Add an engine a plug-in brings (server/plugins.js; the browser learns of them from
 * GET /api/plugins). The catalogue is shared, so it grows in place. Null if taken.
 */
export function addPluginEngine({ type, label, port = 0, fileBased = false }) {
  if (Object.hasOwn(CATALOG_BY_TYPE, type)) return null;
  const entry = { type, label, group: 'Plug-ins', port, support: 'plugin', kind: type, dialect: 'standard', wire: 'plugin', ...(fileBased ? { fileBased: true } : {}) };
  CATALOG.push(entry);
  CATALOG_BY_TYPE[type] = entry;
  return entry;
}

/** Group order for the picker — same order as the rows above. */
export const GROUP_ORDER = [...new Set(CATALOG.map((e) => e.group))];

/** One human sentence per tier, for the hint under the engine picker. */
export const SUPPORT_NOTE = {
  native: 'Connects with the bundled driver — nothing to install.',
  plugin: 'Comes from a plug-in on the server, which runs with the server’s own rights.',
  anydriver: 'The escape hatch: reaches any driver you already have installed.',
  driver: 'Needs Java and this database’s JDBC jar. Manage → Drivers downloads it for you.',
  byojar: 'Needs Java and this database’s JDBC jar from the vendor. The URL and driver class are filled in for you.',
};

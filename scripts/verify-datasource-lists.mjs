/**
 * verify-datasource-lists.mjs - prove every datasource named by DbSchema,
 * DBeaver and Valentina Studio resolves to an engine in our catalogue.
 *
 * The vendor lists are NOT typed into this file. They live verbatim in
 * docs/vendor-datasources/*.txt exactly as the owner supplied them, and this
 * script reads those files. That distinction is the whole point: a list typed
 * here from memory would pass while quietly omitting whatever the transcriber
 * forgot, which is a check that proves the transcription rather than the tool.
 *
 * Every line in those files must either map to a catalogue engine the server
 * can dispatch, or appear in EXCLUDED with a written reason.
 *
 *   node scripts/verify-datasource-lists.mjs
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG, CATALOG_BY_TYPE } from '../src/utils/engineCatalog.js';
import { ENGINES as SERVER_ENGINES } from '../server/drivers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIST_DIR = join(ROOT, 'docs', 'vendor-datasources');

/** Read one vendor file: skip blanks, '#' comments and '##' section headings. */
function readVendorList(file) {
  return readFileSync(join(LIST_DIR, file), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** vendor name -> our engine type. */
const MAP = {
  // ── shared across all three lists ────────────────────────────────────────
  'MySQL': 'mysql',
  'MariaDB': 'mariadb',
  'PostgreSQL': 'postgresql',
  'Microsoft SQL Server': 'mssql',
  'SqlServer': 'mssql',
  'Oracle': 'oracle',
  'SQLite': 'sqlite',
  'DuckDB': 'duckdb',
  'MongoDB': 'mongodb',
  'MongoDb': 'mongodb',

  // ── DbSchema: relational ─────────────────────────────────────────────────
  'Access': 'msaccess',
  'Aurora MySql': 'aurora-mysql',
  'Aurora PostgreSQL': 'aurora-postgresql',
  'AzureSQL': 'azuresql',
  'Cache': 'intersystems-cache',
  'Cockroach': 'cockroachdb',
  'CTreeAce': 'ctreeace',
  'CUBRID': 'cubrid',
  'DaffodilDb': 'daffodildb',
  'Db2': 'db2',
  'DBF, FoxPro and xBase': 'dbf',
  'Derby': 'derby',
  'DocumentDB': 'documentdb',
  'EnterpriseDB': 'enterprisedb',
  'Filemaker': 'filemaker',
  'Firebird': 'firebird',
  'FrontBase': 'frontbase',
  'Google AlloyDB': 'alloydb',
  'Greenplum': 'greenplum',
  'H2': 'h2',
  'HSql': 'hsqldb',
  'Informix': 'informix',
  'Ingres': 'ingres',
  'Interbase': 'interbase',
  'JDataStore': 'jdatastore',
  'MemSQL': 'memsql',
  'Mimer': 'mimer',
  'MonetDB': 'monetdb',
  'Neon': 'neon',
  'NuoDB': 'nuodb',
  'OrientDb': 'orientdb',
  'Pervasive': 'pervasive',
  'PlanetScale': 'planetscale',
  'PointBase': 'pointbase',
  'SAP Adaptive Server': 'sybase-ase',
  'SAP Hana': 'saphana',
  'SAP Max DB': 'sapmaxdb',
  'SingleStore': 'singlestore',
  'SnappyData': 'snappydata',
  'SQL Anywhere': 'sqlanywhere',
  'SqlBase': 'sqlbase',
  'Supabase': 'supabase',
  'Tibero': 'tibero',
  'TiDB': 'tidb',
  'TimescaleDB': 'timescaledb',
  'Transbase': 'transbase',
  'Xata': 'xata',
  'YugabyteDB': 'yugabytedb',

  // ── DbSchema: NoSQL / warehouse / analytics / embedded ───────────────────
  'Cassandra': 'cassandra',
  'Couchbase': 'couchbase',
  'CrateDB': 'cratedb',
  'DynamoDB': 'dynamodb',
  'Elasticsearch': 'elasticsearch',
  'Kafka': 'kafka',
  'MarkLogic': 'marklogic',
  'Neo4j': 'neo4j',
  'Redis': 'redis',
  'ScyllaDB': 'scylladb',
  'TarantoolDB': 'tarantool',
  'Amazon Athena': 'athena',
  'Amazon Timestream': 'timestream',
  'Azure Synapse': 'synapse',
  'ClickHouse': 'clickhouse',
  'Databricks': 'databricks',
  'Dataverse': 'dataverse',
  'Exasol': 'exasol',
  'Fabric Lakehouse': 'fabric-lakehouse',
  'Firebolt': 'firebolt',
  'GoogleBigQuery': 'bigquery',
  'GoogleCloudSpanner': 'spanner',
  'Hologres': 'hologres',
  'QuestDB': 'questdb',
  'Redshift': 'redshift',
  'Salesforce': 'salesforce',
  'Snowflake': 'snowflake',
  'Starburst': 'starburst',
  'ThoughtSpot': 'thoughtspot',
  'Trino': 'trino',
  'Vertica': 'vertica',
  'Yellowbrick': 'yellowbrick',
  'Apache Drill': 'drill',
  'Apache Druid': 'druid',
  'Apache Ignite': 'ignite',
  'Apache Pinot': 'pinot',
  'Apache Solr': 'solr',
  'Dremio': 'dremio',
  'HBase': 'hbase',
  'Hive': 'hive',
  'Impala': 'impala',
  'InfluxDB': 'influxdb',
  'VoltDB': 'voltdb',
  'CSV Files': 'csvfiles',
  'Teradata': 'teradata',

  // ── DBeaver-only names ───────────────────────────────────────────────────
  'DB2': 'db2',
  'SAP® MaxDB®': 'sapmaxdb',
  'Sybase®/SAP® ASE': 'sybase-ase',
  'Mimer SQL': 'mimer',
  'InterSystems Caché': 'intersystems-cache',
  'Babelfish': 'babelfish',
  'Virtuoso': 'virtuoso',
  'Apache Calcite Avatica': 'avatica',
  'Apache Kylin': 'kylin',
  'RisingWave': 'risingwave',
  'Denodo 8': 'denodo',
  'EDB': 'enterprisedb',
  'Google Cloud Spanner': 'spanner',
  'H2GIS': 'h2gis',
  'HSQLDB': 'hsqldb',
  'InterSystems IRIS': 'iris',
  'Monetdb': 'monetdb',
  'OceanBase': 'oceanbase',
  'HeavyDB (OmniSciDB)': 'heavydb',
  'Openedge': 'openedge',
  'Pervasive SQL': 'pervasive',
  'Salesforce Data Cloud': 'salesforce-datacloud',
  'SQream DB': 'sqream',
  'Fujitsu Enterprise Postgres': 'fujitsu-postgres',
  'Materialize': 'materialize',
  'Kafka (ksqlDB)': 'kafka',
  'Dameng (DM8)': 'dameng',
  'Altibase': 'altibase',
  'GaussDB': 'gaussdb',
  'Cloudberry': 'cloudberry',
  'GBase 8s': 'gbase8s',
  'Amazon Aurora DSQL': 'aurora-dsql',
  'Kingbase': 'kingbase',
  'Greengage': 'greengage',
  'GizmoSQL': 'gizmosql',
  'SAP® HANA®': 'saphana',
  'Netezza': 'netezza',
  'Azure Databricks': 'databricks',
  'Ocient': 'ocient',
  'PrestoDB': 'presto',
  'StarRocks': 'starrocks',
  'Jennifer': 'jennifer',
  'Microsoft Fabric': 'fabric-lakehouse',
  'Apache Arrow': 'flightsql',
  'VeloDB': 'velodb',
  'Timeplus': 'timeplus',
  'Apache Doris': 'doris',
  'CouchDB': 'couchdb',
  'FerretDB': 'ferretdb',
  'Azure Cosmos DB': 'cosmosdb',
  'AWS Athena': 'athena',
  'AWS Redshift': 'redshift',
  'AWS DynamoDB': 'dynamodb',
  'AWS Aurora': 'aurora-postgresql',
  'AWS DocumentDB': 'documentdb',
  'AWS Keyspaces': 'keyspaces',
  'AWS Timestream': 'timestream',
  'Google Bigtable': 'bigtable',
  'Google BigQuery': 'bigquery',
  'Amazon Neptune': 'neptune',
  'SQL Azure': 'azuresql',
  'Oracle NetSuite': 'netsuite',
  'Oracle Autonomous Data Warehouse': 'oracle-adw',
  'Oracle Autonomous Transaction Processing': 'oracle-atp',
  'Oracle Autonomous JSON Database': 'oracle-ajd',
  'Cloud SQL': 'cloudsql',
  'AlloyDB': 'alloydb',
  'Firestore': 'firestore',
  'Databend': 'databend',
  'Teiid': 'teiid',
  'Apache Hive': 'hive',
  'Spark Hive': 'spark-hive',
  'Apache Phoenix': 'hbase',
  'Apache Impala': 'impala',
  'Gemfire XD': 'gemfirexd',
  'Apache Kyuubi': 'kyuubi',
  'Cloudera': 'cloudera',
  'CockroachDB': 'cockroachdb',
  'Apache Cassandra': 'cassandra',
  'Valkey': 'valkey',
  'etcd': 'etcd',
  'Timescale': 'timescaledb',
  'Machbase': 'machbase',
  'TDengine': 'tdengine',
  'TimechoDB': 'iotdb',
  'DolphinDB': 'dolphindb',
  'GreptimeDB': 'greptimedb',
  'OrientDB': 'orientdb',
  'Solr': 'solr',
  'OpenSearch': 'opensearch',
  'Open Distro ElasticSearch': 'opendistro-es',
  'Apache Derby / Java DB': 'derby',
  'Microsoft Access': 'msaccess',
  'libSQL': 'libsql',
  'Windows Management Instrumentation': 'wmi',
  'DBF': 'dbf',
  'Raima': 'raima',
  'CSV': 'csvfiles',

  // ── Valentina datasources ──
  // Valentina writes a minimum version into the datasource name, and DbSchema
  // uses its own capitalisation. These are the same engines under a different
  // spelling, which is exactly the kind of gap a hand-typed list hides.
  'MS SQL Server 2000+': 'mssql',
  'MySQL 5.0.6+': 'mysql',
  'PostgreSQL 8.4+': 'postgresql',
  'SQLite File 3.0.7+': 'sqlite',
  'ODBC (Excel, Access, etc)': 'odbc',
  'MariaDb': 'mariadb',
  'MySql': 'mysql',
  'MS Azure': 'azuresql',
};

/**
 * Named by a vendor but deliberately not an engine here. Each needs a reason.
 * Dropping a database is an edit to this list, never a silent omission.
 */
const EXCLUDED = {
  'ValentinaDB File (2.X-14.X with conversion)': 'Proprietary Valentina file format; no public driver or wire protocol.',
  'Valentina Server: DuckDB Server': 'Proprietary Valentina server; no public protocol. The underlying DuckDB is supported directly.',
  'Valentina Server: SQLite Server (3.0.7+)': 'Proprietary Valentina server; SQLite itself is supported directly.',
  'Valentina Server: ValentinaDB Server (2.X-14.X with conversion)': 'Proprietary Valentina server; no public protocol.',
  'Parquet': 'A file format, not a connection. Read and written as data (grid and SQL-result export); DuckDB queries Parquet files directly.',
  'DDL': 'DBeaver’s virtual driver that reads .sql files. Covered by Reverse Engineer, which imports structure from raw SQL without a server.',
};

const vendorFiles = readdirSync(LIST_DIR).filter((f) => f.endsWith('.txt')).sort();
if (vendorFiles.length === 0) {
  process.stdout.write(`no vendor lists found in ${LIST_DIR}\n`);
  process.exit(1);
}

const problems = [];
const resolvedTypes = new Set();
const seenNames = new Set();
let totalNames = 0;
const perFile = [];

for (const file of vendorFiles) {
  const names = readVendorList(file);
  totalNames += names.length;
  let mapped = 0;
  let excluded = 0;

  for (const name of names) {
    seenNames.add(name);

    if (Object.prototype.hasOwnProperty.call(EXCLUDED, name)) { excluded += 1; continue; }

    const type = MAP[name];
    if (!type) {
      problems.push(`${file}: "${name}" is neither mapped to an engine nor excluded`);
      continue;
    }
    const entry = CATALOG_BY_TYPE[type];
    if (!entry) { problems.push(`${file}: "${name}" -> "${type}" is not in the catalogue`); continue; }
    if (!SERVER_ENGINES[type]) { problems.push(`${file}: "${name}" -> "${type}" has no server dispatch`); continue; }
    if (!entry.kind || !entry.support) { problems.push(`${file}: "${name}" -> "${type}" is an incomplete row`); continue; }

    resolvedTypes.add(type);
    mapped += 1;
  }
  perFile.push({ file, listed: names.length, mapped, excluded });
}

for (const [name, reason] of Object.entries(EXCLUDED)) {
  if (!reason || !reason.trim()) problems.push(`excluded "${name}" has no reason`);
  if (MAP[name]) problems.push(`"${name}" is both mapped and excluded`);
  if (!seenNames.has(name)) problems.push(`excluded "${name}" is not in any vendor list`);
}

// A mapping for a name no vendor actually lists is dead weight that makes the
// coverage look broader than it is.
for (const name of Object.keys(MAP)) {
  if (!seenNames.has(name)) problems.push(`MAP has "${name}", which no vendor list mentions`);
}

for (const { file, listed, mapped, excluded } of perFile) {
  process.stdout.write(
    `${file.padEnd(16)} ${String(listed).padStart(4)} listed  ${String(mapped).padStart(4)} covered  ${String(excluded).padStart(2)} excluded\n`,
  );
}

process.stdout.write(`\ntotal names listed : ${totalNames}\n`);
process.stdout.write(`distinct names     : ${seenNames.size}\n`);
process.stdout.write(`distinct engines   : ${resolvedTypes.size} of ${CATALOG.length} in the catalogue\n`);
process.stdout.write('exclusions, with reasons:\n');
for (const [name, reason] of Object.entries(EXCLUDED)) {
  process.stdout.write(`  - ${name}: ${reason}\n`);
}

if (problems.length) {
  process.stdout.write(`\nUNCOVERED (${problems.length}):\n`);
  for (const problem of problems) process.stdout.write(`  ${problem}\n`);
  process.exit(1);
}

process.stdout.write('\ndatasource list verification passed\n');

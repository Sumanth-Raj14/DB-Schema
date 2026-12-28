/**
 * jdbcCatalog.js — known JDBC drivers, and fetching them from Maven Central.
 *
 * JDBC connections already worked, but only if you found the driver jar
 * yourself, knew its driver class, and knew the URL syntax for that database.
 * That is the difference between "supports 100+ databases" as a slogan and as a
 * feature: DBeaver ships a driver manager that downloads the jar for you.
 *
 * This is that. The catalogue is data — coordinates, driver class, URL template
 * — and the downloader is a plain HTTPS GET of a Maven artifact, checked and
 * written to a local drivers directory.
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

/** Where downloaded jars live. Overridable so tests never touch the real one. */
export function driversDir(root = process.cwd()) {
  return process.env.JDBC_DRIVERS_DIR
    ? resolve(process.env.JDBC_DRIVERS_DIR)
    : join(resolve(root), 'data', 'jdbc-drivers');
}

const MAVEN = 'https://repo1.maven.org/maven2';

/**
 * The catalogue. `url` is a template with {host} {port} {database} placeholders,
 * so the UI can build a working URL instead of making the user learn each
 * vendor's syntax. `port` is the vendor default.
 *
 * Versions are pinned: "latest" would make a connection that worked yesterday
 * fail today, and a driver jar is not something to silently upgrade underneath
 * a user's production connection.
 */
export const JDBC_CATALOG = [
  {
    id: 'postgresql', name: 'PostgreSQL', group: 'org.postgresql', artifact: 'postgresql',
    version: '42.7.3', driverClass: 'org.postgresql.Driver', port: 5432,
    url: 'jdbc:postgresql://{host}:{port}/{database}',
  },
  {
    id: 'mysql', name: 'MySQL', group: 'com.mysql', artifact: 'mysql-connector-j',
    version: '8.4.0', driverClass: 'com.mysql.cj.jdbc.Driver', port: 3306,
    url: 'jdbc:mysql://{host}:{port}/{database}',
  },
  {
    id: 'mariadb', name: 'MariaDB', group: 'org.mariadb.jdbc', artifact: 'mariadb-java-client',
    version: '3.4.0', driverClass: 'org.mariadb.jdbc.Driver', port: 3306,
    url: 'jdbc:mariadb://{host}:{port}/{database}',
  },
  {
    id: 'mssql', name: 'Microsoft SQL Server', group: 'com.microsoft.sqlserver', artifact: 'mssql-jdbc',
    version: '12.6.1.jre11', driverClass: 'com.microsoft.sqlserver.jdbc.SQLServerDriver', port: 1433,
    url: 'jdbc:sqlserver://{host}:{port};databaseName={database};encrypt=false',
  },
  {
    id: 'h2', name: 'H2', group: 'com.h2database', artifact: 'h2',
    version: '2.2.224', driverClass: 'org.h2.Driver', port: 0,
    url: 'jdbc:h2:file:{database}',
  },
  {
    id: 'sqlite', name: 'SQLite (JDBC)', group: 'org.xerial', artifact: 'sqlite-jdbc',
    version: '3.45.3.0', driverClass: 'org.sqlite.JDBC', port: 0,
    url: 'jdbc:sqlite:{database}',
  },
  {
    id: 'db2', name: 'IBM Db2', group: 'com.ibm.db2', artifact: 'jcc',
    version: '11.5.9.0', driverClass: 'com.ibm.db2.jcc.DB2Driver', port: 50000,
    url: 'jdbc:db2://{host}:{port}/{database}',
  },
  {
    id: 'derby', name: 'Apache Derby', group: 'org.apache.derby', artifact: 'derbyclient',
    version: '10.17.1.0', driverClass: 'org.apache.derby.jdbc.ClientDriver', port: 1527,
    url: 'jdbc:derby://{host}:{port}/{database}',
  },
  {
    id: 'hsqldb', name: 'HSQLDB', group: 'org.hsqldb', artifact: 'hsqldb',
    version: '2.7.2', driverClass: 'org.hsqldb.jdbc.JDBCDriver', port: 9001,
    url: 'jdbc:hsqldb:hsql://{host}:{port}/{database}',
  },
  {
    id: 'clickhouse', name: 'ClickHouse', group: 'com.clickhouse', artifact: 'clickhouse-jdbc',
    version: '0.6.0', driverClass: 'com.clickhouse.jdbc.ClickHouseDriver', port: 8123,
    url: 'jdbc:clickhouse://{host}:{port}/{database}',
  },
  {
    id: 'trino', name: 'Trino', group: 'io.trino', artifact: 'trino-jdbc',
    version: '447', driverClass: 'io.trino.jdbc.TrinoDriver', port: 8080,
    url: 'jdbc:trino://{host}:{port}/{database}',
  },
  {
    id: 'presto', name: 'Presto', group: 'com.facebook.presto', artifact: 'presto-jdbc',
    version: '0.288', driverClass: 'com.facebook.presto.jdbc.PrestoDriver', port: 8080,
    url: 'jdbc:presto://{host}:{port}/{database}',
  },
  {
    id: 'hive', name: 'Apache Hive', group: 'org.apache.hive', artifact: 'hive-jdbc',
    version: '4.0.0', driverClass: 'org.apache.hive.jdbc.HiveDriver', port: 10000,
    url: 'jdbc:hive2://{host}:{port}/{database}',
  },
  {
    id: 'phoenix', name: 'Apache Phoenix', group: 'org.apache.phoenix', artifact: 'phoenix-client-hbase-2.5',
    version: '5.1.3', driverClass: 'org.apache.phoenix.jdbc.PhoenixDriver', port: 2181,
    url: 'jdbc:phoenix:{host}:{port}',
  },
  {
    id: 'ignite', name: 'Apache Ignite', group: 'org.apache.ignite', artifact: 'ignite-core',
    version: '2.16.0', driverClass: 'org.apache.ignite.IgniteJdbcThinDriver', port: 10800,
    url: 'jdbc:ignite:thin://{host}:{port}/',
  },
  {
    id: 'firebird', name: 'Firebird', group: 'org.firebirdsql.jdbc', artifact: 'jaybird',
    version: '5.0.4.java11', driverClass: 'org.firebirdsql.jdbc.FBDriver', port: 3050,
    url: 'jdbc:firebirdsql://{host}:{port}/{database}',
  },
  {
    id: 'informix', name: 'IBM Informix', group: 'com.ibm.informix', artifact: 'jdbc',
    version: '4.50.10', driverClass: 'com.informix.jdbc.IfxDriver', port: 9088,
    url: 'jdbc:informix-sqli://{host}:{port}/{database}:INFORMIXSERVER=server',
  },
  {
    id: 'teradata', name: 'Teradata', group: 'com.teradata.jdbc', artifact: 'terajdbc',
    version: '20.00.00.16', driverClass: 'com.teradata.jdbc.TeraDriver', port: 1025,
    url: 'jdbc:teradata://{host}/DATABASE={database}',
  },
  {
    id: 'vertica', name: 'Vertica', group: 'com.vertica.jdbc', artifact: 'vertica-jdbc',
    version: '24.4.0-0', driverClass: 'com.vertica.jdbc.Driver', port: 5433,
    url: 'jdbc:vertica://{host}:{port}/{database}',
  },
  {
    id: 'snowflake', name: 'Snowflake (JDBC)', group: 'net.snowflake', artifact: 'snowflake-jdbc',
    version: '3.16.1', driverClass: 'net.snowflake.client.jdbc.SnowflakeDriver', port: 443,
    url: 'jdbc:snowflake://{host}/?db={database}',
  },
  {
    id: 'cassandra', name: 'Cassandra (JDBC wrapper)', group: 'com.ing.data', artifact: 'cassandra-jdbc-wrapper',
    version: '4.11.1', driverClass: 'com.ing.data.cassandra.jdbc.CassandraDriver', port: 9042,
    url: 'jdbc:cassandra://{host}:{port}/{database}',
  },
  {
    id: 'duckdb', name: 'DuckDB (JDBC)', group: 'org.duckdb', artifact: 'duckdb_jdbc',
    version: '1.0.0', driverClass: 'org.duckdb.DuckDBDriver', port: 0,
    url: 'jdbc:duckdb:{database}',
  },
  // Added with the engine catalogue: every database in engineCatalog.js marked
  // support:'driver' names one of these ids, so picking it in the connection
  // form offers a one-click download instead of a hunt for the jar.
  {
    id: 'oracle', name: 'Oracle', group: 'com.oracle.database.jdbc', artifact: 'ojdbc11',
    version: '23.4.0.24.05', driverClass: 'oracle.jdbc.OracleDriver', port: 1521,
    url: 'jdbc:oracle:thin:@{host}:{port}/{database}',
  },
  {
    id: 'saphana', name: 'SAP HANA', group: 'com.sap.cloud.db.jdbc', artifact: 'ngdbc',
    version: '2.20.11', driverClass: 'com.sap.db.jdbc.Driver', port: 39015,
    url: 'jdbc:sap://{host}:{port}/?databaseName={database}',
  },
  {
    id: 'nuodb', name: 'NuoDB', group: 'com.nuodb.jdbc', artifact: 'nuodb-jdbc',
    version: '24.0.0', driverClass: 'com.nuodb.jdbc.Driver', port: 48004,
    url: 'jdbc:com.nuodb://{host}:{port}/{database}',
  },
  {
    id: 'orientdb', name: 'OrientDB', group: 'com.orientechnologies', artifact: 'orientdb-jdbc',
    version: '3.2.29', driverClass: 'com.orientechnologies.orient.jdbc.OrientJdbcDriver', port: 2424,
    url: 'jdbc:orient:remote:{host}/{database}',
  },
  {
    id: 'ucanaccess', name: 'Microsoft Access (UCanAccess)', group: 'net.sf.ucanaccess', artifact: 'ucanaccess',
    version: '5.0.1', driverClass: 'net.ucanaccess.jdbc.UcanaccessDriver', port: 0,
    url: 'jdbc:ucanaccess://{database}',
  },
  {
    id: 'exasol', name: 'Exasol', group: 'com.exasol', artifact: 'exasol-jdbc',
    version: '24.1.0', driverClass: 'com.exasol.jdbc.EXADriver', port: 8563,
    url: 'jdbc:exa:{host}:{port}',
  },
  {
    id: 'spanner', name: 'Google Cloud Spanner', group: 'com.google.cloud', artifact: 'google-cloud-spanner-jdbc',
    version: '2.19.0', driverClass: 'com.google.cloud.spanner.jdbc.JdbcDriver', port: 443,
    url: 'jdbc:cloudspanner:/projects/{database}',
  },
  {
    id: 'drill', name: 'Apache Drill', group: 'org.apache.drill.exec', artifact: 'drill-jdbc-all',
    version: '1.21.1', driverClass: 'org.apache.drill.jdbc.Driver', port: 2181,
    url: 'jdbc:drill:zk={host}:{port}',
  },
  {
    id: 'avatica', name: 'Apache Druid (Avatica)', group: 'org.apache.calcite.avatica', artifact: 'avatica-core',
    version: '1.25.0', driverClass: 'org.apache.calcite.avatica.remote.Driver', port: 8082,
    url: 'jdbc:avatica:remote:url=http://{host}:{port}/druid/v2/sql/avatica/',
  },
  {
    id: 'pinot', name: 'Apache Pinot', group: 'org.apache.pinot', artifact: 'pinot-jdbc-client',
    version: '1.1.0', driverClass: 'org.apache.pinot.client.PinotDriver', port: 8099,
    url: 'jdbc:pinot://{host}:{port}',
  },
  {
    id: 'solr', name: 'Apache Solr', group: 'org.apache.solr', artifact: 'solr-solrj',
    version: '9.6.1', driverClass: 'org.apache.solr.client.solrj.io.sql.DriverImpl', port: 8983,
    url: 'jdbc:solr://{host}:{port}?collection={database}',
  },
  {
    id: 'voltdb', name: 'VoltDB', group: 'org.voltdb', artifact: 'voltdbclient',
    version: '13.1.1', driverClass: 'org.voltdb.jdbc.Driver', port: 21212,
    url: 'jdbc:voltdb://{host}:{port}',
  },
  {
    id: 'csvjdbc', name: 'CSV files', group: 'net.sourceforge.csvjdbc', artifact: 'csvjdbc',
    version: '1.0.42', driverClass: 'org.relique.jdbc.csv.CsvDriver', port: 0,
    url: 'jdbc:relique:csv:{database}',
  },
  {
    id: 'kylin', name: 'Apache Kylin', group: 'org.apache.kylin', artifact: 'kylin-jdbc',
    version: '4.0.1', driverClass: 'org.apache.kylin.jdbc.Driver', port: 7070,
    url: 'jdbc:kylin://{host}:{port}/{database}',
  },
  {
    id: 'iotdb', name: 'Apache IoTDB', group: 'org.apache.iotdb', artifact: 'iotdb-jdbc',
    version: '1.3.2', driverClass: 'org.apache.iotdb.jdbc.IoTDBDriver', port: 6667,
    url: 'jdbc:iotdb://{host}:{port}/',
  },
  {
    id: 'tdengine', name: 'TDengine', group: 'com.taosdata.jdbc', artifact: 'taos-jdbcdriver',
    version: '3.2.11', driverClass: 'com.taosdata.jdbc.rs.RestfulDriver', port: 6041,
    url: 'jdbc:TAOS-RS://{host}:{port}/{database}',
  },
  {
    id: 'griddb', name: 'GridDB', group: 'com.github.griddb', artifact: 'gridstore-jdbc',
    version: '5.9.0', driverClass: 'com.toshiba.mwcloud.gs.sql.Driver', port: 20001,
    url: 'jdbc:gs://{host}:{port}/{database}',
  },
  {
    id: 'flightsql', name: 'Arrow Flight SQL', group: 'org.apache.arrow', artifact: 'flight-sql-jdbc-driver',
    version: '17.0.0', driverClass: 'org.apache.arrow.driver.jdbc.ArrowFlightJdbcDriver', port: 31337,
    url: 'jdbc:arrow-flight-sql://{host}:{port}',
  },
  {
    id: 'dameng', name: 'Dameng (DM8)', group: 'com.dameng', artifact: 'DmJdbcDriver18',
    version: '8.1.3.62', driverClass: 'dm.jdbc.driver.DmDriver', port: 5236,
    url: 'jdbc:dm://{host}:{port}',
  },
];

export const CATALOG_BY_ID = Object.fromEntries(JDBC_CATALOG.map((d) => [d.id, d]));

/** Maven Central URL for an entry's jar. */
export function mavenUrl(entry) {
  const path = String(entry.group).replace(/\./g, '/');
  return `${MAVEN}/${path}/${entry.artifact}/${entry.version}/${entry.artifact}-${entry.version}.jar`;
}

/** The filename a downloaded jar gets locally. */
export function jarName(entry) {
  return `${entry.artifact}-${entry.version}.jar`;
}

/**
 * Fill a URL template. Missing pieces are left as the literal placeholder so the
 * user can see what still needs filling in, rather than getting "undefined" —
 * which looks like a working URL and fails confusingly.
 */
export function buildJdbcUrl(entry, { host = '', port = '', database = '' } = {}) {
  if (!entry?.url) return '';
  return entry.url
    .replace('{host}', host || '{host}')
    .replace('{port}', String(port || entry.port || '') || '{port}')
    .replace('{database}', database || '{database}');
}

/** Which catalogue entries are already downloaded. */
export function installedDrivers(root = process.cwd()) {
  const dir = driversDir(root);
  if (!existsSync(dir)) return [];
  const files = new Set(readdirSync(dir).filter((f) => f.endsWith('.jar')));
  return JDBC_CATALOG
    .filter((e) => files.has(jarName(e)))
    .map((e) => ({ id: e.id, jar: join(dir, jarName(e)), size: statSync(join(dir, jarName(e))).size }));
}

/**
 * Download one driver jar.
 *
 * Written to a .part file and renamed only on success, so an interrupted
 * download cannot leave a truncated jar that then fails at connect time with an
 * incomprehensible ClassNotFoundException.
 */
export async function downloadDriver(id, { root = process.cwd(), fetchImpl = fetch } = {}) {
  const entry = CATALOG_BY_ID[id];
  if (!entry) throw new Error(`Unknown driver "${id}".`);

  const dir = driversDir(root);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, jarName(entry));
  if (existsSync(target)) return { id, jar: target, alreadyPresent: true, size: statSync(target).size };

  const url = mavenUrl(entry);
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`Could not download ${entry.name} from Maven Central (HTTP ${res.status}). ${
      res.status === 404
        ? 'The pinned version may have been removed — the coordinates are in server/jdbcCatalog.js.'
        : 'Check network access to repo1.maven.org.'}`);
  }

  const part = `${target}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
    const { renameSync } = await import('node:fs');
    renameSync(part, target);
  } catch (err) {
    try { if (existsSync(part)) unlinkSync(part); } catch { /* best effort */ }
    throw err;
  }

  const size = statSync(target).size;
  // A jar is a zip: it starts with "PK". An HTML error page saved as a .jar is
  // the classic failure here, and it only shows up much later as a JVM error.
  const { openSync, readSync, closeSync } = await import('node:fs');
  const fd = openSync(target, 'r');
  const head = Buffer.alloc(2);
  readSync(fd, head, 0, 2, 0);
  closeSync(fd);
  if (head.toString('latin1') !== 'PK') {
    unlinkSync(target);
    throw new Error(`What came back from Maven Central was not a jar (${size} bytes). The download was discarded.`);
  }

  return { id, jar: target, alreadyPresent: false, size };
}

/** Remove a downloaded jar. */
export function removeDriver(id, root = process.cwd()) {
  const entry = CATALOG_BY_ID[id];
  if (!entry) throw new Error(`Unknown driver "${id}".`);
  const target = join(driversDir(root), jarName(entry));
  if (!existsSync(target)) return { id, removed: false };
  unlinkSync(target);
  return { id, removed: true };
}

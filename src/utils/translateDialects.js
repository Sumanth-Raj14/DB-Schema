/**
 * Which language each engine in the catalogue speaks, for translating queries.
 *
 * Three kinds: engines the translator has a dialect for, engines that take
 * general SQL ('generic'), and engines that take no SQL at all. For those,
 * server/translateOther.js has a reader and a writer for each language here.
 * Used by the Translate window and by the server.
 */
import { CATALOG_BY_TYPE } from './engineCatalog.js';

// Engines named differently here than in the translator, or nearest to one of its dialects.
const AS = {
  azuresql: 'tsql', mssql: 'tsql', synapse: 'fabric', 'fabric-lakehouse': 'fabric', babelfish: 'tsql',
  memsql: 'singlestore', velodb: 'doris', saphana: 'hana', starburst: 'trino', impala: 'hive', cloudera: 'hive',
  'spark-hive': 'spark', kyuubi: 'spark', gizmosql: 'duckdb', h2gis: 'postgresql', h2: 'postgresql',
};
const OWN = new Set('snowflake bigquery databricks redshift duckdb clickhouse trino presto athena hive teradata vertica exasol druid solr drill dremio tidb singlestore starrocks doris cockroachdb materialize risingwave oracle sqlite mysql postgresql'.split(' '));

/** What a query looks like in the editor for engines without SQL. */
const NOT_SQL_FORMS = {
  mongodb: 'one MongoDB shell-style call such as db.orders.find({"total": {"$gt": 5}}).limit(20) or db.orders.aggregate([...]), with every key in double quotes and no JavaScript',
  redis: 'one Redis command per line, such as SCAN user:* or HGETALL user:1',
  elasticsearch: 'one JSON search body with the index inside it, such as {"index":"logs","query":{"match_all":{}},"size":20}',
  cql: 'CQL (Cassandra Query Language)',
  cypher: 'Cypher (Neo4j)',
  influxql: 'InfluxQL',
  promql: 'one PromQL expression',
  opentsdb: 'one OpenTSDB metric query such as sum:1m-avg:cpu.load{host=*}',
  graphite: 'one Graphite target such as summarize(servers.*.cpu, "1h", "avg")',
};

/** Engines whose translations were run on a real server and compared. */
const RAN = new Set(['postgresql', 'mysql', 'mssql', 'sqlite', 'duckdb', 'mongodb', 'elasticsearch', 'opensearch', 'neo4j', 'influxdb', 'cassandra', 'prometheus', 'victoriametrics', 'redis', 'graphite', 'opentsdb']);

/**
 * @returns {{dialect?: string, form?: string, type?: string, language?: string, ran: boolean} | undefined}
 *   `dialect` for SQL engines, `form` and `language` for the others, nothing for an unknown type
 */
export function dialectOf(type) {
  const engine = CATALOG_BY_TYPE[type];
  if (!engine) return undefined;
  const form = NOT_SQL_FORMS[engine.dialect];
  if (form) return { form, type, language: engine.dialect, ran: RAN.has(type) };
  const dialect = AS[type] ?? (OWN.has(type) ? type : OWN.has(engine.dialect) ? engine.dialect : engine.dialect === 'mssql' ? 'tsql' : 'generic');
  return { dialect, ran: RAN.has(type) };
}

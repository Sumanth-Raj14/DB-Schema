// Supported database engines for the connection UI.
//
// Derived from src/utils/engineCatalog.js, which the server reads too — this
// list and the server's dispatcher used to be maintained by hand and had to
// agree, and an engine in one but not the other is a picker entry that cannot
// connect. `wire` notes the underlying protocol so the UI can show a
// compatibility hint; `fileBased` engines use a filepath instead of host/port.
// Extension included: the server imports this graph under plain Node ESM,
// which does not resolve extensionless paths the way Vite does.
import { CATALOG, CATALOG_BY_TYPE, GROUP_ORDER, SUPPORT_NOTE, NOT_SQL, addPluginEngine } from './engineCatalog.js';

const toEngine = (e) => ({
  type: e.type,
  label: e.label,
  defaultPort: e.port,
  wire: e.wire,
  group: e.group,
  support: e.support,
  ...(e.fileBased ? { fileBased: true } : {}),
  ...(e.dsnBased ? { dsnBased: true } : {}),
  ...(e.jdbcBased ? { jdbcBased: true } : {}),
  ...(e.cloud ? { cloud: true } : {}),
  ...(e.jdbcUrl ? { jdbcUrl: e.jdbcUrl } : {}),
  ...(e.jdbcDriver ? { jdbcDriver: e.jdbcDriver } : {}),
  ...(e.driverId ? { driverId: e.driverId } : {}),
});

export const ENGINES = CATALOG.map(toEngine);

export const ENGINE_LABELS = Object.fromEntries(ENGINES.map(e => [e.type, e.label]));
export const ENGINE_BY_TYPE = Object.fromEntries(ENGINES.map(e => [e.type, e]));
export const defaultPortFor = (type) => (ENGINE_BY_TYPE[type]?.defaultPort ?? 0);
export const isFileBased = (type) => !!ENGINE_BY_TYPE[type]?.fileBased;

/** Picker groups, in catalogue order — no second hand-kept list to drift. */
export const ENGINE_GROUPS = GROUP_ORDER.map((label) => ({
  label,
  types: CATALOG.filter((e) => e.group === label).map((e) => e.type),
}));

/** The plug-in engines the server reports, added to every list here. */
export function addPluginEngines(list) {
  for (const plugin of list) {
    const e = addPluginEngine(plugin);
    if (!e) continue;
    const engine = toEngine(e);
    ENGINES.push(engine);
    ENGINE_LABELS[e.type] = e.label;
    ENGINE_BY_TYPE[e.type] = engine;
    let group = ENGINE_GROUPS.find((g) => g.label === e.group);
    if (!group) ENGINE_GROUPS.push(group = { label: e.group, types: [] });
    group.types.push(e.type);
  }
}

export { SUPPORT_NOTE, CATALOG_BY_TYPE, NOT_SQL };

/** How many engines connect with no extra install — the honest headline number. */
export const NATIVE_COUNT = CATALOG.filter((e) => e.support === 'native').length;

/* ── Connection-card chips ──────────────────────────────────────────────────
 * DataGrip-style short codes. These were a hand-written map, which meant every
 * engine added without an entry rendered a blank chip; with 160+ engines that
 * map is the drift problem again, so the code is derived and the map holds only
 * the ones where the derivation would read worse than a known abbreviation. */
const CHIP_OVERRIDE = {
  postgresql: 'PG', mysql: 'MY', mariadb: 'MARIA', mssql: 'MSSQL', sqlite: 'LITE',
  cockroachdb: 'CRDB', yugabytedb: 'YB', timescaledb: 'TSDB', redshift: 'RS',
  'aurora-postgresql': 'APG', 'aurora-mysql': 'AMY', 'aurora-dsql': 'DSQL', synapse: 'SYN',
  oracle: 'ORA', mongodb: 'MONGO', snowflake: 'SNOW', bigquery: 'BQ', databricks: 'DBX',
  duckdb: 'DUCK', odbc: 'ODBC', jdbc: 'JDBC',
  redis: 'REDIS', elasticsearch: 'ES', cassandra: 'CQL', neo4j: 'NEO4J',
  'oracle-adw': 'ADW', 'oracle-atp': 'ATP', 'oracle-ajd': 'AJD',
  'intersystems-cache': 'CACHE', 'fabric-lakehouse': 'FABRC', 'salesforce-datacloud': 'SFDC',
  'opendistro-es': 'ODES', 'spark-hive': 'SPARK', 'fujitsu-postgres': 'FEPG',
  documentdb: 'DOCDB', clickhouse: 'CLICK',
  prometheus: 'PROM', victoriametrics: 'VM', opentsdb: 'OTSDB', influxdb: 'INFLX',
};

// A leading vendor word carries no information once the chip is five letters:
// "Apache Doris" and "Apache Drill" would both read APACH.
const VENDOR_PREFIX = /^(apache|amazon|aws|google|microsoft|ibm|sap|azure|oracle|progress|intersystems)\s+/i;

/** Short code for an engine's connection chip — never blank. */
export function chipCode(type) {
  if (CHIP_OVERRIDE[type]) return CHIP_OVERRIDE[type];
  const label = ENGINE_BY_TYPE[type]?.label || type;
  const core = label.replace(VENDOR_PREFIX, '') || label;
  const code = core.replace(/[^a-z0-9]/gi, '').slice(0, 5).toUpperCase();
  return code || String(type).replace(/[^a-z0-9]/gi, '').slice(0, 5).toUpperCase() || 'DB';
}

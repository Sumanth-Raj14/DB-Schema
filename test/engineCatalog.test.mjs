import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, CATALOG_BY_TYPE, GROUP_ORDER, SUPPORT_NOTE } from '../src/utils/engineCatalog.js';
import { ENGINES as UI_ENGINES, ENGINE_GROUPS, NATIVE_COUNT } from '../src/utils/engines.js';
import { ENGINES as SERVER_ENGINES, resolveKind } from '../server/drivers.js';
import { JDBC_CATALOG, CATALOG_BY_ID } from '../server/jdbcCatalog.js';
import { jdbcConfig, fillJdbcUrl } from '../server/drivers/jdbc.js';

// The picker and the server's dispatcher were two hand-kept lists that had to
// agree. They are one list now; these are the ways that could still go wrong.

test('every engine the UI offers, the server can dispatch', () => {
  for (const e of UI_ENGINES) {
    assert.ok(SERVER_ENGINES[e.type], `server has no entry for "${e.type}"`);
    assert.equal(SERVER_ENGINES[e.type].label, e.label);
    assert.equal(SERVER_ENGINES[e.type].defaultPort, e.defaultPort);
  }
  assert.equal(Object.keys(SERVER_ENGINES).length, UI_ENGINES.length);
});

test('every engine resolves to a kind the driver switch implements', () => {
  // The kinds server/drivers.js actually has a case for. A kind outside this
  // set falls through to the engine's own name and fails with an opaque error.
  const IMPLEMENTED = new Set(['postgres', 'mysql', 'mssql', 'sqlite', 'duckdb', 'jdbc', 'odbc',
    'oracle', 'mongodb', 'snowflake', 'bigquery', 'databricks', 'redis', 'elasticsearch',
    'cassandra', 'neo4j', 'questdb', 'influxdb', 'prometheus', 'opentsdb', 'graphite']);
  for (const e of CATALOG) {
    assert.ok(IMPLEMENTED.has(e.kind), `${e.type} has unimplemented kind "${e.kind}"`);
    assert.equal(resolveKind(e.type), e.kind);
  }
});

test('no duplicate engine types', () => {
  const seen = new Set();
  for (const e of CATALOG) {
    assert.ok(!seen.has(e.type), `duplicate type "${e.type}"`);
    seen.add(e.type);
  }
});

test('every row is complete', () => {
  for (const e of CATALOG) {
    for (const field of ['type', 'label', 'group', 'kind', 'dialect', 'wire', 'support']) {
      assert.ok(e[field], `${e.type} is missing ${field}`);
    }
    assert.equal(typeof e.port, 'number', `${e.type} has a non-numeric port`);
    assert.ok(SUPPORT_NOTE[e.support], `${e.type} has unknown support tier "${e.support}"`);
    assert.ok(GROUP_ORDER.includes(e.group));
  }
});

test('a one-click driver actually names a jar we can fetch', () => {
  // support:'driver' promises Manage -> Drivers can download it. A driverId with
  // no catalogue entry turns that promise into "Unknown driver" at click time.
  for (const e of CATALOG.filter((x) => x.support === 'driver')) {
    assert.ok(e.driverId, `${e.type} claims a one-click driver but names no driverId`);
    assert.ok(CATALOG_BY_ID[e.driverId], `${e.type} -> driverId "${e.driverId}" is not in JDBC_CATALOG`);
  }
  for (const e of CATALOG.filter((x) => x.support === 'byojar')) {
    assert.equal(e.driverId, undefined, `${e.type} is byojar but names a downloadable driver`);
  }
});

test('every JDBC engine carries a URL template with only known placeholders', () => {
  for (const e of CATALOG.filter((x) => x.kind === 'jdbc' && x.type !== 'jdbc')) {
    assert.ok(e.jdbcUrl?.startsWith('jdbc:'), `${e.type} has no jdbc: URL template`);
    const slots = [...e.jdbcUrl.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    for (const slot of slots) {
      assert.ok(['host', 'port', 'database'].includes(slot), `${e.type} uses unknown slot {${slot}}`);
    }
  }
});

test('a native engine never asks for a jar', () => {
  for (const e of CATALOG.filter((x) => x.support === 'native')) {
    assert.equal(e.jdbcUrl, undefined, `${e.type} is native but carries a JDBC URL`);
    assert.notEqual(e.kind, 'jdbc', `${e.type} is native but dispatches to jdbc`);
  }
  assert.equal(NATIVE_COUNT, CATALOG.filter((e) => e.support === 'native').length);
});

test('picker groups cover every engine exactly once', () => {
  const listed = ENGINE_GROUPS.flatMap((g) => g.types);
  assert.equal(listed.length, CATALOG.length);
  assert.deepEqual([...listed].sort(), CATALOG.map((e) => e.type).sort());
});

test('a preset engine fills its own URL, class and port', () => {
  const cfg = jdbcConfig({ type: 'saphana', host: 'db.internal', database: 'HDB', jdbcJars: '/jars/ngdbc.jar' });
  assert.equal(cfg.url, 'jdbc:sap://db.internal:39015/?databaseName=HDB');
  assert.equal(cfg.driverClass, 'com.sap.db.jdbc.Driver');
});

test('the form still wins over the preset', () => {
  const cfg = jdbcConfig({
    type: 'saphana', host: 'ignored', database: 'ignored',
    jdbcUrl: 'jdbc:sap://mine:30015/?databaseName=MINE',
    jdbcDriver: 'my.Driver', jdbcJars: '/jars/x.jar',
  });
  assert.equal(cfg.url, 'jdbc:sap://mine:30015/?databaseName=MINE');
  assert.equal(cfg.driverClass, 'my.Driver');
});

test('an unfilled placeholder is named, not sent to the driver', () => {
  assert.throws(
    () => jdbcConfig({ type: 'vertica', database: 'd', jdbcJars: '/jars/v.jar' }),
    /still needs host/,
  );
});

test('a missing jar points at the driver manager by name', () => {
  assert.throws(
    () => jdbcConfig({ type: 'vertica', host: 'h', database: 'd', jdbcJars: '' }),
    /Drivers and download it/,
  );
});

test('fillJdbcUrl leaves what it cannot fill visible', () => {
  assert.equal(fillJdbcUrl('jdbc:x://{host}:{port}/{database}', {}, 99), 'jdbc:x://{host}:99/{database}');
  assert.equal(
    fillJdbcUrl('jdbc:x://{host}:{port}/{database}', { host: 'h', port: 1, database: 'd' }),
    'jdbc:x://h:1/d',
  );
});

test('every Maven entry has coordinates that form a real URL', () => {
  for (const d of JDBC_CATALOG) {
    for (const field of ['id', 'name', 'group', 'artifact', 'version', 'url']) {
      assert.ok(d[field], `${d.id} is missing ${field}`);
    }
    assert.ok(d.url.startsWith('jdbc:'), `${d.id} has a non-jdbc URL template`);
    assert.match(d.version, /^[\w.-]+$/, `${d.id} has an odd version`);
  }
  const ids = JDBC_CATALOG.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate driver id');
});

test('the wire-compatible engines point at the right bundled driver', () => {
  // These are the claims most likely to be wrong by a copy-paste, and each one
  // is the difference between "connects" and "cannot possibly connect".
  const expected = {
    supabase: 'postgres', neon: 'postgres', cratedb: 'postgres', questdb: 'questdb', influxdb: 'influxdb',
    victoriametrics: 'prometheus', thanos: 'prometheus', mimir: 'prometheus', cortex: 'prometheus', m3db: 'prometheus',
    materialize: 'postgres', greptimedb: 'postgres', 'aurora-dsql': 'postgres',
    tidb: 'mysql', singlestore: 'mysql', planetscale: 'mysql', starrocks: 'mysql', doris: 'mysql',
    azuresql: 'mssql', babelfish: 'mssql', 'fabric-lakehouse': 'mssql',
    documentdb: 'mongodb', ferretdb: 'mongodb', cosmosdb: 'mongodb',
    scylladb: 'cassandra', keyspaces: 'cassandra',
    valkey: 'redis', opensearch: 'elasticsearch', libsql: 'sqlite',
  };
  for (const [type, kind] of Object.entries(expected)) {
    assert.equal(CATALOG_BY_TYPE[type]?.kind, kind, `${type} should dispatch to ${kind}`);
  }
});

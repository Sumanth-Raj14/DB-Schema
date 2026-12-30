// Cloud discovery. The SDKs and credentials are not available here, so what is
// tested is everything that runs without them: the normalisation each provider
// needs (they all name the endpoint differently), the engine mapping, and the
// connection this produces — plus the refusals that stop a half-formed
// connection being created.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeInstance, engineToConnectionType, toConnection, listProvider,
  availableProviders, PROVIDERS, listAzure,
} from '../server/cloudExplorer.js';

/* ── engine mapping ────────────────────────────────────────────────────── */

test('cloud engine names map to this workbench\'s connection types', () => {
  const cases = {
    postgres: 'postgresql',
    'postgres-14': 'postgresql',
    POSTGRES_14: 'postgresql',
    mysql: 'mysql',
    MYSQL_8_0: 'mysql',
    mariadb: 'mariadb',
    'sqlserver-ex': 'mssql',
    'oracle-se2': 'oracle',
    redshift: 'redshift',
  };
  for (const [engine, expected] of Object.entries(cases)) {
    assert.equal(engineToConnectionType(engine), expected, `${engine} should map to ${expected}`);
  }
});

test('aurora variants map to their own types, not plain postgres/mysql', () => {
  // They are separate entries in the engine list because their behaviour
  // differs; collapsing them would lose that.
  assert.equal(engineToConnectionType('aurora-postgresql'), 'aurora-postgresql');
  assert.equal(engineToConnectionType('aurora-mysql'), 'aurora-mysql');
  assert.equal(engineToConnectionType('aurora'), 'aurora-mysql');
});

test('mariadb is not mistaken for mysql', () => {
  // "mariadb" contains no "mysql", but the check order still matters.
  assert.equal(engineToConnectionType('mariadb'), 'mariadb');
});

test('an unknown engine maps to nothing rather than guessing', () => {
  assert.equal(engineToConnectionType('neptune'), '');
  assert.equal(engineToConnectionType(''), '');
  assert.equal(engineToConnectionType(null), '');
});

/* ── normalisation ─────────────────────────────────────────────────────── */

test('an AWS-shaped instance normalises', () => {
  const i = normalizeInstance({
    id: 'arn:aws:rds:eu-west-1:1:db:shop',
    name: 'shop',
    engine: 'postgres',
    engineVersion: '15.4',
    host: 'shop.abc.eu-west-1.rds.amazonaws.com',
    port: 5432,
    status: 'available',
    region: 'eu-west-1',
  }, 'aws');

  assert.equal(i.provider, 'aws');
  assert.equal(i.connectionType, 'postgresql');
  assert.equal(i.connectable, true);
  assert.equal(i.port, 5432);
});

test('a stopped instance is marked not connectable', () => {
  // Its endpoint is still listed but will not answer; saying so is kinder than
  // a connection timeout with no explanation.
  const i = normalizeInstance({ name: 'x', engine: 'mysql', host: 'h', port: 3306, status: 'stopped' }, 'aws');
  assert.equal(i.connectable, false);
});

test('an instance with no endpoint yet is not connectable', () => {
  const i = normalizeInstance({ name: 'x', engine: 'mysql', status: 'available' }, 'aws');
  assert.equal(i.connectable, false, 'available but endpointless is still unusable');
});

test('the provider-specific status words all count as ready', () => {
  for (const status of ['available', 'RUNNABLE', 'Ready', 'Online']) {
    const i = normalizeInstance({ name: 'x', engine: 'postgres', host: 'h', status }, 'gcp');
    assert.equal(i.connectable, true, `${status} should be connectable`);
  }
});

test('missing fields become empty values, not undefined', () => {
  const i = normalizeInstance({ name: 'x' }, 'azure');
  assert.equal(i.engine, 'unknown');
  assert.equal(i.host, '');
  assert.equal(i.port, 0);
  assert.equal(i.region, '');
  assert.ok(!JSON.stringify(i).includes('undefined'));
});

/* ── making a connection ───────────────────────────────────────────────── */

test('a discovered instance becomes a ready-to-use connection', () => {
  // The whole point: no copying an endpoint out of a cloud console.
  const i = normalizeInstance({
    name: 'shop', engine: 'postgres', host: 'shop.rds.amazonaws.com',
    port: 5432, status: 'available', region: 'eu-west-1',
  }, 'aws');
  const c = toConnection(i, { username: 'app', database: 'shop' });

  assert.equal(c.type, 'postgresql');
  assert.equal(c.host, 'shop.rds.amazonaws.com');
  assert.equal(c.port, 5432);
  assert.equal(c.username, 'app');
  assert.equal(c.database, 'shop');
  assert.match(c.name, /shop/);
  assert.equal(c.group, 'AWS');
});

test('TLS is on by default for a managed database', () => {
  // Cloud providers require it; defaulting off produces a failure whose message
  // is about certificates rather than about the setting.
  const i = normalizeInstance({ name: 'x', engine: 'postgres', host: 'h', status: 'available' }, 'aws');
  assert.equal(toConnection(i).ssl, true);
  assert.equal(toConnection(i, { ssl: false }).ssl, false, 'but it can be turned off deliberately');
});

test('no password is invented', () => {
  // The cloud API does not hand out database credentials. Filling something in
  // would produce a connection that fails for a reason nobody can see.
  const i = normalizeInstance({ name: 'x', engine: 'postgres', host: 'h', status: 'available' }, 'aws');
  assert.equal(toConnection(i).password, '');
});

test('an instance with no endpoint is refused with a reason', () => {
  const i = normalizeInstance({ name: 'starting-up', engine: 'postgres', status: 'creating' }, 'aws');
  assert.throws(() => toConnection(i), /no endpoint yet/);
});

test('an unmappable engine is refused rather than producing a broken connection', () => {
  const i = normalizeInstance({ name: 'graph', engine: 'neptune', host: 'h', status: 'available' }, 'aws');
  assert.throws(() => toConnection(i), /No matching connection type/);
});

/* ── provider dispatch ─────────────────────────────────────────────────── */

test('an unknown provider is reported, not thrown', () => {
  return listProvider('digitalocean').then((r) => {
    assert.equal(r.success, false);
    assert.match(r.error, /Unknown provider/);
  });
});

test('a missing SDK is a clear result with the install command', async () => {
  // A stand-in: the real library, when installed, would sign in to whatever account this computer has.
  const missing = async (pkg) => { throw Object.assign(new Error(`Run: npm install ${pkg}`), { code: 'SDK_MISSING' }); };
  const r = await listProvider('aws', {}, missing);
  assert.deepEqual([r.success, r.code], [false, 'SDK_MISSING']);
  assert.match(r.error, /@aws-sdk\/client-rds/, 'the message should name the package');
});

test('GCP and Azure say which identifier they need', async () => {
  const prevG = process.env.GOOGLE_CLOUD_PROJECT;
  const prevA = process.env.AZURE_SUBSCRIPTION_ID;
  try {
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.AZURE_SUBSCRIPTION_ID;
    const g = await listProvider('gcp');
    assert.equal(g.success, false);
    assert.match(g.error, /project id|@google-cloud/);
    const a = await listProvider('azure');
    assert.equal(a.success, false);
    assert.match(a.error, /subscription id|@azure/);
  } finally {
    if (prevG !== undefined) process.env.GOOGLE_CLOUD_PROJECT = prevG;
    if (prevA !== undefined) process.env.AZURE_SUBSCRIPTION_ID = prevA;
  }
});

test('availableProviders reports every provider with an install hint', async () => {
  const p = await availableProviders();
  assert.deepEqual(Object.keys(p).sort(), [...PROVIDERS].sort());
  for (const [name, info] of Object.entries(p)) {
    assert.equal(typeof info.available, 'boolean');
    if (!info.available) assert.ok(info.install, `${name} should say what to install`);
  }
});

test('the module exposes no way to modify a cloud resource', async () => {
  // A database tool that can terminate an RDS instance is a liability. This is
  // a design constraint, so it is asserted rather than assumed.
  const mod = await import('../server/cloudExplorer.js');
  const dangerous = Object.keys(mod).filter((k) =>
    /delete|destroy|terminate|stop|start|reboot|modify|create(?!.*onnection)/i.test(k));
  assert.deepEqual(dangerous, [], `discovery must stay read-only, found: ${dangerous.join(', ')}`);
});

test('Azure discovery lists PostgreSQL, MySQL and SQL servers', async () => {
  const server = (name, extra) => ({ id: `/id/${name}`, name, location: 'westeurope', fullyQualifiedDomainName: `${name}.example.net`, ...extra });
  const client = (servers) => class { constructor(credential, subscription) { assert.equal(subscription, 'sub-1'); this.servers = { list: async function* list() { yield* servers; } }; } };
  const sdks = {
    '@azure/identity': { DefaultAzureCredential: class {} },
    '@azure/arm-postgresql-flexible': { PostgreSQLManagementFlexibleServerClient: client([server('pg', { state: 'Ready', version: '16' })]) },
    '@azure/arm-mysql-flexible': { MySQLManagementFlexibleServerClient: client([server('my', { state: 'Stopped' })]) },
    '@azure/arm-sql': { SqlManagementClient: client([server('ms')]) },
  };
  const found = await listAzure({ subscription: 'sub-1' }, async (pkg) => sdks[pkg]);
  assert.deepEqual(found.map((i) => [i.name, i.connectionType, i.port, i.connectable]), [
    ['pg', 'postgresql', 5432, true], ['my', 'mysql', 3306, false], ['ms', 'mssql', 1433, true],
  ]);

  // A kind that cannot be listed is named, and the others still come back.
  const denied = class { constructor() { this.servers = { list: async function* list() { yield* await Promise.reject(new Error('denied')); } }; } };
  sdks['@azure/arm-mysql-flexible'] = { MySQLManagementFlexibleServerClient: denied };
  const some = await listAzure({ subscription: 'sub-1' }, async (pkg) => sdks[pkg]);
  assert.deepEqual(some.map((i) => i.name), ['pg', 'ms']);
  assert.equal(some.warning, 'MySQL servers could not be listed: denied');
  sdks['@azure/arm-postgresql-flexible'] = { PostgreSQLManagementFlexibleServerClient: denied };
  sdks['@azure/arm-sql'] = { SqlManagementClient: denied };
  await assert.rejects(listAzure({ subscription: 'sub-1' }, async (pkg) => sdks[pkg]), /denied/);
});

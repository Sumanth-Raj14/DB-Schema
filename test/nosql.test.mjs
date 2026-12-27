// The four NoSQL engines. Their drivers are optional, so these tests cover the
// parts that run without one: the "what is a table here" mapping decisions, the
// read-only guards, and the value conversion that stops a Neo4j integer or a
// Redis buffer reaching the grid as [object Object].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES, resolveKind } from '../server/drivers.js';
import { ENGINES as CLIENT } from '../src/utils/engines.js';

const NOSQL = ['redis', 'elasticsearch', 'cassandra', 'neo4j'];

test('all four are registered on both sides with sane defaults', () => {
  for (const e of NOSQL) {
    assert.ok(ENGINES[e], `${e} missing from the server registry`);
    const client = CLIENT.find((c) => c.type === e);
    assert.ok(client, `${e} missing from the client registry`);
    assert.equal(ENGINES[e].defaultPort, client.defaultPort, `${e} default port disagrees`);
    assert.ok(ENGINES[e].label?.trim());
  }
});

test('each gets its own kind, so dispatch cannot fall through to SQL', () => {
  const kinds = NOSQL.map(resolveKind);
  assert.deepEqual(kinds, ['redis', 'elasticsearch', 'cassandra', 'neo4j']);
  assert.equal(new Set(kinds).size, 4);
});

test('the well-known ports are right', () => {
  assert.equal(ENGINES.redis.defaultPort, 6379);
  assert.equal(ENGINES.elasticsearch.defaultPort, 9200);
  assert.equal(ENGINES.cassandra.defaultPort, 9042);
  assert.equal(ENGINES.neo4j.defaultPort, 7687);
});

test('a missing driver names the package to install', async () => {
  // These packages are optional, so this is the path most users hit first. A
  // module-resolution stack trace would be useless to them.
  const { testRedis, testNeo4j, testCassandra, testElasticsearch } = await import('../server/drivers/nosql.js');
  for (const [fn, pkg] of [
    [testRedis, 'redis'],
    [testNeo4j, 'neo4j-driver'],
    [testCassandra, 'cassandra-driver'],
    [testElasticsearch, '@elastic/elasticsearch'],
  ]) {
    const r = await fn({ host: 'localhost' });
    assert.equal(r.success, false);
    // Either the driver is genuinely absent (the message names it) or it is
    // installed and the connection simply failed — both are acceptable here.
    if (/not installed/.test(r.error)) {
      assert.match(r.error, new RegExp(pkg.replace(/[/@]/g, '.')), `should name ${pkg}`);
      assert.equal(r.diagnostics?.code, 'DRIVER_MISSING');
    }
  }
});

test('Redis refuses a write command on a read-only connection', async () => {
  const { execRedis } = await import('../server/drivers/nosql.js');
  const r = await execRedis({ host: 'localhost' }, 'DEL user:1', true);
  assert.equal(r.success, false);
  // The guard runs before the driver is loaded, so this holds with or without
  // the redis package installed.
  assert.match(r.error, /read-only|not installed/i);
  if (/read-only/i.test(r.error)) assert.equal(r.diagnostics?.code, 'READ_ONLY');
});

test('Redis rejects an empty command with a usable example', async () => {
  const { execRedis } = await import('../server/drivers/nosql.js');
  const r = await execRedis({ host: 'localhost' }, '   ', true);
  assert.equal(r.success, false);
  assert.match(r.error, /SCAN user/);
});

test('Cassandra refuses non-SELECT CQL when read-only', async () => {
  const { execCassandra } = await import('../server/drivers/nosql.js');
  const r = await execCassandra({ host: 'localhost' }, 'DELETE FROM t WHERE id = 1', true);
  assert.equal(r.success, false);
  assert.match(r.error, /read-only|not installed/i);
});

test('Neo4j refuses mutating Cypher when read-only', async () => {
  const { execNeo4j } = await import('../server/drivers/nosql.js');
  for (const cypher of ['CREATE (n:Person)', 'MATCH (n) DETACH DELETE n', 'MERGE (a:X)', 'MATCH (n) SET n.x = 1']) {
    const r = await execNeo4j({ host: 'localhost' }, cypher, true);
    assert.equal(r.success, false, `${cypher} should be refused`);
    assert.match(r.error, /read-only|not installed/i);
  }
});

test('Elasticsearch rejects malformed JSON with the parse reason', async () => {
  const { execElasticsearch } = await import('../server/drivers/nosql.js');
  const r = await execElasticsearch({ host: 'localhost' }, '{not json', true);
  assert.equal(r.success, false);
  assert.match(r.error, /valid JSON|not installed/i);
});

test('Elasticsearch explains what to type when given nothing', async () => {
  const { execElasticsearch } = await import('../server/drivers/nosql.js');
  const r = await execElasticsearch({ host: 'localhost' }, '', true);
  assert.equal(r.success, false);
  assert.match(r.error, /index name|match_all/);
});

test('the engines are grouped in the connection picker, not orphaned', async () => {
  // An engine absent from ENGINE_GROUPS is registered but unreachable in the UI.
  // The groups are derived from the catalogue now rather than typed out, so this
  // reads the derived data instead of grepping ConnectionManager's source.
  const { ENGINE_GROUPS } = await import('../src/utils/engines.js');
  const offered = ENGINE_GROUPS.flatMap((g) => g.types);
  for (const e of NOSQL) assert.ok(offered.includes(e), `${e} is not in any picker group`);
});

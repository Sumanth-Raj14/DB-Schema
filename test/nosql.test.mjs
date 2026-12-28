// The four NoSQL engines, as far as that goes without a server: that they are
// registered, that their drivers come with the app, what is refused before
// connecting. scripts/verify-nosql.mjs checks the rest against real servers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES, resolveKind } from '../server/drivers.js';
import { ENGINES as CLIENT } from '../src/utils/engines.js';
import pkg from '../package.json' with { type: 'json' };

const NOSQL = ['redis', 'elasticsearch', 'cassandra', 'neo4j'];
const NOBODY = { host: '127.0.0.1', port: 1, timeout: 2 };   // nothing listens there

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

test('the drivers come with the app, and a server that is not there is named', async () => {
  // Elasticsearch needs none: it is asked over HTTP.
  for (const name of ['redis', 'cassandra-driver', 'neo4j-driver']) assert.ok(pkg.dependencies[name], `${name} is not a dependency`);
  const { testRedis, testNeo4j, testCassandra, testElasticsearch } = await import('../server/drivers/nosql.js');
  for (const connect of [testRedis, testNeo4j, testCassandra, testElasticsearch]) {
    const r = await connect(NOBODY);
    assert.equal(r.success, false);
    assert.match(r.error, /ECONNREFUSED 127\.0\.0\.1:1/);
  }
});

test('Redis refuses a write command on a read-only connection, and reads its quotes', async () => {
  const { execRedis, redisArgs } = await import('../server/drivers/nosql.js');
  for (const text of ['DEL user:1', '"del" user:1', 'CONFIG SET a b', 'OBJECT HELP x', 'SORT a STORE b', 'NEW.COMMAND x']) {
    const r = await execRedis(NOBODY, text, true);
    assert.deepEqual([r.code, r.diagnostics?.code], ['READ_ONLY', 'READ_ONLY'], text);
  }
  assert.match((await execRedis(NOBODY, 'GET "SET FLUSHALL"', true)).error, /Could not reach Redis/);
  assert.deepEqual(redisArgs(`SET "a \\"b\\"\\x41\\n" 'it\\'s \\n' c"d`), ['SET', 'a "b"A\n', "it's \\n", 'c"d']);
  assert.throws(() => redisArgs('GET "a'), /not closed/);
});

test('Redis rejects an empty command with a usable example', async () => {
  const { execRedis } = await import('../server/drivers/nosql.js');
  const r = await execRedis(NOBODY, '   ', true);
  assert.equal(r.success, false);
  assert.match(r.error, /SCAN user/);
});

test('Cassandra refuses non-SELECT CQL when read-only', async () => {
  const { execCassandra } = await import('../server/drivers/nosql.js');
  for (const cql of ['DELETE FROM t WHERE id = 1', '-- SELECT\nTRUNCATE t', '-- x\rTRUNCATE t', '/* SELECT */ DROP TABLE t', '// SELECT\nTRUNCATE t', '']) {
    assert.equal((await execCassandra(NOBODY, cql, true)).code, 'READ_ONLY', cql);
  }
  assert.match((await execCassandra(NOBODY, "/* DROP */ SELECT * FROM t WHERE a = 'DELETE'", true)).error, /Could not reach/);
});

test('Neo4j refuses what acts on the server when read-only', async () => {
  // Writes to the graph are refused by the server itself, in a read session.
  const { execNeo4j } = await import('../server/drivers/nosql.js');
  for (const cypher of ["TERMINATE TRANSACTIONS 'x'", 'terminate /* a */ transaction "x"', "CALL dbms.killConnection('x')", 'CALL `dbms` . `killQueries`(["x"])', 'CALL db.clearQueryCaches()', "MATCH (n:`it's`) RETURN n; CALL dbms.setConfigValue('a', 'b')", '\\u0054ERMINATE TRANSACTIONS "x"']) {
    assert.equal((await execNeo4j(NOBODY, cypher, true)).code, 'READ_ONLY', cypher);
  }
  for (const cypher of ["RETURN 'TERMINATE TRANSACTIONS'", 'MATCH (db) RETURN db.settings, db.stopped', 'CALL db.labels() YIELD label RETURN label // CALL dbms.killQuery("x")', 'MATCH (n:`TERMINATE TRANSACTIONS`) RETURN n']) {
    assert.match((await execNeo4j(NOBODY, cypher, true)).error, /Could not reach/, cypher);
  }
});

test('Elasticsearch rejects malformed JSON with the parse reason', async () => {
  const { execElasticsearch } = await import('../server/drivers/nosql.js');
  const r = await execElasticsearch(NOBODY, '{not json', true);
  assert.equal(r.success, false);
  assert.match(r.error, /valid JSON/i);
});

test('Elasticsearch explains what to type when given nothing', async () => {
  const { execElasticsearch } = await import('../server/drivers/nosql.js');
  const r = await execElasticsearch(NOBODY, '', true);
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

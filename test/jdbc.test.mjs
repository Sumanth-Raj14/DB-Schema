// The JDBC bridge. The pure config helpers are tested here; the live driver path
// is proven in the harness below only when a JVM and the compiled bridge exist,
// so the suite stays green on a machine without Java.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jdbcConfig, jdbcJars, testJdbc, stopJdbcBridge } from '../server/drivers/jdbc.js';
import { ENGINES } from '../server/drivers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMPILED = existsSync(join(ROOT, 'server', 'jdbc', 'Bridge.class'));

test('jdbc is a registered engine', () => {
  assert.equal(ENGINES.jdbc.kind, 'jdbc');
  assert.equal(ENGINES.jdbc.defaultPort, 0);
});

test('jars accept ; , and newline separators, in either casing', () => {
  assert.deepEqual(jdbcJars({ jdbcJars: 'a.jar;b.jar' }), ['a.jar', 'b.jar']);
  assert.deepEqual(jdbcJars({ jdbc_jars: 'a.jar, b.jar' }), ['a.jar', 'b.jar']);
  assert.deepEqual(jdbcJars({ jdbcJars: 'a.jar\nb.jar\n' }), ['a.jar', 'b.jar']);
  assert.deepEqual(jdbcJars({}), []);
});

test('a bad config is refused before a JVM is ever started', () => {
  assert.throws(() => jdbcConfig({ jdbcJars: 'a.jar' }), /JDBC URL is required/);
  // The single most common mistake: pasting a native URL instead of a JDBC one.
  assert.throws(() => jdbcConfig({ jdbcUrl: 'postgres://h/db', jdbcJars: 'a.jar' }), /must start with "jdbc:"/);
  assert.throws(() => jdbcConfig({ jdbcUrl: 'jdbc:h2:mem:x' }), /at least one driver/i);
});

test('a valid config reads either casing', () => {
  const cfg = jdbcConfig({
    jdbc_url: 'jdbc:db2://h:50000/S', jdbc_jars: 'x.jar;y.jar',
    jdbc_driver: 'com.ibm.db2.jcc.DB2Driver', username: 'u', password: 'p',
  });
  assert.equal(cfg.url, 'jdbc:db2://h:50000/S');
  assert.deepEqual(cfg.jars, ['x.jar', 'y.jar']);
  assert.equal(cfg.driverClass, 'com.ibm.db2.jcc.DB2Driver');
  assert.equal(cfg.user, 'u');
});

test('a missing jar fails with a readable sentence, not a Java stack trace', { skip: !COMPILED }, async () => {
  const res = await testJdbc({ jdbcUrl: 'jdbc:h2:mem:x', jdbcJars: join(ROOT, 'no-such-driver.jar') });
  assert.equal(res.success, false);
  assert.match(res.error, /Driver jar not found/);
  assert.equal(/at java\.|Exception in thread/.test(res.error), false, 'no stack trace should reach the user');
  stopJdbcBridge();
});

test('blanks in an address taken from the driver list are filled from the connection', () => {
  const conn = { type: 'jdbc', jdbcUrl: 'jdbc:db2://{host}:{port}/{database}', jdbcJars: 'x.jar', host: 'db.local', port: 50000, database: 'SAMPLE' };
  assert.equal(jdbcConfig(conn).url, 'jdbc:db2://db.local:50000/SAMPLE');
  assert.throws(() => jdbcConfig({ ...conn, database: '' }), /still needs database/);
  assert.equal(jdbcConfig({ ...conn, jdbcUrl: 'jdbc:db2://typed:1/IN_FULL' }).url, 'jdbc:db2://typed:1/IN_FULL');
});

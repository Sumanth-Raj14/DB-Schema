import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translateAny } from '../server/translateOther.js';
import { dialectOf } from '../src/utils/translateDialects.js';

// Rows are compared on a real server by scripts/verify-translate-other.mjs cassandra.

const columns = [['machine', 'text', 'readings', 'required'], ['time', 'timestamp', 'readings', 'required'], ['line', 'text', 'readings'], ['speed', 'double precision', 'readings'], ['parts', 'int', 'readings'], ['ok', 'boolean', 'readings']];
const to = (sql, given = { columns }) => translateAny(sql, dialectOf('postgresql'), dialectOf('cassandra'), given);
const from = (text, given = { columns }) => translateAny(text, dialectOf('cassandra'), dialectOf('postgresql'), given);
const line = (r) => { assert.ok(r.success, r.error); return r.sql.replace(/\s+/g, ' '); };

test('SQL to CQL: conditions are limits and values, and times say their zone', () => {
  assert.equal(line(to("SELECT speed FROM readings WHERE machine = 'a' OR machine = 'b'")), "SELECT speed FROM readings WHERE machine IN ('a', 'b') ALLOW FILTERING");
  assert.equal(line(to("SELECT speed FROM readings WHERE time::date = '2026-03-01' AND parts > 1.5 AND ok")), "SELECT speed FROM readings WHERE time >= '2026-03-01 00:00:00+0000' AND time < '2026-03-02 00:00:00+0000' AND parts > 1 AND ok = true ALLOW FILTERING");
  assert.equal(line(to("SELECT speed FROM readings WHERE line LIKE 'L%' AND speed IS NOT NULL")), "SELECT speed FROM readings WHERE line >= 'L' AND line < 'M' AND speed >= -1e308 ALLOW FILTERING");
});

test('SQL to CQL: an average of whole numbers keeps its fraction', () => {
  assert.equal(line(to('SELECT machine, avg(parts) AS p, sum(parts) AS s FROM readings GROUP BY machine')), 'SELECT machine, avg(CAST(parts AS double)) AS p, sum(CAST(parts AS bigint)) AS s FROM readings GROUP BY machine');
});

test('SQL to CQL: what depends on the key comes with a note', () => {
  const last = to("SELECT time, speed FROM readings WHERE machine = 'a' ORDER BY time DESC LIMIT 1");
  assert.equal(line(last), "SELECT time, speed FROM readings WHERE machine = 'a' ORDER BY time DESC LIMIT 1 ALLOW FILTERING"); assert.match(last.notes.join(), /machine is the partition key and time/);
  const each = to('SELECT DISTINCT ON (machine) machine, time, speed FROM readings ORDER BY machine, time DESC');
  assert.equal(line(each), 'SELECT machine, time, speed FROM readings PER PARTITION LIMIT 1'); assert.match(each.notes.join(), /CLUSTERING ORDER BY \(time DESC\)/);
});

test('SQL to CQL: refused by name', () => {
  for (const [sql, why] of [['SELECT a.speed FROM readings a JOIN events b ON a.machine = b.machine', /JOIN/], ["SELECT speed FROM readings WHERE line = 'a' OR speed > 1", /OR\. /], ['SELECT speed FROM readings ORDER BY time', /ORDER BY time/], ['SELECT speed FROM readings WHERE speed IS NULL', /IS NULL/], ['SELECT speed * 2 FROM readings', /arithmetic/], ['SELECT speed FROM readings LIMIT 5 OFFSET 5', /OFFSET/]]) {
    const r = to(sql); assert.equal(r.success, false, sql); assert.match(r.error, why);
  }
});

test('a name or a text never ends its quotes', () => {
  assert.equal(line(to(`SELECT "sp""eed", "from" FROM "my table" WHERE name = 'it''s'`, {})), `SELECT "sp""eed", "from" FROM "my table" WHERE name = 'it''s' ALLOW FILTERING`);
  assert.equal(line(from(`SELECT "sp""eed" FROM "my table" WHERE name = 'it''s'`, {})), `SELECT "sp""eed" FROM "my table" WHERE name = 'it''s'`);
  assert.equal(line(from("SELECT id FROM t WHERE name = $$it's$$", {})), "SELECT id FROM t WHERE name = 'it''s'");
  assert.match(line(from(`SELECT id FROM t WHERE tags CONTAINS '50%"'`, {})), /LIKE '%"50\\%\\\\""%'/);
});

test('CQL to SQL: what Cassandra does without being asked', () => {
  assert.equal(line(from('SELECT avg(parts), avg(speed) AS s FROM readings')), 'SELECT COALESCE(TRUNC(AVG(parts)), 0) AS avg_parts, COALESCE(AVG(speed), 0) AS s FROM readings');
  assert.equal(line(from("SELECT speed FROM plc.readings WHERE machine = 'a' LIMIT 3")), "SELECT speed FROM readings WHERE machine = 'a' ORDER BY time DESC LIMIT 3");
  assert.equal(line(from('SELECT machine, speed FROM readings PER PARTITION LIMIT 2')), 'SELECT machine, speed FROM (SELECT machine, speed, ROW_NUMBER() OVER (PARTITION BY machine ORDER BY time DESC) AS row_nr FROM readings) AS r WHERE row_nr <= 2');
  assert.equal(line(from("SELECT machine, max(speed) AS s FROM readings WHERE machine = 'a'")), "SELECT MAX(machine) AS machine, MAX(speed) AS s FROM readings WHERE machine = 'a'");
});

test('CQL to SQL: times, tuples and lengths of time', () => {
  assert.match(line(from("SELECT speed FROM readings WHERE time > '2026-03-01 06:00+0530' ALLOW FILTERING")), /time > TIMESTAMP '2026-03-01 00:30:00'$/);
  assert.match(line(from('SELECT speed FROM readings WHERE time > toTimestamp(now()) - 1d12h')), /time > NOW\(\) - INTERVAL '1 day' - INTERVAL '12 hours'$/);
  assert.match(line(from("SELECT speed FROM readings WHERE (machine, parts) >= ('a', 1)")), /WHERE machine > 'a' OR \(machine = 'a' AND parts >= 1\)$/);
  assert.match(line(from('SELECT floor(time, 1h) AS h, count(*) FROM readings GROUP BY machine, floor(time, 1h)')), /DATE_TRUNC\('hour', time\) AS h, COUNT\(\*\) AS count FROM readings GROUP BY machine, DATE_TRUNC\('hour', time\)$/);
});

test('CQL to SQL: refused by name', () => {
  for (const [q, why] of [['SELECT ttl(speed) FROM readings', /TTL/], ['SELECT * FROM readings WHERE token(machine) > 5', /token/], ['SELECT * FROM readings WHERE machine = ?', /Put a value/], ['DELETE FROM readings', /only SELECT/], ['SELECT max(speed), line FROM readings', /line next to/], ['SELECT 1; SELECT 2', /expected/]]) {
    const r = from(q); assert.equal(r.success, false, q); assert.match(r.error, why);
  }
});

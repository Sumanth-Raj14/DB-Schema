import test from 'node:test';
import assert from 'node:assert/strict';
import { translateAny } from '../server/translateOther.js';

const SQL = { dialect: 'postgresql' }, INFLUX = { language: 'influxql' };
const columns = [['time', 'timestamp', 'readings', 'required'], ['machine', 'text', 'readings'], ['line', 'text', 'readings'], ['speed', 'double precision', 'readings'], ['parts', 'int', 'readings']];
const to = (sql, given = { columns }) => translateAny(sql, SQL, INFLUX, given);
const from = (text, given = { columns }) => translateAny(text, INFLUX, SQL, given);
const flat = (s) => s.replace(/\s+/g, ' ');

test('SQL to InfluxQL: groups of time and tags', () => {
  assert.equal(flat(to("SELECT date_trunc('hour', time) AS time, machine, avg(speed) AS mean FROM readings WHERE speed > 0 AND time > now() - interval '1 day' GROUP BY 1, 2").sql),
    'SELECT mean(speed) FROM readings WHERE speed > 0 AND time > now() - 1d GROUP BY time(1h), machine fill(none)');
  assert.match(to("SELECT date_bin('15 minutes', time, TIMESTAMP '2000-01-01') AS time, max(speed) AS s FROM readings GROUP BY 1").sql, /GROUP BY time\(15m\)/);
});

test('SQL to InfluxQL: a name or a text never ends its quotes', () => {
  assert.equal(to(`SELECT "sp""eed" FROM "my table" WHERE machine = 'it''s \\ x'`, {}).sql, String.raw`/* InfluxQL */ SELECT "sp\"eed" FROM "my table" WHERE machine = 'it\'s \\ x'`);
});

test('SQL to InfluxQL: a tag that is missing is not another value', () => {
  assert.match(to("SELECT speed FROM readings WHERE line <> 'L1'").sql, /line != 'L1' AND line != ''/);
});

test('SQL to InfluxQL: what it cannot do is refused by name', () => {
  for (const [sql, why] of [['SELECT a.speed FROM readings a JOIN events b ON a.machine = b.machine', /JOIN/], ["SELECT speed FROM readings WHERE time > '2026-01-01' OR speed > 1", /OR with a condition on the time/], ['SELECT speed FROM readings WHERE speed IS NULL', /speed IS NULL/]]) {
    const r = to(sql); assert.equal(r.success, false); assert.match(r.error, why);
  }
});

test('InfluxQL to SQL: values, groups without any, and a tag that is another', () => {
  assert.equal(from('SELECT mean("speed") FROM "autogen"."readings" WHERE "line" != \'L1\' GROUP BY "machine"').sql.replace(/\s+/g, ' '),
    "SELECT machine, AVG(speed) AS mean FROM readings WHERE line IS DISTINCT FROM 'L1' AND speed IS NOT NULL GROUP BY machine ORDER BY machine");
  assert.equal(from("SELECT speed FROM readings WHERE machine =~ /^(a|b)$/ AND machine !~ /c_/ LIMIT 5").sql.replace(/\s+/g, ' '),
    "SELECT time, speed FROM readings WHERE machine IN ('a', 'b') AND (machine NOT LIKE '%c\\_%' OR machine IS NULL) AND speed IS NOT NULL ORDER BY time LIMIT 5");
});

test('InfluxQL to SQL: the empty steps of GROUP BY time()', () => {
  const day = "WHERE time >= '2026-03-01' AND time < '2026-03-02'";
  assert.match(from(`SELECT mean(speed) FROM readings ${day} GROUP BY time(1h)`).sql, /GENERATE_SERIES\(TIMESTAMP '2026-03-01 00:00:00', TIMESTAMP '2026-03-01 23:00:00', INTERVAL '1 hour'\)/);
  assert.doesNotMatch(from(`SELECT mean(speed) FROM readings ${day} GROUP BY time(1h) fill(none)`).sql, /GENERATE_SERIES/);
  assert.match(from('SELECT mean(speed) FROM readings GROUP BY time(1h)').hints.join(), /empty steps/);
});

test('InfluxQL to SQL: a text never ends its quotes', () => {
  assert.match(from("SELECT speed FROM readings WHERE machine = 'it\\'s'").sql, /machine = 'it''s'/);
  assert.match(from('SELECT "a""b" FROM m', {}).error, /was expected/);
  assert.match(from('SELECT "a\\"b" FROM m', {}).sql, /"a""b"/);
});

test('InfluxQL to SQL: refused by name', () => {
  for (const [q, why] of [['SELECT mean(speed) FROM readings WHERE $timeFilter', /Grafana/], ['DROP MEASUREMENT readings', /only SELECT/], ['SELECT * INTO b FROM readings', /INTO/], ['SELECT speed FROM readings; SELECT 1', /several queries/], ["SELECT mean(speed) FROM readings GROUP BY time(1d) tz('Asia/Tokyo')", /tz/]]) {
    const r = from(q); assert.equal(r.success, false); assert.match(r.error, why);
  }
});

test('Flux to SQL: one pipeline', () => {
  const start = 'from(bucket: "plant") |> range(start: 2026-03-01T00:00:00Z, stop: 2026-03-02T00:00:00Z) |> filter(fn: (r) => r._measurement == "readings" and r._field == "speed")';
  assert.equal(from(`${start} |> filter(fn: (r) => r.machine == "it's") |> group(columns: ["machine"]) |> mean()`).sql.replace(/\s+/g, ' '),
    "SELECT machine, AVG(speed) AS value FROM readings WHERE time >= TIMESTAMP '2026-03-01 00:00:00' AND time < TIMESTAMP '2026-03-02 00:00:00' AND machine = 'it''s' AND speed IS NOT NULL GROUP BY machine ORDER BY machine");
  assert.match(from(`${start} |> group() |> aggregateWindow(every: 1h, fn: max, createEmpty: false)`).hints.join(), /the end of each step/);
  for (const [q, why] of [[`${start} |> map(fn: (r) => r)`, /map\(\) of Flux/], ['from(bucket: "plant") |> range(start: v.timeRangeStart)', /Put a value/], [`a = ${start}`, /more than one pipeline/]]) assert.match(from(q).error, why);
});

test('numbers and columns that InfluxQL cannot read', () => {
  assert.match(to('SELECT speed FROM readings WHERE speed < 1e21', {}).sql, /speed < 1000000000000000000000\.0$/);
  assert.match(to('SELECT count(*) FROM (SELECT 1 FROM readings GROUP BY machine) x', {}).error, /only fixed values/);
});

// InfluxDB 3 against 1.8 with the same data: what is written or read differently there is said.
test('SQL to InfluxQL: what InfluxDB 3 gives nothing for is said as a hint', () => {
  const said = (r) => r.hints.some((n) => /InfluxDB 3 gives no rows/.test(n));
  for (const sql of ['SELECT count(*) FROM readings', 'SELECT machine, count(*) AS n FROM readings GROUP BY machine', 'SELECT DISTINCT machine FROM readings', 'SELECT machine, max(time) AS seen FROM readings GROUP BY machine']) {
    const r = to(sql);
    assert.ok(r.success && said(r), sql);
    assert.ok(!r.notes.some((n) => /InfluxDB 3 gives no rows/.test(n)), sql);
  }
  for (const sql of ['SELECT speed FROM readings', 'SELECT machine, max(speed) AS s FROM readings GROUP BY machine']) assert.equal(said(to(sql)), false, sql);
  assert.ok(to('SELECT time, speed FROM readings ORDER BY speed DESC LIMIT 3').hints.some((h) => /top\(\) in the order of their time/.test(h)));
});

test('InfluxQL to SQL: what InfluxDB 3 answers otherwise is said', () => {
  const three = (text) => from(text).hints.filter((h) => /InfluxDB 3/.test(h) && !/This is what InfluxDB 1/.test(h));
  assert.match(three('SHOW TAG VALUES FROM readings WITH KEY = "machine"')[0], /last 24 hours/);
  assert.match(three('SELECT * FROM readings LIMIT 5')[0], /LIMIT and OFFSET for each field/);
  assert.match(three('SELECT speed, parts FROM readings LIMIT 5')[0], /LIMIT and OFFSET for each field/);
  assert.match(three('SELECT elapsed(speed, 1m) FROM readings')[0], /first row of 0/);
  assert.match(three('SELECT first(speed) FROM readings')[0], /same time/);
  assert.deepEqual(three('SELECT speed FROM readings LIMIT 5'), []);
});

test('PromQL to InfluxQL: series are counted by their value, which every one has', () => {
  const metric = { columns: [['time', 'timestamp', 'speed', 'required'], ['line', 'string', 'speed'], ['machine', 'string', 'speed'], ['value', 'double precision', 'speed']] };
  const r = translateAny('count(speed)', { language: 'promql' }, INFLUX, metric);
  assert.match(flat(r.sql), /^SELECT count\(value\) AS value FROM \(/);
  assert.match(translateAny('group by (line) (speed)', { language: 'promql' }, INFLUX, metric).error, /a fixed value as a column/);
});

test('Redis to a time series engine is refused, with the reason', () => {
  for (const language of ['influxql', 'promql', 'graphite', 'opentsdb']) {
    for (const command of ['SCAN readings:*', 'HGETALL readings:5']) {
      const r = translateAny(command, { language: 'redis' }, { language }, { columns });
      assert.equal(r.success, false, `${command} to ${language}`);
      assert.match(r.error, /^Not translated from Redis to \w+: Redis looks a value up by its key/);
    }
  }
  assert.equal(translateAny('HGETALL readings:5', { language: 'redis' }, SQL, { columns }).success, true);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translateAny } from '../server/translateOther.js';

// Rows are compared on real servers by scripts/verify-translate-other.mjs.

const columns = ['speed', 'target'].flatMap((t) => [['time', 'timestamp', t, 'required'], ['line', 'text', t], ...(t === 'speed' ? [['machine', 'text', t, 'required']] : []), ['value', 'float', t]]);
const pg = { dialect: 'postgresql' };
const to = (language, sql, given = { columns }) => translateAny(sql, pg, { language }, given);
const from = (language, text, given = { columns }, target = pg) => translateAny(text, { language }, target, given);
const LAST_DAY = "time > now() - interval '1 day'";

test('an average over several series is that of the samples, not of the averages', () => {
  assert.equal(to('promql', `SELECT line, avg(value) FROM speed WHERE ${LAST_DAY} GROUP BY line`).sql, 'sum by (line) (sum_over_time(speed[1d])) / sum by (line) (count_over_time(speed[1d]))');
  assert.equal(to('promql', `SELECT machine, line, avg(value) FROM speed WHERE ${LAST_DAY} GROUP BY machine, line`).sql, 'avg_over_time(speed[1d])');
  assert.match(to('opentsdb', `SELECT line, avg(value) FROM speed WHERE ${LAST_DAY} GROUP BY line`).notes[0], /average of the averages/);
});

test('time buckets start where SQL starts them', () => {
  const r = to('promql', "SELECT date_trunc('hour', time) AS h, max(value) AS m FROM speed WHERE time >= '2026-03-01' AND time < '2026-03-02' GROUP BY 1 ORDER BY 1");
  assert.deepEqual([r.sql, r.fields, r.notes], ['max(max_over_time(speed[1h] offset -59m59s999ms))[1d:1h] @ 1772409599.999', ['time', 'value'], []]);
  assert.match(to('promql', "SELECT date_trunc('hour', time) AS h, max(value) AS m FROM speed WHERE time >= '2026-03-01' AND time < '2026-03-01 10:30:00' GROUP BY 1").notes[0], /inside a bucket/);
  assert.equal(to('graphite', `SELECT date_bin('5 minutes', time, '2000-01-01') AS h, avg(value) FROM target WHERE ${LAST_DAY} GROUP BY 1`).sql, 'target=summarize(target,"5min","avg")&from=-1d');
  for (const l of ['promql', 'graphite', 'opentsdb']) assert.match(to(l, `SELECT date_trunc('month', time) AS h, avg(value) FROM target WHERE ${LAST_DAY} GROUP BY 1`).error, /DATE_TRUNC by month/);
});

test('VictoriaMetrics leaves out a fixed time when it shows samples, so that is refused', () => {
  const sql = "SELECT * FROM speed WHERE time >= '2026-03-01' AND time < '2026-03-02'", into = (q) => translateAny(q, pg, { language: 'promql', type: 'victoriametrics' }, { columns });
  assert.match(into(sql).error, /VictoriaMetrics leaves them out/); assert.ok(to('promql', sql).success);
  assert.ok(into("SELECT max(value) FROM speed WHERE time >= '2026-03-01' AND time < '2026-03-02'").success && into(`SELECT * FROM speed WHERE ${LAST_DAY}`).success);
});

test('VictoriaMetrics counts changes and rates in its own way, which is said', () => {
  const from = (type, q) => translateAny(q, { language: 'promql', type }, pg, { columns }).notes.join();
  assert.match(from('victoriametrics', 'changes(speed[30m])'), /last value before the time range/);
  assert.match(from('victoriametrics', 'rate(speed[30m])'), /does not stretch/);
  assert.doesNotMatch(from('prometheus', 'changes(speed[30m])'), /VictoriaMetrics/);
  assert.match(from('prometheus', 'rate(speed[30m])'), /^rate\(\) stretches/);
});

test('a label that is not there', () => {
  assert.match(to('promql', `SELECT * FROM speed WHERE ${LAST_DAY} AND line <> 'L1' AND machine <> 'x'`).sql, /^speed\{line!="L1", line!="", machine!="x"\}/, 'NULL <> x is not true in SQL');
  assert.match(from('promql', 'speed{line!="L1",machine!="x"}').sql, /line IS DISTINCT FROM 'L1' AND machine <> 'x'/, 'and in PromQL it is');
  assert.match(from('promql', 'speed{line=~"L1|"}').sql, /\(line IN \('L1', ''\) OR line IS NULL\)/);
  assert.match(to('promql', `SELECT * FROM speed WHERE ${LAST_DAY} AND NOT (line = 'a' OR machine = 'b')`).error, /WHERE|NOT|OR/);
});

test('PromQL: precedence, grouping and what counts as one query', () => {
  assert.equal(from('promql', '1 + 2 * 3 ^ 2').sql, 'SELECT 19 AS value');
  assert.match(from('promql', 'sum by (line) (sum_over_time(speed[1h])) / sum by (line) (count_over_time(speed[1h]))').sql, /^SELECT line, SUM\(value\) \/ NULLIF\(COUNT\(value\), 0\) AS value FROM speed WHERE time > now\(\) - INTERVAL '1 hour' GROUP BY line$/);
  assert.match(from('promql', '(speed - 32) * 5 / 9').sql, /\(value - 32\) \* 5 \/ 9 AS value/);
  assert.match(from('promql', 'rate(speed[5m])').sql, /CASE WHEN value < before THEN value ELSE value - before END/, 'a counter that starts again');
  assert.match(from('promql', 'speed * on (line) group_left () target').sql, /JOIN .* ON a\.line IS NOT DISTINCT FROM b\.line/);
});

test('OpenTSDB and Graphite in their own words', () => {
  assert.equal(to('opentsdb', `SELECT line, max(value) FROM speed WHERE ${LAST_DAY} AND machine = 'x' GROUP BY line`).sql, 'start=1d-ago&m=none:0all-max:speed{line=*}{machine=literal_or(x)}');
  assert.match(from('opentsdb', 'start=1h-ago&m=sum:10m-avg:speed{line=*}').sql, /SELECT time, line, SUM\(value\) AS value FROM \(SELECT .*AVG\(value\)/);
  assert.match(from('graphite', 'scale(derivative(plant.a.speed),2)').sql, /FROM "plant\.a\.speed" WHERE time > now\(\) - INTERVAL '24 hours'/);
});

test('OpenTSDB splits a query at colons, commas and braces, so no filter may have one', () => {
  const q = (cond) => to('opentsdb', `SELECT max(value) FROM speed WHERE ${LAST_DAY} AND machine ${cond}`);
  assert.match(q("LIKE 'press%'").sql, /\{machine=regexp\(\^\(press\.\*\)\$\)\}$/);
  assert.match(q("~ '^(?:a|b)$'").sql, /\{machine=regexp\(\^\(+a\|b\)+\$\)\}$/);
  for (const bad of ["= 'a:b'", "LIKE 'a,b%'", "~ '^a{2}'"]) assert.match(q(bad).error, /colon, a comma or a brace/);
});

test('what is only true for some of the data is said', () => {
  const said = (r) => [...r.notes, ...r.hints].join(' ');
  assert.match(said(to('opentsdb', `SELECT line, max(value) FROM speed WHERE ${LAST_DAY} GROUP BY line`)), /leaves out the series without the tag line/);
  assert.doesNotMatch(said(to('opentsdb', `SELECT machine, max(value) FROM speed WHERE ${LAST_DAY} GROUP BY machine`)), /leaves out/, 'machine is never NULL');
  assert.match(to('redis', 'SELECT member FROM tags WHERE id = 1', {}).notes.join(), /SMEMBERS/);
  for (const [language, q] of [['promql', 'machines'], ['opentsdb', 'start=1h-ago&m=none:machines']]) assert.match(from(language, q, { columns: [['id', 'int', 'machines'], ['time', 'timestamp', 'machines']] }).error, /not a table with a time and a value/);
  const offset = "SELECT * FROM speed WHERE time > '2026-03-01T08:00:00+02:00'", target = (language, given) => translateAny(offset, pg, { language }, given).notes.join();
  for (const language of ['mongodb', 'elasticsearch', 'cypher', 'cql', 'influxql']) assert.match(target(language, { columns }), /time zone in '2026-03-01T08:00:00\+02:00' counts/);
  assert.doesNotMatch(target('mongodb', { columns: [['time', 'timestamp with time zone', 'speed']] }), /time zone in/);
  assert.match(target('mongodb', { columns: [['time', 'timestamp without time zone', 'speed'], ['at', 'timestamp with time zone', 'faults']] }), /time zone in/, 'a column of another table does not decide');
});

test('Redis finds a row by its key and nothing else', () => {
  const cols = { columns: [['id', 'int', 'users', 'required'], ['name', 'text', 'users'], ['age', 'int', 'users']] };
  for (const [sql, want] of [['SELECT * FROM users WHERE id = 7', 'HGETALL users:7'], ["SELECT name FROM users WHERE id = 'a b'", 'HGET "users:a b" name'], ['SELECT count(*) FROM users WHERE id IN (1, 2)', 'EXISTS users:1 users:2']]) assert.equal(to('redis', sql, cols).sql, want);
  for (const sql of ["SELECT * FROM users WHERE name = 'x'", 'SELECT count(*) FROM users', 'SELECT * FROM users WHERE id = 1 AND age > 3', 'SELECT * FROM users WHERE id > 1']) assert.match(to('redis', sql, cols).error, /^Not translated from SQL to Redis: /, sql);
  assert.equal(from('redis', "HGET users:o'x name").sql, "SELECT name FROM users WHERE id = 'o''x'");
  assert.equal(from('redis', 'SMEMBERS user:7:roles').sql, 'SELECT member FROM user_roles WHERE user_id = 7');
  for (const text of ['SET a 1', 'DEL users:7', 'FLUSHALL', 'KEYS *', 'EVAL "x" 0']) assert.equal(from('redis', text).success, false, text);
});

test('what is not translated is refused by name', () => {
  for (const [r, why] of [
    [from('promql', 'rate(speed[$__rate_interval])'), /variable of Grafana \(\$__rate_interval\)/], [from('promql', 'histogram_quantile(0.9, speed)'), /histogram_quantile\(\)/], [from('promql', 'sum by (site) (speed)'), /the label site/], [from('promql', 'speed', {}), /labels are not known/], [from('promql', 'speed{'), /./],
    [from('graphite', 'plant.*.speed'), /several metrics/], [from('opentsdb', 'start=1h-ago&m=sum:rate:speed'), /rate/],
    [to('promql', 'SELECT avg(value), max(value) FROM speed'), /2 values in one row/], [to('promql', 'SELECT * FROM speed WHERE value > 3'), /condition on the value/], [to('graphite', `SELECT machine, value FROM speed WHERE ${LAST_DAY}`), /columns besides/],
  ]) { assert.equal(r.success, false); assert.match(r.error, /^Not translated from /); assert.match(r.error, why); }
});

/**
 * The unseen exam: 25 PostgreSQL and 45 PromQL queries by a writer who had not
 * seen the translator. First run: 8 of 25 right into Prometheus and 13 refused,
 * as PromQL gives one value for each row; 36 of 45 right into PostgreSQL. Two were
 * other rows without a warning: equal values in another order, which the
 * translator now says, and a last decimal that the comparison had rounded.
 */
// PostgreSQL over the metric tables: rows and latest values
export const cases = [
  { from: 'postgresql', sql: `SELECT time, machine, value FROM speed WHERE machine = 'press-1' AND time >= '2026-03-01 06:00:00' AND time < '2026-03-01 07:00:00' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine) machine, time, value FROM speed ORDER BY machine, time DESC` },
  { from: 'postgresql', sql: `SELECT value FROM parts_total WHERE machine = 'press-1' ORDER BY time DESC LIMIT 1` },
  { from: 'postgresql', sql: `SELECT time, value FROM machine_up WHERE machine = 'press-2' AND value = 0 AND time > now() - interval '1 hour' ORDER BY time DESC` },
  { from: 'postgresql', sql: `SELECT time, machine, value FROM speed WHERE time > now() - interval '30 minutes' AND value > 145 ORDER BY time, machine` },

  // aggregates over a time range, by label
  { from: 'postgresql', sql: `SELECT avg(value) AS avg_speed FROM speed WHERE machine = 'oven' AND time > now() - interval '15 minutes'` },
  { from: 'postgresql', sql: `SELECT machine, min(value) AS low, max(value) AS high, avg(value) AS mean FROM speed WHERE time >= now() - interval '1 hour' GROUP BY machine ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT line, avg(value) AS avg_speed FROM speed WHERE time > now() - interval '10 minutes' AND line IS NOT NULL GROUP BY line` },
  { from: 'postgresql', sql: `SELECT machine, count(*) AS samples FROM speed WHERE time BETWEEN '2026-03-01 06:00' AND '2026-03-01 08:00' GROUP BY machine ORDER BY samples DESC, machine` },
  { from: 'postgresql', sql: `SELECT machine, round((avg(value) * 100)::numeric, 1) AS uptime_pct FROM machine_up WHERE time > now() - interval '30 minutes' GROUP BY machine ORDER BY uptime_pct, machine` },
  { from: 'postgresql', sql: `SELECT machine, avg(value) AS avg_speed FROM speed WHERE time > now() - interval '20 minutes' GROUP BY machine HAVING avg(value) > 100 ORDER BY avg_speed DESC` },
  { from: 'postgresql', sql: `SELECT max(value) - min(value) AS produced FROM parts_total WHERE machine = 'press-1' AND time > now() - interval '30 minutes'` },
  { from: 'postgresql', sql: `SELECT count(DISTINCT machine) AS machines FROM speed WHERE machine LIKE 'press-%'` },

  // time buckets
  { from: 'postgresql', sql: `SELECT date_trunc('minute', time) AS minute, avg(value) AS avg_speed FROM speed WHERE time > now() - interval '15 minutes' GROUP BY 1 ORDER BY 1` },
  { from: 'postgresql', sql: `SELECT date_trunc('hour', time) AS hour, machine, max(value) AS peak FROM speed WHERE time >= '2026-03-01' AND time < '2026-03-02' GROUP BY hour, machine ORDER BY hour, machine` },
  { from: 'postgresql', sql: `SELECT date_bin('15 minutes', time, TIMESTAMP '2026-01-01') AS bucket, avg(value) AS avg_speed
FROM speed
WHERE machine = 'Mixer' AND time >= '2026-03-01 06:00' AND time < '2026-03-01 09:00'
GROUP BY bucket
ORDER BY bucket` },
  { from: 'postgresql', sql: `SELECT date_bin('5 minutes', time, '2026-01-01') AS bucket, line, sum(value) AS total, count(*) AS n
FROM speed
WHERE time > now() - interval '30 minutes' AND line IN ('L1', 'L2')
GROUP BY bucket, line
ORDER BY bucket, line` },
  { from: 'postgresql', sql: `SELECT date_trunc('day', time) AS day, count(*) AS samples, avg(value) AS avg_speed FROM speed WHERE machine = 'press-2' AND time < '2026-04-01' GROUP BY 1` },
  { from: 'postgresql', sql: `SELECT date_bin('10 minutes', time, TIMESTAMP '2000-01-01') AS time,
       avg(value) FILTER (WHERE machine = 'press-1') AS press_1,
       avg(value) FILTER (WHERE machine = 'press-2') AS press_2
FROM speed
WHERE time >= '2026-03-01 07:00' AND time < '2026-03-01 08:00'
GROUP BY 1
ORDER BY 1` },

  // joins, window functions and CTEs
  { from: 'postgresql', sql: `SELECT s.machine, s.value AS speed, t.value AS target
FROM (SELECT DISTINCT ON (machine) machine, line, value FROM speed ORDER BY machine, time DESC) s
JOIN (SELECT DISTINCT ON (line) line, value FROM target_speed ORDER BY line, time DESC) t ON t.line = s.line
WHERE s.value < t.value` },
  { from: 'postgresql', sql: `SELECT time, value, avg(value) OVER (ORDER BY time ROWS BETWEEN 4 PRECEDING AND CURRENT ROW) AS moving_avg
FROM speed
WHERE machine = 'oven' AND time >= '2026-03-01 06:00' AND time < '2026-03-01 08:00'
ORDER BY time` },
  { from: 'postgresql', sql: `WITH steps AS (
  SELECT machine, value - lag(value) OVER (PARTITION BY machine ORDER BY time) AS step
  FROM parts_total
  WHERE time > now() - interval '1 hour'
)
SELECT machine, sum(CASE WHEN step >= 0 THEN step ELSE 0 END) AS produced
FROM steps
GROUP BY machine
ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT machine, percentile_cont(0.95) WITHIN GROUP (ORDER BY value) AS p95 FROM speed WHERE time > now() - interval '30 minutes' GROUP BY machine` },
  { from: 'postgresql', sql: `SELECT machine, value FROM (
  SELECT machine, value, row_number() OVER (PARTITION BY machine ORDER BY time DESC) AS rn FROM machine_up
) latest
WHERE rn = 1 AND value = 0` },
  { from: 'postgresql', sql: `SELECT g.bucket, coalesce(sum(s.value), 0) AS total
FROM generate_series(TIMESTAMP '2026-03-01 05:00', TIMESTAMP '2026-03-01 10:00', interval '1 hour') AS g(bucket)
LEFT JOIN speed s ON s.time >= g.bucket AND s.time < g.bucket + interval '1 hour' AND s.line = 'L1'
GROUP BY g.bucket
ORDER BY g.bucket` },
];

// PromQL: selectors, comparisons and plain aggregates
export const queries = [
  `speed`,
  `speed{machine="press-1"}`,
  `speed{line="L1", machine!="press-2"}`,
  `parts_total{machine=~"press-.*"}`,
  `sum(speed)`,
  `avg by (line) (speed)`,
  `max(speed{line=~"L1|L2"}) by (line)`,
  `machine_up == 0`,
  `count(machine_up == 1)`,
  `speed > 90`,
  `sum(machine_up) / count(machine_up)`,
  `topk(2, speed)`,
  `speed{machine="oven"} offset 10m`,

  // counters
  `rate(parts_total[5m])`,
  `rate(parts_total{machine="press-1"}[5m]) * 60`,
  `sum(rate(parts_total[5m])) by (line)`,
  `increase(parts_total{line="L1"}[30m])`,
  `sum by (line) (increase(parts_total[1h]))`,
  `irate(parts_total{machine!="Mixer"}[5m])`,
  `resets(parts_total[1h]) > 0`,
  `rate(parts_total{machine="oven"}[10m]) == 0`,
  `sort_desc(sum by (machine) (increase(parts_total[15m])))`,

  // functions over a range
  `avg_over_time(speed[15m])`,
  `max_over_time(speed{line="L1"}[30m]) - min_over_time(speed{line="L1"}[30m])`,
  `avg_over_time(machine_up[30m]) * 100`,
  `changes(machine_up[30m]) > 2`,
  `count_over_time(speed{machine="press-1"}[10m])`,
  `quantile_over_time(0.95, speed[30m])`,
  `round(avg_over_time(speed[5m]), 0.1)`,
  `delta(speed{machine="press-1"}[10m])`,
  `predict_linear(parts_total{machine="press-1"}[30m], 3600) > 5000`,

  // two metrics together
  `speed / on (line) group_left target_speed * 100`,
  `speed < on(line) group_left() (0.8 * target_speed)`,
  `speed and on(machine) machine_up == 1`,
  `rate(parts_total[5m]) == 0 unless on (machine) machine_up == 0`,
  `avg(speed{line="L1"}) by (line) - on(line) target_speed`,
  `(speed - speed offset 5m) / speed offset 5m * 100`,

  // missing data
  `absent(speed{machine="press-9"})`,
  `sum(increase(parts_total{line="L3"}[1h])) or vector(0)`,
  `time() - timestamp(machine_up) > 120`,

  // harder ones
  `max_over_time(sum by (line) (rate(parts_total[5m]))[30m:1m])`,
  `(speed - avg_over_time(speed[30m])) / stddev_over_time(speed[30m])`,
  `avg_over_time((speed{machine="oven"} > bool 100)[30m:1m])`,
  `label_replace(sum by (machine) (speed{machine=~"press-.+"}), "number", "$1", "machine", "press-(.*)")`,
  `avg_over_time(speed{line="L1"}[1h] @ 1772352000)`,
];

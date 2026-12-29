/**
 * The unseen exam: 25 PostgreSQL and 40 InfluxQL queries by a writer who had not
 * seen the translator. First run: 15 of 25 right into InfluxDB, 3 more in another
 * order and 5 refused; 38 of 40 right into PostgreSQL. One left out a row without a
 * warning: a text that is no tag was taken for one.
 */
export const cases = [
  // Points of one machine, a time range, the newest ones
  { from: 'postgresql', sql: `SELECT time, speed, temp FROM readings WHERE machine = 'press-1' AND time >= '2026-03-01' AND time < '2026-03-02' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT * FROM readings WHERE time > now() - interval '1 hour' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT time, speed FROM readings WHERE machine = 'press-2' AND speed IS NOT NULL ORDER BY time DESC LIMIT 3` },
  { from: 'postgresql', sql: `SELECT time, machine, temp FROM readings WHERE machine LIKE 'press%' AND temp BETWEEN 60 AND 65 ORDER BY time, machine` },
  { from: 'postgresql', sql: `SELECT time, machine, minutes, note FROM events WHERE code IN ('E10', 'E11') AND minutes > 5 ORDER BY time` },
  { from: 'postgresql', sql: `SELECT time, machine, speed FROM readings WHERE line IS NULL ORDER BY time` },
  { from: 'postgresql', sql: `SELECT DISTINCT machine FROM readings ORDER BY machine` },

  // One value, or one row for each machine
  { from: 'postgresql', sql: `SELECT avg(temp) AS avg_temp, max(temp) AS max_temp FROM readings WHERE machine = 'oven'` },
  { from: 'postgresql', sql: `SELECT count(*) FROM readings WHERE time >= '2026-03-01 06:00:00' AND time < '2026-03-01 07:00:00' AND NOT ok` },
  { from: 'postgresql', sql: `SELECT machine, min(speed), max(speed), round(avg(speed)::numeric, 2) AS avg_speed FROM readings GROUP BY machine ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT code, count(*) AS n, sum(minutes) AS downtime FROM events GROUP BY code ORDER BY downtime DESC NULLS LAST, code` },
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine) machine, time, speed, temp FROM readings ORDER BY machine, time DESC` },
  { from: 'postgresql', sql: `SELECT machine, max(temp) AS peak FROM readings WHERE time >= '2026-03-01' GROUP BY machine HAVING max(temp) > 65 ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT machine, max(time) AS last_seen FROM readings GROUP BY machine HAVING max(time) < now() - interval '1 hour' ORDER BY machine` },

  // Per hour, per day, per quarter of an hour
  { from: 'postgresql', sql: `SELECT date_trunc('hour', time) AS hour, machine, avg(speed) AS avg_speed FROM readings WHERE time >= '2026-03-01 06:00:00' AND time < '2026-03-01 10:00:00' GROUP BY hour, machine ORDER BY hour, machine` },
  { from: 'postgresql', sql: `SELECT date_trunc('day', time)::date AS day, sum(parts) AS parts FROM readings WHERE machine <> 'oven' GROUP BY 1 ORDER BY 1` },
  { from: 'postgresql', sql: `SELECT date_bin('15 minutes', time, '2026-03-01') AS bucket, max(temp) AS max_temp FROM readings WHERE line = 'L1' AND time >= '2026-03-01' AND time < '2026-03-02' GROUP BY bucket ORDER BY bucket` },
  { from: 'postgresql', sql: `SELECT machine, count(*) FILTER (WHERE ok) AS good, count(*) FILTER (WHERE NOT ok) AS bad, count(*) AS total FROM readings GROUP BY machine ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT h AS hour, coalesce(sum(r.parts), 0) AS parts FROM generate_series('2026-03-01 05:00:00'::timestamp, '2026-03-01 10:00:00', '1 hour') AS h LEFT JOIN readings r ON r.time >= h AND r.time < h + interval '1 hour' GROUP BY h ORDER BY h` },

  // Compared with the point before, running values, percentiles
  { from: 'postgresql', sql: `SELECT time, speed - lag(speed) OVER (ORDER BY time) AS change FROM readings WHERE machine = 'press-1' AND time >= '2026-03-01' AND time < '2026-03-02' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT time, sum(parts) OVER (ORDER BY time) AS total_parts FROM readings WHERE machine = 'press-1' AND time >= '2026-03-01' AND time < '2026-03-02' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT time, temp, avg(temp) OVER (ORDER BY time ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS smooth FROM readings WHERE machine = 'oven' AND temp IS NOT NULL ORDER BY time` },
  { from: 'postgresql', sql: `SELECT machine, percentile_cont(0.5) WITHIN GROUP (ORDER BY temp) AS median_temp FROM readings GROUP BY machine ORDER BY machine` },

  // Averages of averages, a second table
  { from: 'postgresql', sql: `WITH hourly AS (SELECT machine, date_trunc('hour', time) AS hour, avg(temp) AS temp FROM readings WHERE time >= '2026-03-01' AND time < '2026-03-02' GROUP BY 1, 2) SELECT machine, max(temp) AS hottest_hour FROM hourly GROUP BY machine ORDER BY machine` },
  { from: 'postgresql', sql: `SELECT e.time, e.machine, e.code, avg(r.temp) AS temp_before FROM events e JOIN readings r ON r.machine = e.machine AND r.time BETWEEN e.time - interval '30 minutes' AND e.time GROUP BY e.time, e.machine, e.code ORDER BY e.time` },
];

export const queries = [
  // Points as they were written
  `SELECT * FROM "readings" WHERE time > now() - 1h`,
  `SELECT "speed", "temp" FROM "readings" WHERE "machine" = 'press-1' AND time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z'`,
  `SELECT "speed" FROM "readings" WHERE "machine" = 'press-2' ORDER BY time DESC LIMIT 5`,
  `SELECT "machine", "temp" FROM "readings" WHERE "machine" != 'oven' AND "temp" > 64`,
  `SELECT * FROM events WHERE code = 'E10' AND minutes >= 5`,
  `SELECT "machine", "speed", "parts" FROM "readings" WHERE "line" = 'L1' AND "ok" = false`,
  `SELECT "speed" FROM "readings" WHERE ("machine" =~ /^press-/) AND "speed" > 100 AND time >= 1772323200000ms and time <= 1772409599000ms`,
  `SELECT "minutes", "note" FROM "events" WHERE "note" =~ /belt|door/ AND time < '2026-03-02T00:00:00Z'`,
  `SELECT "speed" FROM "readings" WHERE "line" = ''`,
  `SELECT ("temp" * 9 / 5) + 32 AS "temp_f" FROM "readings" WHERE "machine" = 'oven'`,
  `SELECT * FROM "readings" GROUP BY * ORDER BY time DESC LIMIT 1`,

  // One value for a stat panel or an alert
  `SELECT mean("temp") FROM "readings" WHERE "machine" = 'oven'`,
  `SELECT last("temp") FROM "readings" GROUP BY "machine"`,
  `SELECT count("minutes"), sum("minutes") FROM "events" GROUP BY "code"`,
  `SELECT max("speed") AS "max_speed", min("speed") AS "min_speed", mean("speed") AS "avg_speed" FROM "readings" GROUP BY "machine"`,
  `SELECT max("temp") FROM "readings" WHERE "line" = 'L2' AND time >= '2026-03-01T00:00:00Z'`,
  `SELECT count("speed") FROM "readings" WHERE time > now() - 3h GROUP BY "machine"`,
  `SELECT last("speed") AS "speed", "ok" FROM "readings" WHERE "machine" = 'press-1'`,
  `SELECT distinct("note") FROM "events"`,

  // Graphs: a value per interval, with each kind of fill
  `SELECT mean("speed") FROM "readings" WHERE ("machine" = 'press-1' OR "machine" = 'press-2') AND time >= 1772344800000ms and time <= 1772359200000ms GROUP BY time(30m), "machine" fill(null)`,
  `SELECT mean("temp") FROM "readings" WHERE ("machine" =~ /^(oven|Mixer)$/) AND time >= 1772344800000ms and time <= 1772359200000ms GROUP BY time(1h), "machine" fill(previous)`,
  `SELECT sum("parts") FROM "readings" WHERE time >= '2026-02-26T00:00:00Z' AND time < '2026-03-02T00:00:00Z' GROUP BY time(1d) fill(0)`,
  `SELECT max("temp") FROM "autogen"."readings" WHERE ("line" = 'L2') AND time >= now() - 6h GROUP BY time(10m) fill(none)`,
  `SELECT mean("speed") AS "speed" FROM "readings" WHERE "machine" = 'press-1' AND time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z' GROUP BY time(20m) fill(linear)`,
  `SELECT count("minutes") FROM "events" WHERE time >= '2026-02-27T00:00:00Z' AND time < '2026-03-02T00:00:00Z' GROUP BY time(1d), "machine"`,
  `SELECT sum("parts") AS "parts" FROM "readings" WHERE time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z' GROUP BY time(1h), "line" fill(none)`,
  `SELECT max("speed") - min("speed") AS "range" FROM "readings" WHERE "line" = 'L1' AND time >= '2026-03-01T06:30:00Z' AND time < '2026-03-01T10:30:00Z' GROUP BY time(1h, 30m) fill(none)`,

  // Statistics
  `SELECT percentile("speed", 90) FROM "readings" WHERE "machine" =~ /press/ GROUP BY "machine"`,
  `SELECT median("temp"), stddev("temp"), spread("temp") FROM "readings" GROUP BY "line"`,
  `SELECT top("temp", 3), "machine" FROM "readings"`,

  // From one point to the next
  `SELECT difference("speed") FROM "readings" WHERE "machine" = 'press-1' AND time >= '2026-03-01T00:00:00Z' AND time < '2026-03-02T00:00:00Z'`,
  `SELECT non_negative_derivative(mean("temp"), 1h) FROM "readings" WHERE "machine" = 'press-1' AND time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z' GROUP BY time(30m) fill(none)`,
  `SELECT moving_average("temp", 3) FROM "readings" WHERE "line" = 'L1' GROUP BY "machine"`,
  `SELECT cumulative_sum(sum("parts")) FROM "readings" WHERE time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z' GROUP BY time(1h)`,
  `SELECT elapsed("speed", 1m) FROM "readings" WHERE "machine" = 'oven' AND time >= '2026-03-01T00:00:00Z' AND time < '2026-03-02T00:00:00Z'`,

  // Queries on the result of a query
  `SELECT sum("last") FROM (SELECT last("parts") FROM "readings" WHERE time > now() - 24h GROUP BY "machine")`,
  `SELECT "avg_temp" FROM (SELECT mean("temp") AS "avg_temp" FROM "readings" GROUP BY "machine") WHERE "avg_temp" > 60`,
  `SELECT max("hourly") FROM (SELECT mean("speed") AS "hourly" FROM "readings" WHERE time >= '2026-03-01T06:00:00Z' AND time < '2026-03-01T10:00:00Z' GROUP BY time(1h), "machine") GROUP BY "machine"`,

  // What there is: the lists behind the drop-downs of a dashboard
  `SHOW TAG VALUES FROM "readings" WITH KEY = "machine"`,
  `SHOW FIELD KEYS FROM "readings"`,
];

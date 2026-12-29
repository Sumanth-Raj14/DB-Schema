/**
 * The unseen exam: 25 PostgreSQL and 35 CQL queries by a writer who had not
 * seen the translator. First run: 17 of 25 right into Cassandra and 6 refused; 34 of
 * 35 right into PostgreSQL with the keys that the app gives, 30 without them. None
 * was wrong without a warning.
 */
export const cases = [
  // A row by its key, a few rows by their keys
  { from: 'postgresql', sql: `SELECT * FROM machines WHERE id = 2` },
  { from: 'postgresql', sql: `SELECT id, name, line FROM machines WHERE id IN (1, 3, 5)` },
  { from: 'postgresql', sql: `SELECT m.name, m.installed FROM machines m WHERE m.id = 4` },
  { from: 'postgresql', sql: `SELECT tags, limits FROM assets WHERE id = 2` },
  { from: 'postgresql', sql: `SELECT minutes, note FROM faults WHERE machine_id = 1 AND happened = '2026-03-01 08:20:00' AND code = 'W01'` },
  { from: 'postgresql', sql: `SELECT count(*) FROM machines` },

  // One partition: the newest rows, ranges of time, pages
  { from: 'postgresql', sql: `SELECT * FROM readings WHERE machine = 'press-1' ORDER BY time DESC LIMIT 5` },
  { from: 'postgresql', sql: `SELECT time, temp FROM readings WHERE machine = 'oven' AND time >= '2026-03-01' AND time < '2026-03-02' ORDER BY time` },
  { from: 'postgresql', sql: `SELECT time, speed, parts FROM readings WHERE machine = 'press-2' AND time BETWEEN '2026-02-27 00:00:00' AND '2026-03-01 06:12:30' ORDER BY time DESC` },
  { from: 'postgresql', sql: `SELECT time, speed FROM readings WHERE machine = 'press-1' AND time > now() - interval '24 hours' ORDER BY time DESC` },
  { from: 'postgresql', sql: `SELECT * FROM faults WHERE machine_id = 1 ORDER BY happened, code` },
  { from: 'postgresql', sql: `SELECT happened, code, minutes FROM faults WHERE machine_id = 1 AND (happened, code) > ('2026-03-01 08:00:00', 'E10') ORDER BY happened, code LIMIT 10` },
  { from: 'postgresql', sql: `SELECT machine, time, parts FROM readings WHERE machine IN ('oven', 'Mixer') AND time >= '2026-03-01 06:00:00'` },

  // Counts and totals of a partition, one row for each partition
  { from: 'postgresql', sql: `SELECT count(*) AS readings, min(temp) AS min_temp, max(temp) AS max_temp, avg(temp) AS avg_temp FROM readings WHERE machine = 'oven'` },
  { from: 'postgresql', sql: `SELECT machine_id, count(*) AS faults, sum(minutes) AS minutes FROM faults GROUP BY machine_id` },
  { from: 'postgresql', sql: `SELECT DISTINCT machine FROM readings` },
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine) machine, time, speed FROM readings ORDER BY machine, time DESC` },

  // Conditions on columns that are not in the key
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE running = true` },
  { from: 'postgresql', sql: `SELECT name, speed FROM machines WHERE line = 'L1' AND speed > 90` },
  { from: 'postgresql', sql: `SELECT machine_id, happened, minutes FROM faults WHERE code = 'E10' AND minutes >= 5` },

  // Work for a relational database: joins, a sort of the whole table, groups by other columns
  { from: 'postgresql', sql: `SELECT m.name, f.happened, f.code FROM faults f JOIN machines m ON m.id = f.machine_id WHERE f.minutes > 10 ORDER BY f.happened, f.code` },
  { from: 'postgresql', sql: `SELECT machine, time, temp FROM readings WHERE temp IS NOT NULL ORDER BY temp DESC LIMIT 3` },
  { from: 'postgresql', sql: `SELECT line, count(*) AS n FROM machines GROUP BY line ORDER BY n DESC, line` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE lower(name) LIKE '%oven%' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT date_trunc('day', time) AS day, sum(parts) AS parts FROM readings WHERE machine = 'press-1' GROUP BY day ORDER BY day` },
];

export const queries = [
  // A row by its key, a few rows by their keys, a small table
  `SELECT * FROM machines WHERE id = 1;`,
  `SELECT id, name, running FROM machines WHERE id IN (1, 2, 4);`,
  `SELECT name, speed FROM machines;`,
  `SELECT tags FROM assets WHERE id = 1`,
  `SELECT speed, temp FROM readings WHERE machine = 'oven' AND time = '2026-03-01T06:25:00Z'`,
  `SELECT * FROM faults WHERE machine_id = 1 AND happened = '2026-03-01 08:20:00+0000' AND code = 'W01'`,

  // The newest rows of a partition, ranges of the clustering columns
  `SELECT * FROM readings WHERE machine = 'press-1' LIMIT 10`,
  `SELECT time, temp FROM readings WHERE machine = 'press-2' LIMIT 1`,
  `SELECT time, temp FROM readings WHERE machine = 'oven' AND time >= '2026-03-01 00:00:00+0000' AND time < '2026-03-02 00:00:00+0000'`,
  `SELECT time, speed FROM readings WHERE machine = 'press-1' AND time > '2026-03-01 00:00:00+0000' ORDER BY time ASC LIMIT 5`,
  `SELECT time, parts, ok FROM readings WHERE machine = 'press-1' AND time <= toTimestamp(now()) LIMIT 3`,
  `SELECT * FROM faults WHERE machine_id = 1`,
  `SELECT happened, code, minutes, note FROM faults WHERE machine_id = 3 AND happened > '2026-02-01T00:00:00Z'`,
  `SELECT * FROM faults WHERE machine_id = 1 ORDER BY happened DESC, code DESC LIMIT 1`,
  `SELECT code, minutes FROM faults WHERE machine_id = 1 AND happened = '2026-03-01 08:20:00+0000' AND code IN ('E10', 'E11')`,
  `SELECT * FROM faults WHERE machine_id = 1 AND (happened, code) > ('2026-03-01 08:20:00+0000', 'E11') LIMIT 10`,

  // Several partitions, a few rows of each
  `SELECT machine, time, speed FROM readings WHERE machine IN ('press-1', 'press-2') PER PARTITION LIMIT 2`,
  `SELECT * FROM readings PER PARTITION LIMIT 1`,
  `SELECT machine_id, happened, code FROM faults WHERE machine_id IN (1, 2, 3) AND happened >= '2026-02-27 00:00:00+0000' AND happened < '2026-03-01 08:10:00+0000'`,
  `SELECT DISTINCT machine FROM readings`,

  // Counts and totals
  `SELECT COUNT(*) FROM readings WHERE machine = 'press-1'`,
  `SELECT count(*) AS total FROM machines`,
  `SELECT min(temp) AS min_temp, max(temp) AS max_temp, avg(temp) AS avg_temp FROM readings WHERE machine = 'oven' AND time >= '2026-03-01 00:00:00+0000'`,
  `SELECT sum(parts), avg(parts) FROM readings WHERE machine = 'press-1'`,
  `SELECT machine, count(*), max(time) AS last_seen FROM readings GROUP BY machine`,
  `SELECT machine_id, count(*) AS faults, sum(minutes) AS downtime FROM faults GROUP BY machine_id`,
  `SELECT machine_id, happened, count(*) AS codes FROM faults WHERE machine_id = 1 GROUP BY machine_id, happened`,

  // Filtering on other columns
  `SELECT id, name FROM machines WHERE running = true ALLOW FILTERING`,
  `SELECT * FROM faults WHERE code = 'E10' ALLOW FILTERING;`,
  `SELECT time, temp FROM readings WHERE machine = 'oven' AND temp > 190 ALLOW FILTERING`,
  `SELECT machine, max(temp) AS max_temp FROM readings WHERE time >= '2026-03-01 00:00:00+0000' GROUP BY machine ALLOW FILTERING`,

  // Functions of CQL
  `SELECT time, toDate(time) AS day, parts FROM readings WHERE machine = 'press-2' AND time < '2026-03-02 00:00:00+0000'`,
  `SELECT name, CAST(speed AS double) AS speed FROM machines WHERE id = 5`,
  `SELECT JSON id, name FROM machines WHERE id = 1`,
  `SELECT id, name FROM machines WHERE token(id) > token(2)`,
];

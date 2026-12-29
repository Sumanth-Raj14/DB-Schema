/**
 * The unseen exam: 40 PostgreSQL and 40 Cypher queries by a writer who had not
 * seen the translator. First run: all 40 right into Neo4j, 38 of 40 right into
 * PostgreSQL and the other two refused.
 */
// PostgreSQL: reading one table
export const cases = [
  { from: 'postgresql', sql: `SELECT * FROM machines` },
  { from: 'postgresql', sql: `SELECT id, name, speed FROM machines WHERE line = 'L1' ORDER BY speed DESC` },
  { from: 'postgresql', sql: `SELECT name FROM machines WHERE running AND speed > 50` },
  { from: 'postgresql', sql: `SELECT name, installed FROM machines WHERE installed >= '2024-01-01' AND installed < '2025-01-01' ORDER BY installed` },
  { from: 'postgresql', sql: `SELECT id, code, minutes FROM faults WHERE minutes BETWEEN 5 AND 20` },
  { from: 'postgresql', sql: `SELECT * FROM machines WHERE line IS NULL OR speed IS NULL` },
  { from: 'postgresql', sql: `SELECT name FROM machines WHERE name ILIKE 'press%' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT DISTINCT code FROM faults ORDER BY code` },
  { from: 'postgresql', sql: `SELECT id, code, happened FROM faults ORDER BY happened DESC LIMIT 3` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE id IN (1, 3, 4) AND name NOT LIKE '%A'` },
  { from: 'postgresql', sql: `SELECT id, v FROM work ORDER BY id LIMIT 2 OFFSET 1` },

  // aggregates
  { from: 'postgresql', sql: `SELECT count(*) FROM faults` },
  { from: 'postgresql', sql: `SELECT line, count(*) AS machines, avg(speed) AS avg_speed FROM machines GROUP BY line ORDER BY line` },
  { from: 'postgresql', sql: `SELECT code, sum(minutes) AS downtime FROM faults GROUP BY code HAVING sum(minutes) > 10 ORDER BY downtime DESC` },
  { from: 'postgresql', sql: `SELECT min(installed) AS first, max(installed) AS last, count(DISTINCT line) AS lines FROM machines` },
  { from: 'postgresql', sql: `SELECT count(*) FILTER (WHERE running) AS running, count(*) FILTER (WHERE NOT running) AS stopped FROM machines` },
  { from: 'postgresql', sql: `SELECT date_trunc('month', happened) AS month, count(*) AS faults, coalesce(sum(minutes), 0) AS minutes FROM faults GROUP BY 1 ORDER BY 1` },

  // expressions
  { from: 'postgresql', sql: `SELECT name, coalesce(line, 'none') AS line, round(speed / 60, 2) AS metres_per_second FROM machines ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, CASE WHEN minutes IS NULL THEN 'open' WHEN minutes >= 15 THEN 'long' ELSE 'short' END AS kind FROM faults ORDER BY id` },
  { from: 'postgresql', sql: `SELECT upper(replace(name, ' ', '_')) AS tag, length(name) AS len FROM machines WHERE name LIKE '% %' ORDER BY tag` },
  { from: 'postgresql', sql: `SELECT extract(year FROM installed) AS year, count(*) AS n FROM machines GROUP BY extract(year FROM installed) ORDER BY year` },
  { from: 'postgresql', sql: `SELECT id, happened, happened + minutes * interval '1 minute' AS ended FROM faults WHERE minutes IS NOT NULL ORDER BY id` },
  { from: 'postgresql', sql: `SELECT name, DATE '2026-03-01' - installed AS age_days FROM machines ORDER BY age_days DESC` },

  // joins
  { from: 'postgresql', sql: `SELECT m.name, f.code, f.minutes FROM faults f JOIN machines m ON m.id = f.machine_id ORDER BY f.id` },
  { from: 'postgresql', sql: `SELECT m.name, count(f.id) AS faults FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.id, m.name ORDER BY faults DESC, m.id` },
  { from: 'postgresql', sql: `SELECT m.line, sum(f.minutes) AS downtime FROM machines m JOIN faults f ON f.machine_id = m.id WHERE f.happened >= '2026-02-01' GROUP BY m.line` },
  { from: 'postgresql', sql: `SELECT f.id, f.code FROM faults f LEFT JOIN machines m ON f.machine_id = m.id WHERE m.id IS NULL` },
  { from: 'postgresql', sql: `SELECT a.name AS a, b.name AS b, a.line FROM machines a JOIN machines b ON a.line = b.line AND a.id < b.id ORDER BY a.line` },
  { from: 'postgresql', sql: `SELECT m.name, string_agg(f.code, ', ' ORDER BY f.code) AS codes FROM machines m JOIN faults f ON f.machine_id = m.id GROUP BY m.name` },

  // subqueries, set operations and CTEs
  { from: 'postgresql', sql: `SELECT name FROM machines m WHERE EXISTS (SELECT 1 FROM faults f WHERE f.machine_id = m.id AND f.code = 'E10') ORDER BY name` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE id NOT IN (SELECT machine_id FROM faults)` },
  { from: 'postgresql', sql: `SELECT name, speed FROM machines WHERE speed > (SELECT avg(speed) FROM machines)` },
  { from: 'postgresql', sql: `SELECT name AS label FROM machines WHERE running UNION ALL SELECT v FROM work WHERE n IS NOT NULL` },
  { from: 'postgresql', sql: `WITH per_machine AS (
  SELECT machine_id, count(*) AS n, sum(minutes) AS minutes FROM faults GROUP BY machine_id
)
SELECT m.name, p.n, p.minutes
FROM per_machine p
JOIN machines m ON m.id = p.machine_id
WHERE p.n > 1
ORDER BY p.minutes DESC` },
  { from: 'postgresql', sql: `SELECT m.name, (SELECT max(f.happened) FROM faults f WHERE f.machine_id = m.id) AS last_fault FROM machines m ORDER BY m.id` },

  // windows and one row per group
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine_id) machine_id, code, happened FROM faults ORDER BY machine_id, happened DESC` },
  { from: 'postgresql', sql: `SELECT name, line, speed, rank() OVER (PARTITION BY line ORDER BY speed DESC NULLS LAST) AS pos FROM machines WHERE line IS NOT NULL ORDER BY line, pos` },
  { from: 'postgresql', sql: `SELECT id, happened, sum(coalesce(minutes, 0)) OVER (ORDER BY happened) AS running_total FROM faults ORDER BY happened` },
  { from: 'postgresql', sql: `SELECT code, round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS pct FROM faults GROUP BY code ORDER BY pct DESC, code` },
  { from: 'postgresql', sql: `SELECT m.name, f.code, f.minutes
FROM machines m
LEFT JOIN LATERAL (
  SELECT code, minutes FROM faults WHERE machine_id = m.id AND minutes IS NOT NULL ORDER BY minutes DESC LIMIT 1
) f ON true
ORDER BY m.id` },
];

// Cypher: one label
export const queries = [
  `MATCH (m:machines) RETURN m.name, m.line, m.speed ORDER BY m.name`,
  `MATCH (n:machines) RETURN n LIMIT 25`,
  `MATCH (m:machines {line: 'L1'}) RETURN m.name AS name, m.speed AS speed ORDER BY speed DESC;`,
  `MATCH (f:faults) WHERE f.minutes > 5 RETURN f.code, f.minutes, f.happened`,
  `MATCH (m:machines) RETURN count(m) AS total`,
  `MATCH (m:machines) WHERE m.running = true AND m.speed >= 50 RETURN m.id, m.name`,
  `MATCH (m:machines) WHERE m.line IS NULL RETURN m.name`,
  `MATCH (m:machines) WHERE toLower(m.name) STARTS WITH 'press' RETURN m.name ORDER BY m.id`,
  `MATCH (m:machines) WHERE m.name CONTAINS 'Oven' OR m.id IN [1, 3] RETURN m.id AS id, m.name AS name`,
  `MATCH (f:faults) RETURN DISTINCT f.code AS code ORDER BY code`,
  `MATCH (f:faults) WHERE f.minutes IS NOT NULL RETURN f.id, f.code, f.minutes ORDER BY f.minutes DESC LIMIT 3`,
  `MATCH (w:work) RETURN w.v AS v, coalesce(w.n, 0) AS n ORDER BY w.id SKIP 1 LIMIT 2`,

  // aggregates and expressions
  `MATCH (f:faults) RETURN f.code AS code, count(*) AS faults ORDER BY faults DESC, code`,
  `MATCH (f:faults) RETURN min(f.minutes) AS shortest, max(f.minutes) AS longest, avg(f.minutes) AS mean, sum(f.minutes) AS total`,
  `MATCH (m:machines)
RETURN m.name AS name,
       CASE WHEN m.speed IS NULL THEN 'unknown' WHEN m.speed > 90 THEN 'fast' ELSE 'slow' END AS class
ORDER BY name`,
  `MATCH (m:machines) WHERE m.installed >= date('2024-01-01') AND m.installed < date('2025-01-01') RETURN m.name, m.installed ORDER BY m.installed`,
  `MATCH (f:faults) WHERE f.happened >= localdatetime('2026-02-01T00:00:00') RETURN f.happened.year AS year, f.happened.month AS month, count(f) AS faults ORDER BY year, month`,
  `MATCH (f:faults) WHERE f.code =~ 'E1[0-9]' RETURN f.id, f.code ORDER BY f.id`,
  `MATCH (m:machines) RETURN m.name AS name, split(m.name, ' ')[0] AS kind, size(m.name) AS length ORDER BY m.id`,
  `MATCH (m:machines) RETURN percentileCont(m.speed, 0.5) AS median, round(stDev(m.speed), 2) AS deviation`,

  // along the relationship
  `MATCH (f:faults)-[:ON_MACHINE]->(m:machines) RETURN m.name AS machine, f.code AS code, f.minutes AS minutes ORDER BY f.happened DESC`,
  `MATCH (:faults {code: 'E10'})-[:ON_MACHINE]->(m) RETURN DISTINCT m.name`,
  `MATCH (m:machines {name: 'Press A'})<-[:ON_MACHINE]-(f:faults) RETURN f.code, f.minutes ORDER BY f.happened`,
  `MATCH (m:machines)
OPTIONAL MATCH (m)<-[:ON_MACHINE]-(f:faults)
RETURN m.name AS machine, count(f) AS faults, coalesce(sum(f.minutes), 0) AS downtime
ORDER BY downtime DESC, machine`,
  `MATCH (f:faults)-[:ON_MACHINE]->(m:machines)
WITH m, count(f) AS faults
WHERE faults > 1
RETURN m.name AS name, faults
ORDER BY name`,
  `MATCH (m:machines) WHERE NOT (m)<-[:ON_MACHINE]-(:faults) RETURN m.name ORDER BY m.name`,
  `MATCH (m:machines)
WHERE EXISTS { (m)<-[:ON_MACHINE]-(f:faults) WHERE f.minutes >= 15 }
RETURN m.id, m.name`,
  `MATCH (f:faults)-[:ON_MACHINE]->(m:machines)
WITH m, f ORDER BY f.code
RETURN m.name AS machine, collect(f.code) AS codes`,
  `MATCH (f:faults) WHERE NOT EXISTS { (f)-[:ON_MACHINE]->(:machines) } RETURN f.id AS id, f.machine_id AS machine_id, f.code AS code`,
  `MATCH (m:machines)<-[:ON_MACHINE]-(f:faults) WHERE m.line = 'L1' AND f.minutes IS NOT NULL RETURN m.line AS line, sum(f.minutes) AS downtime, count(DISTINCT m) AS machines`,
  `MATCH (m:machines) RETURN m.name AS name, COUNT { (m)<-[:ON_MACHINE]-(:faults) } AS faults ORDER BY faults DESC, name LIMIT 3`,
  `UNWIND ['L1', 'L2', 'L3'] AS line
OPTIONAL MATCH (m:machines {line: line})
RETURN line, count(m) AS machines
ORDER BY line`,

  // harder ones
  `MATCH (m:machines) WHERE m.running RETURN m.name AS label, 'machine' AS source
UNION ALL
MATCH (w:work) WHERE w.n > 10 RETURN w.v AS label, 'work' AS source`,
  `MATCH (f:faults)-[:ON_MACHINE]->(m:machines)
WITH m, f ORDER BY f.happened DESC
WITH m, collect(f)[0] AS last
RETURN m.name AS machine, last.code AS code, last.happened AS happened`,
  `MATCH (a:faults)-[:ON_MACHINE]->(m:machines)<-[:ON_MACHINE]-(b:faults)
WHERE a.happened < b.happened
RETURN m.name AS machine, a.code AS first, b.code AS next, duration.inSeconds(a.happened, b.happened).minutes AS gap`,
  `MATCH (f:faults)
WITH sum(f.minutes) AS total
MATCH (f:faults) WHERE f.minutes IS NOT NULL
WITH f.code AS code, total, sum(f.minutes) AS minutes
RETURN code, round(100.0 * minutes / total, 1) AS pct
ORDER BY pct DESC`,
  `MATCH (m:machines)
CALL (m) {
  MATCH (m)<-[:ON_MACHINE]-(f:faults)
  WHERE f.minutes IS NOT NULL
  RETURN f
  ORDER BY f.minutes DESC
  LIMIT 1
}
RETURN m.name AS machine, f.code AS worst, f.minutes AS minutes`,
  `MATCH (m:machines) RETURN m.name AS name, [(m)<-[:ON_MACHINE]-(f:faults) WHERE f.minutes > 10 | f.code] AS longFaults ORDER BY m.id`,
  `MATCH (m:machines) WHERE m.speed IS NOT NULL
WITH avg(m.speed) AS mean, collect(m) AS ms
UNWIND ms AS m
WITH m, mean WHERE m.speed > mean
RETURN m {.id, .name, .speed} AS machine
ORDER BY m.id`,
  `MATCH (m:machines)
RETURN m.name AS name, duration.inDays(m.installed, date('2026-03-01')).days AS age
ORDER BY age DESC`,
];

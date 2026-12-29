/**
 * The unseen exam: 60 PostgreSQL and 60 MongoDB queries by a writer who had not
 * seen the translator. First run: 55 of 60 right into MongoDB, 55 of 58 right
 * into PostgreSQL, none wrong without a warning.
 */
export const cases = [
  { from: 'postgresql', sql: `SELECT * FROM machines ORDER BY id;` },
  { from: 'postgresql', sql: `SELECT id, name, speed FROM machines WHERE line = 'L1' ORDER BY speed DESC` },
  { from: 'postgresql', sql: `SELECT id, name, installed
FROM machines
WHERE running = true
  AND installed + INTERVAL '2 years' <= '2026-03-01'
ORDER BY installed` },
  { from: 'postgresql', sql: `select count(*) as open_faults from faults where minutes is null` },
  { from: 'postgresql', sql: `SELECT DISTINCT code FROM faults ORDER BY code` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE name ILIKE '%press%' ORDER BY name LIMIT 10 OFFSET 0` },
  { from: 'postgresql', sql: `SELECT id, machine_id, code, happened FROM faults ORDER BY happened DESC, id DESC LIMIT 3;` },
  { from: 'postgresql', sql: `SELECT id, name, line FROM machines WHERE line IS NULL OR line <> 'L1' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, code, minutes FROM faults WHERE minutes BETWEEN 5 AND 15 AND code IN ('E10', 'E11') ORDER BY minutes, id` },
  { from: 'postgresql', sql: `SELECT name,
       COALESCE(line, 'unassigned') AS line,
       DATE '2026-03-01' - installed AS days_in_service
FROM machines
ORDER BY days_in_service DESC` },
  { from: 'postgresql', sql: `SELECT MIN(installed) AS first_installed, MAX(installed) AS last_installed, COUNT(speed) AS with_speed, ROUND(AVG(speed), 2) AS avg_speed FROM machines` },
  { from: 'postgresql', sql: `SELECT * FROM faults WHERE happened >= '2026-02-01' AND happened < '2026-03-01' ORDER BY happened` },
  { from: 'postgresql', sql: `SELECT name, speed * 60 AS per_hour FROM machines WHERE speed IS NOT NULL ORDER BY per_hour DESC` },
  { from: 'postgresql', sql: `SELECT line, COUNT(*) AS machine_count FROM machines GROUP BY line ORDER BY machine_count DESC, line` },
  { from: 'postgresql', sql: `SELECT id, UPPER(name) AS name_upper, LENGTH(name) AS name_length FROM machines WHERE name ~ '[0-9]$' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT name, running FROM machines ORDER BY CASE WHEN running THEN 0 ELSE 1 END, name` },
  { from: 'postgresql', sql: `select sum(minutes) as total_minutes, round(avg(minutes), 1) as avg_minutes from faults where machine_id = 1` },
  { from: 'postgresql', sql: `SELECT id, v, n FROM work WHERE n > 5 OR n IS NULL ORDER BY n DESC NULLS LAST, id` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE name LIKE 'Oven\\_%' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT f.id, f.code, m.name AS machine FROM faults f JOIN machines m ON m.id = f.machine_id ORDER BY f.id` },

  { from: 'postgresql', sql: `SELECT m.id, m.name, COUNT(f.id) AS fault_count, COALESCE(SUM(f.minutes), 0) AS downtime
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.id, m.name
ORDER BY downtime DESC, m.id` },
  { from: 'postgresql', sql: `SELECT m.id, m.name
FROM machines m
WHERE NOT EXISTS (SELECT 1 FROM faults f WHERE f.machine_id = m.id)
ORDER BY m.id` },
  { from: 'postgresql', sql: `SELECT name FROM machines WHERE id IN (SELECT machine_id FROM faults WHERE code = 'E10') ORDER BY name` },
  { from: 'postgresql', sql: `SELECT to_char(happened, 'YYYY-MM') AS month, COUNT(*) AS faults, SUM(minutes) AS minutes
FROM faults
GROUP BY to_char(happened, 'YYYY-MM')
ORDER BY month` },
  { from: 'postgresql', sql: `SELECT code, COUNT(*) AS cnt, AVG(minutes) AS avg_min FROM faults GROUP BY code HAVING COUNT(*) > 1 ORDER BY cnt DESC;` },
  { from: 'postgresql', sql: `SELECT id, name,
  CASE
    WHEN speed IS NULL THEN 'unknown'
    WHEN speed >= 100 THEN 'fast'
    WHEN speed >= 50 THEN 'medium'
    ELSE 'slow'
  END AS speed_class
FROM machines
ORDER BY id` },
  { from: 'postgresql', sql: `SELECT line,
       COUNT(*) FILTER (WHERE running) AS running_now,
       COUNT(*) FILTER (WHERE NOT running) AS stopped
FROM machines
GROUP BY line
ORDER BY line NULLS FIRST` },
  { from: 'postgresql', sql: `SELECT SUM(CASE WHEN code LIKE 'E%' THEN minutes ELSE 0 END) AS e_minutes,
       SUM(CASE WHEN code LIKE 'E%' THEN 0 ELSE minutes END) AS other_minutes,
       COUNT(DISTINCT machine_id) AS machines_hit
FROM faults` },
  { from: 'postgresql', sql: `select happened::date as day, count(*) as faults, max(minutes) as longest
from faults
group by happened::date
order by day desc` },
  { from: 'postgresql', sql: `SELECT name AS label, 'machine' AS kind FROM machines
UNION ALL
SELECT DISTINCT code, 'fault' FROM faults
ORDER BY kind, label` },
  { from: 'postgresql', sql: `SELECT id, name, line, running, COUNT(*) OVER () AS total
FROM machines
WHERE LOWER(name) LIKE LOWER('%EN%') OR line = 'L1'
ORDER BY name ASC
LIMIT 2 OFFSET 2` },
  { from: 'postgresql', sql: `SELECT EXTRACT(YEAR FROM installed) AS year, COUNT(*) AS installed_count
FROM machines
GROUP BY EXTRACT(YEAR FROM installed)
ORDER BY year` },
  { from: 'postgresql', sql: `SELECT f.id,
       COALESCE(m.name, 'machine #' || f.machine_id) AS machine,
       f.code,
       COALESCE(f.minutes::text, '-') AS minutes
FROM faults f
LEFT JOIN machines m ON m.id = f.machine_id
ORDER BY f.id` },
  { from: 'postgresql', sql: `SELECT id, INITCAP(name) AS title, SPLIT_PART(name, ' ', 1) AS first_word, REPLACE(LOWER(TRIM(name)), ' ', '-') AS slug FROM machines ORDER BY id` },
  { from: 'postgresql', sql: `SELECT name, speed, speed - (SELECT AVG(speed) FROM machines) AS diff_from_avg
FROM machines
WHERE speed > (SELECT AVG(speed) FROM machines)
ORDER BY speed DESC` },
  { from: 'postgresql', sql: `SELECT m.line, f.code, COUNT(*) AS hits
FROM faults f
INNER JOIN machines m ON f.machine_id = m.id
WHERE m.line IS NOT NULL
GROUP BY m.line, f.code
ORDER BY m.line, hits DESC, f.code` },
  { from: 'postgresql', sql: `SELECT m.name, f.code, f.minutes, w.v AS work_item, w.n AS target
FROM machines m
JOIN faults f ON f.machine_id = m.id
JOIN work w ON w.id = m.id
WHERE f.minutes IS NOT NULL
ORDER BY f.id` },
  { from: 'postgresql', sql: `SELECT id, code, minutes / 60 AS hours, minutes % 60 AS rest_minutes FROM faults WHERE minutes IS NOT NULL ORDER BY id` },
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine_id) machine_id, code, happened
FROM faults
ORDER BY machine_id, happened DESC` },
  { from: 'postgresql', sql: `SELECT LEFT(code, 1) AS family,
       COUNT(*) AS faults,
       COUNT(DISTINCT code) AS codes,
       MAX(CAST(RIGHT(code, 2) AS int)) AS highest_number
FROM faults
GROUP BY LEFT(code, 1)
ORDER BY family` },

  { from: 'postgresql', sql: `WITH ranked AS (
  SELECT f.*, ROW_NUMBER() OVER (PARTITION BY f.machine_id ORDER BY f.happened DESC) AS rn
  FROM faults f
)
SELECT m.id, m.name, r.code AS last_code, r.happened AS last_fault
FROM machines m
LEFT JOIN ranked r ON r.machine_id = m.id AND r.rn = 1
ORDER BY m.id;` },
  { from: 'postgresql', sql: `SELECT id, happened, minutes,
       SUM(COALESCE(minutes, 0)) OVER (ORDER BY happened, id) AS running_minutes
FROM faults
ORDER BY happened, id` },
  { from: 'postgresql', sql: `SELECT code, SUM(minutes) AS minutes,
       ROUND(100.0 * SUM(minutes) / SUM(SUM(minutes)) OVER (), 1) AS pct
FROM faults
GROUP BY code
ORDER BY minutes DESC, code` },
  { from: 'postgresql', sql: `SELECT machine_id, code, happened,
       ROUND(EXTRACT(EPOCH FROM happened - LAG(happened) OVER (PARTITION BY machine_id ORDER BY happened)) / 3600, 1) AS hours_since_previous
FROM faults
ORDER BY machine_id, happened` },
  { from: 'postgresql', sql: `SELECT line, name, speed
FROM (
  SELECT line, name, speed,
         RANK() OVER (PARTITION BY line ORDER BY speed DESC NULLS LAST) AS rk
  FROM machines
) t
WHERE rk = 1
ORDER BY line` },
  { from: 'postgresql', sql: `SELECT m.name, x.code, x.minutes
FROM machines m
CROSS JOIN LATERAL (
  SELECT f.code, f.minutes
  FROM faults f
  WHERE f.machine_id = m.id
  ORDER BY f.minutes DESC NULLS LAST
  LIMIT 1
) x
ORDER BY m.name` },
  { from: 'postgresql', sql: `WITH per_line AS (
  SELECT m.line, SUM(f.minutes) AS downtime, COUNT(DISTINCT m.id) AS machines
  FROM machines m
  JOIN faults f ON f.machine_id = m.id
  GROUP BY m.line
), total AS (
  SELECT SUM(downtime) AS all_downtime FROM per_line
)
SELECT p.line, p.machines, p.downtime, ROUND(p.downtime * 100.0 / t.all_downtime, 2) AS share
FROM per_line p
CROSS JOIN total t
ORDER BY p.downtime DESC` },
  { from: 'postgresql', sql: `SELECT m.name,
       COUNT(f.id) FILTER (WHERE f.happened >= '2026-01-01' AND f.happened < '2026-02-01') AS jan,
       COUNT(f.id) FILTER (WHERE f.happened >= '2026-02-01' AND f.happened < '2026-03-01') AS feb,
       COUNT(f.id) FILTER (WHERE f.happened >= '2026-03-01' AND f.happened < '2026-04-01') AS mar
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.name
ORDER BY m.name` },
  { from: 'postgresql', sql: `SELECT to_char(d.month, 'YYYY-MM') AS month, COUNT(f.id) AS faults, COALESCE(SUM(f.minutes), 0) AS minutes
FROM generate_series(TIMESTAMP '2025-11-01', TIMESTAMP '2026-03-01', INTERVAL '1 month') AS d(month)
LEFT JOIN faults f ON date_trunc('month', f.happened) = d.month
GROUP BY d.month
ORDER BY d.month` },
  { from: 'postgresql', sql: `SELECT m.id, m.name,
       (SELECT COUNT(*) FROM faults f WHERE f.machine_id = m.id) AS fault_count,
       (SELECT MAX(f.happened) FROM faults f WHERE f.machine_id = m.id) AS last_fault
FROM machines m
WHERE m.running
ORDER BY m.id` },
  { from: 'postgresql', sql: `SELECT name, line, speed,
       ROUND(AVG(speed) OVER (PARTITION BY line), 2) AS line_avg,
       speed - AVG(speed) OVER (PARTITION BY line) AS diff
FROM machines
WHERE speed IS NOT NULL
ORDER BY line, speed DESC` },
  { from: 'postgresql', sql: `SELECT COALESCE(m.id, f.machine_id) AS machine_id, m.name, COALESCE(f.cnt, 0) AS faults
FROM machines m
FULL OUTER JOIN (
  SELECT machine_id, COUNT(*) AS cnt FROM faults GROUP BY machine_id
) f ON f.machine_id = m.id
ORDER BY 1` },
  { from: 'postgresql', sql: `SELECT m.name, STRING_AGG(DISTINCT f.code, ', ' ORDER BY f.code) AS codes, COUNT(*) AS fault_count
FROM machines m
JOIN faults f ON f.machine_id = m.id
GROUP BY m.id, m.name
ORDER BY fault_count DESC, m.id` },
  { from: 'postgresql', sql: `WITH monthly AS (
  SELECT date_trunc('month', happened) AS month, COUNT(*) AS faults, COALESCE(SUM(minutes), 0) AS minutes
  FROM faults
  GROUP BY 1
)
SELECT to_char(month, 'Mon YYYY') AS label,
       faults,
       faults - LAG(faults, 1, 0) OVER (ORDER BY month) AS change,
       SUM(minutes) OVER (ORDER BY month) AS minutes_to_date
FROM monthly
ORDER BY month` },
  { from: 'postgresql', sql: `SELECT code FROM faults
EXCEPT
SELECT f.code FROM faults f JOIN machines m ON m.id = f.machine_id WHERE m.running
ORDER BY code` },
  { from: 'postgresql', sql: `SELECT a.line, a.name AS first_machine, b.name AS second_machine
FROM machines a
JOIN machines b ON a.line = b.line AND a.id < b.id
ORDER BY a.line` },
  { from: 'postgresql', sql: `SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes) AS median_minutes, MIN(minutes) AS shortest, MAX(minutes) AS longest FROM faults` },
  { from: 'postgresql', sql: `SELECT DISTINCT machine_id,
       FIRST_VALUE(code) OVER (PARTITION BY machine_id ORDER BY happened) AS first_code,
       LAST_VALUE(code) OVER (PARTITION BY machine_id ORDER BY happened ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS last_code
FROM faults
ORDER BY machine_id` },
  { from: 'postgresql', sql: `SELECT CASE WHEN GROUPING(code) = 1 THEN 'TOTAL' ELSE code END AS code,
       COUNT(*) AS faults,
       SUM(minutes) AS minutes
FROM faults
GROUP BY ROLLUP (code)
ORDER BY GROUPING(code), code` },
  { from: 'postgresql', sql: `WITH f AS (
  SELECT machine_id, COUNT(*) AS faults, SUM(minutes) AS downtime, MIN(happened) AS first_at, MAX(happened) AS last_at
  FROM faults
  GROUP BY machine_id
)
SELECT m.name,
       f.faults,
       ROUND(f.downtime::numeric / NULLIF(f.faults, 0), 1) AS minutes_per_fault,
       ROUND((EXTRACT(EPOCH FROM f.last_at - f.first_at) / 86400)::numeric, 2) AS span_days,
       CASE
         WHEN f.downtime IS NULL THEN 'no data'
         WHEN f.faults > 1 AND f.downtime > 30 THEN 'check'
         ELSE 'ok'
       END AS status
FROM f
JOIN machines m ON m.id = f.machine_id
ORDER BY m.name` },
];

export const queries = [
  `db.machines.find()`,
  `db.machines.find({ line: "L1" }, { _id: 0, id: 1, name: 1, speed: 1 }).sort({ speed: -1 })`,
  `db.faults.find({ code: { $in: ["E10", "E11"] } }, { _id: 0, id: 1, code: 1, machine_id: 1 }).sort({ id: 1 })`,
  `db.machines.find({ $nor: [{ running: false }, { speed: { $lt: 100 } }] }).sort({ id: 1 })`,
  `db.faults.find({
  happened: { $gte: ISODate("2026-02-01T00:00:00Z"), $lt: ISODate("2026-03-01T00:00:00Z") }
}, { _id: 0 }).sort({ happened: 1 })`,
  `db.machines.countDocuments({ running: true })`,
  `db.faults.distinct("code")`,
  `db.machines.find({ name: /^press/i }, { name: 1, line: 1, _id: 0 }).sort({ name: 1 });`,
  `db.faults.find().sort({ happened: -1 }).limit(3)`,
  `db.machines.find({ line: { $ne: 'L1' } }, { _id: 0, id: 1, name: 1, line: 1 }).sort({ id: 1 })`,
  `db.work.find({ n: null }, { _id: 0, id: 1, v: 1 })`,
  `db.machines.find({ $or: [{ speed: { $lt: 50 } }, { running: false }] }, { _id: 0, id: 1, name: 1, running: 1, speed: 1 }).sort({ id: 1 })`,
  `db.machines.find({}, { _id: 0, id: 1, name: 1 }).sort({ name: 1 }).skip(2).limit(2)`,
  `db.faults.countDocuments({ minutes: { $gt: 5, $lte: 60 }, code: { $nin: ["X99"] } })`,
  `db.machines.distinct('line', { line: { $ne: null } })`,
  `db.machines.findOne({ id: 3 }, { _id: 0, name: 1, installed: 1, seen: 1 })`,
  `db.machines.find({ "name": { "$regex": "oven", "$options": "i" }, "running": { "$ne": true } }, { "_id": 0, "id": 1, "name": 1 })`,
  `db.faults.find({ minutes: { $not: { $gt: 10 } } }, { _id: 0, id: 1, minutes: 1 }).sort({ id: 1 })`,
  `db.faults.aggregate([
  { $group: { _id: "$code", count: { $sum: 1 } } },
  { $sort: { count: -1, _id: 1 } }
])`,
  `db.faults.aggregate([
  { $match: { machine_id: 1 } },
  { $group: { _id: null, total: { $sum: "$minutes" }, worst: { $max: "$minutes" }, faults: { $sum: 1 } } },
  { $project: { _id: 0 } }
])`,

  `db.faults.aggregate([{ $match: { machine_id: { $in: [1, 2] } } }, { $sortByCount: "$code" }])`,
  `db.machines.aggregate([
  {
    $group: {
      _id: "$line",
      avgSpeed: { $avg: "$speed" },
      machines: { $sum: 1 },
      running: { $sum: { $cond: ["$running", 1, 0] } }
    }
  },
  { $sort: { _id: 1 } }
])`,
  `db.faults.aggregate([
  { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$happened" } }, faults: { $sum: 1 }, minutes: { $sum: "$minutes" } } },
  { $project: { _id: 0, month: "$_id", faults: 1, minutes: 1 } },
  { $sort: { month: 1 } }
])`,
  `db.faults.aggregate([
  { $lookup: { from: "machines", localField: "machine_id", foreignField: "id", as: "machine" } },
  { $unwind: "$machine" },
  { $project: { _id: 0, id: 1, code: 1, minutes: 1, machine: "$machine.name", line: "$machine.line" } },
  { $sort: { id: 1 } }
])`,
  `db.machines.aggregate([
  { $lookup: { from: 'faults', localField: 'id', foreignField: 'machine_id', as: 'faults' } },
  { $match: { faults: { $size: 0 } } },
  { $project: { _id: 0, id: 1, name: 1 } },
  { $sort: { id: 1 } }
])`,
  `db.machines.aggregate([
  { $lookup: { from: "faults", localField: "id", foreignField: "machine_id", as: "faults" } },
  {
    $project: {
      _id: 0,
      id: 1,
      name: 1,
      faultCount: { $size: "$faults" },
      downtime: { $sum: "$faults.minutes" },
      lastFault: { $max: "$faults.happened" }
    }
  },
  { $sort: { downtime: -1, id: 1 } }
])`,
  `db.machines.aggregate([
  {
    $addFields: {
      speedClass: {
        $switch: {
          branches: [
            { case: { $gte: ["$speed", 100] }, then: "fast" },
            { case: { $gte: ["$speed", 50] }, then: "medium" },
            { case: { $gt: ["$speed", 0] }, then: "slow" }
          ],
          default: "unknown"
        }
      }
    }
  },
  { $project: { _id: 0, id: 1, name: 1, speedClass: 1 } },
  { $sort: { id: 1 } }
])`,
  `db.machines.aggregate([{ $sort: { id: 1 } }, { $project: { _id: 0, label: { $concat: ["$name", " (", { $ifNull: ["$line", "no line"] }, ")"] }, shout: { $toUpper: "$name" } } }])`,
  `db.machines.aggregate([
  {
    $project: {
      _id: 0,
      name: 1,
      daysInService: { $dateDiff: { startDate: "$installed", endDate: ISODate("2026-03-01T00:00:00Z"), unit: "day" } },
      hoursSinceSeen: { $round: [{ $divide: [{ $subtract: [ISODate("2026-03-02T00:00:00Z"), "$seen"] }, 3600000] }, 1] }
    }
  },
  { $sort: { daysInService: -1 } }
])`,
  `db.faults.aggregate([
  { $match: { minutes: { $ne: null } } },
  {
    $bucket: {
      groupBy: "$minutes",
      boundaries: [0, 10, 30, 120],
      output: { faults: { $sum: 1 }, total: { $sum: "$minutes" } }
    }
  },
  { $sort: { _id: 1 } }
])`,
  `db.machines.aggregate([ { $match: { running: true, line: "L2" } }, { $count: "running_on_l2" } ])`,
  `db.getCollection("faults").aggregate([
  { "$group": { "_id": "$machine_id", "total": { "$sum": "$minutes" }, "count": { "$sum": 1 } } },
  { "$match": { "total": { "$gte": 20 } } },
  { "$sort": { "total": -1 } }
])`,
  `db.faults.aggregate([
  { $group: { _id: { $dateTrunc: { date: "$happened", unit: "week", startOfWeek: "monday" } }, faults: { $sum: 1 }, longest: { $max: "$minutes" } } },
  { $sort: { _id: 1 } }
])`,
  `db.machines.find({ $expr: { $gt: [{ $strLenCP: "$name" }, 6] } }, { _id: 0, id: 1, name: 1 }).sort({ id: 1 })`,
  `db.faults.aggregate([
  { $set: { hours: { $round: [{ $divide: ["$minutes", 60] }, 2] } } },
  { $unset: ["_id", "minutes"] },
  { $sort: { id: 1 } }
])`,
  `db.faults.aggregate([
  {
    $project: {
      _id: 0,
      id: 1,
      family: { $substrCP: ["$code", 0, 1] },
      number: { $toInt: { $substrCP: ["$code", 1, 2] } },
      isError: { $regexMatch: { input: "$code", regex: /^E/ } }
    }
  },
  { $sort: { id: 1 } }
])`,
  `db.machines.find({ speed: { $ne: null } }, { _id: 0, name: 1, perHour: { $multiply: ["$speed", 60] } }).sort({ speed: -1 }).toArray()`,
  `db.machines.aggregate([
  { $group: { _id: { year: { $year: "$installed" }, month: { $month: "$installed" } }, machines: { $sum: 1 } } },
  { $project: { _id: 0, year: "$_id.year", month: "$_id.month", machines: 1 } },
  { $sort: { year: 1, month: 1 } }
])`,
  `db.machines.aggregate([
  { $match: { $or: [{ name: { $regex: 'en', $options: 'i' } }, { line: 'L1' }] } },
  { $sort: { name: 1 } },
  { $skip: 1 },
  { $limit: 2 },
  { $project: { _id: 0, id: 1, name: 1, firstWord: { $arrayElemAt: [{ $split: ['$name', ' '] }, 0] } } }
])`,
  `db.faults.aggregate([
  { $sort: { happened: -1 } },
  { $group: { _id: "$machine_id", last: { $first: "$$ROOT" } } },
  { $replaceRoot: { newRoot: "$last" } },
  { $sort: { machine_id: 1 } }
])`,

  `db.machines.aggregate([
  {
    $lookup: {
      from: "faults",
      let: { mid: "$id" },
      pipeline: [
        { $match: { $expr: { $eq: ["$machine_id", "$$mid"] } } },
        { $sort: { happened: -1 } },
        { $limit: 1 },
        { $project: { _id: 0, code: 1, happened: 1 } }
      ],
      as: "latest"
    }
  },
  { $unwind: { path: "$latest", preserveNullAndEmptyArrays: true } },
  { $project: { _id: 0, id: 1, name: 1, lastCode: "$latest.code", lastFault: "$latest.happened" } },
  { $sort: { id: 1 } }
])`,
  `db.faults.aggregate([
  {
    $setWindowFields: {
      sortBy: { happened: 1 },
      output: {
        runningMinutes: { $sum: "$minutes", window: { documents: ["unbounded", "current"] } }
      }
    }
  },
  { $project: { _id: 0, id: 1, happened: 1, minutes: 1, runningMinutes: 1 } },
  { $sort: { happened: 1 } }
])`,
  `db.machines.aggregate([
  { $setWindowFields: { partitionBy: "$line", sortBy: { speed: -1 }, output: { rank: { $rank: {} } } } },
  { $match: { rank: 1 } },
  { $project: { _id: 0, line: 1, name: 1, speed: 1 } },
  { $sort: { line: 1 } }
])`,
  `db.faults.aggregate([
  { $group: { _id: "$code", minutes: { $sum: "$minutes" } } },
  { $setWindowFields: { output: { total: { $sum: "$minutes" } } } },
  { $project: { _id: 0, code: "$_id", minutes: 1, pct: { $round: [{ $multiply: [{ $divide: ["$minutes", "$total"] }, 100] }, 1] } } },
  { $sort: { minutes: -1 } }
])`,
  `db.faults.aggregate([
  {
    $setWindowFields: {
      partitionBy: "$machine_id",
      sortBy: { happened: 1 },
      output: { previous: { $shift: { output: "$happened", by: -1, default: null } } }
    }
  },
  {
    $project: {
      _id: 0,
      machine_id: 1,
      code: 1,
      happened: 1,
      minutesSincePrevious: { $dateDiff: { startDate: "$previous", endDate: "$happened", unit: "minute" } }
    }
  },
  { $sort: { machine_id: 1, happened: 1 } }
])`,
  `db.machines.aggregate([
  { $project: { _id: 0, label: "$name", kind: "machine" } },
  { $unionWith: { coll: "work", pipeline: [{ $project: { _id: 0, label: "$v", kind: "work" } }] } },
  { $sort: { kind: 1, label: 1 } }
])`,
  `db.faults.aggregate([
  { $match: { minutes: { $ne: null } } },
  {
    $group: {
      _id: "$machine_id",
      worstCode: { $top: { sortBy: { minutes: -1 }, output: "$code" } },
      worstMinutes: { $max: "$minutes" }
    }
  },
  { $sort: { _id: 1 } }
])`,
  `db.faults.aggregate([
  {
    '$group': {
      '_id': '$machine_id',
      'e10': { '$sum': { '$cond': [{ '$eq': ['$code', 'E10'] }, 1, 0] } },
      'other': { '$sum': { '$cond': [{ '$ne': ['$code', 'E10'] }, 1, 0] } },
      'avg_minutes': { '$avg': '$minutes' }
    }
  },
  { '$sort': { 'e10': -1, '_id': 1 } }
], { allowDiskUse: true })`,
  `db.machines.aggregate([
  { $lookup: { from: "faults", localField: "id", foreignField: "machine_id", as: "f" } },
  { $unwind: "$f" },
  { $lookup: { from: "work", localField: "id", foreignField: "id", as: "w" } },
  { $unwind: "$w" },
  { $match: { "f.minutes": { $gte: 5 } } },
  { $project: { _id: 0, faultId: "$f.id", machine: "$name", code: "$f.code", minutes: "$f.minutes", workItem: "$w.v", target: "$w.n" } },
  { $sort: { faultId: 1 } }
])`,
  `db.faults.aggregate([
  { $lookup: { from: "machines", localField: "machine_id", foreignField: "id", as: "m" } },
  { $unwind: "$m" },
  { $group: { _id: "$m.line", downtime: { $sum: "$minutes" } } },
  { $group: { _id: null, total: { $sum: "$downtime" }, lines: { $push: { line: "$_id", downtime: "$downtime" } } } },
  { $unwind: "$lines" },
  { $project: { _id: 0, line: "$lines.line", downtime: "$lines.downtime", share: { $round: [{ $divide: ["$lines.downtime", "$total"] }, 3] } } },
  { $sort: { downtime: -1 } }
])`,
  `db.machines.aggregate([
  { $match: { running: true } },
  { $lookup: { from: "faults", localField: "id", foreignField: "machine_id", as: "faults" } },
  {
    $addFields: {
      longFaults: { $size: { $filter: { input: "$faults", as: "f", cond: { $gte: ["$$f.minutes", 10] } } } },
      shortFaults: { $size: { $filter: { input: "$faults", as: "f", cond: { $lt: ["$$f.minutes", 10] } } } }
    }
  },
  { $project: { _id: 0, id: 1, name: 1, longFaults: 1, shortFaults: 1 } },
  { $sort: { id: 1 } }
])`,
  `db.faults.aggregate([
  { $addFields: { hour: { $hour: "$happened" } } },
  { $addFields: { shift: { $cond: { if: { $and: [{ $gte: ["$hour", 6] }, { $lt: ["$hour", 18] }] }, then: "day", else: "night" } } } },
  { $group: { _id: "$shift", faults: { $sum: 1 }, minutes: { $sum: "$minutes" }, firstAt: { $min: "$happened" } } },
  { $sort: { _id: 1 } }
])`,
  `db.faults.aggregate([
  {
    $setWindowFields: {
      sortBy: { happened: 1 },
      output: {
        position: { $documentNumber: {} },
        movingAvg: { $avg: "$minutes", window: { documents: [-1, 0] } }
      }
    }
  },
  { $project: { _id: 0, position: 1, id: 1, movingAvg: 1 } },
  { $sort: { position: 1 } }
])`,
  `db.faults.aggregate([
  { $lookup: { from: "machines", localField: "machine_id", foreignField: "id", as: "m" } },
  { $unwind: "$m" },
  { $group: { _id: "$m.line", codes: { $addToSet: "$code" }, machines: { $addToSet: "$machine_id" } } },
  { $project: { _id: 0, line: "$_id", distinctCodes: { $size: "$codes" }, distinctMachines: { $size: "$machines" } } },
  { $sort: { line: 1 } }
])`,
  `db.faults.aggregate([
  { $sort: { id: 1 } },
  { $group: { _id: "$machine_id", codes: { $push: "$code" }, faults: { $sum: 1 } } },
  { $sort: { _id: 1 } }
])`,
  `db.machines.aggregate([
  { $setWindowFields: { output: { avgSpeed: { $avg: "$speed" } } } },
  { $match: { $expr: { $gt: ["$speed", "$avgSpeed"] } } },
  { $project: { _id: 0, name: 1, speed: 1, above: { $subtract: ["$speed", "$avgSpeed"] } } },
  { $sort: { speed: -1 } }
])`,
  `db.machines.aggregate([
  { $set: { nextService: { $dateAdd: { startDate: "$installed", unit: "month", amount: 6 } } } },
  { $match: { nextService: { $gte: new Date("2024-07-01") } } },
  { $sort: { nextService: 1 } },
  { $project: { _id: 0, name: 1, nextService: 1, due: { $dateToString: { date: "$nextService", format: "%d.%m.%Y" } } } }
])`,
  `db.faults.aggregate([
  { $lookup: { from: "machines", localField: "machine_id", foreignField: "id", as: "m" } },
  { $unwind: { path: "$m", preserveNullAndEmptyArrays: true } },
  { $group: { _id: { $ifNull: ["$m.name", "unknown machine"] }, faults: { $sum: 1 }, minutes: { $sum: { $ifNull: ["$minutes", 0] } } } },
  { $sort: { faults: -1, _id: 1 } }
])`,
  `db.faults.aggregate([
  { $group: { _id: "$code", faults: { $sum: 1 }, minutes: { $sum: "$minutes" } } },
  { $project: { _id: 0, label: "$_id", faults: 1, minutes: 1, ord: { $literal: 1 } } },
  {
    $unionWith: {
      coll: "faults",
      pipeline: [
        { $group: { _id: null, faults: { $sum: 1 }, minutes: { $sum: "$minutes" } } },
        { $project: { _id: 0, label: "TOTAL", faults: 1, minutes: 1, ord: { $literal: 2 } } }
      ]
    }
  },
  { $sort: { ord: 1, label: 1 } },
  { $unset: "ord" }
])`,
  `db.machines.aggregate([
  {
    $lookup: {
      from: "faults",
      localField: "id",
      foreignField: "machine_id",
      pipeline: [{ $match: { minutes: { $gte: 5 } } }, { $count: "n" }],
      as: "counted"
    }
  },
  { $set: { realFaults: { $ifNull: [{ $first: "$counted.n" }, 0] } } },
  { $project: { _id: 0, id: 1, name: 1, realFaults: 1 } },
  { $sort: { realFaults: -1, id: 1 } }
])`,
];

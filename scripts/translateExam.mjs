/**
 * Whole queries people write at work, for verify-translate.mjs. The first two
 * lists were written by someone who had not seen the translator, and each was run
 * once before anything was fixed for it (177 of 226 right, then 186 of 226, of
 * which some with a warning); the last one goes after what the first run got wrong:
 * JSON as rows, CREATE TABLE, joined updates and deletes, MERGE.
 */
const q = String.raw;
const work = 'SELECT id, v, n FROM work ORDER BY id';
const pg = 'postgresql';

const unseen = [
  // ---- postgresql
  { from: pg, sql: q`SELECT id, name, to_char(installed, 'DD Mon YYYY') AS installed_on, to_char(seen, 'HH24:MI') AS last_seen
FROM machines
ORDER BY id` },
  { from: pg, sql: q`SELECT date_trunc('month', happened)::date AS month, count(*) AS faults, sum(minutes) AS minutes
FROM faults
GROUP BY 1
ORDER BY 1` },
  { from: pg, sql: q`SELECT id, name, line FROM machines WHERE name ILIKE 'press%' OR name ILIKE '%mix%' ORDER BY id DESC` },
  { from: pg, sql: q`SELECT id, code, happened::date AS day
FROM faults
WHERE happened >= '2026-03-01'::date - interval '7 days'
ORDER BY happened DESC
LIMIT 3` },
  { from: pg, sql: q`SELECT m.id, m.name,
       count(f.id) AS faults,
       count(f.id) FILTER (WHERE f.code LIKE 'E%') AS electrical,
       coalesce(sum(f.minutes) FILTER (WHERE f.minutes >= 10), 0) AS long_minutes
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.id
ORDER BY m.id` },
  { from: pg, sql: q`SELECT DISTINCT ON (f.machine_id) f.machine_id, m.name, f.code, f.happened
FROM faults f
LEFT JOIN machines m ON m.id = f.machine_id
ORDER BY f.machine_id, f.happened DESC` },
  { from: pg, sql: q`SELECT d::date AS day, count(f.id) AS faults, coalesce(sum(f.minutes), 0) AS minutes
FROM generate_series('2026-02-26'::date, '2026-03-02'::date, interval '1 day') AS d
LEFT JOIN faults f ON f.happened >= d AND f.happened < d + interval '1 day'
GROUP BY d
ORDER BY d` },
  { from: pg, sql: q`SELECT coalesce(m.line, 'no line') AS line_name,
       string_agg(m.name, ', ' ORDER BY m.id) AS machines,
       max(m.speed) AS top_speed
FROM machines m
GROUP BY m.line
ORDER BY m.line NULLS LAST` },
  { from: pg, sql: q`WITH ordered AS (
  SELECT f.id, f.machine_id, f.code, f.happened, f.minutes,
         lag(f.happened) OVER (PARTITION BY f.machine_id ORDER BY f.happened) AS previous
  FROM faults f
  JOIN machines m ON m.id = f.machine_id
)
SELECT machine_id, code, happened,
       round(extract(epoch FROM (happened - previous)) / 3600, 1) AS hours_since_last,
       sum(coalesce(minutes, 0)) OVER (PARTITION BY machine_id ORDER BY happened) AS running_minutes
FROM ordered
ORDER BY machine_id, happened` },
  { from: pg, sql: q`SELECT coalesce(line, '(none)') AS line_name,
       count(*) AS machines,
       count(speed) AS measured,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY speed))::numeric, 3) AS median_speed,
       max(speed) - min(speed) AS spread,
       min(installed) AS first_installed
FROM machines
GROUP BY line
HAVING count(speed) > 0
ORDER BY line NULLS FIRST` },
  { from: pg, sql: q`WITH limits AS (
  SELECT e->>'code' AS code,
         (e->>'max')::int AS max_minutes,
         e->'owner'->>'team' AS team
  FROM jsonb_array_elements('[
    {"code": "E10", "max": 6,  "owner": {"team": "electrical"}},
    {"code": "E11", "max": 20, "owner": {"team": "electrical"}},
    {"code": "W01", "max": 30, "owner": {"team": "mechanical"}}
  ]'::jsonb) AS e
)
SELECT f.id, f.code, l.team, f.minutes, l.max_minutes,
       CASE WHEN f.minutes IS NULL THEN 'open'
            WHEN f.minutes > l.max_minutes THEN 'over'
            ELSE 'ok' END AS status
FROM faults f
JOIN limits l USING (code)
ORDER BY f.id` },
  { from: pg, sql: q`INSERT INTO work (id, v, n)
VALUES (2, 'b2', 5), (3, 'c2', 7), (4, 'd', 1)
ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v, n = coalesce(work.n, 0) + EXCLUDED.n`, then: work },
  { from: pg, sql: q`DELETE FROM work w USING faults f WHERE f.machine_id = w.id AND f.minutes IS NULL`, then: work },

  // ---- mysql
  { from: 'mysql', sql: q`SELECT id, name, IFNULL(DATE_FORMAT(seen, '%d/%m/%Y %H:%i'), 'never') AS last_seen FROM machines ORDER BY id` },
  { from: 'mysql', sql: q`SELECT code, COUNT(*) AS total, SUM(minutes > 6) AS long_ones, SUM(minutes IS NULL) AS open_ones
FROM faults
GROUP BY code
ORDER BY code` },
  { from: 'mysql', sql: q`SELECT id, name, DATEDIFF(seen, installed) AS days_in_use
FROM machines
WHERE seen IS NOT NULL
ORDER BY days_in_use DESC` },
  { from: 'mysql', sql: 'SELECT `id`, `name`, `speed` FROM `machines` ORDER BY `speed` IS NULL, `speed` DESC LIMIT 1, 3' },
  { from: 'mysql', sql: q`SELECT m.line,
       GROUP_CONCAT(DISTINCT f.code ORDER BY f.code SEPARATOR ', ') AS codes,
       COUNT(f.id) AS faults
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
WHERE m.line IS NOT NULL
GROUP BY m.line
ORDER BY m.line` },
  { from: 'mysql', sql: q`SELECT DATE_FORMAT(happened, '%Y-%m') AS month,
       SUM(IF(code LIKE 'E1%', 1, 0)) AS electric,
       SUM(IF(code = 'W01', IFNULL(minutes, 0), 0)) AS wear_minutes,
       COUNT(DISTINCT machine_id) AS machines
FROM faults
GROUP BY DATE_FORMAT(happened, '%Y-%m')
ORDER BY month` },
  { from: 'mysql', sql: q`SELECT id, happened,
       TIMESTAMPDIFF(HOUR, LAG(happened) OVER w, happened) AS hours_since,
       LEAD(code) OVER w AS next_code
FROM faults
WINDOW w AS (ORDER BY happened)
ORDER BY happened` },
  { from: 'mysql', sql: q`SELECT IF(GROUPING(m.line), 'Total', IFNULL(m.line, 'None')) AS line_name,
       COUNT(DISTINCT m.id) AS machines,
       COUNT(f.id) AS faults,
       IFNULL(SUM(f.minutes), 0) AS minutes
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.line WITH ROLLUP
ORDER BY GROUPING(m.line), m.line IS NULL, m.line` },
  { from: 'mysql', sql: q`-- worst case of every fault code
WITH ranked AS (
  SELECT f.*,
         ROW_NUMBER() OVER (PARTITION BY f.code ORDER BY f.minutes DESC, f.id) AS rn,
         COUNT(*) OVER (PARTITION BY f.code) AS times
  FROM faults f
  WHERE f.minutes IS NOT NULL
)
SELECT r.code, r.times, r.minutes AS worst,
       COALESCE(m.name, CONCAT('machine ', r.machine_id)) AS machine,
       DATE(r.happened) AS day
FROM ranked r
LEFT JOIN machines m ON m.id = r.machine_id
WHERE r.rn = 1
ORDER BY r.minutes DESC` },
  { from: 'mysql', sql: q`WITH shifts AS (
  SELECT id, minutes, WEEKDAY(happened) AS wd,
         CASE WHEN HOUR(happened) BETWEEN 6 AND 13 THEN 'early'
              WHEN HOUR(happened) BETWEEN 14 AND 21 THEN 'late'
              ELSE 'night' END AS shift
  FROM faults
)
SELECT ELT(wd + 1, 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun') AS weekday,
       shift,
       COUNT(*) AS faults,
       SUM(minutes) AS minutes,
       ROUND(100 * COUNT(*) / (SELECT COUNT(*) FROM faults), 1) AS pct
FROM shifts
GROUP BY wd, shift
ORDER BY wd, shift` },
  { from: 'mysql', sql: q`UPDATE work w
JOIN (SELECT machine_id, SUM(minutes) AS total FROM faults GROUP BY machine_id) f ON f.machine_id = w.id
SET w.n = IFNULL(w.n, 0) + IFNULL(f.total, 0),
    w.v = CONCAT(w.v, '*')`, then: work },
  { from: 'mysql', sql: [
    'CREATE TABLE `made` (',
    '  `id` int unsigned NOT NULL AUTO_INCREMENT,',
    '  `title` varchar(80) NOT NULL,',
    "  `state` enum('new','open','done') NOT NULL DEFAULT 'new',",
    '  `cost` decimal(10,2) DEFAULT NULL,',
    '  `opened` datetime DEFAULT NULL,',
    '  PRIMARY KEY (`id`),',
    '  KEY `idx_made_state` (`state`)',
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci'].join('\n'),
    after: [`INSERT INTO made (title, cost, opened) VALUES ('Change belt', 12.50, '2026-03-01 10:00:00')`,
      `INSERT INTO made (title, state) VALUES ('Oil', 'done')`],
    then: 'SELECT id, title, state, cost, opened FROM made ORDER BY id', drop: 'made' },

  // ---- mssql
  { from: 'mssql', sql: q`SELECT TOP 3 [id], [name], [speed] FROM [dbo].[machines] WHERE [speed] IS NOT NULL ORDER BY [speed] DESC` },
  { from: 'mssql', sql: q`SELECT id, CONVERT(varchar(10), installed, 103) AS installed, CONVERT(char(8), seen, 112) AS seen_key
FROM dbo.machines
ORDER BY id` },
  { from: 'mssql', sql: q`SELECT id, DATEDIFF(month, installed, '20260301') AS months, DATEADD(year, 5, installed) AS replace_on
FROM machines
ORDER BY id` },
  { from: 'mssql', sql: q`SELECT id, LEFT(name, CHARINDEX(' ', name + ' ') - 1) AS first_word, LEN(name) AS letters
FROM machines
ORDER BY id` },
  { from: 'mssql', sql: q`SELECT f.machine_id,
       COUNT(*) AS faults,
       STRING_AGG(CONCAT(f.code, ' (', ISNULL(CAST(f.minutes AS varchar(10)), '?'), ')'), '; ')
         WITHIN GROUP (ORDER BY f.happened) AS history
FROM dbo.faults AS f
GROUP BY f.machine_id
ORDER BY f.machine_id` },
  { from: 'mssql', sql: q`SELECT m.id, m.name, lf.code, lf.happened, DATEDIFF(day, lf.happened, m.seen) AS days_until_seen
FROM machines AS m
CROSS APPLY (
    SELECT TOP (1) f.code, f.happened
    FROM faults AS f
    WHERE f.machine_id = m.id
    ORDER BY f.happened DESC
) AS lf
ORDER BY m.id` },
  { from: 'mssql', sql: q`SELECT [month], [E10], [E11], [W01]
FROM (SELECT CONVERT(char(7), happened, 120) AS [month], code, id FROM faults) AS src
PIVOT (COUNT(id) FOR code IN ([E10], [E11], [W01])) AS p
ORDER BY [month]` },
  { from: 'mssql', sql: q`SELECT m.id, m.name, t.target, m.speed,
       CAST(ROUND(100.0 * m.speed / t.target, 1) AS decimal(5,1)) AS pct,
       IIF(m.speed >= t.target, 'ok', 'slow') AS verdict,
       ISNULL(t.note, N'-') AS note
FROM OPENJSON(N'[
  {"machine": 1, "target": 125, "note": "new belt"},
  {"machine": 2, "target": 90},
  {"machine": 3, "target": 60, "note": "no sensor"},
  {"machine": 4, "target": 50}
]') WITH (
  machine int           '$.machine',
  target  decimal(8,2)  '$.target',
  note    nvarchar(50)  '$.note'
) AS t
INNER JOIN dbo.machines AS m ON m.id = t.machine
ORDER BY m.id` },
  { from: 'mssql', sql: q`WITH per_day AS (
    SELECT CAST(happened AS date) AS [day], COUNT(*) AS faults, SUM(ISNULL(minutes, 0)) AS minutes
    FROM faults
    GROUP BY CAST(happened AS date)
)
SELECT [day], faults, minutes,
       SUM(minutes) OVER (ORDER BY [day] ROWS UNBOUNDED PRECEDING) AS running_minutes,
       minutes - LAG(minutes, 1, 0) OVER (ORDER BY [day]) AS change,
       CAST(AVG(CAST(minutes AS decimal(10,2))) OVER (ORDER BY [day] ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS decimal(10,1)) AS moving_avg
FROM per_day
ORDER BY [day]` },
  { from: 'mssql', sql: q`WITH s AS (
    SELECT id, name, line, speed,
           AVG(speed) OVER (PARTITION BY line) AS line_avg,
           DENSE_RANK() OVER (ORDER BY speed DESC) AS place
    FROM machines
    WHERE speed IS NOT NULL
)
SELECT s.place, s.name, ISNULL(s.line, '-') AS line,
       CAST(s.speed - s.line_avg AS decimal(8,1)) AS vs_line,
       CASE WHEN EXISTS (SELECT 1 FROM faults AS f WHERE f.machine_id = s.id AND f.code LIKE 'E%')
            THEN 'yes' ELSE 'no' END AS electrical_faults
FROM s
ORDER BY s.place` },
  { from: 'mssql', sql: q`MERGE INTO work AS t
USING (VALUES (1, 'a1', 100), (4, 'd', 40)) AS s (id, v, n)
   ON t.id = s.id
WHEN MATCHED THEN
    UPDATE SET t.v = s.v, t.n = s.n
WHEN NOT MATCHED BY TARGET THEN
    INSERT (id, v, n) VALUES (s.id, s.v, s.n)
WHEN NOT MATCHED BY SOURCE AND t.n IS NULL THEN
    DELETE;`, then: work },
  { from: 'mssql', sql: q`CREATE TABLE [dbo].[made](
	[id] [int] IDENTITY(1,1) NOT NULL,
	[part] [nvarchar](60) NOT NULL,
	[qty] [int] NOT NULL CONSTRAINT [DF_made_qty] DEFAULT ((1)),
	[price] [money] NULL,
	[active] [bit] NOT NULL CONSTRAINT [DF_made_active] DEFAULT ((1)),
	[added] [datetime] NOT NULL CONSTRAINT [DF_made_added] DEFAULT ('20260101'),
 CONSTRAINT [PK_made] PRIMARY KEY CLUSTERED ([id] ASC)
) ON [PRIMARY]`,
    after: [`INSERT INTO made (part, price) VALUES ('Belt', 12.50)`, `INSERT INTO made (part, qty, price, active) VALUES ('Seal', 4, 0.75, '0')`],
    then: 'SELECT id, part, qty, price, active, added FROM made ORDER BY id', drop: 'made' },

  // ---- sqlite
  { from: 'sqlite', sql: q`SELECT id, code, strftime('%d.%m.%Y', happened) AS day, strftime('%H:%M', happened) AS at FROM faults ORDER BY happened` },
  { from: 'sqlite', sql: q`SELECT id, date(installed, 'start of month', '+1 month', '-1 day') AS month_end, date(installed, '+10 days') AS trial_end
FROM machines
ORDER BY id` },
  { from: 'sqlite', sql: q`SELECT date(happened) AS day, count(*) AS faults, group_concat(code || '#' || id, ' ' ORDER BY happened DESC) AS list
FROM faults
GROUP BY date(happened)
ORDER BY day DESC` },
  { from: 'sqlite', sql: q`SELECT 1 AS pos, 'machines' AS kpi, count(*) AS value FROM machines
UNION ALL
SELECT 2, 'running', sum(running) FROM machines
UNION ALL
SELECT 3, 'faults in march', count(*) FROM faults WHERE happened LIKE '2026-03%'
UNION ALL
SELECT 4, 'minutes lost', ifnull(sum(minutes), 0) FROM faults
ORDER BY pos` },
  { from: 'sqlite', sql: q`WITH RECURSIVE
  lists(machine_id, items) AS (VALUES (1, 'belt,oil,filter'), (3, 'seal'), (4, 'oil,fan')),
  split(machine_id, pos, item, rest) AS (
    SELECT machine_id, 0, '', items || ',' FROM lists
    UNION ALL
    SELECT machine_id, pos + 1, substr(rest, 1, instr(rest, ',') - 1), substr(rest, instr(rest, ',') + 1)
    FROM split
    WHERE rest <> ''
  )
SELECT s.machine_id, m.name, s.pos, s.item
FROM split s
JOIN machines m ON m.id = s.machine_id
WHERE s.pos > 0
ORDER BY s.machine_id, s.pos` },
  { from: 'sqlite', sql: q`WITH gaps AS (
  SELECT code, happened, lag(happened) OVER (PARTITION BY code ORDER BY happened) AS prev
  FROM faults
)
SELECT code,
       count(*) AS times,
       count(prev) AS repeats,
       round(avg(julianday(happened) - julianday(prev)), 1) AS avg_days_between,
       date(max(happened)) AS last_day
FROM gaps
GROUP BY code
ORDER BY code` },
  { from: 'sqlite', sql: q`INSERT OR REPLACE INTO work (id, v) VALUES (2, 'B'), (6, 'f')`, then: work },

  // ---- duckdb
  { from: 'duckdb', sql: q`SELECT * EXCLUDE (seen, running) FROM machines ORDER BY id` },
  { from: 'duckdb', sql: q`SELECT id, code, happened, count(*) OVER (PARTITION BY code) AS times
FROM faults
QUALIFY times > 1
ORDER BY id` },
  { from: 'duckdb', sql: q`SELECT code,
       arg_max(machine_id, happened) AS last_machine,
       max(happened)::DATE AS last_day,
       sum(minutes) FILTER (WHERE happened >= DATE '2026-01-01') AS minutes_this_year
FROM faults
GROUP BY ALL
ORDER BY code` },
  { from: 'duckdb', sql: q`WITH spans AS (
  SELECT id, installed,
         coalesce(lead(installed) OVER (ORDER BY installed), DATE '2026-01-01') AS next_installed
  FROM machines
), measured AS (
  SELECT *, date_diff('day', installed, next_installed) AS days FROM spans
)
SELECT id,
       strftime(installed, '%b %Y') AS since,
       days,
       days // 7 AS weeks,
       sum(days) OVER (ORDER BY installed) AS days_so_far,
       CASE WHEN days > 100 THEN 'long' ELSE 'short' END AS kind
FROM measured
ORDER BY installed` },
  { from: 'duckdb', sql: q`INSERT INTO work BY NAME
SELECT minutes AS n, code AS v, id + 10 AS id
FROM faults
WHERE minutes BETWEEN 5 AND 15`, then: work },

  // ---- oracle
  { from: 'oracle', sql: q`SELECT id, name, NVL(line, 'none') AS line, TO_CHAR(installed, 'DD/MM/YYYY') AS installed FROM machines ORDER BY id`,
    same: q`SELECT id, name, coalesce(line, 'none') AS line, to_char(installed, 'DD/MM/YYYY') AS installed FROM machines ORDER BY id` },
  { from: 'oracle', sql: q`SELECT id FROM machines
MINUS
SELECT machine_id FROM faults
ORDER BY id`,
    same: q`SELECT id FROM machines EXCEPT SELECT machine_id FROM faults ORDER BY id` },
  { from: 'oracle', sql: q`SELECT DECODE(SUBSTR(code, 1, 1), 'E', 'electrical', 'W', 'wear', 'other') AS kind,
       COUNT(*) AS faults,
       LISTAGG(id, ',') WITHIN GROUP (ORDER BY happened) AS fault_ids
FROM faults
GROUP BY DECODE(SUBSTR(code, 1, 1), 'E', 'electrical', 'W', 'wear', 'other')
ORDER BY kind`,
    same: q`SELECT CASE left(code, 1) WHEN 'E' THEN 'electrical' WHEN 'W' THEN 'wear' ELSE 'other' END AS kind,
  count(*) AS faults, string_agg(id::text, ',' ORDER BY happened) AS fault_ids
FROM faults GROUP BY 1 ORDER BY 1` },
  { from: 'oracle', sql: q`SELECT line,
       COUNT(*) AS machines,
       MAX(name) KEEP (DENSE_RANK LAST ORDER BY installed) AS newest,
       MIN(speed) KEEP (DENSE_RANK FIRST ORDER BY installed) AS speed_of_oldest
FROM machines
WHERE line IS NOT NULL
GROUP BY line
ORDER BY line`,
    same: q`SELECT line, count(*) AS machines, (array_agg(name ORDER BY installed DESC))[1] AS newest,
  (array_agg(speed ORDER BY installed))[1] AS speed_of_oldest
FROM machines WHERE line IS NOT NULL GROUP BY line ORDER BY line` },
  { from: 'oracle', sql: q`WITH months AS (
  SELECT ADD_MONTHS(DATE '2025-11-01', LEVEL - 1) AS m
  FROM dual
  CONNECT BY LEVEL <= 5
)
SELECT TO_CHAR(months.m, 'YYYY-MM') AS month,
       LAST_DAY(months.m) AS month_end,
       COUNT(f.id) AS faults,
       NVL(SUM(f.minutes), 0) AS minutes,
       SUM(COUNT(f.id)) OVER (ORDER BY months.m) AS so_far
FROM months
LEFT JOIN faults f ON f.happened >= months.m AND f.happened < ADD_MONTHS(months.m, 1)
GROUP BY months.m
ORDER BY months.m`,
    same: q`SELECT to_char(m, 'YYYY-MM') AS month, (m + interval '1 month' - interval '1 day')::date AS month_end,
  count(f.id) AS faults, coalesce(sum(f.minutes), 0) AS minutes, sum(count(f.id)) OVER (ORDER BY m) AS so_far
FROM generate_series(timestamp '2025-11-01', timestamp '2026-03-01', interval '1 month') AS m
LEFT JOIN faults f ON f.happened >= m AND f.happened < m + interval '1 month'
GROUP BY m ORDER BY m` },
  { from: 'oracle', sql: q`SELECT *
FROM (
  SELECT m.id, m.name,
         COUNT(f.id) AS faults,
         NVL(SUM(f.minutes), 0) AS minutes,
         DENSE_RANK() OVER (ORDER BY NVL(SUM(f.minutes), 0) DESC) AS place
  FROM machines m, faults f
  WHERE f.machine_id (+) = m.id
  GROUP BY m.id, m.name
)
WHERE place <= 2
ORDER BY place, id`,
    same: q`SELECT * FROM (
  SELECT m.id, m.name, count(f.id) AS faults, coalesce(sum(f.minutes), 0) AS minutes,
    dense_rank() OVER (ORDER BY coalesce(sum(f.minutes), 0) DESC) AS place
  FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.id, m.name) t
WHERE place <= 2 ORDER BY place, id` },
];

const ask = (from, ...l) => l.map((sql) => ({ from, sql }));
const w = (from, ...l) => l.map((sql) => ({ from, sql, then: work }));
const d = (from, sql, after, then) => ({ from, sql, after: [].concat(after), then, drop: 'made' });
const dd = (from, sql, after, then) => ({ ...d(from, sql, after, then), same: `CREATE TABLE made (id int GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name varchar(50) NOT NULL, qty int DEFAULT 3, price numeric(10,2))` });
const after = [
  ...ask('postgresql',
    `SELECT v, i FROM unnest(string_to_array('a,b,c', ',')) WITH ORDINALITY AS t(v, i) ORDER BY i`,
    `SELECT m.id, p.part, p.nr FROM machines m CROSS JOIN LATERAL unnest(string_to_array(m.name, ' ')) WITH ORDINALITY AS p(part, nr) ORDER BY m.id, p.nr`,
    `SELECT r.id, r.nm FROM jsonb_to_recordset('[{"id":1,"nm":"x"},{"id":2,"nm":"y"}]'::jsonb) AS r(id int, nm text) ORDER BY r.id`,
    `SELECT key, value FROM jsonb_each_text('{"a": 1, "b": "two"}'::jsonb) ORDER BY key`,
    `SELECT k FROM jsonb_object_keys('{"a": 1, "b": 2}'::jsonb) AS k ORDER BY k`,
    `SELECT e.value->>'id' AS id, e.ordinality FROM jsonb_array_elements('[{"id":7},{"id":9}]'::jsonb) WITH ORDINALITY AS e(value, ordinality) ORDER BY 2`,
    `SELECT line, string_agg(DISTINCT name, '; ' ORDER BY name) AS names FROM public.machines GROUP BY line ORDER BY line NULLS LAST`,
    `SELECT machine_id, string_agg(DISTINCT code, ' | ') FROM faults GROUP BY machine_id ORDER BY machine_id`,
    `SELECT id, name FROM public.machines AS m WHERE EXISTS (SELECT 1 FROM public.faults f WHERE f.machine_id = m.id) ORDER BY id`,
    `SELECT f.* FROM (VALUES (1, 'a'), (2, 'b')) AS f(x, y) ORDER BY 1`,
    `SELECT id, seen::date AS day, seen::time AS clock, to_char(seen, 'HH24:MI') AS hm FROM machines WHERE seen IS NOT NULL ORDER BY id`,
    `SELECT code, count(*) FILTER (WHERE minutes > 10) AS long, count(*) - count(minutes) AS open FROM faults GROUP BY 1 ORDER BY 1`,
    `SELECT id, CASE WHEN speed BETWEEN 0 AND 50 THEN 'slow' WHEN speed > 50 THEN 'fast' ELSE 'unknown' END FROM machines ORDER BY id`,
    `SELECT DISTINCT ON (machine_id) machine_id, code, happened FROM faults ORDER BY machine_id, happened DESC`,
    `SELECT width_bucket(speed, 0, 150, 3) AS b, count(*) FROM machines WHERE speed IS NOT NULL GROUP BY 1 ORDER BY 1`,
    `SELECT date_trunc('week', happened)::date AS wk, sum(minutes) FROM faults GROUP BY 1 ORDER BY 1`,
    `SELECT id, minutes, ntile(3) OVER (ORDER BY minutes DESC NULLS LAST, id) FROM faults ORDER BY id`,
    `SELECT id, first_value(code) OVER w AS f, last_value(code) OVER w AS l FROM faults WINDOW w AS (PARTITION BY machine_id ORDER BY happened, id ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) ORDER BY id`,
    `SELECT extract(epoch FROM max(happened) - min(happened))::bigint AS secs FROM faults`,
    `SELECT coalesce(m.line, 'none') || '/' || m.id::text AS tag FROM machines m ORDER BY m.id`),
  ...ask('mssql',
    `SELECT m.id, j.a, j.b FROM dbo.machines m CROSS APPLY OPENJSON('[{"a":1,"b":"x"},{"a":2,"b":"y"}]') WITH (a int, b varchar(10)) j WHERE m.id = 1 ORDER BY j.a`,
    `SELECT value FROM OPENJSON('["a","b"]') ORDER BY value`,
    `SELECT [key], value FROM OPENJSON('{"a":"1","b":"two"}') ORDER BY [key]`,
    `SELECT a, b FROM OPENJSON('{"rows":[{"a":1,"b":{"c":"x"}},{"a":2}]}', '$.rows') WITH (a int '$.a', b varchar(20) '$.b.c') ORDER BY a`,
    `SELECT value AS part, ordinal FROM STRING_SPLIT('x,y,z', ',', 1) ORDER BY ordinal`,
    `SELECT TOP (2) WITH TIES m.line, COUNT(*) AS n FROM dbo.machines m GROUP BY m.line ORDER BY COUNT(*) DESC, m.line`,
    `SELECT id, FORMAT(happened, 'yyyy-MM') AS mon, DATENAME(weekday, happened) AS wd FROM dbo.faults ORDER BY id`,
    `SELECT f.id, m.name FROM dbo.faults f INNER JOIN dbo.machines m ON f.machine_id = m.id WHERE f.happened >= '20260101' AND f.happened < '20260301' ORDER BY f.id`,
    `SELECT line, SUM(CASE WHEN running = 1 THEN 1 ELSE 0 END) AS on_, SUM(CASE WHEN running = 0 THEN 1 ELSE 0 END) AS off_ FROM machines GROUP BY line ORDER BY line`,
    `SELECT id, CAST(speed AS decimal(10,1)) AS s1, CAST(speed AS int) AS s0, ROUND(speed, 0) AS r FROM machines ORDER BY id`,
    `SELECT id, DATEADD(day, 1 - DAY(happened), CAST(happened AS date)) AS first_day, EOMONTH(happened) AS last_day FROM faults ORDER BY id`,
    `SELECT ISNULL(line, 'x') + ':' + CAST(id AS varchar(10)) AS k FROM machines ORDER BY id`,
    `SELECT id FROM machines ORDER BY id OFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY`,
    `SELECT COUNT(DISTINCT machine_id) AS ms, COUNT_BIG(*) AS n, MAX(LEN(code)) AS l FROM faults`,
    `SELECT id, IIF(minutes IS NULL, 'open', CONCAT(minutes / 60, 'h', minutes % 60, 'm')) AS lasted FROM faults ORDER BY id`),
  ...ask('mysql',
    `SELECT jt.nr, jt.id, jt.nm FROM JSON_TABLE('[{"id":1,"name":"x"},{"id":2,"name":"y"}]', '$[*]' COLUMNS (nr FOR ORDINALITY, id INT PATH '$.id', nm VARCHAR(20) PATH '$.name')) AS jt ORDER BY jt.nr`,
    `SELECT v FROM JSON_TABLE('[3,1,2]', '$[*]' COLUMNS (v INT PATH '$')) AS t ORDER BY v`,
    `SELECT machine_id, GROUP_CONCAT(DISTINCT code ORDER BY code DESC SEPARATOR '; ') AS c FROM faults GROUP BY machine_id ORDER BY machine_id`,
    `SELECT id, DATE_FORMAT(happened, '%Y-%m-%d %H:%i') AS t, TIMESTAMPDIFF(DAY, '2026-01-01', happened) AS days FROM faults ORDER BY id`,
    `SELECT line, COUNT(*) AS n, SUM(running) AS r, ROUND(AVG(speed), 1) AS s FROM machines GROUP BY line WITH ROLLUP HAVING n > 0`,
    `SELECT id, IF(minutes > 10, 'long', 'short') AS k, IFNULL(minutes, 0) AS m FROM faults ORDER BY m DESC, id LIMIT 3`,
    `SELECT YEAR(happened) AS y, MONTH(happened) AS m, COUNT(*) FROM faults GROUP BY y, m ORDER BY y, m`,
    `SELECT CAST(speed AS SIGNED) AS a, CAST(speed AS DECIMAL(8,1)) AS b, speed DIV 7 AS c, speed MOD 7 AS e FROM machines ORDER BY id`,
    `SELECT SUBSTRING_INDEX(name, ' ', 1) AS w, LENGTH(name) AS l FROM machines ORDER BY id`,
    `SELECT DATE(happened) AS d, SEC_TO_TIME(SUM(minutes) * 60) AS t FROM faults GROUP BY d ORDER BY d`),
  ...ask('sqlite',
    `SELECT key, value FROM json_each('["x","y"]') ORDER BY key`,
    `SELECT value FROM json_each('[5,6]') ORDER BY value DESC`,
    `SELECT id, strftime('%Y-%m', happened) AS m, julianday(date(happened)) - julianday('2026-01-01') AS days FROM faults ORDER BY id`,
    `SELECT printf('%05.1f', speed) AS s, printf('%d%%', id) AS p FROM machines WHERE speed IS NOT NULL ORDER BY id`,
    `SELECT line, group_concat(DISTINCT line) AS n FROM machines GROUP BY line ORDER BY line`,
    `SELECT CAST(speed AS INTEGER) AS i, CAST('12' AS REAL) / 5 AS r, 7 / 2 AS q FROM machines ORDER BY id`,
    `SELECT name FROM machines WHERE name LIKE 'press%' ORDER BY id`,
    `SELECT date(happened, 'start of month', '+1 month', '-1 day') AS eom FROM faults ORDER BY id`,
    `SELECT total(minutes) AS t, sum(minutes) FILTER (WHERE code = 'E10') AS e FROM faults`,
    `SELECT id FROM faults WHERE date(happened) BETWEEN '2026-01-01' AND '2026-02-28' ORDER BY id`),
  ...ask('duckdb',
    `SELECT u.i, u.v FROM unnest(['a','b']) WITH ORDINALITY AS u(v, i) ORDER BY u.i`,
    `SELECT line, string_agg(DISTINCT name, ', ' ORDER BY name) AS n FROM main.machines GROUP BY ALL ORDER BY ALL`,
    `SELECT strftime(happened, '%d/%m/%Y') AS d, datediff('day', DATE '2026-01-01', happened) AS n FROM faults ORDER BY id`,
    `SELECT code, median(minutes) AS md, count(*) AS n FROM faults GROUP BY code HAVING n > 1 ORDER BY code`,
    `SELECT id, name, speed FROM machines QUALIFY row_number() OVER (PARTITION BY line ORDER BY speed DESC NULLS LAST) = 1 ORDER BY id`,
    `SELECT x, x * 2 AS y FROM range(3) t(x) ORDER BY x`),
  ...[
    [`SELECT NVL(line, '-') AS line, LISTAGG(name, ', ') WITHIN GROUP (ORDER BY name) AS names FROM machines GROUP BY NVL(line, '-') ORDER BY 1`, `SELECT coalesce(line, '-'), string_agg(name, ', ' ORDER BY name) FROM machines GROUP BY 1 ORDER BY 1`],
    [`SELECT id, DECODE(line, 'L1', 'one', 'L2', 'two', 'other') AS l, TO_CHAR(seen, 'DD.MM.YYYY HH24:MI') AS s FROM machines ORDER BY id`, `SELECT id, CASE line WHEN 'L1' THEN 'one' WHEN 'L2' THEN 'two' ELSE 'other' END, to_char(seen, 'DD.MM.YYYY HH24:MI') FROM machines ORDER BY id`],
    [`SELECT id, TRUNC(happened, 'MM') AS m, NVL2(minutes, 'closed', 'open') AS st FROM faults ORDER BY id`, `SELECT id, date_trunc('month', happened)::date, CASE WHEN minutes IS NULL THEN 'open' ELSE 'closed' END FROM faults ORDER BY id`],
    [`SELECT * FROM (SELECT id, minutes FROM faults ORDER BY minutes DESC NULLS LAST, id) WHERE ROWNUM <= 2`, `SELECT id, minutes FROM faults ORDER BY minutes DESC NULLS LAST, id LIMIT 2`],
    [`SELECT id FROM faults ORDER BY id FETCH FIRST 3 ROWS ONLY`, `SELECT id FROM faults ORDER BY id LIMIT 3`],
    [`SELECT id, minutes, minutes - LAG(minutes) OVER (ORDER BY id) AS diff FROM faults ORDER BY id`, `SELECT id, minutes, minutes - lag(minutes) OVER (ORDER BY id) FROM faults ORDER BY id`],
  ].map(([sql, same]) => ({ from: 'oracle', sql, same })),
  ...w('postgresql',
    `INSERT INTO work (id, v, n) VALUES (2, 'z', 5), (9, 'n', 1) ON CONFLICT (id) DO UPDATE SET n = work.n + EXCLUDED.n`,
    `INSERT INTO work (id, v) SELECT id + 20, code FROM faults WHERE minutes > 10`,
    `UPDATE work SET n = f.total FROM (SELECT machine_id, sum(minutes) AS total FROM faults GROUP BY machine_id) f WHERE f.machine_id = work.id`,
    `UPDATE work w SET v = upper(m.name) FROM machines m WHERE m.id = w.id AND m.running`,
    `DELETE FROM work WHERE id IN (SELECT machine_id FROM faults WHERE code LIKE 'E%')`,
    `MERGE INTO work AS w USING (SELECT id, name FROM machines) AS m ON w.id = m.id WHEN MATCHED AND w.n IS NULL THEN DELETE WHEN MATCHED THEN UPDATE SET v = m.name WHEN NOT MATCHED THEN INSERT (id, v, n) VALUES (m.id, m.name, 0)`,
    `WITH big AS (SELECT machine_id FROM faults GROUP BY machine_id HAVING count(*) > 1) DELETE FROM work USING big WHERE big.machine_id = work.id`),
  ...w('mssql',
    `UPDATE w SET w.n = w.n + 1, w.v = m.name FROM dbo.work AS w INNER JOIN dbo.machines AS m ON m.id = w.id WHERE m.line IS NOT NULL`,
    `DELETE w FROM dbo.work w LEFT JOIN dbo.faults f ON f.machine_id = w.id AND f.minutes > 10 WHERE f.id IS NULL`,
    `INSERT INTO dbo.work (id, v, n) SELECT id + 10, LEFT(name, 5), CAST(speed AS int) FROM dbo.machines WHERE speed IS NOT NULL`,
    `IF NOT EXISTS (SELECT 1 FROM work WHERE id = 7) INSERT INTO work (id, v, n) VALUES (7, 'q', 7)`,
    `UPDATE TOP (1) work SET n = 99 WHERE n IS NULL`,
    `MERGE dbo.work AS t USING dbo.machines AS s ON t.id = s.id WHEN MATCHED THEN UPDATE SET t.v = s.name WHEN NOT MATCHED BY SOURCE THEN UPDATE SET t.n = -1;`),
  ...w('mysql',
    'UPDATE `work` w JOIN machines m ON m.id = w.id SET w.v = m.name, w.n = COALESCE(w.n, 0) + 1 WHERE m.running = 1',
    `DELETE w FROM work w LEFT JOIN faults f ON f.machine_id = w.id AND f.code = 'E10' WHERE f.id IS NULL`,
    `INSERT IGNORE INTO work (id, v, n) VALUES (1, 'x', 1), (8, 'y', 8)`,
    `REPLACE INTO work (id, v) VALUES (1, 'r')`,
    `INSERT INTO work SET id = 6, v = 'six'`,
    `INSERT INTO work (id, v, n) VALUES (3, 'cc', 3) AS new ON DUPLICATE KEY UPDATE v = new.v, n = new.n`,
    `UPDATE work SET n = n * 2 WHERE n IS NOT NULL ORDER BY id DESC LIMIT 1`),
  ...w('sqlite',
    `INSERT INTO work (id, v) VALUES (3, 'cc') ON CONFLICT(id) DO UPDATE SET v = excluded.v WHERE work.n IS NULL`,
    `UPDATE work SET v = (SELECT name FROM machines WHERE machines.id = work.id) WHERE id < 3`,
    `INSERT OR IGNORE INTO work VALUES (1, 'q', 1), (5, 'e', 5)`),
  { from: 'oracle', then: work, sql: `MERGE INTO work w USING (SELECT id, name FROM machines) m ON (w.id = m.id) WHEN MATCHED THEN UPDATE SET w.v = m.name WHEN NOT MATCHED THEN INSERT (id, v) VALUES (m.id, m.name)`, same: `MERGE INTO work w USING (SELECT id, name FROM machines) m ON (w.id = m.id) WHEN MATCHED THEN UPDATE SET v = m.name WHEN NOT MATCHED THEN INSERT (id, v) VALUES (m.id, m.name)` },
  { from: 'oracle', then: work, sql: `UPDATE work w SET (v, n) = (SELECT m.name, 5 FROM machines m WHERE m.id = w.id) WHERE EXISTS (SELECT 1 FROM machines m WHERE m.id = w.id)`, same: `UPDATE work w SET (v, n) = (SELECT m.name, 5 FROM machines m WHERE m.id = w.id) WHERE EXISTS (SELECT 1 FROM machines m WHERE m.id = w.id)` },
  ...w('mysql', 'UPDATE work w LEFT JOIN faults f ON f.machine_id = w.id AND f.minutes > 10 SET w.v = COALESCE(f.code, \'none\'), w.n = f.minutes'),
  ...w('mssql', `UPDATE w SET w.v = ISNULL(m.line, '?') FROM work w LEFT JOIN machines m ON m.id = w.id AND m.running = 1`, `INSERT INTO work (id, v, n) OUTPUT inserted.id VALUES (11, 'k', 1)`),
  ...w('postgresql', `UPDATE work a SET n = b.n FROM work b WHERE b.id = a.id - 1`, `WITH up AS (SELECT id, name FROM machines WHERE running) UPDATE work SET v = up.name FROM up WHERE up.id = work.id`),
  d('postgresql', `CREATE TABLE public.made (id bigserial PRIMARY KEY, tag uuid, title varchar(50) NOT NULL UNIQUE, note text DEFAULT '', price numeric(8,2) NOT NULL DEFAULT 0, ok boolean NOT NULL DEFAULT true, meta jsonb DEFAULT '{}'::jsonb, day date DEFAULT '2026-01-02', CONSTRAINT made_price CHECK (price >= 0))`,
    [`INSERT INTO made (title, price) VALUES ('a', 1.5)`, `INSERT INTO made (title) VALUES ('b')`], 'SELECT id, title, note, price, ok, day FROM made ORDER BY id'),
  d('mysql', "CREATE TABLE IF NOT EXISTS `made` (`id` bigint unsigned NOT NULL AUTO_INCREMENT COMMENT 'key', `code` char(3) NOT NULL DEFAULT 'abc', `on_` tinyint(1) NOT NULL DEFAULT '1', `qty` smallint unsigned DEFAULT '7', `body` longtext, `size` double DEFAULT NULL, `data` json DEFAULT NULL, `made` date DEFAULT NULL, PRIMARY KEY (`id`), UNIQUE KEY `uk_code` (`code`), KEY `k_made` (`made`,`qty`)) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COMMENT='things'",
    [`INSERT INTO made (code, size) VALUES ('x', 0.1)`, `INSERT INTO made (body) VALUES ('long')`], 'SELECT code, on_, qty, body, size FROM made ORDER BY id'),
  d('mssql', `CREATE TABLE dbo.made (id INT NOT NULL IDENTITY PRIMARY KEY, guid UNIQUEIDENTIFIER NOT NULL DEFAULT NEWID(), name NVARCHAR(100) COLLATE Latin1_General_CI_AS NULL, amount FLOAT NULL, big BIGINT NOT NULL DEFAULT 0, stamp DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(), body VARBINARY(MAX) NULL, txt NVARCHAR(MAX) NULL, small TINYINT NULL)`,
    [`INSERT INTO made (name, amount, small) VALUES ('n', 0.1, 200)`], 'SELECT id, name, amount, big, small FROM made ORDER BY id'),
  d('sqlite', `CREATE TABLE made (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, cost REAL DEFAULT 0.1, flag BOOLEAN DEFAULT 0, at DATETIME DEFAULT CURRENT_TIMESTAMP, kind TEXT CHECK (kind IN ('a', 'b')) DEFAULT 'a', UNIQUE (name, kind))`,
    [`INSERT INTO made (name) VALUES ('q')`], 'SELECT name, cost, kind FROM made ORDER BY id'),
  d('duckdb', `CREATE TABLE made (id INTEGER PRIMARY KEY, n HUGEINT, u UINTEGER DEFAULT 4000000000, t TINYINT, s VARCHAR DEFAULT 'x', d DOUBLE, ts TIMESTAMP DEFAULT '2026-01-01 10:00:00')`,
    [`INSERT INTO made (id, n, d) VALUES (1, 12345678901234567890, 0.1)`], 'SELECT id, u, s, d FROM made ORDER BY id'),
  dd('oracle', `CREATE TABLE made (id NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name VARCHAR2(50 CHAR) NOT NULL, qty NUMBER(5) DEFAULT 3, price NUMBER(10,2), body CLOB, made_on DATE DEFAULT SYSDATE)`,
    [`INSERT INTO made (name, price) VALUES ('o', 2.25)`], 'SELECT name, qty, price FROM made ORDER BY name'),
];

const second = [
  // ---- postgresql
  { from: pg, sql: q`SELECT id, name, DATE '2026-03-01' - installed AS days_in_service, to_char(installed, 'YYYY-"Q"Q') AS quarter
FROM machines
ORDER BY days_in_service DESC` },
  { from: pg, sql: q`SELECT extract(hour FROM happened)::int AS hour, count(*) AS faults FROM faults GROUP BY 1 ORDER BY 2 DESC, 1` },
  { from: pg, sql: q`SELECT id, upper(split_part(name, ' ', 1)) AS kind, coalesce(nullif(split_part(name, ' ', 2), ''), '-') AS unit
FROM machines
ORDER BY id` },
  { from: pg, sql: q`SELECT id, regexp_replace(name, '[^A-Za-z0-9]+', '-', 'g') AS slug
FROM machines
WHERE name ~ '[0-9]$'
ORDER BY id` },
  { from: pg, sql: q`SELECT code, machine_id, count(*) AS faults, sum(minutes) AS minutes
FROM faults
WHERE code LIKE 'E%'
GROUP BY GROUPING SETS ((code), (machine_id), ())
ORDER BY grouping(code), grouping(machine_id), code, machine_id` },
  { from: pg, sql: q`SELECT m.id, m.name, worst.code, worst.minutes
FROM machines m
LEFT JOIN LATERAL (
  SELECT f.code, f.minutes
  FROM faults f
  WHERE f.machine_id = m.id
  ORDER BY f.minutes DESC NULLS LAST
  LIMIT 1
) worst ON true
ORDER BY m.id` },
  { from: pg, sql: q`SELECT t.ord, t.code, count(f.id) AS times, max(f.happened) AS last_time
FROM unnest(string_to_array('W01,E10,Z99,E11', ',')) WITH ORDINALITY AS t(code, ord)
LEFT JOIN faults f ON f.code = t.code
GROUP BY t.ord, t.code
ORDER BY t.ord` },
  { from: pg, sql: q`SELECT line,
       bool_and(running) AS all_running,
       bool_or(speed IS NULL) AS any_unmeasured,
       array_to_string(array_agg(id ORDER BY id DESC), ',') AS ids
FROM machines
WHERE line = ANY (ARRAY['L1', 'L2'])
GROUP BY line
ORDER BY line` },
  { from: pg, sql: q`WITH per_code AS (
  SELECT code, sum(minutes) AS minutes
  FROM faults
  GROUP BY code
)
SELECT code, minutes,
       rank() OVER (ORDER BY minutes DESC) AS place,
       round(100.0 * minutes / sum(minutes) OVER (), 1) AS pct,
       round(100.0 * sum(minutes) OVER (ORDER BY minutes DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
             / sum(minutes) OVER (), 1) AS running_pct
FROM per_code
ORDER BY minutes DESC` },
  { from: pg, sql: q`-- faults less than a day apart belong to one episode
WITH marked AS (
  SELECT happened, minutes,
         CASE WHEN happened - lag(happened) OVER (ORDER BY happened) <= interval '24 hours' THEN 0 ELSE 1 END AS starts
  FROM faults
), grouped AS (
  SELECT *, sum(starts) OVER (ORDER BY happened) AS episode
  FROM marked
)
SELECT episode, min(happened) AS started, max(happened) AS ended, count(*) AS faults, coalesce(sum(minutes), 0) AS minutes
FROM grouped
GROUP BY episode
ORDER BY episode` },
  { from: pg, sql: q`SELECT 'machine without line' AS problem, id, name::text AS detail FROM machines WHERE line IS NULL
UNION ALL
SELECT 'machine never seen', id, name FROM machines WHERE seen IS NULL
UNION ALL
SELECT 'fault of unknown machine', f.id, f.code || ' on machine ' || f.machine_id
FROM faults f
WHERE NOT EXISTS (SELECT 1 FROM machines m WHERE m.id = f.machine_id)
UNION ALL
SELECT 'fault without duration', f.id, concat(f.code, ' at ', to_char(f.happened, 'YYYY-MM-DD HH24:MI'))
FROM faults f
WHERE f.minutes IS NULL
ORDER BY problem, id` },
  { from: pg, sql: q`UPDATE work SET n = x.n, v = work.v || x.suffix
FROM (VALUES (1, 11, '-x'), (3, 33, '-z')) AS x(id, n, suffix)
WHERE x.id = work.id`, then: work },
  { from: pg, sql: q`INSERT INTO work (id, v, n)
SELECT m.id, left(lower(m.name), 6), round(m.speed)::int
FROM machines m
ON CONFLICT (id) DO NOTHING`, then: work },

  // ---- mysql
  { from: 'mysql', sql: q`SELECT LPAD(id, 4, '0') AS asset_no, CONCAT(UPPER(LEFT(name, 1)), LOWER(SUBSTRING(name, 2))) AS nice_name, CHAR_LENGTH(name) AS len
FROM machines
ORDER BY id` },
  { from: 'mysql', sql: q`SELECT id, DATE_ADD(installed, INTERVAL 6 MONTH) AS half_year_check, LAST_DAY(installed) AS month_end FROM machines ORDER BY id` },
  { from: 'mysql', sql: q`SELECT id, CONCAT_WS(' / ', line, name, DATE_FORMAT(installed, '%Y')) AS label FROM machines ORDER BY id` },
  { from: 'mysql', sql: q`SELECT id, name, line FROM machines WHERE NOT (line <=> 'L1') ORDER BY id` },
  { from: 'mysql', sql: q`SELECT m.name, COUNT(*) AS faults, SUM(f.minutes) AS total, ROUND(AVG(f.minutes), 1) AS average
FROM machines m
INNER JOIN faults f ON f.machine_id = m.id
GROUP BY m.id
HAVING total >= 20
ORDER BY total DESC` },
  { from: 'mysql', sql: q`SELECT id, code, IF(minutes IS NULL, 'open', TIME_FORMAT(SEC_TO_TIME(minutes * 60), '%H:%i')) AS duration
FROM faults
ORDER BY FIELD(code, 'W01', 'E11', 'E10'), id` },
  { from: 'mysql', sql: q`SELECT m.id, m.name,
       (SELECT f.code FROM faults f WHERE f.machine_id = m.id ORDER BY f.happened DESC LIMIT 1) AS last_code,
       EXISTS (SELECT 1 FROM faults f WHERE f.machine_id = m.id AND f.minutes IS NULL) AS has_open
FROM machines m
ORDER BY m.id` },
  { from: 'mysql', sql: q`WITH RECURSIVE plan AS (
  SELECT id, 1 AS visit, DATE_ADD(installed, INTERVAL 90 DAY) AS due
  FROM machines
  WHERE line = 'L1'
  UNION ALL
  SELECT id, visit + 1, DATE_ADD(due, INTERVAL 90 DAY) FROM plan WHERE visit < 4
)
SELECT p.id, m.name, p.visit, p.due,
       CASE DAYOFWEEK(p.due)
         WHEN 7 THEN DATE_ADD(p.due, INTERVAL 2 DAY)
         WHEN 1 THEN DATE_ADD(p.due, INTERVAL 1 DAY)
         ELSE p.due END AS workday
FROM plan p
JOIN machines m ON m.id = p.id
ORDER BY p.id, p.visit` },
  { from: 'mysql', sql: q`SELECT p.machine_id, m.name, p.task, p.due,
       TIMESTAMPDIFF(MONTH, m.installed, p.due) AS months_old,
       ROW_NUMBER() OVER (PARTITION BY p.machine_id ORDER BY p.due) AS visit
FROM JSON_TABLE(
  '[{"machine": 1, "task": "oil", "due": "2026-04-14"},
    {"machine": 3, "task": "blades", "due": "2026-05-30"},
    {"machine": 1, "task": "belt", "due": "2026-07-01"},
    {"machine": 7, "task": "paint", "due": "2026-08-01"}]',
  '$[*]' COLUMNS (
    machine_id INT PATH '$.machine',
    task VARCHAR(20) PATH '$.task',
    due DATE PATH '$.due'
  )
) AS p
JOIN machines m ON m.id = p.machine_id
ORDER BY p.due` },
  { from: 'mysql', sql: q`SELECT m.name,
       STR_TO_DATE(imp.day, '%d.%m.%Y') AS visit_day,
       CAST(REPLACE(imp.cost, ',', '.') AS DECIMAL(8,2)) AS cost,
       SUM(CAST(REPLACE(imp.cost, ',', '.') AS DECIMAL(8,2))) OVER (ORDER BY STR_TO_DATE(imp.day, '%d.%m.%Y')) AS spent
FROM (
  SELECT 'INV-1' AS ref, '05.03.2025' AS day, '120,50' AS cost
  UNION ALL SELECT 'INV-4', '17.11.2024', '80,00'
  UNION ALL SELECT 'INV-2', '01.12.2025', '9,95'
) imp
JOIN machines m ON m.id = CAST(SUBSTRING_INDEX(imp.ref, '-', -1) AS UNSIGNED)
ORDER BY visit_day` },
  { from: 'mysql', sql: q`INSERT INTO work (id, v, n)
SELECT machine_id, MAX(code), COUNT(*) FROM faults GROUP BY machine_id
ON DUPLICATE KEY UPDATE n = IFNULL(work.n, 0) + VALUES(n)`, then: work },
  { from: 'mysql', sql: q`CREATE TABLE made (
  id INT NOT NULL PRIMARY KEY COMMENT 'order number',
  customer VARCHAR(60) NOT NULL,
  net DECIMAL(10,2) NOT NULL,
  vat DECIMAL(4,2) NOT NULL DEFAULT 0.20,
  gross DECIMAL(10,2) GENERATED ALWAYS AS (net * (1 + vat)) STORED,
  paid TINYINT(1) NOT NULL DEFAULT 0,
  note MEDIUMTEXT,
  UNIQUE KEY uq_made_customer (customer),
  CHECK (net >= 0)
) COMMENT='orders'`,
    after: [`INSERT INTO made (id, customer, net) VALUES (1, 'Acme', 100)`, `INSERT INTO made (id, customer, net, vat, note) VALUES (2, 'Bolt', 50.50, 0.10, 'rush')`],
    then: 'SELECT id, customer, net, gross, paid, note FROM made ORDER BY id', drop: 'made' },

  // ---- mssql
  { from: 'mssql', sql: q`SELECT id, name, IIF(running = 1, 'on', 'off') AS state, COALESCE(CONVERT(varchar(16), seen, 120), 'never') AS seen
FROM machines
ORDER BY id` },
  { from: 'mssql', sql: q`SELECT YEAR(installed) AS [year], DATEPART(quarter, installed) AS [quarter], COUNT(*) AS machines
FROM machines
GROUP BY YEAR(installed), DATEPART(quarter, installed)
ORDER BY [year], [quarter]` },
  { from: 'mssql', sql: q`SELECT id, FORMAT(happened, 'dd MMM yyyy HH:mm', 'en-US') AS happened, FORMAT(ISNULL(minutes, 0), '000') AS minutes FROM faults ORDER BY id` },
  { from: 'mssql', sql: q`SELECT id, name, installed
FROM dbo.machines
ORDER BY installed DESC
OFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY` },
  { from: 'mssql', sql: q`SELECT m.line,
       COUNT(DISTINCT m.id) AS machines,
       SUM(CASE WHEN f.minutes >= 10 THEN 1 ELSE 0 END) AS long_faults,
       CAST(100.0 * SUM(CASE WHEN f.minutes >= 10 THEN 1 ELSE 0 END) / NULLIF(COUNT(f.id), 0) AS decimal(5,1)) AS long_pct
FROM machines AS m
LEFT JOIN faults AS f ON f.machine_id = m.id
WHERE m.line IS NOT NULL
GROUP BY m.line
ORDER BY m.line` },
  { from: 'mssql', sql: q`SELECT f.id, f.code, f.minutes
FROM faults AS f
WHERE f.code IN (SELECT LTRIM(RTRIM(value)) FROM STRING_SPLIT('E10, W01, Q7', ','))
  AND CAST(f.happened AS date) BETWEEN '2026-01-01' AND '2026-02-28'
ORDER BY f.happened` },
  { from: 'mssql', sql: q`WITH busiest AS (
    SELECT TOP (1) WITH TIES machine_id, COUNT(*) AS faults, SUM(minutes) AS minutes
    FROM faults
    GROUP BY machine_id
    ORDER BY COUNT(*) DESC
)
SELECT b.machine_id, m.name, b.faults, b.minutes
FROM busiest AS b
INNER JOIN machines AS m ON m.id = b.machine_id
ORDER BY b.machine_id` },
  { from: 'mssql', sql: q`SELECT m.id, x.kind, x.moment
FROM machines AS m
CROSS APPLY (VALUES
    ('installed',  CAST(m.installed AS datetime2(0))),
    ('last seen',  m.seen),
    ('last fault', (SELECT MAX(f.happened) FROM faults AS f WHERE f.machine_id = m.id))
) AS x (kind, moment)
WHERE x.moment IS NOT NULL
  AND m.line = 'L1'
ORDER BY m.id, x.moment` },
  { from: 'mssql', sql: q`WITH l1 AS (
    SELECT f.code FROM faults f INNER JOIN machines m ON m.id = f.machine_id WHERE m.line = 'L1'
), l2 AS (
    SELECT f.code FROM faults f INNER JOIN machines m ON m.id = f.machine_id WHERE m.line = 'L2'
)
SELECT 'only L1' AS side, a.code FROM (SELECT code FROM l1 EXCEPT SELECT code FROM l2) AS a
UNION ALL
SELECT 'only L2', b.code FROM (SELECT code FROM l2 EXCEPT SELECT code FROM l1) AS b
UNION ALL
SELECT 'both', c.code FROM (SELECT code FROM l1 INTERSECT SELECT code FROM l2) AS c
ORDER BY side, code` },
  { from: 'mssql', sql: q`WITH stops AS (
    SELECT id, happened AS started, DATEADD(minute, ISNULL(minutes, 30), happened) AS ended
    FROM faults
)
SELECT s.id, s.started, s.ended,
       DATEDIFF(day, s.started, EOMONTH(s.started)) AS days_left_in_month,
       CASE WHEN EXISTS (SELECT 1 FROM stops AS n
                         WHERE n.started > s.ended AND n.started <= DATEADD(day, 1, s.ended))
            THEN 1 ELSE 0 END AS next_within_a_day
FROM stops AS s
ORDER BY s.started` },
  { from: 'mssql', sql: q`WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (ORDER BY CASE WHEN n IS NULL THEN 1 ELSE 0 END, n DESC) AS rn
    FROM work
)
DELETE FROM ranked WHERE rn > 2`, then: work },
  { from: 'mssql', sql: q`CREATE TABLE dbo.made (
    id INT IDENTITY(1000, 1) PRIMARY KEY,
    machine_id INT NOT NULL FOREIGN KEY REFERENCES dbo.machines (id),
    remark NVARCHAR(MAX) NULL,
    priority TINYINT NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
    due DATE NULL
)`,
    after: [`INSERT INTO made (machine_id, remark, due) VALUES (1, 'grease', '2026-04-01')`, `INSERT INTO made (machine_id, priority) VALUES (3, 1)`],
    then: 'SELECT id, machine_id, remark, priority, due FROM made ORDER BY id', drop: 'made' },

  // ---- sqlite
  { from: 'sqlite', sql: q`SELECT printf('F-%04d', id) AS ticket, code, coalesce(minutes || ' min', 'open') AS duration FROM faults ORDER BY id` },
  { from: 'sqlite', sql: q`SELECT date(happened, 'weekday 0', '-6 days') AS week_start, count(*) AS faults
FROM faults
GROUP BY week_start
ORDER BY week_start` },
  { from: 'sqlite', sql: q`SELECT machine_id, max(minutes) AS longest, code, date(happened) AS day
FROM faults
WHERE minutes IS NOT NULL
GROUP BY machine_id
ORDER BY machine_id` },
  { from: 'sqlite', sql: q`SELECT m.id,
       iif(count(f.id) = 0, 'clean', count(f.id) || ' faults') AS status,
       count(f.id) FILTER (WHERE f.code GLOB 'E*') AS electrical,
       ifnull(sum(f.minutes), 0) AS minutes
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.id
ORDER BY m.id` },
  { from: 'sqlite', sql: q`WITH costs AS (
  SELECT f.machine_id, f.code, j.value AS rate, f.minutes * j.value AS cost
  FROM faults f
  JOIN json_each('{"E10": 2.5, "E11": 4, "W01": 1.25}') AS j ON j.key = f.code
)
SELECT c.machine_id, m.name,
       count(*) AS faults,
       max(c.rate) AS top_rate,
       round(sum(c.cost), 2) AS cost,
       round(100.0 * sum(c.cost) / (SELECT sum(cost) FROM costs), 1) AS pct
FROM costs c
JOIN machines m ON m.id = c.machine_id
GROUP BY c.machine_id, m.name
ORDER BY c.machine_id` },
  { from: 'sqlite', sql: q`WITH totals AS (
  SELECT m.id, ifnull(m.line, '-') AS line, ifnull(sum(f.minutes), 0) AS minutes
  FROM machines m
  LEFT JOIN faults f ON f.machine_id = m.id
  GROUP BY m.id
)
SELECT id, line, minutes,
       '|' || substr('##########', 1, minutes / 10) AS bar,
       round(100.0 * minutes / max(sum(minutes) OVER (PARTITION BY line), 1), 1) AS pct_of_line,
       row_number() OVER (PARTITION BY line ORDER BY minutes DESC, id) AS place_in_line
FROM totals
ORDER BY id` },
  { from: 'sqlite', sql: q`UPDATE work
SET v = upper(v) || '-' || (SELECT count(*) FROM faults WHERE faults.machine_id = work.id),
    n = ifnull(n, 0) + 1
WHERE id IN (SELECT machine_id FROM faults WHERE minutes > 10)`, then: work },

  // ---- duckdb
  { from: 'duckdb', sql: q`FROM machines
SELECT id, name, coalesce(line, 'none') AS line
WHERE installed >= DATE '2024-02-01'
ORDER BY installed` },
  { from: 'duckdb', sql: q`SELECT q::DATE AS quarter_start,
       count(x.id) AS fleet,
       count(x.id) FILTER (WHERE x.installed >= q) AS added
FROM generate_series(DATE '2024-01-01', DATE '2025-10-01', INTERVAL 3 MONTH) AS t(q)
LEFT JOIN machines x ON x.installed < q + INTERVAL 3 MONTH
GROUP BY ALL
ORDER BY quarter_start` },
  { from: 'duckdb', sql: q`SELECT m.line,
       array_to_string(list_sort(list(DISTINCT f.code)), '+') AS codes,
       count_if(f.minutes > 5) AS over_five,
       max(regexp_extract(f.code, '[0-9]+')::INT) AS highest_number
FROM machines m
JOIN faults f ON f.machine_id = m.id
GROUP BY ALL
ORDER BY m.line` },
  { from: 'duckdb', sql: q`WITH rates(valid_from, rate) AS (
  VALUES (DATE '2025-01-01', 40.0), (DATE '2026-01-01', 45.5), (DATE '2026-03-01', 48.0)
)
SELECT f.id, f.code, r.valid_from, r.rate, round(f.minutes * r.rate / 60, 2) AS cost
FROM faults f
ASOF JOIN rates r ON f.happened >= r.valid_from
ORDER BY f.id` },
  { from: 'duckdb', sql: q`INSERT INTO work (id, v, n) SELECT r, 'slot ' || r, r * 10 FROM range(4, 7) AS t(r)`, then: work },

  // ---- oracle
  { from: 'oracle', sql: q`SELECT id, TRUNC(installed, 'MM') AS month_start, ADD_MONTHS(installed, 2) AS first_check FROM machines ORDER BY id`,
    same: q`SELECT id, date_trunc('month', installed)::date AS month_start,
  (CASE WHEN installed = (date_trunc('month', installed) + interval '1 month' - interval '1 day')::date
        THEN date_trunc('month', installed) + interval '3 months' - interval '1 day'
        ELSE installed + interval '2 months' END)::date AS first_check
FROM machines ORDER BY id` },
  { from: 'oracle', sql: q`SELECT id, NVL2(seen, 'seen', 'never') AS status, SUBSTR(name, -3) AS tail, INSTR(name, ' ') AS gap_at FROM machines ORDER BY id`,
    same: q`SELECT id, CASE WHEN seen IS NOT NULL THEN 'seen' ELSE 'never' END AS status, right(name, 3) AS tail, position(' ' IN name) AS gap_at FROM machines ORDER BY id` },
  { from: 'oracle', sql: q`SELECT id, name,
       TRUNC(MONTHS_BETWEEN(DATE '2026-03-01', installed)) AS months,
       TRUNC(MONTHS_BETWEEN(DATE '2026-03-01', installed) / 12) || 'y ' ||
       MOD(TRUNC(MONTHS_BETWEEN(DATE '2026-03-01', installed)), 12) || 'm' AS age
FROM machines
ORDER BY installed`,
    same: q`SELECT id, name, m AS months, (m / 12) || 'y ' || (m % 12) || 'm' AS age
FROM (SELECT id, name, installed, (extract(year FROM age(DATE '2026-03-01', installed)) * 12 + extract(month FROM age(DATE '2026-03-01', installed)))::int AS m FROM machines) t
ORDER BY installed` },
  { from: 'oracle', sql: q`SELECT ROWNUM AS place, t.*
FROM (
  SELECT f.id, f.code, m.name, f.minutes
  FROM faults f, machines m
  WHERE m.id = f.machine_id
    AND f.minutes IS NOT NULL
  ORDER BY f.minutes DESC
) t
WHERE ROWNUM <= 3
ORDER BY place`,
    same: q`SELECT row_number() OVER (ORDER BY f.minutes DESC) AS place, f.id, f.code, m.name, f.minutes
FROM faults f JOIN machines m ON m.id = f.machine_id WHERE f.minutes IS NOT NULL ORDER BY f.minutes DESC LIMIT 3` },
  { from: 'oracle', sql: q`SELECT p.machine_id,
       NVL(m.name, '?') AS name,
       NVL(p.e10, 0) AS e10,
       NVL(p.e11, 0) AS e11,
       NVL(p.w01, 0) AS w01,
       NVL(p.e10, 0) + NVL(p.e11, 0) + NVL(p.w01, 0) AS total
FROM (SELECT machine_id, code, minutes FROM faults)
PIVOT (SUM(minutes) FOR code IN ('E10' AS e10, 'E11' AS e11, 'W01' AS w01)) p
LEFT JOIN machines m ON m.id = p.machine_id
ORDER BY p.machine_id`,
    same: q`SELECT f.machine_id, coalesce(m.name, '?') AS name,
  coalesce(sum(minutes) FILTER (WHERE code = 'E10'), 0) AS e10,
  coalesce(sum(minutes) FILTER (WHERE code = 'E11'), 0) AS e11,
  coalesce(sum(minutes) FILTER (WHERE code = 'W01'), 0) AS w01,
  coalesce(sum(minutes) FILTER (WHERE code IN ('E10', 'E11', 'W01')), 0) AS total
FROM faults f LEFT JOIN machines m ON m.id = f.machine_id
GROUP BY f.machine_id, m.name ORDER BY f.machine_id` },
  { from: 'oracle', sql: q`WITH last_fault AS (
  SELECT machine_id, MAX(CAST(happened AS DATE)) AS last_at
  FROM faults
  GROUP BY machine_id
)
SELECT m.id, m.name,
       TO_CHAR(l.last_at, 'YYYY-MM-DD HH24:MI') AS last_fault,
       ROUND(DATE '2026-03-02' - l.last_at, 1) AS days_ago,
       CASE WHEN l.last_at IS NULL THEN 'no faults'
            WHEN DATE '2026-03-02' - l.last_at < 1 THEN 'fresh'
            ELSE 'old' END AS state
FROM machines m
LEFT JOIN last_fault l ON l.machine_id = m.id
ORDER BY l.last_at DESC NULLS LAST, m.id`,
    same: q`SELECT m.id, m.name, to_char(l.last_at, 'YYYY-MM-DD HH24:MI') AS last_fault,
  round(extract(epoch FROM (timestamp '2026-03-02' - l.last_at)) / 86400, 1) AS days_ago,
  CASE WHEN l.last_at IS NULL THEN 'no faults' WHEN timestamp '2026-03-02' - l.last_at < interval '1 day' THEN 'fresh' ELSE 'old' END AS state
FROM machines m LEFT JOIN (SELECT machine_id, max(happened) AS last_at FROM faults GROUP BY machine_id) l ON l.machine_id = m.id
ORDER BY l.last_at DESC NULLS LAST, m.id` },
];

export const exam = [...unseen, ...second, ...after];

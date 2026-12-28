// Blind cases for the dialect translator: written without seeing its rules or its other test cases.

const list = (from, ...sqls) => sqls.map((s) => (Array.isArray(s) ? { from, sql: s[0], same: s[1] } : { from, sql: s }));
const WORK = 'SELECT id, v, n FROM work ORDER BY id';

export const blind = [
  ...list(
    'postgresql',
    `SELECT to_char(date_trunc('month', happened), 'YYYY-MM') AS month, count(*) AS faults, count(*) FILTER (WHERE code LIKE 'E%') AS e_faults, coalesce(sum(minutes), 0) AS lost_minutes
     FROM faults GROUP BY 1 ORDER BY 1`,
    `SELECT DISTINCT ON (m.id) m.id, m.name, f.code AS last_code, f.happened AS last_at
     FROM machines m JOIN faults f ON f.machine_id = m.id
     ORDER BY m.id, f.happened DESC, f.id DESC`,
    `SELECT d::date AS day, count(f.id) AS faults
     FROM generate_series('2026-02-26'::timestamp, '2026-03-02'::timestamp, interval '1 day') AS d
     LEFT JOIN faults f ON f.happened >= d AND f.happened < d + interval '1 day'
     GROUP BY d ORDER BY d`,
    `SELECT coalesce(m.line, 'none') AS line_name, string_agg(m.name, ', ' ORDER BY m.id) AS names, bool_or(m.running) AS any_running
     FROM machines m GROUP BY 1 ORDER BY 1`,
    `SELECT id, machine_id, extract(epoch FROM happened - lag(happened) OVER (PARTITION BY machine_id ORDER BY happened, id))::int / 60 AS minutes_since_last
     FROM faults ORDER BY id`,
    `SELECT id, lower(regexp_replace(name, '[^A-Za-z0-9]+', '-', 'g')) AS slug, split_part(name, ' ', 2) AS suffix
     FROM machines WHERE name ILIKE 'press%' OR name ~ '^Oven' ORDER BY id`,
    `SELECT id, name, (installed + interval '6 months')::date AS first_service, date '2026-03-01' - installed AS days_in_service
     FROM machines WHERE installed < date '2026-03-01' - interval '1 year' ORDER BY id`,
    `SELECT count(minutes) AS logged, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes)::numeric, 1) AS median_minutes, max(minutes) AS worst
     FROM faults`,
    `SELECT id, name, CASE WHEN running THEN 'on' ELSE 'off' END AS state, coalesce(to_char(seen, 'DD/MM/YYYY HH24:MI'), 'never') AS last_seen
     FROM machines ORDER BY seen DESC, id LIMIT 3 OFFSET 1`,
    `SELECT v.code, v.label, count(f.id) AS hits
     FROM (VALUES ('E10', 'Overheat'), ('E11', 'Jam'), ('E12', 'Door open'), ('W01', 'Low oil')) AS v(code, label)
     LEFT JOIN faults f USING (code)
     GROUP BY v.code, v.label ORDER BY v.code`,
  ),
  {
    from: 'postgresql',
    sql: `INSERT INTO work (id, v, n) VALUES (2, 'b2', 5), (4, 'd', 40)
     ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v, n = work.n + EXCLUDED.n`,
    then: WORK,
  },
  {
    from: 'postgresql',
    sql: `UPDATE work SET n = s.total
     FROM (SELECT machine_id, sum(minutes) AS total FROM faults GROUP BY machine_id) s
     WHERE s.machine_id = work.id`,
    then: WORK,
  },

  ...list(
    'mysql',
    `SELECT DATE_FORMAT(happened, '%Y-%m') AS month, COUNT(*) AS total, SUM(code = 'E10') AS e10, SUM(minutes IS NULL) AS not_logged
     FROM faults GROUP BY DATE_FORMAT(happened, '%Y-%m') ORDER BY month`,
    `SELECT m.id, m.name, GROUP_CONCAT(DISTINCT f.code ORDER BY f.code SEPARATOR '|') AS codes, COUNT(f.id) AS fault_count
     FROM machines m LEFT JOIN faults f ON f.machine_id = m.id
     GROUP BY m.id, m.name ORDER BY fault_count DESC, m.id`,
    `SELECT f.id, TIMESTAMPDIFF(MINUTE, f.happened, m.seen) AS minutes_to_seen, TIMESTAMPDIFF(DAY, f.happened, m.seen) AS full_days, DATEDIFF(m.seen, f.happened) AS calendar_days
     FROM faults f JOIN machines m ON m.id = f.machine_id
     WHERE m.seen IS NOT NULL ORDER BY f.id`,
    `SELECT line, name, speed
     FROM (SELECT line, name, speed, ROW_NUMBER() OVER (PARTITION BY line ORDER BY speed DESC, id) AS rn FROM machines WHERE line IS NOT NULL) t
     WHERE rn = 1 ORDER BY line`,
    `SELECT id, CONCAT('M-', LPAD(id, 4, '0')) AS asset_no, SUBSTRING_INDEX(REPLACE(name, '_', ' '), ' ', 1) AS family, CHAR_LENGTH(name) AS name_length, IF(name LIKE '%\\_%', 'rename', 'ok') AS name_check
     FROM machines ORDER BY id`,
    `SELECT id, YEAR(installed) AS yr, QUARTER(installed) AS qtr, DAYOFWEEK(installed) AS weekday_no, LAST_DAY(installed) AS month_end
     FROM machines WHERE YEAR(installed) >= 2024 ORDER BY installed, id`,
    `SELECT IF(GROUPING(code), 'Total', code) AS fault_code, COUNT(*) AS hits, SUM(minutes) AS total_minutes
     FROM faults GROUP BY code WITH ROLLUP ORDER BY GROUPING(code), fault_code`,
    `SELECT f.id, f.code, IF(m.running, 'running', 'stopped') AS machine_state
     FROM faults f JOIN machines m ON m.id = f.machine_id
     ORDER BY FIELD(f.code, 'W01', 'E11', 'E10'), f.id LIMIT 1, 3`,
    `WITH RECURSIVE months AS (
       SELECT CAST('2025-12-01' AS DATE) AS m
       UNION ALL
       SELECT DATE_ADD(m, INTERVAL 1 MONTH) FROM months WHERE m < '2026-03-01'
     )
     SELECT DATE_FORMAT(m, '%m/%Y') AS label, (SELECT COUNT(*) FROM faults f WHERE f.happened >= m AND f.happened < m + INTERVAL 1 MONTH) AS fault_count
     FROM months ORDER BY m`,
    `SELECT m.line, COUNT(*) AS fault_count, ROUND(AVG(f.minutes), 1) AS avg_minutes, ROUND(SUM(f.minutes) / 60, 2) AS lost_hours
     FROM faults f INNER JOIN machines m ON m.id = f.machine_id
     GROUP BY m.line HAVING SUM(f.minutes) >= 20 ORDER BY avg_minutes DESC, m.line`,
  ),
  {
    from: 'mysql',
    sql: `INSERT INTO work (id, v, n) VALUES (1, 'a', 5), (3, 'c', 8), (4, 'd', 7)
     ON DUPLICATE KEY UPDATE n = IFNULL(n, 0) + VALUES(n)`,
    then: WORK,
  },
  {
    from: 'mysql',
    sql: `DELETE w FROM work w
     JOIN (SELECT machine_id, COUNT(*) AS c FROM faults GROUP BY machine_id HAVING c > 1) f ON f.machine_id = w.id`,
    then: WORK,
  },

  ...list(
    'mssql',
    `SELECT TOP (3) id, name, ISNULL(speed, 0) AS speed_now FROM machines ORDER BY speed DESC, id`,
    `SELECT m.id, m.name, f.code AS last_code, f.happened AS last_at
     FROM machines m
     OUTER APPLY (SELECT TOP 1 code, happened FROM faults WHERE machine_id = m.id ORDER BY happened DESC, id DESC) f
     ORDER BY m.id`,
    `SELECT CONVERT(varchar(7), happened, 120) AS [month], COUNT(*) AS faults, SUM(CASE WHEN minutes > 10 THEN 1 ELSE 0 END) AS long_ones, SUM(ISNULL(minutes, 0)) AS total_minutes
     FROM faults WHERE happened >= '20260101'
     GROUP BY CONVERT(varchar(7), happened, 120) ORDER BY [month]`,
    `SELECT DATEADD(hour, DATEDIFF(hour, 0, happened), 0) AS hour_start, COUNT(*) AS faults, MAX(minutes) AS worst
     FROM faults GROUP BY DATEADD(hour, DATEDIFF(hour, 0, happened), 0) ORDER BY hour_start`,
    `SELECT line, STRING_AGG(name, ', ') WITHIN GROUP (ORDER BY id DESC) AS machine_names, SUM(CASE WHEN running = 1 THEN 1 ELSE 0 END) AS running_now
     FROM machines WHERE line IS NOT NULL GROUP BY line ORDER BY line`,
    `SELECT id, LEFT(name, CHARINDEX(' ', REPLACE(name, '_', ' ') + ' ') - 1) AS family, RIGHT('0000' + CAST(id AS varchar(4)), 4) AS asset_no, LEN(name) AS name_length
     FROM machines WHERE name LIKE '%[_ ]%' ORDER BY id`,
    `SELECT machine_id, [E10] AS e10, [E11] AS e11, [W01] AS w01
     FROM (SELECT id, machine_id, code FROM faults) s
     PIVOT (COUNT(id) FOR code IN ([E10], [E11], [W01])) p
     ORDER BY machine_id`,
    `SELECT id, ISNULL(line + ' / ' + name, name) AS label, COUNT(*) OVER () AS total_rows
     FROM machines ORDER BY installed DESC, id OFFSET 1 ROWS FETCH NEXT 3 ROWS ONLY`,
    `SELECT code, COUNT(*) AS hits, 100 * COUNT(*) / (SELECT COUNT(*) FROM faults) AS pct
     FROM faults GROUP BY code ORDER BY hits DESC, code`,
    `SELECT id, CONVERT(varchar(10), installed, 103) AS installed_on, EOMONTH(installed) AS month_end, DATEDIFF(month, installed, '2026-03-01') AS months_old, IIF(seen IS NULL, 'never', FORMAT(seen, 'yyyy-MM-dd')) AS last_seen
     FROM machines ORDER BY id`,
  ),
  {
    from: 'mssql',
    sql: `MERGE work AS t
     USING (VALUES (2, 'bb', 25), (5, 'e', 50)) AS s (id, v, n) ON t.id = s.id
     WHEN MATCHED THEN UPDATE SET t.v = s.v, t.n = s.n
     WHEN NOT MATCHED THEN INSERT (id, v, n) VALUES (s.id, s.v, s.n);`,
    then: WORK,
  },
  {
    from: 'mssql',
    sql: `CREATE TABLE made (
       id INT IDENTITY(1,1) PRIMARY KEY,
       name NVARCHAR(50) NOT NULL,
       qty DECIMAL(10,2) NOT NULL DEFAULT 0,
       active BIT NOT NULL DEFAULT 1,
       created DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
     )`,
    after: ["INSERT INTO made (name) VALUES ('x')", "INSERT INTO made (name, qty) VALUES ('y', 2.5)"],
    then: 'SELECT id, name, qty, active FROM made ORDER BY id',
    drop: 'made',
  },

  ...list(
    'sqlite',
    `SELECT CAST(strftime('%w', happened) AS INTEGER) AS dow, strftime('%H:00', happened) AS hour_slot, COUNT(*) AS faults
     FROM faults GROUP BY 1, 2 ORDER BY 1, 2`,
    `SELECT id, CAST(julianday('2026-03-01') - julianday(installed) AS INTEGER) AS age_days, date(installed, 'start of month', '+1 year') AS review_month, ROUND((julianday(seen) - julianday(installed)) / 365.25, 1) AS years_active
     FROM machines ORDER BY id`,
    `SELECT machine_id, code AS last_code, MAX(happened) AS last_at FROM faults GROUP BY machine_id ORDER BY machine_id`,
    `SELECT id, printf('%03d-%s', id, coalesce(line, 'XX')) AS tag, substr(name, 1, instr(replace(name, '_', ' ') || ' ', ' ') - 1) AS family, substr(name, -1) AS last_char
     FROM machines ORDER BY id`,
    `SELECT id, name, iif(running, 'on', 'off') AS state FROM machines WHERE name LIKE 'press%' OR name GLOB 'Oven*' ORDER BY id`,
    `WITH RECURSIVE days(day) AS (
       VALUES ('2026-02-27')
       UNION ALL
       SELECT date(day, '+1 day') FROM days WHERE day < '2026-03-02'
     )
     SELECT day, COUNT(f.id) AS faults, ifnull(SUM(f.minutes), 0) AS lost_minutes
     FROM days LEFT JOIN faults f ON date(f.happened) = day
     GROUP BY day ORDER BY day`,
    `SELECT id, minutes, SUM(minutes) OVER (ORDER BY happened, id) AS running_total, ROUND(AVG(minutes) OVER (ORDER BY happened, id ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2) AS moving_avg
     FROM faults ORDER BY happened, id`,
    `SELECT name AS label, 'machine' AS kind FROM machines WHERE running = 1
     UNION ALL
     SELECT DISTINCT code, 'fault' FROM faults
     ORDER BY kind, label`,
    `SELECT id, name, seen FROM machines ORDER BY seen IS NULL, seen DESC, id LIMIT 3 OFFSET 2`,
    `SELECT id, (minutes / 60) || 'h ' || (minutes % 60) || 'm' AS duration, max(minutes, 10) AS billed_minutes FROM faults ORDER BY id`,
  ),
  {
    from: 'sqlite',
    sql: `INSERT OR IGNORE INTO work (id, v, n) SELECT id, code, minutes FROM faults WHERE code LIKE 'E%'`,
    then: WORK,
  },
  {
    from: 'sqlite',
    sql: `CREATE TABLE made (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       name TEXT NOT NULL UNIQUE,
       qty INTEGER NOT NULL DEFAULT 1 CHECK (qty >= 0),
       price REAL DEFAULT 0.5,
       created_at TEXT DEFAULT CURRENT_TIMESTAMP
     )`,
    after: ["INSERT INTO made (name) VALUES ('x')", "INSERT INTO made (name, qty) VALUES ('y', 3)"],
    then: 'SELECT id, name, qty, price FROM made ORDER BY id',
    drop: 'made',
  },

  ...list(
    'duckdb',
    `SELECT machine_id, code, happened FROM faults
     QUALIFY row_number() OVER (PARTITION BY machine_id ORDER BY happened DESC, id DESC) = 1
     ORDER BY machine_id`,
    `SELECT date_trunc('week', happened)::DATE AS week_start, count(*) AS faults, count_if(minutes >= 10) AS long_faults
     FROM faults GROUP BY ALL ORDER BY ALL`,
    `SELECT line, arg_max(name, speed) AS fastest, max(speed) AS top_speed, count(*) FILTER (running) AS running_now
     FROM machines WHERE line IS NOT NULL GROUP BY line ORDER BY line`,
    `SELECT * EXCLUDE (running, seen) REPLACE (upper(name) AS name) FROM machines ORDER BY id`,
    `SELECT id, strftime(happened, '%d.%m.%Y %H:%M') AS happened_on, date_diff('hour', happened, TIMESTAMP '2026-03-01 09:00:00') AS hours_ago, regexp_extract(code, '([A-Z])([0-9]+)', 2)::INT AS code_no
     FROM faults ORDER BY id`,
    `SELECT r.n AS machine_id, count(f.id) AS faults, coalesce(sum(f.minutes), 0)::INT AS lost_minutes
     FROM range(1, 6) AS r(n) LEFT JOIN faults f ON f.machine_id = r.n
     GROUP BY r.n ORDER BY r.n`,
  ),

  // Oracle cannot be started, so each case is a pair: the Oracle query, and the same meaning in PostgreSQL.
  ...list(
    'oracle',
    [
      `SELECT TO_CHAR(installed, 'YYYY"-Q"Q') AS quarter, COUNT(*) AS machine_count, SUM(NVL(speed, 0)) AS total_speed
     FROM machines GROUP BY TO_CHAR(installed, 'YYYY"-Q"Q') ORDER BY quarter`,
      `SELECT to_char(installed, 'YYYY"-Q"Q') AS quarter, count(*) AS machine_count, sum(coalesce(speed, 0)) AS total_speed
     FROM machines GROUP BY to_char(installed, 'YYYY"-Q"Q') ORDER BY quarter`,
    ],
    [
      // Oracle's || treats NULL as an empty string
      `SELECT id, name || '-' || line AS label, DECODE(line, 'L1', 'Front', 'L2', 'Back', 'Unassigned') AS area, NVL2(seen, 'seen', 'never') AS contact
     FROM machines ORDER BY id`,
      `SELECT id, name || '-' || coalesce(line, '') AS label, CASE line WHEN 'L1' THEN 'Front' WHEN 'L2' THEN 'Back' ELSE 'Unassigned' END AS area, CASE WHEN seen IS NOT NULL THEN 'seen' ELSE 'never' END AS contact
     FROM machines ORDER BY id`,
    ],
    [
      `SELECT id, name, speed FROM (SELECT id, name, speed FROM machines ORDER BY speed DESC NULLS LAST, id)
     WHERE ROWNUM <= 3 ORDER BY speed DESC, id`,
      `SELECT id, name, speed FROM machines ORDER BY speed DESC NULLS LAST, id LIMIT 3`,
    ],
    [
      `SELECT m.id, m.name, LISTAGG(f.code, ',') WITHIN GROUP (ORDER BY f.happened, f.id) AS codes
     FROM machines m, faults f WHERE f.machine_id (+) = m.id
     GROUP BY m.id, m.name ORDER BY m.id`,
      `SELECT m.id, m.name, string_agg(f.code, ',' ORDER BY f.happened, f.id) AS codes
     FROM machines m LEFT JOIN faults f ON f.machine_id = m.id
     GROUP BY m.id, m.name ORDER BY m.id`,
    ],
    [
      // ADD_MONTHS on the last day of a month gives the last day of the target month
      `SELECT id, TO_CHAR(ADD_MONTHS(installed, 1), 'YYYY-MM-DD') AS next_service, DATE '2026-03-01' - installed AS days_in, EXTRACT(YEAR FROM installed) AS install_year
     FROM machines ORDER BY id`,
      `SELECT id, to_char(CASE WHEN installed = (date_trunc('month', installed) + interval '1 month' - interval '1 day')::date
       THEN date_trunc('month', installed) + interval '2 months' - interval '1 day'
       ELSE installed + interval '1 month' END, 'YYYY-MM-DD') AS next_service, date '2026-03-01' - installed AS days_in, extract(year FROM installed) AS install_year
     FROM machines ORDER BY id`,
    ],
    [
      `SELECT LEVEL AS free_id FROM dual CONNECT BY LEVEL <= 9 MINUS SELECT machine_id FROM faults ORDER BY free_id`,
      `SELECT g AS free_id FROM generate_series(1, 9) AS g EXCEPT SELECT machine_id FROM faults ORDER BY free_id`,
    ],
  ),
];

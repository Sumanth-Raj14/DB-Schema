/**
 * One small query per idiom, for each database verify-translate.mjs can start:
 * the functions and clauses its users reach for, so that a gap shows up here and
 * not in someone's report. Expressions are run over a whole table.
 */
const over = (from, table, text) => text.trim().split('\n').map((x) => x.trim()).filter(Boolean).map((x) => ({ from, sql: `SELECT id, ${x} AS x FROM ${table} ORDER BY id` }));
const whole = (from, ...list) => list.map((sql) => ({ from, sql }));

export const probes = [
  ...over('postgresql', 'machines', `
    initcap(name)
    left(name, 3) || right(name, 2)
    left(name, -2)
    substring(name from 2 for 3)
    substring(name from '[A-Za-z]+')
    substr(name, 3)
    position('e' in name)
    strpos(name, ' ')
    repeat('ab', 2)
    replace(name, 'e', 'E')
    translate(name, 'aeiou', '12345')
    overlay(name placing 'XX' from 2 for 3)
    char_length(name) + octet_length(name)
    ltrim('xxab', 'x') || rtrim('abyy', 'y') || btrim('  a ')
    rpad(name, 10, '.')
    ascii(name)
    chr(65 + id)
    md5(name)
    split_part(name, ' ', 1)
    regexp_replace(name, '[aeiou]', '*')
    regexp_replace(name, '[0-9_ ]+', '', 'g')
    regexp_match(name, '([A-Za-z]+)[ _]([0-9A-Z])') IS NOT NULL
    (regexp_match(name, '([A-Za-z]+)[ _]([0-9A-Z])'))[2]
    name SIMILAR TO '(Oven|Press)%'
    name ~* '^press'
    name !~ 'e'
    concat(line, '/', name)
    concat_ws(', ', line, name)
    format('%s-%s', id, name)
    quote_literal(line)
    starts_with(name, 'Ov')
    to_char(speed, 'FM999990.00')
    to_char(id, 'FM000')
    to_char(speed * 1000, 'FM999,999,990.0')
    round(speed / 7, 2)
    round(speed)
    trunc(speed / 7, 1)
    ceil(speed / 7) + floor(speed / 7)
    mod(id, 3) + id % 2
    power(id, 2) + sqrt(id * id)
    abs(id - 3) + sign(id - 3)
    greatest(id, 3) + least(id, 3)
    width_bucket(id, 1, 6, 5)
    5 / 2
    id / 2.0
    id::numeric / 3 > 1
    (id * 100 / 3)::int
    speed::int
    round(100.0 * id / 15, 1)
    nullif(line, 'L1')
    coalesce(speed, 0)::text
    speed::varchar
    id::text || 'x'
    running::int
    CASE WHEN running THEN 'yes' ELSE 'no' END
    running AND speed > 50
    NOT running
    line IS DISTINCT FROM 'L1'
    line IS NOT DISTINCT FROM NULL
    installed + 7
    installed - 30
    installed - date '2024-01-01'
    installed + interval '1 month'
    installed + interval '1 year 2 months'
    seen - interval '90 minutes'
    seen::date
    seen::time
    to_char(seen, 'HH24:MI')
    to_char(installed, 'Mon YYYY')
    to_char(installed, 'YYYY-"Q"Q')
    to_char(installed, 'Day')
    to_char(installed, 'IYYY-IW')
    extract(isodow from installed)
    extract(dow from installed)
    extract(doy from installed)
    extract(week from installed)
    extract(quarter from installed)
    extract(epoch from seen)::bigint
    extract(hour from seen) + extract(minute from seen)
    date_part('year', installed)
    date_trunc('month', installed)::date
    date_trunc('week', seen)::date
    date_trunc('hour', seen)
    date_trunc('quarter', installed)::date
    extract(day from (timestamp '2026-03-02' - seen))
    extract(epoch from (timestamp '2026-03-02' - seen)) / 3600
    extract(year from age(date '2026-03-01', installed))
    make_date(2026, id, 1)
    to_date('2026-0' || id, 'YYYY-MM')
    date '2026-01-31' + id * interval '1 month'
    to_timestamp(1700000000 + id) AT TIME ZONE 'UTC'
    line = ANY(ARRAY['L1', 'L3'])
    id = ANY('{1,3}'::int[])
    array_length(string_to_array(name, ' '), 1)
    (ARRAY['a', 'b', 'c'])[id]
    json_build_object('id', id, 'name', name)->>'name'
    ('{"a": {"b": 5}}'::json)->'a'->>'b'
    ('{"a": [1, 2]}'::jsonb) #>> '{a,1}'
    cardinality(ARRAY[1, 2])
  `),
  ...whole('postgresql',
    "SELECT id FROM machines WHERE running = (speed > 100) ORDER BY id", "SELECT id, (speed > 100) = running AS same FROM machines ORDER BY id", "SELECT id, log(2, speed) AS a, -id / 2 AS b, -7 / 2 AS c FROM machines WHERE speed > 0 ORDER BY id",
    "SELECT t2.c FROM (SELECT array_agg(code ORDER BY id) AS codes FROM faults WHERE id < 4) AS t CROSS JOIN LATERAL UNNEST(t.codes) AS t2(c) ORDER BY t2.c",
    "SELECT CASE WHEN GROUPING(code) = 1 THEN 'all' ELSE code END AS c, count(*) AS n FROM faults GROUP BY ROLLUP (code) ORDER BY 2 DESC, 1",
    'SELECT id, ln(speed) AS a, log(speed) AS b, log10(speed) AS c FROM machines ORDER BY id',
    'SELECT machine_id, sum(minutes) AS minutes FROM faults GROUP BY machine_id ORDER BY minutes DESC NULLS LAST, machine_id',
    "SELECT date_bin('5 minutes', happened, '2000-01-01') AS b, count(*) AS n FROM faults GROUP BY 1 ORDER BY 1",
    "SELECT id, date_bin('7 minutes', happened, TIMESTAMP '2026-01-01 00:02:00') AS a, date_bin(INTERVAL '6 hours', happened, '2000-01-01') AS b, date_bin('2 days', happened, '2000-01-01') AS c FROM faults ORDER BY id",
    'SELECT n FROM generate_series(1, 5) AS n ORDER BY n',
    'SELECT g.n, m.name FROM generate_series(1, 6) AS g(n) LEFT JOIN machines m ON m.id = g.n ORDER BY g.n',
    'SELECT n FROM generate_series(2, 10, 3) AS n ORDER BY n',
    "SELECT d::date FROM generate_series(date '2026-01-31', date '2026-05-01', interval '1 month') AS d ORDER BY d",
    'SELECT m.id, m.name, count(f.id) AS c FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.id ORDER BY m.id',
    'SELECT line, array_agg(id ORDER BY id) IS NOT NULL AS x FROM machines GROUP BY line ORDER BY line NULLS FIRST',
    'SELECT machine_id, array_agg(code ORDER BY code DESC, id) FILTER (WHERE minutes > 2) AS x FROM faults GROUP BY machine_id ORDER BY machine_id',
    'SELECT json_agg(code ORDER BY code, id) AS a, json_agg(minutes ORDER BY minutes DESC, id) AS b FROM faults',
    'SELECT line, array_agg(id ORDER BY id) FILTER (WHERE running) AS x FROM machines GROUP BY line ORDER BY line NULLS FIRST',
    "SELECT line, json_agg(json_build_object('id', id, 'name', name) ORDER BY id) AS x FROM machines GROUP BY line ORDER BY line NULLS FIRST",
    'SELECT array_agg(DISTINCT code) AS x FROM faults',
    'SELECT json_object_agg(id, speed) FILTER (WHERE speed > 1) AS a, json_object_agg(name, line) AS b FROM machines WHERE line IS NOT NULL',
    'SELECT machine_id, (array_agg(code ORDER BY id DESC))[1] AS a, (array_agg(code ORDER BY id) FILTER (WHERE minutes > 2))[1] AS b FROM faults GROUP BY machine_id ORDER BY machine_id',
    'SELECT line, count(*) FILTER (WHERE FALSE) AS n FROM machines GROUP BY line ORDER BY line NULLS FIRST',
    "SELECT id, date_trunc('day', seen - interval '6 hours') + interval '6 hours' AS shift, installed + interval '90 minutes' AS x FROM machines ORDER BY id",
    'SELECT bool_and(running), bool_or(running), every(speed > 10) FROM machines',
    'SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY minutes) FROM faults',
    'SELECT machine_id, percentile_disc(0.5) WITHIN GROUP (ORDER BY minutes) AS m FROM faults GROUP BY machine_id ORDER BY machine_id',
    'SELECT mode() WITHIN GROUP (ORDER BY code) FROM faults',
    'SELECT round(stddev(minutes), 3) AS a, round(variance(minutes), 3) AS b, round(stddev_pop(minutes), 3) AS c FROM faults',
    'SELECT round(corr(id, minutes)::numeric, 4) FROM faults',
    'SELECT code, count(*) FILTER (WHERE minutes > 5) AS c, sum(minutes) FILTER (WHERE machine_id = 1) AS s FROM faults GROUP BY code ORDER BY code',
    'SELECT code, count(DISTINCT machine_id) AS c FROM faults GROUP BY code HAVING count(*) > 1 ORDER BY code',
    'SELECT line, count(*) AS c FROM machines GROUP BY ROLLUP (line) ORDER BY line NULLS LAST, c',
    'SELECT code, machine_id, count(*) AS c FROM faults GROUP BY GROUPING SETS ((code), (machine_id), ()) ORDER BY code NULLS LAST, machine_id NULLS LAST',
    'SELECT id, sum(minutes) OVER (ORDER BY id ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS s FROM faults ORDER BY id',
    'SELECT id, count(*) FILTER (WHERE minutes > 5) OVER (ORDER BY id) AS s FROM faults ORDER BY id',
    'SELECT id, first_value(code) OVER w AS a, lag(minutes, 1, 0) OVER w AS b, ntile(2) OVER w AS c FROM faults WINDOW w AS (PARTITION BY machine_id ORDER BY id) ORDER BY id',
    'SELECT m.name, x.code FROM machines m LEFT JOIN LATERAL (SELECT code FROM faults f WHERE f.machine_id = m.id ORDER BY id DESC LIMIT 1) x ON true ORDER BY m.id',
    'SELECT m.name, x.c FROM machines m CROSS JOIN LATERAL (SELECT count(*) AS c FROM faults f WHERE f.machine_id = m.id) x ORDER BY m.id',
    'SELECT m.name, x.code FROM machines m JOIN LATERAL (SELECT code, id FROM faults f WHERE f.machine_id = m.id ORDER BY id LIMIT 2) x ON true ORDER BY m.id, x.id',
    'SELECT m.*, f.code FROM machines m JOIN faults f ON f.machine_id = m.id ORDER BY f.id FETCH FIRST 2 ROWS ONLY',
    'SELECT f.code, m.name FROM faults f FULL JOIN machines m ON m.id = f.machine_id ORDER BY f.id NULLS LAST, m.id',
    'SELECT machine_id FROM faults INTERSECT SELECT id FROM machines ORDER BY 1',
    'SELECT id FROM machines EXCEPT SELECT machine_id FROM faults ORDER BY 1',
    "SELECT name FROM machines WHERE (line, running) = ('L1', true) ORDER BY id",
    "SELECT name FROM machines WHERE (id, line) IN (SELECT 1, 'L1') ORDER BY id",
    "WITH RECURSIVE t(n, p) AS (SELECT 1, 'a' UNION ALL SELECT n + 1, p || 'b' FROM t WHERE n < 4) SELECT n, p FROM t ORDER BY n",
    "SELECT unnest(string_to_array('b,a,c', ',')) AS x ORDER BY x",
    'SELECT x FROM unnest(ARRAY[3, 1, 2]) AS x ORDER BY x',
    "SELECT t.a, t.b FROM (VALUES (1, 'x'), (2, 'y')) AS t(a, b) ORDER BY t.a",
    'SELECT DISTINCT line FROM machines ORDER BY line NULLS FIRST',
    'SELECT line, speed FROM machines ORDER BY speed DESC NULLS LAST, id',
    'TABLE faults',
  ),
  { from: 'postgresql', sql: "INSERT INTO work (id, v) VALUES (9, 'z') RETURNING id", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'postgresql', sql: 'DELETE FROM work USING faults f WHERE f.id = work.id AND f.minutes > 10', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'postgresql', sql: 'UPDATE work w SET n = coalesce(w.n, 0) + f.minutes FROM faults f WHERE f.id = w.id AND f.minutes IS NOT NULL', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'postgresql', sql: "INSERT INTO work (id, v, n) SELECT id + 10, code, minutes FROM faults WHERE code LIKE 'E%' ON CONFLICT DO NOTHING", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'postgresql', sql: 'WITH big AS (SELECT id FROM faults WHERE minutes >= 15) DELETE FROM work WHERE id IN (SELECT id FROM big)', then: 'SELECT id, v, n FROM work ORDER BY id' },

  ...over('mysql', 'machines', `
    CONCAT(UPPER(LEFT(name, 1)), LOWER(SUBSTRING(name, 2)))
    CONCAT_WS('-', line, id, name)
    SUBSTRING_INDEX(name, ' ', 1)
    SUBSTRING_INDEX(name, ' ', -1)
    SUBSTRING_INDEX(SUBSTRING_INDEX('a,b,c', ',', 2), ',', -1)
    LOCATE('e', name)
    INSTR(name, 'e')
    LOCATE('e', name, 4)
    POSITION(' ' IN name)
    MID(name, 2, 3)
    LPAD(id, 4, '0')
    RPAD(line, 5, '*')
    REVERSE(name)
    REPEAT('-', id)
    SPACE(2)
    REPLACE(name, ' ', '_')
    INSERT(name, 2, 1, 'ZZ')
    CHAR_LENGTH(name)
    LENGTH(name)
    TRIM(LEADING '0' FROM '0042')
    TRIM('  x ')
    ASCII(name)
    CHAR(65 + id USING utf8mb4)
    HEX(id + 250)
    CONV(id + 9, 10, 16)
    MD5(name)
    STRCMP(line, 'L1')
    FIELD(line, 'L2', 'L1')
    ELT(id, 'a', 'b', 'c')
    FIND_IN_SET(line, 'L0,L1,L2')
    FORMAT(speed * 1000, 2)
    ROUND(speed / 7, 2)
    TRUNCATE(speed / 7, 1)
    CEILING(speed / 7)
    id DIV 2
    id MOD 2
    MOD(id, 2)
    5 / 2
    POW(id, 2)
    GREATEST(id, 3)
    LEAST(speed, 50)
    IF(speed > 50, 'fast', 'slow')
    IFNULL(line, '-')
    NULLIF(line, 'L1')
    ISNULL(speed)
    speed IS NULL
    line <=> 'L1'
    line <=> NULL
    name LIKE 'press%'
    name = 'PRESS A'
    name REGEXP '[0-9]$'
    name NOT REGEXP 'e'
    name RLIKE '^m'
    REGEXP_SUBSTR(name, '[A-Za-z]+')
    REGEXP_REPLACE(name, '[0-9]', '#')
    line IN ('l1', 'x')
    running = 1
    running
    !running
    running AND speed > 50
    CAST(speed AS SIGNED)
    CAST(id AS CHAR)
    CAST('12abc' AS UNSIGNED)
    '5' + id
    CAST(id AS DECIMAL(10, 2))
    CONVERT(id, CHAR)
    YEAR(installed) * 100 + MONTH(installed)
    DAYOFWEEK(installed)
    WEEKDAY(installed)
    DAYOFYEAR(installed)
    DAYOFMONTH(installed)
    DAYNAME(installed)
    MONTHNAME(installed)
    WEEK(installed, 3)
    WEEKOFYEAR(installed)
    YEARWEEK(installed, 3)
    QUARTER(installed)
    CONCAT(YEAR(installed), '-Q', QUARTER(installed))
    LAST_DAY(installed)
    DATE_ADD(installed, INTERVAL 1 MONTH)
    installed + INTERVAL 10 DAY
    DATE_SUB(seen, INTERVAL 90 MINUTE)
    ADDDATE(installed, 5)
    SUBDATE(installed, INTERVAL 1 YEAR)
    ADDTIME(seen, '01:30:00')
    DATEDIFF('2026-03-01', installed)
    TIMESTAMPDIFF(MONTH, installed, '2026-03-01')
    TIMESTAMPDIFF(YEAR, installed, '2026-03-01')
    TIMESTAMPDIFF(HOUR, seen, '2026-03-02 00:00:00')
    TIMESTAMPDIFF(DAY, installed, '2026-03-01')
    TIMEDIFF('2026-03-01 12:00:00', '2026-03-01 08:30:00')
    TIME(seen)
    DATE(seen)
    TIME_FORMAT(seen, '%H:%i')
    DATE_FORMAT(seen, '%d.%m.%Y %H:%i')
    DATE_FORMAT(installed, '%b %e, %Y')
    DATE_FORMAT(installed, '%Y-%u')
    DATE_FORMAT(installed, '%x-W%v')
    DATE_FORMAT(installed, '%Y-%m-01')
    STR_TO_DATE('15.02.2026', '%d.%m.%Y')
    UNIX_TIMESTAMP(seen) - UNIX_TIMESTAMP('2026-01-01')
    FROM_UNIXTIME(1700000000) IS NOT NULL
    SEC_TO_TIME(3661)
    TIME_TO_SEC('01:01:01')
    TO_DAYS(installed) - TO_DAYS('2024-01-01')
    MAKEDATE(2026, 32)
    EXTRACT(YEAR_MONTH FROM installed)
    EXTRACT(HOUR FROM seen)
    JSON_EXTRACT('{"a": 5}', '$.a')
    JSON_UNQUOTE(JSON_EXTRACT('{"a": "x"}', '$.a'))
    JSON_LENGTH('[1, 2, 3]')
    JSON_OBJECT('a', id)
  `),
  ...whole('mysql',
    'SELECT line, JSON_ARRAYAGG(id) AS x FROM machines GROUP BY line HAVING COUNT(*) = 1 ORDER BY line', 'SELECT JSON_OBJECTAGG(id, speed) AS x FROM machines',
    'SELECT id, LN(speed) AS a, LOG(speed) AS b, LOG10(speed) AS c FROM machines ORDER BY id',
    "SELECT line, GROUP_CONCAT(name ORDER BY id SEPARATOR '; ') AS n FROM machines GROUP BY line ORDER BY line",
    'SELECT line, COUNT(*) AS c, SUM(running) AS r, SUM(speed > 50) AS f, AVG(running) AS a FROM machines GROUP BY line ORDER BY line',
    'SELECT m.id, m.name, COUNT(f.id) AS c FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.id ORDER BY c DESC, m.id',
    'SELECT name FROM machines WHERE speed > 40 AND running ORDER BY speed DESC LIMIT 2',
    'SELECT name FROM machines ORDER BY id LIMIT 2 OFFSET 1',
    'SELECT name FROM machines ORDER BY speed IS NULL, speed',
    "SELECT * FROM machines WHERE installed BETWEEN '2024-01-01' AND '2024-12-31' ORDER BY id",
    "SELECT code, COUNT(*) AS n FROM faults WHERE happened >= '2026-02-01' AND happened < '2026-03-01' + INTERVAL 1 DAY GROUP BY code HAVING n > 0 ORDER BY code",
    'SELECT ROUND(STDDEV(minutes), 3) AS a, ROUND(STDDEV_SAMP(minutes), 3) AS b, ROUND(VARIANCE(minutes), 3) AS c FROM faults',
    'SELECT COUNT(DISTINCT code, machine_id) FROM faults',
    'SELECT BIT_OR(id), BIT_AND(id) FROM machines',
    'SELECT ANY_VALUE(line) AS l FROM machines WHERE id = 1',
    'SELECT line, COUNT(*) AS c FROM machines GROUP BY line WITH ROLLUP',
    'SELECT f.id, m.name FROM faults f LEFT JOIN machines m ON m.id = f.machine_id WHERE m.id IS NULL ORDER BY f.id',
    'SELECT a.name, b.name AS other FROM machines a, machines b WHERE a.line = b.line AND a.id < b.id ORDER BY a.id',
    'SELECT name FROM machines WHERE id IN (SELECT machine_id FROM faults WHERE minutes > 5) ORDER BY id',
    "SELECT id, CASE code WHEN 'E10' THEN 1 WHEN 'E11' THEN 2 ELSE 0 END AS c FROM faults ORDER BY id",
    'SELECT id, @x := 1 FROM faults ORDER BY id',
    'WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT i FROM n',
    "WITH RECURSIVE d AS (SELECT DATE('2026-02-27') AS x UNION ALL SELECT x + INTERVAL 1 DAY FROM d WHERE x < '2026-03-02') SELECT x FROM d ORDER BY x",
    'SELECT id, SUM(minutes) OVER (PARTITION BY machine_id ORDER BY id) AS s, RANK() OVER (ORDER BY minutes DESC) AS r FROM faults ORDER BY id',
    'SELECT f.code, m.name FROM faults f JOIN machines m USING (id) ORDER BY id',
    "(SELECT 'a' AS k, 1 AS n) UNION ALL (SELECT 'b', 2) ORDER BY k",
    'SELECT 1 FROM DUAL',
  ),
  { from: 'mysql', sql: "INSERT INTO work SET id = 7, v = 'q', n = 1", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mysql', sql: 'UPDATE work JOIN faults f ON f.id = work.id SET work.n = f.minutes WHERE f.minutes IS NOT NULL', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mysql', sql: 'UPDATE work SET n = n + 1 ORDER BY id LIMIT 1', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mysql', sql: 'DELETE FROM work ORDER BY id DESC LIMIT 1', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mysql', sql: 'DELETE w FROM work w JOIN faults f ON f.id = w.id WHERE f.minutes IS NULL', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mysql', sql: "REPLACE INTO work (id, v, n) VALUES (1, 'new', 5)", then: 'SELECT id, v, n FROM work ORDER BY id' },

  ...over('mssql', 'machines', `
    LEFT(name, 3) + RIGHT(name, 2)
    SUBSTRING(name, 2, 3)
    CHARINDEX('e', name)
    CHARINDEX('e', name, 4)
    PATINDEX('%[0-9]%', name)
    STUFF(name, 2, 1, 'ZZ')
    REPLICATE('0', 4 - LEN(id)) + CAST(id AS varchar(10))
    REVERSE(name)
    LEN(name) + DATALENGTH('ab')
    UPPER(name) + LOWER(line)
    LTRIM(RTRIM('  x '))
    TRIM('  x ')
    CONCAT(line, '-', name)
    CONCAT_WS('/', line, name)
    line + '-' + name
    SPACE(3) + 'x'
    CHAR(65 + id)
    ASCII(name)
    STR(speed, 8, 1)
    QUOTENAME(name)
    TRANSLATE(name, 'aeiou', '12345')
    FORMAT(speed, 'N1')
    FORMAT(id, '000')
    FORMAT(speed, '0.00')
    FORMAT(installed, 'yyyy-MM-dd')
    FORMAT(installed, 'MMM yyyy')
    FORMAT(installed, 'dddd')
    FORMAT(seen, 'dd/MM/yyyy HH:mm')
    ISNULL(line, 'none')
    COALESCE(speed, 0)
    NULLIF(line, 'L1')
    IIF(speed > 50, 'fast', 'slow')
    CHOOSE(id, 'a', 'b', 'c')
    CASE WHEN running = 1 THEN 'on' ELSE 'off' END
    ROUND(speed / 7, 2)
    ROUND(speed, 0, 1)
    CEILING(speed / 7) + FLOOR(speed / 7)
    id % 2
    5 / 2
    1.0 * id / 3
    id / 2
    CAST(id AS float) / 4
    POWER(id, 2) + SQUARE(id)
    ABS(id - 3) * SIGN(id - 3)
    CAST(speed AS int)
    CONVERT(int, speed)
    CONVERT(varchar(20), id)
    CONVERT(varchar(10), installed, 120)
    CONVERT(varchar(10), seen, 103)
    CONVERT(varchar(5), seen, 108)
    CONVERT(varchar(7), installed, 126)
    CONVERT(char(8), installed, 112)
    CONVERT(date, seen)
    CONVERT(date, '20260215')
    CAST(seen AS time)
    TRY_CONVERT(int, line)
    TRY_CAST('12' AS int)
    TRY_PARSE('7' AS int)
    ISNUMERIC(line)
    YEAR(installed) * 100 + MONTH(installed) + DAY(installed)
    DATEPART(quarter, installed)
    DATEPART(week, installed)
    DATEPART(iso_week, installed)
    DATEPART(dayofyear, installed)
    DATENAME(month, installed)
    DATENAME(weekday, installed)
    DATEADD(day, 7, installed)
    DATEADD(month, -1, installed)
    DATEADD(minute, id * 10, seen)
    installed
    DATEDIFF(day, installed, '2026-03-01')
    DATEDIFF(month, installed, '2026-03-01')
    DATEDIFF(year, installed, '2026-03-01')
    DATEDIFF(week, installed, '2026-03-01')
    DATEDIFF(minute, seen, '2026-03-02')
    DATEDIFF(second, seen, '2026-03-02') / 3600.0
    EOMONTH(installed)
    EOMONTH(installed, 1)
    DATEFROMPARTS(YEAR(installed), MONTH(installed), 1)
    DATEADD(month, DATEDIFF(month, 0, installed), 0)
    DATEADD(day, DATEDIFF(day, 0, seen), 0)
    DATEADD(day, 1 - DATEPART(day, installed), installed)
    DATETIMEFROMPARTS(2026, 1, id, 8, 30, 0, 0)
    ISDATE('2026-02-30')
    JSON_VALUE('{"a": {"b": 5}}', '$.a.b')
    CAST(running AS int)
    HASHBYTES('MD5', name)
    CHECKSUM(1)
  `),
  ...whole('mssql',
    'SELECT DATE_BUCKET(MINUTE, 5, happened) AS b, COUNT(*) AS n FROM faults GROUP BY DATE_BUCKET(MINUTE, 5, happened) ORDER BY b',
    'SELECT TOP 2 name FROM machines ORDER BY id DESC',
    'SELECT TOP (3) WITH TIES code FROM faults ORDER BY code',
    'SELECT TOP 50 PERCENT id FROM faults ORDER BY id',
    'SELECT name FROM machines ORDER BY id OFFSET 1 ROWS FETCH NEXT 2 ROWS ONLY',
    "SELECT line, STRING_AGG(name, ', ') WITHIN GROUP (ORDER BY id) AS n FROM machines GROUP BY line ORDER BY line",
    "SELECT m.id, STUFF((SELECT ', ' + f.code FROM faults f WHERE f.machine_id = m.id ORDER BY f.id FOR XML PATH('')), 1, 2, '') AS codes FROM machines m ORDER BY m.id",
    'SELECT AVG(minutes) AS a, SUM(minutes) / COUNT(minutes) AS b, AVG(1.0 * minutes) AS c FROM faults',
    'SELECT COUNT_BIG(*) AS n, ROUND(STDEV(minutes), 3) AS s, ROUND(VAR(minutes), 3) AS v, ROUND(STDEVP(minutes), 3) AS p FROM faults',
    'SELECT DISTINCT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes) OVER () AS m FROM faults',
    'SELECT code, SUM(CASE WHEN minutes > 5 THEN 1 ELSE 0 END) AS c FROM faults GROUP BY code ORDER BY code',
    'SELECT line, COUNT(*) AS c FROM machines GROUP BY ROLLUP (line) ORDER BY GROUPING(line), line',
    'SELECT COALESCE(line, \'?\') AS l, running, COUNT(*) AS c FROM machines GROUP BY line, running ORDER BY l, running',
    'WITH r AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY machine_id ORDER BY id DESC) AS rn FROM faults) SELECT id, code FROM r WHERE rn = 1 ORDER BY id',
    'WITH n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT i FROM n ORDER BY i',
    "WITH d AS (SELECT CAST('2026-02-27' AS date) AS x UNION ALL SELECT DATEADD(day, 1, x) FROM d WHERE x < '2026-03-02') SELECT x FROM d ORDER BY x OPTION (MAXRECURSION 0)",
    "SELECT value FROM STRING_SPLIT('b,a,c', ',') ORDER BY value",
    'SELECT id, LAG(minutes) OVER (ORDER BY id) AS p, minutes - LAG(minutes, 1, 0) OVER (ORDER BY id) AS d FROM faults ORDER BY id',
    'SELECT [id], [name] FROM [machines] WITH (NOLOCK) WHERE [line] = \'L1\' ORDER BY [id]',
    'SELECT m.name, f.code FROM machines AS m INNER JOIN faults AS f ON f.machine_id = m.id ORDER BY f.id',
    'SELECT v.a, v.b FROM (VALUES (1, \'x\'), (2, \'y\')) AS v(a, b) ORDER BY v.a',
    'SELECT id, kind, val FROM (SELECT id, machine_id, minutes FROM faults) f UNPIVOT (val FOR kind IN (machine_id, minutes)) u ORDER BY id, kind',
    'SELECT code, [1] AS m1, [3] AS m3 FROM (SELECT code, machine_id, minutes FROM faults) s PIVOT (SUM(minutes) FOR machine_id IN ([1], [3])) p ORDER BY code',
    'SELECT name FROM machines WHERE EXISTS (SELECT 1 FROM faults WHERE machine_id = machines.id) ORDER BY id',
    'SELECT id, total = minutes * 2 FROM faults ORDER BY id',
    'SELECT id FROM machines EXCEPT SELECT machine_id FROM faults ORDER BY id',
  ),
  { from: 'mssql', sql: 'UPDATE w SET w.n = f.minutes FROM work w INNER JOIN faults f ON f.id = w.id WHERE f.minutes IS NOT NULL', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mssql', sql: 'DELETE w FROM work w INNER JOIN faults f ON f.id = w.id WHERE f.minutes > 10', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mssql', sql: 'DELETE TOP (1) FROM work WHERE n IS NULL', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mssql', sql: "INSERT INTO work (id, v, n) OUTPUT inserted.id VALUES (8, N'ü', 1)", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mssql', sql: 'WITH d AS (SELECT id, ROW_NUMBER() OVER (ORDER BY id DESC) AS rn FROM work) DELETE FROM d WHERE rn = 1', then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'mssql', sql: 'UPDATE work SET n = ISNULL(n, 0) + 1, v = UPPER(v) WHERE id >= 2', then: 'SELECT id, v, n FROM work ORDER BY id' },

  ...over('sqlite', 'machines', `
    substr(name, 2, 3)
    substr(name, -2)
    instr(name, 'e')
    upper(substr(name, 1, 1)) || lower(substr(name, 2))
    replace(name, ' ', '_')
    trim('  x ') || ltrim('00x', '0') || rtrim('x--', '-')
    length(name)
    hex('ab')
    unicode(name)
    char(65 + id)
    printf('%05d', id)
    printf('%.2f', speed)
    format('%s (%s)', name, line)
    printf('%5.1f|%-6s|', id * 1.5, 'ab')
    ifnull(line, '-')
    coalesce(speed, 0)
    nullif(line, 'L1')
    iif(speed > 50, 'fast', 'slow')
    round(speed / 7, 2)
    round(speed)
    5 / 2
    id / 2
    id % 2
    speed / 2
    abs(id - 3)
    max(id, 3) + min(id, 3)
    cast(speed AS INTEGER)
    cast(id AS TEXT)
    cast('12abc' AS INTEGER)
    cast(id AS REAL) / 3 > 1
    typeof(id)
    name LIKE 'press%'
    name GLOB 'O*[0-9]'
    line IS 'L1'
    line IS NOT 'L1'
    line IS NULL
    running = 1
    NOT running
    date(seen)
    time(seen)
    datetime(seen, '+90 minutes')
    date(installed, '+7 days')
    date(installed, 'start of month')
    date(installed, 'start of month', '+1 month', '-1 day')
    date(installed, '+1 year')
    date(installed, 'weekday 1')
    strftime('%Y', installed)
    strftime('%Y-%m', installed)
    strftime('%w', installed)
    strftime('%W', installed)
    strftime('%j', installed)
    strftime('%s', seen)
    strftime('%d/%m/%Y', installed)
    strftime('%H', seen) + 0
    CAST(strftime('%m', installed) AS INTEGER)
    julianday('2026-03-01') - julianday(installed)
    CAST(julianday('2026-03-01') - julianday(installed) AS INTEGER)
    round((julianday('2026-03-02') - julianday(seen)) * 24, 1)
    unixepoch(seen)
    json_extract('{"a": {"b": 5}}', '$.a.b')
    '{"a": "x"}' ->> 'a'
    json_array_length('[1, 2, 3]')
    json_object('a', id)
  `),
  ...whole('sqlite',
    'SELECT json_group_array(name) FILTER (WHERE speed > 1) AS a, json_group_object(id, name) AS b FROM machines WHERE id < 3',
    "SELECT line, group_concat(name, '; ') AS n FROM (SELECT * FROM machines ORDER BY id) GROUP BY line ORDER BY line",
    'SELECT line, count(*) AS c, total(speed) AS t, sum(running) AS r, avg(speed) AS a FROM machines GROUP BY line ORDER BY line',
    'SELECT m.id, m.name, count(f.id) AS c FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.id ORDER BY m.id',
    'SELECT machine_id, code, min(minutes) AS least FROM faults WHERE minutes IS NOT NULL GROUP BY machine_id ORDER BY machine_id',
    'SELECT name FROM machines ORDER BY id LIMIT 2 OFFSET 1',
    'SELECT name FROM machines ORDER BY name COLLATE NOCASE, id',
    "SELECT name FROM machines WHERE installed BETWEEN '2024-01-01' AND '2024-12-31' ORDER BY id",
    "SELECT strftime('%Y-%m', happened) AS m, count(*) AS c FROM faults GROUP BY m HAVING c > 0 ORDER BY m",
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5) SELECT i FROM n',
    'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n LIMIT 5) SELECT i FROM n',
    'SELECT count(*) FILTER (WHERE minutes > 5) AS c FROM faults',
    "SELECT value FROM json_each('[3, 1, 2]') ORDER BY value",
    'SELECT id, sum(minutes) OVER (ORDER BY id) AS s FROM faults ORDER BY id',
  ),
  { from: 'sqlite', sql: "INSERT OR REPLACE INTO work (id, v, n) VALUES (1, 'new', 5)", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'sqlite', sql: "INSERT INTO work (id, v, n) VALUES (1, 'x', 5) ON CONFLICT(id) DO UPDATE SET n = n + excluded.n", then: 'SELECT id, v, n FROM work ORDER BY id' },
  { from: 'sqlite', sql: 'UPDATE work SET n = (SELECT minutes FROM faults f WHERE f.id = work.id) WHERE id < 3', then: 'SELECT id, v, n FROM work ORDER BY id' },

  ...over('duckdb', 'machines', `
    name[1:3]
    name[1]
    left(name, 3) || right(name, 2)
    string_split(name, ' ')[1]
    split_part(name, ' ', 2)
    list_contains([1, 3], id)
    len(name)
    contains(name, 'Ov')
    starts_with(name, 'Ov')
    suffix(name, '2')
    regexp_matches(name, '^[OP]')
    regexp_extract(name, '[0-9]+')
    regexp_replace(name, '[0-9 _]+', '', 'g')
    concat_ws('-', line, name)
    format('{}-{}', id, name)
    printf('%03d', id)
    lpad(id::VARCHAR, 3, '0')
    strftime(installed, '%b %Y')
    strftime(seen, '%H:%M')
    installed + INTERVAL 1 MONTH
    installed + 3
    date_diff('day', installed, DATE '2026-03-01')
    datediff('month', installed, DATE '2026-03-01')
    date_trunc('month', installed)
    dayname(installed)
    monthname(installed)
    dayofweek(installed)
    isodow(installed)
    week(installed)
    quarter(installed)
    year(installed)
    last_day(installed)
    epoch(seen)
    make_date(2026, id, 1)
    strptime('15.02.2026', '%d.%m.%Y')
    TRY_CAST(line AS INTEGER)
    speed::INTEGER
    id // 2
    id / 2
    ifnull(line, '-')
    greatest(id, 3)
    if(speed > 50, 'fast', 'slow')
    id IN (1, 3)
    round(speed / 7, 2)
    trunc(speed / 7)
    list_value(1, 2)[2]
    {'a': id}.a
    json_extract_string('{"a": "x"}', '$.a')
  `),
  ...whole('duckdb',
    'SELECT line, list(name ORDER BY id) FILTER (WHERE id > 1) AS x FROM machines GROUP BY line ORDER BY line', 'SELECT json_group_array(code) AS x FROM faults WHERE id = 1',
    'SELECT time_bucket(INTERVAL 10 MINUTE, happened) AS b, count(*) AS n FROM faults GROUP BY 1 ORDER BY 1',
    "SELECT id, time_bucket(INTERVAL '2 days', happened) AS a, time_bucket(INTERVAL 1 HOUR, happened) AS b, time_bucket(INTERVAL 1 WEEK, happened) AS c FROM faults ORDER BY id",
    'SELECT line, list(name ORDER BY id) IS NOT NULL AS x FROM machines GROUP BY line ORDER BY line NULLS LAST',
    'SELECT median(minutes) AS a, quantile_cont(minutes, 0.9) AS b, mode(code) AS c FROM faults',
    'SELECT line, arg_min(name, speed) AS a, max_by(name, id) AS b FROM machines GROUP BY line ORDER BY line NULLS LAST',
    'SELECT line, count(*) AS c FROM machines GROUP BY ALL ORDER BY ALL NULLS LAST',
    'SELECT * EXCLUDE (seen, installed) FROM machines ORDER BY id',
    'SELECT id, code FROM faults QUALIFY row_number() OVER (PARTITION BY machine_id ORDER BY id DESC) = 1 ORDER BY id',
    'FROM machines SELECT name ORDER BY id LIMIT 2',
    'SELECT unnest([1, 2, 3]) AS n ORDER BY n',
    'SELECT count_if(minutes > 5), bool_or(minutes > 50), sum(minutes) FILTER (code = \'E10\') FROM faults',
    'SELECT n FROM generate_series(1, 4) AS t(n) ORDER BY n',
    'SELECT string_agg(code, \',\' ORDER BY id) FROM faults',
    'SELECT * FROM (PIVOT faults ON code IN (\'E10\', \'E11\') USING count(id) GROUP BY machine_id) ORDER BY machine_id',
    'SELECT d::DATE AS d FROM range(DATE \'2026-02-27\', DATE \'2026-03-02\', INTERVAL 1 DAY) AS r(d) ORDER BY d',
    'SELECT m.name, f.code FROM machines m ASOF JOIN faults f ON m.id = f.machine_id AND m.seen >= f.happened ORDER BY m.id',
    'SELECT any_value(line) FROM machines WHERE id = 1',
  ),
];

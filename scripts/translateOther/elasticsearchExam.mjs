/**
 * The unseen exam: 45 PostgreSQL and 45 Elasticsearch queries by a writer who had not
 * seen the translator. First run: 37 of 45 right into Elasticsearch and 8 refused
 * (joins, subqueries); 42 of 45 right into PostgreSQL. One, which looks for an _id
 * that the table has not got, came without a warning and has one now.
 */
export const cases = [
  // easy: lists, filters, single figures
  { from: 'postgresql', sql: `SELECT * FROM machines ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, name, speed FROM machines WHERE line = 'L1' ORDER BY name` },
  { from: 'postgresql', sql: `select name, installed from machines where running order by installed desc` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE speed > 50 AND running = true` },
  { from: 'postgresql', sql: `SELECT id, machine_id, code, minutes FROM faults WHERE code IN ('E11', 'W01', 'X99') ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE name LIKE 'Oven%' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, name, line FROM machines WHERE name ILIKE '%press%' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE seen IS NULL` },
  { from: 'postgresql', sql: `SELECT * FROM faults WHERE happened >= '2026-03-01' AND happened < '2026-03-02' ORDER BY happened` },
  { from: 'postgresql', sql: `SELECT id, code, minutes FROM faults WHERE minutes BETWEEN 5 AND 20 ORDER BY minutes DESC` },
  { from: 'postgresql', sql: `SELECT count(*) FROM faults` },
  { from: 'postgresql', sql: `SELECT count(*) AS total, count(minutes) AS closed, sum(minutes) AS downtime FROM faults WHERE machine_id = 3` },
  { from: 'postgresql', sql: `SELECT DISTINCT line FROM machines WHERE line IS NOT NULL ORDER BY line` },
  { from: 'postgresql', sql: `SELECT name, speed FROM machines ORDER BY speed DESC NULLS LAST LIMIT 3` },
  { from: 'postgresql', sql: `SELECT min(speed) AS slowest, max(speed) AS fastest, avg(speed) AS average FROM machines` },
  { from: 'postgresql', sql: `SELECT count(DISTINCT machine_id) AS machines_with_faults FROM faults` },
  { from: 'postgresql', sql: `SELECT code, count(*) AS n FROM faults GROUP BY code ORDER BY n DESC, code` },
  { from: 'postgresql', sql: `SELECT id, name, line FROM machines ORDER BY id LIMIT 2 OFFSET 2` },

  // usual: reports with groups, dates and conditions
  { from: 'postgresql', sql: `SELECT line, count(*) AS machines, avg(speed) AS avg_speed
FROM machines
WHERE line IS NOT NULL
GROUP BY line
HAVING avg(speed) > 50
ORDER BY line` },
  { from: 'postgresql', sql: `SELECT date_trunc('month', happened) AS month, count(*) AS faults, sum(minutes) AS minutes
FROM faults
GROUP BY 1
ORDER BY 1` },
  { from: 'postgresql', sql: `SELECT date_trunc('day', happened)::date AS day, count(*) AS n
FROM faults
WHERE happened >= '2026-02-01'
GROUP BY day
ORDER BY day DESC` },
  { from: 'postgresql', sql: `SELECT CASE WHEN minutes < 10 THEN 'short' WHEN minutes < 30 THEN 'medium' ELSE 'long' END AS length, count(*) AS n
FROM faults
WHERE minutes IS NOT NULL
GROUP BY 1
ORDER BY n DESC, length` },
  { from: 'postgresql', sql: `SELECT COALESCE(line, 'unassigned') AS line, count(*) AS machines FROM machines GROUP BY COALESCE(line, 'unassigned') ORDER BY 1` },
  { from: 'postgresql', sql: `SELECT count(*) AS total,
       count(*) FILTER (WHERE running) AS running,
       count(*) FILTER (WHERE NOT running) AS stopped
FROM machines` },
  { from: 'postgresql', sql: `SELECT id, name, COALESCE(speed, 0) AS speed FROM machines WHERE line = 'L2' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT name, CASE WHEN running THEN 'on' ELSE 'off' END AS state, seen FROM machines WHERE seen IS NOT NULL ORDER BY seen DESC` },
  { from: 'postgresql', sql: `SELECT id, code, happened FROM faults WHERE happened >= timestamp '2026-03-02' - interval '7 days' ORDER BY happened DESC, id` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE (line IS NULL OR line <> 'L1') AND installed >= DATE '2025-01-01' ORDER BY id` },
  { from: 'postgresql', sql: `SELECT id, name, running FROM machines WHERE lower(name) = 'press b'` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE name LIKE '%\\_%' OR name ILIKE 'mix%' ORDER BY name` },
  { from: 'postgresql', sql: `SELECT machine_id, sum(minutes) AS downtime
FROM faults
GROUP BY machine_id
HAVING sum(minutes) IS NOT NULL
ORDER BY downtime DESC
LIMIT 2` },
  { from: 'postgresql', sql: `SELECT extract(year FROM installed) AS year, count(*) AS installed FROM machines GROUP BY year ORDER BY year` },
  { from: 'postgresql', sql: `SELECT to_char(happened, 'YYYY-MM') AS month, count(DISTINCT code) AS codes FROM faults GROUP BY to_char(happened, 'YYYY-MM') ORDER BY month` },
  { from: 'postgresql', sql: `SELECT code, count(*) AS n, max(happened) AS last_seen FROM faults WHERE code LIKE 'E%' AND happened < now() GROUP BY code ORDER BY code` },
  { from: 'postgresql', sql: `SELECT line, running, count(*) AS n, max(speed) AS top_speed FROM machines GROUP BY line, running ORDER BY line NULLS LAST, running` },
  { from: 'postgresql', sql: `SELECT DISTINCT ON (machine_id) machine_id, code, minutes, happened
FROM faults
ORDER BY machine_id, happened DESC` },

  // hard: joins, subqueries, windows
  { from: 'postgresql', sql: `SELECT f.id, m.name, f.code, f.minutes
FROM faults f
JOIN machines m ON m.id = f.machine_id
WHERE f.happened >= '2026-02-01'
ORDER BY f.id` },
  { from: 'postgresql', sql: `SELECT m.id, m.name, count(f.id) AS faults, COALESCE(sum(f.minutes), 0) AS downtime
FROM machines m
LEFT JOIN faults f ON f.machine_id = m.id
GROUP BY m.id, m.name
ORDER BY downtime DESC, m.id` },
  { from: 'postgresql', sql: `SELECT name, speed FROM machines WHERE speed > (SELECT avg(speed) FROM machines) ORDER BY speed DESC` },
  { from: 'postgresql', sql: `SELECT m.id, m.name FROM machines m WHERE NOT EXISTS (SELECT 1 FROM faults f WHERE f.machine_id = m.id) ORDER BY m.id` },
  { from: 'postgresql', sql: `SELECT id, name FROM machines WHERE id IN (SELECT machine_id FROM faults WHERE code = 'E10') ORDER BY id` },
  { from: 'postgresql', sql: `SELECT m.line, count(*) AS faults, sum(f.minutes) FILTER (WHERE f.code LIKE 'E%') AS error_minutes
FROM faults f
JOIN machines m ON m.id = f.machine_id
GROUP BY m.line
HAVING count(*) >= 2
ORDER BY faults DESC` },
  { from: 'postgresql', sql: `SELECT max(n) AS worst_day, avg(n) AS average_day
FROM (SELECT happened::date AS day, count(*) AS n FROM faults GROUP BY happened::date) per_day` },
  { from: 'postgresql', sql: `WITH monthly AS (
  SELECT date_trunc('month', happened) AS month, sum(minutes) AS minutes
  FROM faults
  GROUP BY 1
)
SELECT month, minutes, sum(minutes) OVER (ORDER BY month) AS running_total
FROM monthly
ORDER BY month` },
  { from: 'postgresql', sql: `SELECT code, minutes, happened
FROM (SELECT f.*, row_number() OVER (PARTITION BY code ORDER BY minutes DESC NULLS LAST, id) AS rn FROM faults f) ranked
WHERE rn = 1
ORDER BY code` },
];

export const queries = [
  // easy: one condition, a sorted page, one figure
  `{"index":"machines","query":{"match_all":{}},"size":20}`,
  `{"index":"machines","query":{"term":{"line.keyword":"L1"}}}`,
  `{"index":"machines","query":{"term":{"running":{"value":true}}},"_source":["id","name","line"]}`,
  `{"index":"faults","query":{"terms":{"code.keyword":["E11","W01"]}},"sort":[{"happened":"desc"}]}`,
  `{"index":"machines","query":{"match":{"name":"oven"}}}`,
  `{"index":"machines","query":{"match":{"name":{"query":"press a","operator":"and"}}}}`,
  `{"index":"machines","query":{"match_phrase":{"name":"press b"}}}`,
  `{"index":"machines","query":{"range":{"speed":{"gte":40,"lt":100}}},"sort":[{"speed":{"order":"asc"}}]}`,
  `{"index":"faults","query":{"range":{"happened":{"gte":"2026-02-01","lt":"2026-03-01"}}},"sort":[{"happened":{"order":"asc"}}],"size":100}`,
  `{"index":"machines","query":{"exists":{"field":"seen"}},"_source":["name","seen"],"sort":[{"seen":"desc"}]}`,
  `{"index":"faults","query":{"bool":{"must_not":{"exists":{"field":"minutes"}}}}}`,
  `{"index":"machines","query":{"prefix":{"name.keyword":{"value":"Oven"}}}}`,
  `{"index":"machines","query":{"wildcard":{"name.keyword":{"value":"*press*","case_insensitive":true}}},"sort":["id"]}`,
  `{"index":"faults","query":{"ids":{"values":["1","4","100"]}}}`,
  `{"index":"machines","size":3,"_source":["name","speed"],"sort":[{"speed":{"order":"desc","missing":"_last"}}]}`,
  `{"index":"faults","size":0,"aggs":{"codes":{"terms":{"field":"code.keyword"}}}}`,
  `{"index":"machines","size":0,"aggs":{"max_speed":{"max":{"field":"speed"}}}}`,
  `{"index":"faults","size":0,"query":{"term":{"machine_id":1}},"aggs":{"avg_minutes":{"avg":{"field":"minutes"}},"total_minutes":{"sum":{"field":"minutes"}}}}`,

  // usual: bool queries of search pages and logs
  `{
  "index": "faults",
  "query": {
    "bool": {
      "filter": [
        { "term": { "code.keyword": "E10" } },
        { "range": { "happened": { "gte": "2026-02-01T00:00:00Z", "lte": "2026-03-31T23:59:59Z" } } }
      ]
    }
  },
  "sort": [{ "happened": { "order": "desc" } }]
}`,
  `{
  "index": "machines",
  "query": {
    "bool": {
      "should": [
        { "match": { "name": "mixer" } },
        { "term": { "line.keyword": "L1" } },
        { "range": { "installed": { "lt": "2024-01-01" } } }
      ],
      "minimum_should_match": 1
    }
  },
  "sort": [{ "id": "asc" }]
}`,
  `{
  "index": "machines",
  "query": {
    "bool": {
      "must": [{ "match": { "name": "press oven" } }],
      "filter": [{ "range": { "speed": { "gt": 41 } } }],
      "must_not": [{ "term": { "running": true } }]
    }
  },
  "sort": [{ "speed": "desc" }]
}`,
  `{"index":"machines","query":{"multi_match":{"query":"L2 press","fields":["name^2","line"]}},"_source":["id","name","line"],"sort":[{"id":"asc"}]}`,
  `{"index":"faults","query":{"range":{"happened":{"gte":"2026-03-01||-7d/d","lte":"2026-03-01||/d"}}},"sort":[{"happened":"desc"}]}`,
  `{"index":"faults","query":{"regexp":{"code.keyword":"E1[0-9]"}},"sort":[{"machine_id":"asc"},{"happened":"desc"}],"from":2,"size":2}`,
  `{"index":"faults","query":{"query_string":{"query":"code:E10 AND minutes:>5"}}}`,
  `{
  "index": "faults",
  "query": { "range": { "minutes": { "gte": 1 } } },
  "collapse": { "field": "machine_id" },
  "sort": [{ "minutes": "desc" }]
}`,

  // usual: aggregations of dashboards
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "by_code": {
      "terms": { "field": "code.keyword", "size": 3, "order": { "downtime": "desc" } },
      "aggs": { "downtime": { "sum": { "field": "minutes" } } }
    }
  }
}`,
  `{
  "index": "machines",
  "size": 0,
  "aggs": {
    "lines": {
      "terms": { "field": "line.keyword", "missing": "none", "order": { "_key": "asc" } },
      "aggs": {
        "avg_speed": { "avg": { "field": "speed" } },
        "newest": { "max": { "field": "installed", "format": "yyyy-MM-dd" } }
      }
    }
  }
}`,
  `{"index":"faults","size":0,"aggs":{"per_month":{"date_histogram":{"field":"happened","calendar_interval":"month","format":"yyyy-MM"},"aggs":{"minutes":{"sum":{"field":"minutes"}}}}}}`,
  `{
  "index": "faults",
  "size": 0,
  "query": {
    "bool": {
      "must": [],
      "filter": [
        { "range": { "happened": { "format": "strict_date_optional_time", "gte": "2026-02-15T00:00:00.000Z", "lte": "2026-03-15T00:00:00.000Z" } } }
      ],
      "should": [],
      "must_not": []
    }
  },
  "aggs": {
    "0": {
      "date_histogram": { "field": "happened", "calendar_interval": "1d", "time_zone": "UTC", "min_doc_count": 1 },
      "aggs": { "1": { "cardinality": { "field": "machine_id" } } }
    }
  }
}`,
  `{
  "index": "machines",
  "size": 0,
  "aggs": {
    "speed_ranges": {
      "range": {
        "field": "speed",
        "ranges": [
          { "key": "slow", "to": 41 },
          { "key": "normal", "from": 41, "to": 100 },
          { "key": "fast", "from": 100 }
        ]
      }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "messages": {
      "filters": {
        "filters": {
          "errors": { "prefix": { "code.keyword": "E" } },
          "warnings": { "prefix": { "code.keyword": "W" } }
        }
      },
      "aggs": { "minutes": { "sum": { "field": "minutes" } } }
    }
  }
}`,
  `{"index":"machines","size":0,"aggs":{"without_line":{"missing":{"field":"line.keyword"}},"without_speed":{"missing":{"field":"speed"}}}}`,
  `{"index":"faults","size":0,"query":{"range":{"happened":{"lte":"now"}}},"aggs":{"machines":{"cardinality":{"field":"machine_id"}},"codes":{"cardinality":{"field":"code.keyword"}}}}`,
  `{"index":"faults","size":0,"aggs":{"minutes_stats":{"stats":{"field":"minutes"}}}}`,
  `{"index":"machines","size":0,"aggs":{"speed_pct":{"percentiles":{"field":"speed","percents":[50,75]}}}}`,
  `{"index":"machines","size":0,"aggs":{"speeds":{"histogram":{"field":"speed","interval":25,"min_doc_count":1}}}}`,

  // hard: pages of groups, pipelines, best row of a group
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "pairs": {
      "composite": {
        "size": 10,
        "sources": [
          { "month": { "date_histogram": { "field": "happened", "calendar_interval": "month", "format": "yyyy-MM-dd" } } },
          { "code": { "terms": { "field": "code.keyword" } } }
        ]
      },
      "aggs": { "minutes": { "sum": { "field": "minutes" } } }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "machines": {
      "terms": { "field": "machine_id", "size": 10, "order": { "_key": "asc" } },
      "aggs": {
        "last_fault": {
          "top_hits": { "size": 1, "sort": [{ "happened": { "order": "desc" } }], "_source": { "includes": ["code", "happened"] } }
        }
      }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "machines": {
      "terms": { "field": "machine_id" },
      "aggs": {
        "downtime": { "sum": { "field": "minutes" } },
        "only_bad": { "bucket_selector": { "buckets_path": { "total": "downtime" }, "script": "params.total > 10" } }
      }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "codes": {
      "terms": { "field": "code.keyword", "size": 50 },
      "aggs": {
        "worst": { "max": { "field": "minutes" } },
        "top": { "bucket_sort": { "sort": [{ "worst": { "order": "desc" } }], "size": 2 } }
      }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "per_month": {
      "date_histogram": { "field": "happened", "calendar_interval": "month" },
      "aggs": {
        "minutes": { "sum": { "field": "minutes" } },
        "minutes_so_far": { "cumulative_sum": { "buckets_path": "minutes" } }
      }
    }
  }
}`,
  `{
  "index": "faults",
  "size": 0,
  "aggs": {
    "per_month": {
      "date_histogram": { "field": "happened", "calendar_interval": "month", "format": "yyyy-MM" },
      "aggs": { "change": { "derivative": { "buckets_path": "_count" } } }
    }
  }
}`,
  `{
  "index": "machines",
  "size": 0,
  "query": { "bool": { "filter": [{ "exists": { "field": "line" } }] } },
  "aggs": {
    "lines": {
      "terms": { "field": "line.keyword", "order": { "_key": "asc" } },
      "aggs": {
        "running": { "filter": { "term": { "running": true } } },
        "running_pct": { "bucket_script": { "buckets_path": { "on": "running._count", "all": "_count" }, "script": "params.on / params.all * 100" } }
      }
    }
  }
}`,
  `{
  "index": "machines",
  "query": {
    "bool": {
      "must": [
        {
          "bool": {
            "should": [
              { "bool": { "filter": [{ "term": { "line.keyword": "L1" } }, { "range": { "speed": { "gte": 100 } } }] } },
              { "bool": { "must_not": [{ "exists": { "field": "speed" } }] } },
              { "bool": { "must_not": [{ "exists": { "field": "line" } }] } }
            ],
            "minimum_should_match": 1
          }
        }
      ],
      "filter": [{ "range": { "seen": { "gte": "2026-03-01||/M-1M" } } }]
    }
  },
  "sort": [{ "seen": { "order": "desc" } }],
  "_source": ["id", "name", "line", "seen"]
}`,
];

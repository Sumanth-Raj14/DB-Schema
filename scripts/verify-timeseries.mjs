/**
 * verify-timeseries.mjs — the time-series engines against REAL servers.
 *
 *   node scripts/verify-timeseries.mjs [questdb|greptimedb|timescaledb|influxdb|prometheus|graphite|opentsdb]
 *
 * Where each server is comes from PLC_TS_<NAME>, an address with sign-in and
 * database: postgres://user:password@127.0.0.1:8812/qdb. There is no default
 * address on purpose: a database already running on this computer belongs to
 * somebody. A missing variable is a failure, never a skip. Graphite also needs
 * PLC_TS_CARBON, tcp://host:2003, where it takes samples.
 *
 * Everything goes through the app's own API, on throwaway app servers: one that
 * may write and one that may not. Test tables are called plc_ts_* and are
 * dropped at the end.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { connect as dial } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../test/helpers/gateServer.mjs';
import { createIndexDDL, createTableDDL, diffTableToDDL } from '../src/utils/ddlGenerate.js';

const dir = mkdtempSync(join(tmpdir(), 'plc-ts-'));
const [rw, ro] = await Promise.all([
  startServer({ appDb: join(dir, 'rw.db'), writes: true }),
  startServer({ appDb: join(dir, 'ro.db'), writes: false }),
]);

const need = (name) => {
  const v = process.env[`PLC_TS_${name}`];
  if (!v) throw new Error(`PLC_TS_${name} is not set, so ${name} was not tested`);
  return new URL(v);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const j = (v) => JSON.stringify(v)?.slice(0, 900);
// Metrics cannot be dropped everywhere, so each run writes its own.
const RUN = Date.now().toString(36);

/** One database, connected in both app servers. */
async function connect(type, url, extra = {}) {
  const body = {
    name: `${type} ${url.port}`, type, host: url.hostname, port: Number(url.port),
    database: decodeURIComponent(url.pathname.slice(1)), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: url.protocol === 'https:', ...extra,
  };
  const [a, b] = await Promise.all([rw, ro].map((s) => s.call('POST', '/connections', body)));
  const post = (s, id) => async (path, rest = {}) => (await s.call('POST', path, { connectionId: id, ...rest })).json;
  const write = post(rw, a.json.id);
  const read = post(ro, b.json.id);
  return {
    read, write, id: b.json.id, writeId: a.json.id,
    test: async () => (await ro.call('POST', `/connections/test/${b.json.id}`)).json,
    schema: () => read('/schema/introspect'),
    query: (sql, rest) => read('/query', { sql, ...rest }),
    // For setup and for proving that the read-only server refuses the same text.
    run: async (sql) => { const r = await write('/query', { sql, allowWrite: true }); if (!r.success) throw new Error(`${sql.slice(0, 80)}: ${r.error}`); return r; },
    rows: (table, rest) => read('/data/rows', { table, ...rest }),
    exportCsv: async (sql) => (await ro.call('GET', `/export/stream?${new URLSearchParams({ connectionId: b.json.id, sql, format: 'csv' })}`)).text,
  };
}

/** Collects checks; each one says what it saw when it fails. */
function checker(name) {
  let n = 0;
  const failed = [];
  return {
    ok(what, pass, saw) { n++; if (!pass) failed.push(`${what} — saw ${j(saw)}`); },
    done() {
      failed.forEach((f) => console.log(`${name}: FAILED ${f}`));
      if (!failed.length) console.log(`${name}: all ${n} checks passed`);
      return failed.length === 0;
    },
  };
}

const CHECKS = {
  async questdb(t) {
    const c = await connect('questdb', need('QUESTDB'));
    const T = 'plc_ts_quest';
    const drop = async () => { for (const s of [`DROP MATERIALIZED VIEW IF EXISTS ${T}_1h`, `DROP VIEW IF EXISTS ${T}_v`, `DROP TABLE IF EXISTS ${T}`]) await c.run(s).catch(() => {}); };
    await drop();
    await c.run(`CREATE TABLE ${T} (site SYMBOL INDEX, temp DOUBLE, big LONG, note VARCHAR, ts TIMESTAMP_NS) TIMESTAMP(ts) PARTITION BY DAY TTL 30 DAYS WAL DEDUP UPSERT KEYS(ts, site)`);
    await c.run(`INSERT INTO ${T} VALUES ('a', 1.5, 9007199254740993, 'o''k', '2026-12-26T00:00:00.123456789Z'), ('b', 2.5, 2, null, '2026-12-27T00:00:00.000000001Z'), ('a', 3.5, 3, 'x', '2026-12-28T00:00:00Z')`);
    await c.run(`CREATE VIEW ${T}_v AS (SELECT site, temp FROM ${T})`);
    await c.run(`CREATE MATERIALIZED VIEW ${T}_1h AS (SELECT ts, site, avg(temp) t FROM ${T} SAMPLE BY 1h) PARTITION BY DAY`);
    try {
      for (let i = 0; i < 40 && (await c.query(`SELECT count() n FROM ${T}`)).rows?.[0]?.n !== '3'; i++) await wait(250);
      t.ok('connects', (await c.test()).success, await c.test());
      const s = await c.schema();
      const table = s.tables?.find((x) => x.name === T);
      t.ok('lists the table', !!table, s.error || s.tables?.map((x) => x.name));
      t.ok('knows its time column, partitioning and retention', table?.timeSeries?.timeColumn === 'ts' && table.timeSeries.partition === 'DAY' && /30/.test(table.timeSeries.retention), table?.timeSeries);
      t.ok('keeps QuestDB’s own types', table?.columns.map((x) => x.type).join() === 'SYMBOL,DOUBLE,LONG,VARCHAR,TIMESTAMP_NS', table?.columns);
      t.ok('tells views and materialized views apart', s.tables?.find((x) => x.name === `${T}_v`)?.type === 'VIEW' && s.tables?.find((x) => x.name === `${T}_1h`)?.type === 'MATERIALIZED VIEW', s.tables?.map((x) => [x.name, x.type]));

      const page = await c.rows(T, { schema: 'public', pageSize: 2 });
      t.ok('grid shows the newest rows first', page.rows?.length === 2 && page.rows[0].temp === 3.5 && page.total === 3, page);
      t.ok('grid keeps nanoseconds and big integers', (await c.rows(T, { page: 1, pageSize: 2 })).rows?.[0]?.ts === '2026-12-26T00:00:00.123456789Z' && (await c.rows(T, { page: 1, pageSize: 2 })).rows?.[0]?.big === '9007199254740993', (await c.rows(T, { page: 1, pageSize: 2 })).rows);
      const filtered = await c.rows(T, { filters: [{ col: 'site', op: '=', value: 'a' }, { col: 'temp', op: '>', value: '2' }], orderBy: 'temp', orderDir: 'ASC' });
      t.ok('grid filters and sorts', filtered.rows?.length === 1 && filtered.total === 1 && filtered.rows[0].temp === 3.5, filtered);

      const day = await c.rows(T, { filters: [{ col: 'ts', op: 'LIKE', value: '%2026-12-26%' }] });
      t.ok('grid finds the rows of a day', day.rows?.length === 1, day);
      t.ok('runs SAMPLE BY', (await c.query(`SELECT ts, avg(temp) a FROM ${T} SAMPLE BY 1d`)).rows?.length === 3, await c.query(`SELECT ts, avg(temp) a FROM ${T} SAMPLE BY 1d`));
      t.ok('explains', /scan/i.test((await c.read('/query/explain', { sql: `SELECT * FROM ${T}` })).plan || ''), await c.read('/query/explain', { sql: `SELECT * FROM ${T}` }));
      const csv = await c.exportCsv(`SELECT site, temp FROM ${T}`);
      t.ok('exports', csv.trim().split('\n').length === 4, csv);
      const found = await c.read('/search', { term: 'o\'k' });
      t.ok('search finds text', found.matches?.some((m) => m.table === T), found.error || found.matches);

      for (const sql of [`INSERT INTO ${T} VALUES ('z', 0, 0, '', now())`, `DROP TABLE ${T}`, `ALTER TABLE ${T} SET TYPE BYPASS WAL`, `TRUNCATE TABLE ${T}`, 'SELECT reload_config()']) {
        const r = await c.query(sql);
        t.ok(`read-only refuses ${sql.split(' ')[0]}`, r.code === 'READ_ONLY', r);
      }
      t.ok('and nothing changed', (await c.query(`SELECT count() n FROM ${T}`)).rows?.[0]?.n === '3', await c.query(`SELECT count() n FROM ${T}`));

      // What the table editor writes, and the tree's rename, copy, empty and drop.
      const N = `${T}_new`;
      for (const x of [N, `${N}2`, `${N}3`]) await c.run(`DROP TABLE IF EXISTS ${x}`);
      const cols = [{ name: 'ts', type: 'TIMESTAMP', nullable: false }, { name: 'site', type: 'SYMBOL' }, { name: 'v', type: 'INT', default: '1' }];
      const spec = { schema: 'public', name: N, columns: cols, primaryKey: ['ts', 'site'] };
      const edit = diffTableToDDL({ ...spec }, { name: `${N}2`, columns: [{ ...cols[0], originalName: 'ts' }, { ...cols[2], originalName: 'v', name: 'w', type: 'DOUBLE' }, { name: 'n', type: 'LONG', default: '0' }, { ...cols[1], originalName: 'site' }] }, 'questdb');
      for (const sql of [createTableDDL(spec, 'questdb', { multi: true }), createIndexDDL(N, { columns: ['site'] }, 'questdb'), ...edit]) {
        const r = await c.write('/query', { sql, allowWrite: true });
        t.ok(`the table editor's ${sql.slice(0, 60)}`, r.success, r.error);
      }
      const made = (await c.schema()).tables?.find((x) => x.name === `${N}2`);
      t.ok('makes the table that was drawn', made?.columns.map((x) => `${x.name} ${x.type}`).sort().join() === 'n LONG,site SYMBOL,ts TIMESTAMP,w DOUBLE' && made.timeSeries.dedupKeys?.join() === 'ts,site', made);
      const added = await c.write('/data/insert', { schema: 'public', table: `${N}2`, values: { ts: '2026-12-28T00:00:00Z', site: 'a', w: 1.5, n: 7 } });
      t.ok('the grid adds a row', added.success, added);
      for (const [op, more] of [['duplicate', { newName: `${N}3` }], ['truncate', { confirm: `${N}2` }], ['rename', { newName: N }], ['drop', { table: N, confirm: N }]]) {
        const r = await c.write('/schema/table-op', { op, schema: 'public', table: `${N}2`, ...more });
        t.ok(`the tree's ${op}`, r.success, r);
      }
      const copy = await c.rows(`${N}3`, { schema: 'public' });
      t.ok('the copy has the row', copy.rows?.[0]?.n === '7' || copy.rows?.[0]?.n === 7, copy);
      await c.run(`DROP TABLE ${N}3`);

      // A whole table from SQLite into QuestDB, and back.
      const sqlite = async (file) => (await rw.call('POST', '/connections', { name: 'lite', type: 'sqlite', filepath: join(dir, file) })).json.id;
      const [from, back] = [await sqlite('from.db'), await sqlite('back.db')];
      const lite = async (id, sql) => { const r = (await rw.call('POST', '/query', { connectionId: id, sql, allowWrite: true })).json; if (!r.success) throw new Error(`${sql}: ${r.error}`); return r; };
      await lite(from, `CREATE TABLE ${N} (at timestamp NOT NULL, id bigint, ok boolean, price numeric(12,3), ratio double, name varchar(20), extra json)`);
      await lite(from, `INSERT INTO ${N} VALUES ('2026-01-01 10:00:00.123', 9007199254740993, 1, 12.345, 0.5, 'o''k', '{"a":1}'), ('2026-01-02 00:00:00', NULL, 0, NULL, NULL, NULL, NULL)`);
      const copyAll = (a, b) => rw.call('POST', '/data/transfer-schema', { sourceConnectionId: a, targetConnectionId: b, tables: [N], includeData: true }).then((r) => r.json);
      const into = await copyAll(from, c.writeId);
      const there = await c.query(`SELECT * FROM ${N} ORDER BY at`);
      t.ok('a table copies into QuestDB with its values', into.success && there.rows?.length === 2 && there.rows[0].id === '9007199254740993' && Number(there.rows[0].price) === 12.345 && there.rows[0].ok === true && there.rows[0].name === "o'k" && there.rows[1].name === null, { into, there });
      const time = (await c.schema()).tables?.find((x) => x.name === N)?.timeSeries;
      t.ok('and is ordered by its time', time?.timeColumn === 'at' && time.partition === 'DAY', time);
      const out = await copyAll(c.writeId, back);
      const again = await lite(back, `SELECT * FROM ${N} ORDER BY at`);
      t.ok('and out of it again', out.success && again.rows?.length === 2 && String(again.rows[0].id) === '9007199254740993' && again.rows[0].name === "o'k" && /^2026-01-01.10:00:00.123/.test(again.rows[0].at), { out, again });
      await c.run(`DROP TABLE ${N}`);

      const started = Date.now();
      const slow = c.query('SELECT count() FROM (SELECT x FROM long_sequence(40000000000) WHERE rnd_double() > 0.5)', { cancelToken: 'q1' });
      await wait(800);
      const stop = await c.read('/query/cancel', { cancelToken: 'q1' });
      const ended = await slow;
      t.ok('cancels a running query', stop.cancelled && ended.cancelled && Date.now() - started < 8000, { stop, ended });
    } finally { await drop(); }
  },

  async greptimedb(t) {
    const c = await connect('greptimedb', need('GREPTIMEDB'));
    const T = 'plc_ts_grep';
    await c.run(`DROP TABLE IF EXISTS ${T}`);
    await c.run(`CREATE TABLE ${T} (host STRING, ts TIMESTAMP(9) TIME INDEX, val DOUBLE, big BIGINT, PRIMARY KEY(host))`);
    await c.run(`INSERT INTO ${T} VALUES ('a','2026-01-01T00:00:00Z',1.5,9007199254740993),('b','2026-01-01T00:00:01Z',2.5,2)`);
    try {
      t.ok('connects', (await c.test()).success, await c.test());
      const s = await c.schema();
      const table = s.tables?.find((x) => x.name === T);
      t.ok('lists the table and its columns', table?.columns.map((x) => x.name).join() === 'host,ts,val,big', s.error || s.tables);
      t.ok('knows the time index and tags', table?.timeSeries?.timeColumn === 'ts' && table.timeSeries.tags?.join() === 'host', table?.timeSeries);
      t.ok('does not call its tags a row key', table?.primaryKey.length === 0, table?.primaryKey);
      t.ok('hides its own system tables', !s.tables?.some((x) => /private|information_schema/.test(x.schema)), s.schemas);
      const page = await c.rows(T, { schema: 'public', filters: [{ col: 'host', op: '=', value: 'a' }] });
      t.ok('grid pages and filters', page.rows?.length === 1 && page.rows[0].big === '9007199254740993' && page.total === 1, page);
      t.ok('runs its PromQL', (await c.query(`TQL EVAL (1767225600, 1767225610, '5s') ${T}`)).success, await c.query(`TQL EVAL (1767225600, 1767225610, '5s') ${T}`));
      t.ok('explains', /TableScan|Scan/i.test((await c.read('/query/explain', { sql: `SELECT * FROM ${T}` })).plan || ''), await c.read('/query/explain', { sql: `SELECT * FROM ${T}` }));
      for (const sql of [`INSERT INTO ${T} VALUES ('z', now(), 0, 0)`, `DROP TABLE ${T}`, `ADMIN flush_table('${T}')`]) {
        const r = await c.query(sql);
        t.ok(`read-only refuses ${sql.split(' ')[0]}`, r.code === 'READ_ONLY', r);
      }
      t.ok('and nothing changed', Object.values((await c.query(`SELECT count(*) FROM ${T}`)).rows?.[0] || {})[0] === '2', await c.query(`SELECT count(*) FROM ${T}`));
    } finally { await c.run(`DROP TABLE IF EXISTS ${T}`); }
  },

  async timescaledb(t) {
    const c = await connect('timescaledb', need('TIMESCALEDB'));
    const T = 'plc_ts_cond';
    const drop = async () => { for (const s of [`DROP MATERIALIZED VIEW IF EXISTS ${T}_daily`, `DROP TABLE IF EXISTS ${T}`]) await c.run(s); };
    await drop();
    await c.run(`CREATE TABLE ${T} (time timestamptz NOT NULL, device text NOT NULL, temp float8, PRIMARY KEY (time, device))`);
    await c.run(`SELECT create_hypertable('${T}', 'time', chunk_time_interval => interval '1 day')`);
    // Four recent days: the compression policy below starts at once, and would
    // rewrite older chunks while they are being counted.
    const day = (n) => new Date(Math.floor(Date.now() / 864e5 - n) * 864e5).toISOString().slice(0, 10);
    await c.run(`INSERT INTO ${T} SELECT g, 'd1', 1 FROM generate_series('${day(4)} 00:00:00.123456+00'::timestamptz, '${day(0)} 00:00:00+00', interval '1 hour') g`);
    await c.run(`ALTER TABLE ${T} SET (timescaledb.compress, timescaledb.compress_segmentby = 'device')`);
    await c.run(`SELECT add_compression_policy('${T}', interval '7 days')`);
    await c.run(`SELECT add_retention_policy('${T}', interval '90 years')`);
    await c.run(`CREATE MATERIALIZED VIEW ${T}_daily WITH (timescaledb.continuous) AS SELECT time_bucket('1 day', time) AS day, avg(temp) FROM ${T} GROUP BY 1 WITH NO DATA`);
    try {
      t.ok('does not call an uncounted table empty', (await c.schema()).tables?.find((x) => x.name === T)?.rowCount !== 0, 0);
      await c.run(`ANALYZE ${T}`);
      const s = await c.schema();
      const table = s.tables?.find((x) => x.name === T);
      t.ok('lists the hypertable once, without its chunks', !!table && !s.tables.some((x) => x.schema === '_timescaledb_internal'), s.error || s.schemas);
      const ts = table?.timeSeries;
      t.ok('shows time column, chunks, compression and retention', ts?.kind === 'hypertable' && ts.timeColumn === 'time' && ts.partition === '1 day' && ts.chunks === 4 && ts.compression === 'after 7 days' && /90 years/.test(ts.retention), ts);
      t.ok('estimates its rows', table?.rowCount > 0, table?.rowCount);
      const agg = s.tables?.find((x) => x.name === `${T}_daily`);
      t.ok('marks the continuous aggregate', agg?.timeSeries?.kind === 'continuous aggregate' && agg.timeSeries.source === `public.${T}`, agg?.timeSeries);

      const page = await c.rows(T, { schema: 'public', pageSize: 1, orderBy: 'time', orderDir: 'ASC' });
      t.ok('grid keeps microseconds', page.rows?.[0]?.time === `${day(4)}T00:00:00.123456Z`, page.rows);
      const found = await c.rows(T, { schema: 'public', filters: [{ col: 'time', op: 'LIKE', value: `%${day(2)}%` }] });
      t.ok('grid finds the rows of a day', found.rows?.length === 24, found);
      const { time, device } = page.rows[0];
      const up = await c.write('/data/update', { schema: 'public', table: T, pk: { time, device }, changes: { temp: 42 } });
      t.ok('a row found by its time can be edited', up.success && up.affected === 1, up);
      t.ok('and the edit is stored', (await c.query(`SELECT temp FROM ${T} ORDER BY time LIMIT 1`)).rows?.[0]?.temp === 42, up);
      t.ok('read-only refuses a write', (await c.query(`SELECT add_retention_policy('${T}', interval '1 day', if_not_exists => true)`)).success === false, 'it ran');
      const csv = await c.exportCsv(`SELECT time, temp FROM ${T} ORDER BY time LIMIT 2`);
      t.ok('export keeps microseconds', csv.includes('00:00:00.123456Z'), csv);
    } finally { await drop(); }
  },

  async influxdb(t) {
    await Promise.all(['INFLUX1', 'INFLUX2', 'INFLUX3'].map(async (name) => {
      const c = await connect('influxdb', need(name));
      const v = Number(name.at(-1));
      const T = 'plc_ts_boiler';
      const ok = (what, pass, saw) => t.ok(`${v}.x ${what}`, pass, saw);
      ok('connects', (await c.test()).success, await c.test());
      const wrong = await (await connect('influxdb', need(name), { database: 'no_such_database' })).test();
      ok('names the databases when the wanted one is missing', !wrong.success && /can read: .*plant/.test(wrong.error), wrong);
      await c.run(`INSERT ${T},site=a,line=1 value=1.5,count=9007199254740993i,note="x y",ok=true 1767225600123456789\n${T},site=b value=2.5,count=2i,ok=false 1767225601000000000\n${T},site=a value=3.5 1767225602000000000`);
      for (let i = 0; i < 40 && (await c.query(`SELECT value FROM ${T}`)).rows?.length !== 3; i++) await wait(250);
      try {
        const s = await c.schema();
        const table = s.tables?.find((x) => x.name === T);
        ok('lists the measurement with tags and fields', table?.columns.map((x) => `${x.name}:${x.rawType}`).join() === 'time:timestamptz,line:string,site:string,count:integer,note:string,ok:boolean,value:float', s.error || table?.columns);
        ok('knows its time column and tags', table?.timeSeries?.timeColumn === 'time' && table.timeSeries.tags.join() === 'line,site', table?.timeSeries);
        ok('lists its databases', (await c.read('/schema/databases')).databases?.includes('plant'), await c.read('/schema/databases'));

        const grid = (rest) => c.rows(T, { schema: table.schema, ...rest });
        const page = await grid({ pageSize: 2 });
        ok('grid shows the newest rows first', page.rows?.length === 2 && page.rows[0].value === 3.5, page);
        const last = await grid({ page: 1, pageSize: 2 });
        ok('grid keeps nanoseconds and big integers', last.rows?.length === 1 && last.rows[0].time === '2026-01-01T00:00:00.123456789Z' && last.rows[0].count === '9007199254740993', last);
        const some = await grid({ filters: [{ col: 'site', op: 'LIKE', value: '%A%' }, { col: 'value', op: '>', value: '2' }], orderBy: 'time', orderDir: 'ASC' });
        ok('grid filters tags and fields', some.rows?.length === 1 && some.rows[0].value === 3.5, some);
        const day = await grid({ filters: [{ col: 'time', op: 'LIKE', value: '%2026-01-01%' }] });
        ok('grid finds the rows of a day', day.rows?.length === 3, day);
        ok('grid finds a missing tag', (await grid({ filters: [{ col: 'line', op: 'IS NULL' }] })).rows?.length === 2, await grid({ filters: [{ col: 'line', op: 'IS NULL' }] }));
        const quote = await grid({ filters: [{ col: 'site', op: '=', value: "a' OR 1=1 --" }] });
        ok('a quote in a filter stays a value', quote.success && quote.rows.length === 0, quote);

        const byTime = await c.query(`SELECT MEAN(value) FROM ${T} WHERE time >= '2026-01-01T00:00:00Z' AND time < '2026-01-01T00:00:04Z' GROUP BY time(2s), site`);
        ok('runs GROUP BY time()', byTime.rows?.length === 4 && byTime.rows.every((r) => 'site' in r && 'mean' in r), byTime);
        ok('runs SHOW', (await c.query('SHOW MEASUREMENTS')).rows?.some((r) => r.name === T), await c.query('SHOW MEASUREMENTS'));
        if (v < 3) {
          const flux = await c.query(`from(bucket: "${v === 1 ? 'plant/autogen' : 'plant'}") |> range(start: 0) |> filter(fn: (r) => r._measurement == "${T}" and r._field == "value")`);
          ok('runs Flux', flux.rows?.length === 3 && flux.rows.every((r) => typeof r._value === 'number'), flux);
        }
        if (v === 2) {   // 1.8 has an older Flux, without this package
          const tags = await c.query(`import "influxdata/influxdb/schema"\nschema.tagValues(bucket: "plant", tag: "site", start: 0)`);
          ok('runs a Flux package that reads', tags.rows?.length >= 2, tags);
        }
        if (v === 3) {
          const sql = await c.query(`SELECT site, avg(value) AS a FROM ${T} GROUP BY site ORDER BY site`);
          ok('runs SQL', sql.rows?.length === 2 && sql.rows[0].a === 2.5, sql);
        }
        const csv = await c.exportCsv(`SELECT value FROM ${T}`);
        ok('exports', csv.trim().split('\n').length === 4, csv);
        const [before, bad] = [await c.query(`SELECT value FROM ${T}`), await c.query(`SELECT * FROM ${T} WHERE`)];
        ok('says what is wrong with a bad query', !bad.success && bad.error.length > 10, bad);
        for (const text of [`INSERT ${T} value=1`, `DROP MEASUREMENT ${T}`, `SELECT value INTO plc_ts_copy FROM ${T}`, `SHOW DATABASES; DROP DATABASE plant`,
          `from(bucket: "plant") |> range(start: 0) |> to(bucket: "plant")`, `import "http"\nfrom(bucket: "plant") |> range(start: 0)`]) {
          const r = await c.query(text);
          ok(`read-only refuses ${text.split(' ').slice(0, 2).join(' ')}`, r.code === 'READ_ONLY', r);
        }
        ok('and nothing changed', (await c.query(`SELECT value FROM ${T}`)).rows?.length === before.rows.length, before);

        // Out of InfluxDB, into a table elsewhere: the usual reason to connect both.
        const file = join(dir, `copy${v}.db`);
        const lite = (await rw.call('POST', '/connections', { name: 'copy', type: 'sqlite', filepath: file })).json.id;
        await rw.call('POST', '/query', { connectionId: lite, sql: 'CREATE TABLE b (time TEXT, site TEXT, value REAL, count INTEGER)', allowWrite: true });
        const copied = (await rw.call('POST', '/data/transfer', {
          sourceConnectionId: c.writeId, sourceSchema: table.schema, sourceTable: T, targetConnectionId: lite, targetTable: 'b',
          columnMap: { time: 'time', site: 'site', value: 'value', count: 'count' },
        })).json;
        const there = (await rw.call('POST', '/query', { connectionId: lite, sql: 'SELECT time, site, value FROM b ORDER BY time' })).json;
        ok('rows copy into another database', copied.copied === 3 && there.rows?.[0]?.time === '2026-01-01T00:00:00.123456789Z' && there.rows[2].value === 3.5, { copied, there });
        const back = (await rw.call('POST', '/data/transfer', { sourceConnectionId: lite, sourceTable: 'b', targetConnectionId: c.writeId, targetTable: 'x', columnMap: { site: 'site' } })).json;
        ok('copying into it is refused in words', !back.success && /cannot be copied into/.test(back.error), back);
      } finally { if (v < 3) await c.run(`DROP MEASUREMENT ${T}`); }
    }));
  },

  async prometheus(t) {
    await Promise.all(['PROMETHEUS', 'VICTORIAMETRICS'].map(async (name) => {
      const c = await connect(name.toLowerCase(), need(name));
      const ok = (what, pass, saw) => t.ok(`${name}: ${what}`, pass, saw);
      ok('connects', (await c.test()).success, await c.test());
      // Both report on themselves, so there is always something to read.
      const metric = name === 'PROMETHEUS' ? 'up' : 'plc_ts_metric';
      if (metric !== 'up') {
        const at = Date.now() - 120000;
        const r = await fetch(new URL('/api/v1/import/prometheus', need(name)), { method: 'POST', body: `plc_ts_metric{site="a",time="x"} 1.5 ${at}\nplc_ts_metric{site="b"} 2.5 ${at + 1000}\nplc_ts_metric{site="b"} NaN ${at + 2000}\n` });
        ok('takes the test samples', r.ok, r.status);
        for (let i = 0; i < 60 && !(await c.query('plc_ts_metric')).rows?.length; i++) await wait(500);
      }
      const s = await c.schema();
      const table = s.tables?.find((x) => x.name === metric);
      ok('lists the metric with its labels', table?.columns.map((x) => x.name).join() === (metric === 'up' ? 'time,instance,job,value' : 'time,site,label_time,value'), s.error || table?.columns || s.tables?.length);
      const page = await c.rows(metric, { schema: 'metrics', pageSize: 2 });
      ok('grid shows raw samples, newest first', page.rows?.length === 2 && page.rows[0].time >= page.rows[1].time && 'value' in page.rows[0], page);
      const [col, value] = metric === 'up' ? ['job', 'prometheus'] : ['site', 'a'];
      const some = await c.rows(metric, { schema: 'metrics', filters: [{ col, op: '=', value }, { col: 'value', op: '>', value: 0 }], orderBy: 'time', orderDir: 'ASC' });
      ok('grid filters and sorts', some.rows?.length >= 1 && some.rows.every((r) => r[col] === value), some);
      const now = await c.query('1/0');
      ok('keeps infinity', now.rows?.[0]?.value === '+Inf', now);
      if (metric === 'up') {
        const range = await c.query('sum by (job) (avg_over_time(up[1m]))');
        ok('runs an aggregation', range.rows?.length >= 1 && 'job' in range.rows[0], range);
        ok('shows the type and help of a metric', !!s.tables.find((x) => x.name === 'prometheus_http_requests_total' && x.comment && x.timeSeries.kind === 'counter'), s.tables.find((x) => x.name === 'prometheus_http_requests_total'));
      } else {
        const range = await c.query('plc_ts_metric[1h]');
        ok('keeps a label called time apart', range.rows?.some((r) => r.label_time === 'x' && /^20/.test(r.time)), range);
      }
      const bad = await c.query('sum by (');
      ok('says what is wrong with a bad query', !bad.success && /parse|missing|unexpected/i.test(bad.error), bad);
      ok('exports', (await c.exportCsv(metric)).trim().split('\n').length >= 2, await c.exportCsv(metric));
      const edit = await c.write('/data/insert', { schema: 'metrics', table: metric, values: { value: 1 } });
      ok('an edit is refused in words', !edit.success && /cannot be edited/.test(edit.error), edit);
    }));
    const other = await connect('prometheus', new URL('http://127.0.0.1:1'));
    const r = await other.test();
    t.ok('nothing listening is reported as that', !r.success && /ECONNREFUSED/.test(r.error), r);
  },

  async graphite(t) {
    const carbon = need('CARBON');
    const c = await connect('graphite', need('GRAPHITE'));
    const at = Math.floor(Date.now() / 60000) * 60 - 300;
    const M = `plc_ts.${RUN}.temp`;
    const send = () => new Promise((done, fail) => dial(Number(carbon.port), carbon.hostname).on('error', fail)
      .end([0, 60, 120].map((s, i) => `${M} ${i + 0.5} ${at + s}\n`).join(''), done));
    // Carbon throws a new series away when it is over its limit, so send again while it is missing.
    for (let i = 0; i < 240; i++) {
      if (i % 10 === 0) await send();
      if ((await c.query(`target=${M}&from=-1h&noCache=1`)).rows?.length === 3) break;
      await wait(500);
    }
    // Graphite reads "name((" as the name alone, so a wrong function it is.
    await metrics(t, c, M, ['time', 'value'], [2.5, 1.5, 0.5], `no_such_function(${M})`);
    const q = await c.query(`target=scale(${M},2)&from=-1h`);
    t.ok('runs a function', q.rows?.map((r) => r.value).join() === '1,3,5' && 'series' in q.rows[0], q);
    const line = await c.query('constantLine(5)');
    t.ok('takes a target alone', line.rows?.length >= 2 && line.rows.every((r) => r.value === 5), line);
    const two = await c.query(`target=${M}&target=scale(${M},10)&from=-1h`);
    t.ok('takes several targets and a time range', two.rows?.length === 6, two);
  },

  async opentsdb(t) {
    const c = await connect('opentsdb', need('OPENTSDB'));
    const at = Date.now() - 300000;
    const M = `plc_ts.${RUN}.temp`;
    const put = await fetch(new URL('/api/put?sync', need('OPENTSDB')), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([0, 60, 120].map((s, i) => ({ metric: M, timestamp: at + s * 1000, value: i + 0.5, tags: { site: i ? 'a' : 'b' } }))) });
    t.ok('takes the test samples', put.ok, [put.status, await put.text()]);
    for (let i = 0; i < 120 && (await c.query(`start=1h-ago&m=none:${M}`)).rows?.length !== 3; i++) await wait(500);
    await metrics(t, c, M, ['time', 'site', 'value'], [2.5, 1.5, 0.5]);
    const page = await c.rows(M, { schema: 'metrics', filters: [{ col: 'site', op: '=', value: 'a' }] });
    t.ok('grid filters by a tag', page.rows?.length === 2 && page.rows.every((r) => r.site === 'a'), page);
    // Not by the hour: just after a full hour the samples would be in two of them.
    const sum = await c.query(`start=1h-ago&m=sum:0all-avg:${M}{site=a}`);
    t.ok('runs an aggregation', sum.rows?.length === 1 && sum.rows[0].value === 2, sum);
  },
};

/** What a store of metrics shows of one metric, whatever its language. */
async function metrics(t, c, name, columns, newestFirst, wrong = 'no_such_metric_here((') {
  t.ok('connects', (await c.test()).success, await c.test());
  const s = await c.schema();
  t.ok('lists the metric with its columns', s.tables?.find((x) => x.name === name)?.columns.map((x) => x.name).join() === columns.join(), s.error || s.tables);
  const page = await c.rows(name, { schema: 'metrics', pageSize: 2 });
  t.ok('grid shows the newest samples first', page.rows?.map((r) => r.value).join() === newestFirst.slice(0, 2).join(), page);
  const next = await c.rows(name, { schema: 'metrics', page: 1, pageSize: 2 });
  t.ok('grid shows the next page', next.rows?.map((r) => r.value).join() === newestFirst.slice(2).join(), next);
  const today = new Date(Date.now() - 600000).toISOString().slice(0, 16);
  const some = await c.rows(name, { schema: 'metrics', filters: [{ col: 'time', op: '>', value: today }, { col: 'value', op: '>', value: 1 }], orderBy: 'value', orderDir: 'ASC' });
  t.ok('grid filters and sorts', some.rows?.map((r) => r.value).join() === '1.5,2.5' && some.total === 2, some);
  const none = await c.query(wrong);
  t.ok('says what is wrong with a bad query', !none.success && none.error?.length > 10, none);
  const edit = await c.write('/data/insert', { schema: 'metrics', table: name, values: { value: 1 } });
  t.ok('an edit is refused in words', !edit.success && /cannot be edited/.test(edit.error), edit);
}

const wanted = process.argv[2] ? [process.argv[2]] : Object.keys(CHECKS);
const results = await Promise.all(wanted.map(async (name) => {
  const t = checker(name);
  try {
    if (!CHECKS[name]) throw new Error(`no such engine; choose from ${Object.keys(CHECKS).join(', ')}`);
    await CHECKS[name](t);
  } catch (err) { t.ok('ran to the end', false, err.message); }
  return t.done();
}));
rw.stop(); ro.stop();
await wait(300);
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
process.exit(results.every(Boolean) ? 0 : 1);

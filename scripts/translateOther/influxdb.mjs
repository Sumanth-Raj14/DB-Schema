/** InfluxDB for scripts/verify-translate-other.mjs: PLC_TS_INFLUX1, 2 and 3 as in verify-timeseries.mjs, one of them or more. */
import { executeQuery } from '../../server/drivers.js';
import { influxLanguage } from '../../server/drivers/timeseries.js';
import { cases, flux, queries as given } from './influxdbQueries.mjs';

// Flux only runs on InfluxDB 2.
const two = process.env.PLC_TS_INFLUX2, only = two && new URL(two).pathname.slice(1);
// InfluxDB 3 takes SQL too, and has to be told which one a text is that could be both. The exam's queries as well.
export const mark = (c) => { if (!process.env.PLC_TS_INFLUX3) return c; const q = typeof c === 'string' ? { sql: c } : c; return { ...q, sql: influxLanguage(q.sql, 3) === 'sql' ? `/* InfluxQL */ ${q.sql}` : q.sql }; };
const influxql = given.map(mark);
export const queries = [...influxql, ...(two ? flux.map((c) => (typeof c === 'string' ? { sql: c, only } : c)) : [])];
export { cases };
/** An InfluxDB 3 alone is written for as such, as the app does for a connected one. Beside 1 or 2, one text has to do for all. */
export const server = process.env.PLC_TS_INFLUX3 && !process.env.PLC_TS_INFLUX1 && !process.env.PLC_TS_INFLUX2 ? { influx: 3 } : {};

export const TABLES = {
  readings: { time: 'timestamp', machine: 'varchar(20)', line: 'varchar(10)', speed: 'double precision', temp: 'double precision', parts: 'int', ok: 'boolean' },
  events: { time: 'timestamp', machine: 'varchar(20)', code: 'varchar(10)', minutes: 'int', note: 'varchar(40)' },
};
/** Which text columns are tags; a string that is a field is in quotes. */
const FIELDS = { events: ['note'] };

const at = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const ago = (minutes) => at(Math.floor(Date.now() / 60000 - minutes) * 60000);
// A morning with an hour without readings, two days before it, and the last hours.
export const ROWS = {
  readings: [
    ['2026-02-26 22:10:00', 'press-1', 'L1', 91.5, 60.25, 14, true], ['2026-02-26 23:59:59', 'oven', 'L2', null, 180.5, null, true], ['2026-02-27 00:00:00', 'oven', 'L2', 12.25, 181, 3, false],
    ['2026-02-27 09:30:00', 'press-2', 'L1', 77, 58.75, 11, true], ['2026-02-27 17:45:10', 'Mixer', null, 33.5, null, 5, true],
    ['2026-03-01 06:00:00', 'press-1', 'L1', 100.5, 61.5, 10, true], ['2026-03-01 06:00:00', 'press-2', 'L1', 80.25, 59, 8, true], ['2026-03-01 06:00:00', 'oven', 'L2', 20.75, 199.5, null, true],
    ['2026-03-01 06:10:00', 'press-1', 'L1', 104, 62.25, 12, true], ['2026-03-01 06:12:30', 'press-2', 'L1', null, 60.5, 9, false], ['2026-03-01 06:20:00', 'press-1', 'L1', 98.75, null, 10, null],
    ['2026-03-01 06:25:00', 'oven', 'L2', 21.5, 203.25, 2, true], ['2026-03-01 06:31:15', 'Mixer', null, 45, 30.5, 6, true], ['2026-03-01 06:45:00', 'press-2', 'L1', 85.5, 61.75, 7, true],
    ['2026-03-01 07:00:00', 'press-1', 'L1', 110.25, 64, 15, true], ['2026-03-01 07:05:00', 'oven', 'L2', 22, null, 4, false], ['2026-03-01 07:15:00', 'press-2', 'L1', 79.5, 62.5, 8, true],
    ['2026-03-01 07:20:00', 'press-1', 'L1', 112.5, 65.75, 13, true], ['2026-03-01 07:40:30', 'Mixer', null, 47.25, 31, null, false], ['2026-03-01 07:59:59', 'press-1', 'L1', 90, 66.5, 12, false],
    ['2026-03-01 09:00:00', 'press-1', 'L1', 95.25, 60, 11, true], ['2026-03-01 09:10:00', 'oven', 'L2', 19.5, 210.75, 1, true], ['2026-03-01 09:10:00', 'press-2', 'L1', 88, 63.25, 10, null],
    ['2026-03-01 09:30:00', 'Mixer', null, null, 32.5, 7, true], ['2026-03-01 09:50:00', 'press-1', 'L1', 99.5, 61, 16, true], ['2026-03-01 10:00:00', 'press-2', 'L1', 90.75, 64.5, 9, true],
    [ago(290), 'press-1', 'L1', 101.5, 63, 21, true], [ago(130), 'oven', 'L2', 23.5, 190.25, 3, true], [ago(50), 'press-1', 'L1', 105.75, 64.25, 17, true], [ago(25), 'press-2', 'L1', 82.5, null, 6, false], [ago(10), 'press-1', 'L1', 107, 66, 18, true],
  ],
  events: [
    ['2026-02-27 09:31:00', 'press-2', 'E10', 12, 'belt'], ['2026-03-01 06:12:30', 'press-2', 'E10', 5, null], ['2026-03-01 06:40:00', 'oven', 'W01', null, 'door open'], ['2026-03-01 07:05:00', 'oven', 'E11', 25, 'late shift'],
    ['2026-03-01 07:59:59', 'press-1', 'E10', 8, 'belt'], ['2026-03-01 09:12:00', 'press-2', 'W01', 3, null], ['2026-03-01 09:55:00', null, 'X99', 1, 'no machine'], [ago(26), 'press-2', 'E10', 4, 'belt'],
  ],
};

/** A missing tag is an empty text in a group. A result over all rows has a time that says nothing: 1970, or a hair after the start of the range. Flux says with every row what was asked for. */
export const flat = (row) => Object.fromEntries(Object.entries('_measurement' in row || '_stop' in row || '_time' in row ? flux2(row) : row).filter(([k, v]) => k !== 'time' || !/^1970|\.\d+Z$/.test(v)).map(([k, v]) => [k, v === '' ? null : v]));
const flux2 = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !/^(_start|_stop|_field|_measurement|result|table)$/.test(k)).map(([k, v]) => [k.replace(/^_/, ''), v]));
/** Hints that come with nearly every query. */
export const always = /^This is what InfluxDB 1 and 2 answer|^InfluxDB gives a column time with|^InfluxQL groups only by tags|^With GROUP BY time\(\)|^Times are in UTC/;
/** Rows that are grouped by a tag come tag by tag, whatever the order of the times is. */
export const sorted = (text) => /ORDER\s+BY/i.test(text) && !/GROUP\s+BY\s+(?!time)|GROUP\s+BY[^)]*\)\s*,/i.test(text);

const tag = (v) => v.replace(/[ ,=]/g, '\\$&');
const line = (tables, table, row) => {
  const cells = Object.entries(tables[table]).map(([c, type], i) => [c, type, row[i]]).filter(([, , v]) => v !== null), isTag = ([c, type]) => /char/.test(type) && !FIELDS[table]?.includes(c);
  const fields = cells.slice(1).filter((c) => !isTag(c)).map(([c, type, v]) => `${c}=${type === 'int' ? `${v}i` : typeof v === 'string' ? JSON.stringify(v) : v}`);
  return `${[table, ...cells.filter(isTag).map(([c, , v]) => `${c}=${tag(v)}`)].join(',')} ${fields.join(',')} ${Date.parse(`${row[0].replace(' ', 'T')}Z`)}000000`;
};

/** Another check's tables too, for its queries with TO=influxdb: a measurement for each, as remote write of Prometheus makes them. */
export async function start({ stops, sleep, TABLES: tables = TABLES, ROWS: rows = ROWS }) {
  const urls = ['INFLUX1', 'INFLUX2', 'INFLUX3'].map((n) => process.env[`PLC_TS_${n}`]).filter(Boolean).map((u) => new URL(u));
  if (!urls.length) throw new Error('Set PLC_TS_INFLUX1, PLC_TS_INFLUX2 or PLC_TS_INFLUX3 to the address of a throwaway InfluxDB.');
  return Promise.all(urls.map(async (url) => {
    const conn = { type: 'influxdb', host: url.hostname, port: Number(url.port), database: url.pathname.slice(1), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
    const run = async (text) => { const r = await executeQuery(conn, text, { readOnly: false }); if (!r.success) throw new Error(r.error); return r.rows; };
    for (const t in rows) {
      if ((await run('SHOW MEASUREMENTS')).some((m) => m.name === t)) throw new Error(`${url.host} already has a measurement "${t}", which this check would drop.`);
      stops.push(() => run(`DROP MEASUREMENT ${t}`));
      await run(`INSERT ${rows[t].map((r) => line(tables, t, r)).join('\n')}`);
      for (let i = 0; i < 40 && (await run(`SELECT * FROM ${t}`)).length !== rows[t].length; i++) await sleep(250);
    }
    return conn;
  }));
}

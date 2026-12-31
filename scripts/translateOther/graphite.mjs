/** Graphite for scripts/verify-translate-other.mjs: PLC_TS_GRAPHITE and PLC_TS_CARBON as in verify-timeseries.mjs. It keeps the last hours in steps of 10 seconds. */
import { connect } from 'node:net';
import { executeQuery } from '../../server/drivers.js';

// Two whole hours ago, in the finest part of its storage.
const T0 = Math.floor(Date.now() / 36e5) * 36e5 - 72e5, at = (s) => new Date(T0 + s * 1000).toISOString().slice(0, 19).replace('T', ' '), sec = (s) => T0 / 1000 + s;
const speed = 'plant.press1.speed', parts = 'plant.press1.parts', other = 'plant.press2.speed', type = { time: 'timestamp', value: 'double precision' };
const wave = (k, i) => Math.round((60 + 25 * i + 20 * Math.sin((k + i * 7) / 9)) * 100) / 100, every10 = (f) => Array.from({ length: 360 }, (_, k) => [at(k * 10), f(k)]);
export const TABLES = { [speed]: type, [parts]: type, [other]: type };
export const ROWS = { [speed]: every10((k) => wave(k, 0)).filter((_, k) => k < 100 || k > 130), [parts]: every10((k) => (k < 200 ? 500 + k * 2 : (k - 200) * 3)), [other]: every10((k) => wave(k, 1)) };

const range = `time >= '${at(0)}' AND time < '${at(3600)}'`, span = `from=${sec(-1)}&until=${sec(3599)}`, pg = (sql) => ({ from: 'postgresql', sql });
export const cases = [
  `SELECT * FROM "${speed}" WHERE ${range} ORDER BY time`, `SELECT time, value FROM "${speed}" WHERE time > '${at(600)}' AND time <= '${at(900)}'`, `SELECT time, value * 2 + 1 AS x FROM "${other}" WHERE ${range}`,
  `SELECT date_trunc('hour', time) AS h, avg(value) FROM "${speed}" WHERE ${range} GROUP BY 1 ORDER BY 1`, `SELECT date_bin('5 minutes', time, '2000-01-01') AS h, max(value) FROM "${speed}" WHERE ${range} GROUP BY 1 ORDER BY 1`,
  `SELECT date_trunc('minute', time) AS h, count(*) FROM "${speed}" WHERE ${range} GROUP BY 1 ORDER BY 1`, `SELECT date_bin('10 minutes', time, '2000-01-01') AS h, sum(value) / 60 FROM "${speed}" WHERE ${range} GROUP BY 1`, `SELECT date_bin('10 minutes', time, '2000-01-01') AS h, max(value) - min(value) FROM "${speed}" WHERE ${range} GROUP BY 1`,
  `SELECT date_bin('15 minutes', time, '2000-01-01') AS h, stddev_pop(value) FROM "${other}" WHERE ${range} GROUP BY 1`, `SELECT max(value) FROM "${other}" WHERE ${range}`, `SELECT avg(value) FROM "${other}" WHERE time > now() - interval '3 hours'`,
].map(pg);
export const queries = [
  `target=${speed}&${span}`, `target=scale(${speed},2.5)&${span}`, `target=offset(${speed},-3)&${span}`, `target=alias(${speed},"Speed")&${span}`, `target=absolute(offset(${speed},-70))&${span}`, `target=summarize(${speed},"5min","avg")&${span}`, `target=summarize(${speed},"1h")&${span}`, `target=summarize(${speed},"10min","max",false)&${span}`,
  `target=sumSeries(${speed},${other})&${span}`, `target=averageSeries(${parts},${other})&${span}`, `target=diffSeries(${other},${parts})&${span}`, `target=divideSeries(${speed},${other})&${span}`, `target=derivative(${parts})&${span}`, `target=nonNegativeDerivative(${parts})&${span}`, `target=perSecond(${parts})&${span}`, `target=scale(summarize(nonNegativeDerivative(${parts}),"10min","sum"),0.5)&${span}`, `target=removeBelowValue(${speed},60)&${span}`, `target=maxSeries(${speed},${other})&${span}`, `target=${speed}&from=-3h`,
  ...[`plant.*.speed`, `target=${speed}&target=${other}`, `movingMedian(${speed},5)`].map((sql) => ({ sql, refuse: true })),
];

export async function start({ sleep }) {
  const [url, carbon] = ['GRAPHITE', 'CARBON'].map((n) => new URL(process.env[`PLC_TS_${n}`] ?? (() => { throw new Error(`PLC_TS_${n} is not set.`); })()));
  const conn = { type: 'graphite', host: url.hostname, port: Number(url.port) || 80 };
  const lines = Object.entries(ROWS).flatMap(([t, rows]) => rows.map(([time, v]) => `${t} ${v} ${Date.parse(`${time.replace(' ', 'T')}Z`) / 1000}\n`)).join('');
  const send = () => new Promise((done, fail) => { const s = connect(Number(carbon.port), carbon.hostname).on('error', fail); s.end(lines, done); });
  // Carbon makes 50 new series a minute, its own among them, and throws the rest away for good: send again while some are missing.
  // Graphite keeps an answer for a minute, the empty one as well.
  for (const [t, rows] of Object.entries(ROWS)) for (let i = 0; ; i++) { if (i % 10 === 0) { if (i) console.log(`${t} is not in Graphite yet: sending again`); await send(); } const r = await executeQuery(conn, `target=${t}&${span}&noCache=1`); if (r.rows?.length === rows.length) break; if (i > 240) throw new Error(`${t} has ${r.rows?.length ?? r.error} of ${rows.length} samples`); await sleep(500); }
  return [conn];
}
export const flat = ({ series: _, ...row }) => row;
export const always = /^Each metric is read as a table/;
export const sorted = () => false;

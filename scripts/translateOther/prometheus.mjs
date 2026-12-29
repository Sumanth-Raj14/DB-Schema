/** Prometheus for scripts/verify-translate-other.mjs: PROMETHEUS_BIN_DIR is the folder of an unpacked Prometheus, with promtool. */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export { cases, queries } from './prometheusQueries.mjs';

const TIME = { time: 'timestamp' }, VALUE = { value: 'double precision' };
export const TABLES = {
  speed: { ...TIME, machine: 'varchar(20)', line: 'varchar(10)', ...VALUE },
  parts_total: { ...TIME, machine: 'varchar(20)', line: 'varchar(10)', ...VALUE },
  target_speed: { ...TIME, line: 'varchar(10)', ...VALUE },
  machine_up: { ...TIME, machine: 'varchar(20)', ...VALUE },
};
const at = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
// Just after the minutes that ago() counts, so that a sample stays in its time range while this runs.
const now = Math.floor(Date.now() / 1000) * 1000 - 1000, MIN = 60000;
const MACHINES = [['press-1', 'L1'], ['press-2', 'L1'], ['oven', 'L2'], ['Mixer', null]];
const wave = (i, k) => Math.round((60 + 25 * i + 20 * Math.sin((k + i * 7) / 3)) * 100) / 100;
const back = (minutes, every, f) => Array.from({ length: Math.floor(minutes / every) + 1 }, (_, k) => f(at(now - k * every * MIN), k));
const morning = Date.parse('2026-03-01T06:00:00Z');
export const ROWS = {
  speed: MACHINES.flatMap(([m, l], i) => [
    ...back(60, 1, (t, k) => [t, m, l, wave(i, k)]), ...(m === 'oven' ? [] : back(1500, 25, (t, k) => [at(Date.parse(`${t.replace(' ', 'T')}Z`) - 70 * MIN), m, l, wave(i, k + 5)])),
    // A morning with an hour without samples.
    ...Array.from({ length: 48 }, (_, k) => k).filter((k) => k < 18 || k > 29).map((k) => [at(morning + k * 5 * MIN), m, l, wave(i, k)])]),
  // Counters: one starts again at 0, one stands still, one is new.
  parts_total: MACHINES.flatMap(([m, l], i) => back(m === 'Mixer' ? 7 : 60, 1, (t, k) => [t, m, l, m === 'oven' ? 40 : m === 'press-2' ? (k > 3 ? 900 - k * 4 : 12 - k * 3) : 5000 - k * (3 + i)])),
  target_speed: ['L1', 'L2'].flatMap((l, i) => back(30, 1, (t) => [t, l, 80 + i * 40])),
  machine_up: MACHINES.slice(0, 3).flatMap(([m], i) => back(30, 1, (t, k) => [t, m, Number(i !== 1 || k % 4 !== 0)])),
};

/** The samples of a metric in the text form of Prometheus, series by series, with the time in seconds, or in parts of one. */
export const lines = (t, per = 1) => [...ROWS[t]].sort((a, b) => (`${a[1]}` < `${b[1]}` ? -1 : `${a[1]}` > `${b[1]}` ? 1 : a[0] < b[0] ? -1 : 1))
  .map((r) => `${t}{${Object.keys(TABLES[t]).slice(1, -1).flatMap((n, i) => (r[i + 1] === null ? [] : [`${n}="${r[i + 1]}"`])).join(',')}} ${r.at(-1)} ${Date.parse(`${r[0].replace(' ', 'T')}Z`) / 1000 * per}`);

export async function start({ dir, stops, sleep, freePort }) {
  const bin = process.env.PROMETHEUS_BIN_DIR; if (!bin) throw new Error('PROMETHEUS_BIN_DIR is not set: the folder with prometheus and promtool.');
  const home = join(dir, 'prometheus'), port = await freePort(); mkdirSync(home);
  writeFileSync(join(home, 'data.txt'), `${Object.keys(ROWS).flatMap((t) => [`# TYPE ${t.replace(/_total$/, '')} ${/_total$/.test(t) ? 'counter' : 'gauge'}`, ...lines(t)]).join('\n')}\n# EOF\n`);
  writeFileSync(join(home, 'prometheus.yml'), 'global: { scrape_interval: 1m }\n');
  execFileSync(join(bin, 'promtool'), ['tsdb', 'create-blocks-from', 'openmetrics', join(home, 'data.txt'), join(home, 'data')], { stdio: ['ignore', 'ignore', 'inherit'] });
  const child = spawn(join(bin, 'prometheus'), [`--config.file=${join(home, 'prometheus.yml')}`, `--storage.tsdb.path=${join(home, 'data')}`, '--storage.tsdb.retention.time=50y', `--web.listen-address=127.0.0.1:${port}`, '--log.level=error'], { stdio: 'ignore' });
  stops.push(async () => { child.kill(); await sleep(500); });
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/-/ready`)).ok) break; } catch { /* not yet */ } if (i > 100) throw new Error('Prometheus did not start'); await sleep(200); }
  return [{ type: 'prometheus', host: '127.0.0.1', port }];
}
/** The time of an answer is that of the question, and a sample's own when it is one of a range. */
export const flat = ({ metric: _, time, ...row }) => (Math.abs(Date.now() - Date.parse(time)) < 900 || !('value' in row) ? row : { time, ...row });
export const sorted = (text) => /^\s*(sort|topk|bottomk)\w*\s*\(/.test(text) && !/\) by /.test(text);
export const always = /^Each metric is read as a table/;

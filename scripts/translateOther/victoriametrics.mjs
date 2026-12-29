/** VictoriaMetrics for scripts/verify-translate-other.mjs, with the data and the queries of Prometheus: VICTORIA_BIN is its program. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROWS, lines } from './prometheus.mjs';

export * from './prometheus.mjs';
/** It answers with whole seconds, and topk() in no order. */
export const flat = ({ metric: _, time, ...row }) => (Math.abs(Date.now() - Date.parse(time)) < 2500 || !('value' in row) ? row : { time, ...row });
export const sorted = (text) => /^\s*sort\w*\s*\(/.test(text);

export async function start({ dir, stops, sleep, freePort }) {
  if (!process.env.VICTORIA_BIN) throw new Error('VICTORIA_BIN is not set: the path of the victoria-metrics program.');
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  const child = spawn(process.env.VICTORIA_BIN, [`-storageDataPath=${join(dir, 'victoria')}`, `-httpListenAddr=127.0.0.1:${port}`, '-retentionPeriod=100y', '-search.latencyOffset=0s'], { stdio: 'ignore' });
  stops.push(async () => { child.kill(); await sleep(500); });
  for (let i = 0; ; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch { /* not yet */ } if (i > 100) throw new Error('VictoriaMetrics did not start'); await sleep(200); }
  const r = await fetch(`${url}/api/v1/import/prometheus`, { method: 'POST', body: Object.keys(ROWS).flatMap((t) => lines(t, 1000)).join('\n') }); if (!r.ok) throw new Error(await r.text());
  const all = Object.values(ROWS).reduce((n, l) => n + l.length, 0);
  for (let i = 0; i < 60; i++) { await fetch(`${url}/internal/force_flush`); const n = await fetch(`${url}/api/v1/query?query=${encodeURIComponent('sum(count_over_time({__name__=~".+"}[5y]))')}`).then((x) => x.json()); if (Number(n.data?.result?.[0]?.value[1]) === all) break; await sleep(500); }
  return [{ type: 'victoriametrics', host: '127.0.0.1', port }];
}

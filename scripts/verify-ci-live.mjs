/**
 * verify-ci-live.mjs — did a job of .github/workflows/live.yml pass on GitHub?
 *
 *   node scripts/verify-ci-live.mjs timeseries    OpenTSDB and Graphite, on Linux
 *   node scripts/verify-ci-live.mjs translate     queries to and from those two, in the same job
 *   node scripts/verify-ci-live.mjs applescript   on a Mac
 *
 * Those cannot run on Windows, so this reads the newest finished run on main and
 * wants more than a green job: the job's own lines must say what was checked.
 */
import { execFileSync } from 'node:child_process';

const WANT = {
  timeseries: [/^opentsdb: all \d+ checks passed$/m, /^graphite: all \d+ checks passed$/m],
  translate: ['graphite', 'opentsdb'].map((e) => new RegExp(`^postgresql to ${e}, \\d+ queries$[\\s\\S]*^${e} to duckdb, \\d+ queries$[\\s\\S]*?^OTHER OK$`, 'm')),
  applescript: [/^FORM PROGRAMS OK$/m, /"all":\["42","true"/],   // the two AppleScript answers come first
};
const job = process.argv[2];
if (!WANT[job]) { console.error(`Choose from ${Object.keys(WANT).join(', ')}`); process.exit(1); }

const repo = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).match(/github\.com[/:](.+?)(\.git)?\s*$/)[1];
const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
};
const { workflow_runs: runs } = await get(`https://api.github.com/repos/${repo}/actions/workflows/live.yml/runs?branch=main&per_page=10`);
for (const run of runs) {
  const it = (await get(run.jobs_url)).jobs.find((j) => j.name === (job === 'translate' ? 'timeseries' : job));
  if (it?.status !== 'completed' || it.conclusion === 'cancelled') continue;
  const said = (await get(`${it.check_run_url}/annotations?per_page=100`)).map((a) => a.message).join('\n');
  const ok = it.conclusion === 'success' && WANT[job].every((re) => re.test(said));
  console.log(`${said}\n${job} on ${run.head_sha.slice(0, 7)}, ${it.completed_at}: ${ok ? 'CI LIVE OK' : 'CI LIVE FAILED'}`);
  process.exit(ok ? 0 : 1);
}
console.log('No finished run found: CI LIVE FAILED');
process.exit(1);

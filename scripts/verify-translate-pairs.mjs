/**
 * Every language without SQL into every other one, each with verify-translate-other.mjs:
 *
 *   TO    its own queries, run in it and, translated, in MongoDB, Elasticsearch and Neo4j on the same data
 *   VIA   SQL queries translated to a language, and from that one to it: the rows have to be those of the SQL
 *   COLUMNS   it and PostgreSQL, when no column is known and when they are those that the app itself finds
 *
 *   node scripts/verify-translate-pairs.mjs            needs the servers that verify-translate-other.mjs names
 *   OUT=folder    keep what each run printed;  MIN=n   how many have to be right
 *
 * Into Graphite and OpenTSDB the same runs in .github/workflows/live.yml.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ENGINES = ['mongodb', 'elasticsearch', 'neo4j', 'influxdb', 'cassandra', 'redis', 'prometheus'];
// These are started for each run. The others are one server, which one run at a time fills and empties.
const OWN = ['mongodb', 'prometheus'];
const todo = ENGINES.flatMap((engine) => [
  ...['mongodb', 'elasticsearch', 'neo4j'].filter((to) => to !== engine).map((to) => ({ engine, uses: [engine, to], env: { TO: to, WAY: 'from' } })),
  { engine, uses: [engine], env: { WAY: 'to', VIA: [...ENGINES, 'graphite', 'opentsdb'].filter((l) => l !== engine).join() } },
  ...['0', 'app'].map((COLUMNS) => ({ engine, uses: [engine], env: { COLUMNS } })),
]);
const busy = new Set(), printed = [];

function run({ engine, uses, env }) {
  return new Promise((done) => {
    const p = spawn(process.execPath, ['scripts/verify-translate-other.mjs', engine], { env: { ...process.env, MIN: '0', QUIET: '1', ...(process.env.OUT ? { QUIET: '0' } : {}), FAST: '1', ONLY: 'postgresql', ...env } });
    let text = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { text += d; });
    p.on('close', (code) => { if (process.env.OUT) writeFileSync(join(process.env.OUT, `${engine}-${env.TO ?? (env.VIA ? 'via' : `columns-${env.COLUMNS}`)}.txt`), text); printed.push([{ 0: ', no column known', app: ', the columns of the app' }[env.COLUMNS] ?? '', text]); done(code || !/^OTHER OK\s*$/m.test(text) ? `${uses.join(' to ')}: ${/^FATAL.*/m.exec(text)?.[0] ?? 'failed'}` : ''); });
  });
}
const failed = [];
/** Takes the next run whose servers are free, until there is none left. */
async function worker() {
  while (todo.length) {
    const i = todo.findIndex((j) => !j.uses.some((u) => busy.has(u)));
    if (i < 0) { await new Promise((r) => setTimeout(r, 300)); continue; }
    const [job] = todo.splice(i, 1), held = job.uses.filter((u) => !OWN.includes(u));
    held.forEach((u) => busy.add(u)); const bad = await run(job); held.forEach((u) => busy.delete(u));
    if (bad) failed.push(bad);
  }
}
await Promise.all([1, 2, 3, 4].map(worker));

let right = 0; const pairs = new Set();
for (const [how, text] of printed) for (const [, title, score] of text.matchAll(/^(\S.*), \d+ queries\r?\n((?: {2}.+\r?\n)+)/gm)) {
  const n = [...score.matchAll(/\s(\d+)\s*$/gm)].map((m) => Number(m[1])); right += n[0] + n[1];
  // None is left where the first language has no word for any of the queries: Redis knows no metrics.
  if (!how) pairs.add(title.replace(/^postgresql to (?=\S+ to )/, ''));
  console.log(`${(title + how).padEnd(56)} right ${String(n[0]).padStart(3)}  with a warning ${String(n[1]).padStart(3)}  refused ${String(n[2]).padStart(3)}  wrong, but said ${n[3] + n[4]}  WRONG WITHOUT A WARNING ${n[5]}`);
}
const missing = ENGINES.flatMap((to) => ENGINES.filter((l) => l !== to && !pairs.has(`${l} to ${to}`)).map((l) => `${l} to ${to}`));
if (missing.length) failed.push(`not compared: ${missing.join(', ')}`);
if (right < Number(process.env.MIN ?? 0)) failed.push(`${right} are right, and it has to be ${process.env.MIN}`);
console.log(`${pairs.size} pairs, ${right} right`); failed.forEach((f) => console.log(f));
console.log(failed.length ? 'PAIRS FAILED' : 'PAIRS OK');
process.exit(failed.length ? 1 : 0);

/**
 * verify-build-gate.mjs — the four commands that decide whether this tree is
 * shippable, run in one place so a gate can depend on them.
 *
 *   npx eslint .      no lint errors
 *   npm test          the node:test suites
 *   npx vitest run    the component suites
 *   npm run build     a production build that actually completes
 *
 * Prints a single success token only when all four pass, so no step can be
 * quietly skipped and still report success.
 *
 * The steps do not depend on each other, so they run at the same time, the
 * component suites in parts. Every test still runs: the parts of the app sweep
 * are added up and compared with the number of tests in the file.
 *
 * It may run beside another gate or a second copy of itself: it builds into, and
 * logs to, a folder of its own. dist/ is left alone, because every build empties
 * it for a moment: two builds there break each other, and whatever reads it
 * meanwhile (the packaging test, a running app) finds nothing.
 *
 *   node scripts/verify-build-gate.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = mkdtempSync(join(tmpdir(), 'plc-build-gate-'));
const DIST = join(WORK, 'dist');

// By describe title. The last part is "none of the above", so a new describe
// cannot fall between them.
const SWEEP = 'npx vitest run test/ui/AppMounts.test.jsx';
const PARTS = ['More menu', 'toolbar launches|context menu', 'registry mounts|connection manager', 'SQL editor and|Table Editor|data grid|Learn pane'];

// Worker counts are capped so the steps together roughly fill the machine:
// overloaded, tests fail on their time limits rather than on their merits.
const STEPS = [
  { name: 'eslint', cmd: 'npx eslint .' },
  { name: 'node tests', cmd: 'node --test --test-concurrency=5 "test/**/*.test.mjs"' },
  ...PARTS.map((p, i) => ({ name: `app sweep ${i + 1}`, sweep: true, cmd: `${SWEEP} -t "(${p})"` })),
  { name: 'app sweep rest', sweep: true, cmd: `${SWEEP} -t "^(?!.*(${PARTS.join('|')}))"` },
  { name: 'vitest (the rest)', cmd: 'npx vitest run --maxWorkers=4 --exclude test/ui/AppMounts.test.jsx' },
  { name: 'build', env: { WEB_DIST: DIST }, cmd: `npm run build --silent -- --outDir "${DIST}" --emptyOutDir && node --test test/packaging.test.mjs` },
];

const run = (step) => new Promise((resolve) => {
  const child = spawn(step.cmd, { cwd: ROOT, shell: true, timeout: 20 * 60 * 1000, env: { ...process.env, ...step.env } });   // npx/npm are shell scripts on Windows
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('error', (e) => resolve({ step, ok: false, out: out + e.message }));
  // The reason a step ended, which may be all there is to go on.
  child.on('close', (code, signal) => resolve({ step, ok: code === 0, out: code === 0 ? out : `${out}\n[ended with ${signal || `exit code ${code}`}]\n` }));
});

let failed = 0;
let swept = 0;
let sweepTotal = 0;

for (const { step, ok, out } of await Promise.all(STEPS.map(run))) {
  if (!ok) failed += 1;
  if (step.sweep) {
    // eslint-disable-next-line no-control-regex
    const line = out.replace(/\u001b\[[0-9;]*m/g, '').match(/^ +Tests .*$/m)?.[0] || '';
    swept += Number(line.match(/(\d+) passed/)?.[1] || 0);
    sweepTotal = Math.max(sweepTotal, Number(line.match(/\((\d+)\)/)?.[1] || 0));
  }

  // A count, not the whole log: the gate needs a verdict, and an unbounded
  // transcript would blow the checker's output ceiling.
  const summary = (() => {
    const pass = out.match(/^\W*pass (\d+)/m);
    const fail = out.match(/^\W*fail (\d+)/m);
    if (pass || fail) return `pass=${pass?.[1] ?? '?'} fail=${fail?.[1] ?? '?'}`;
    const v = out.match(/Tests\s+(.+)/);
    if (v) return v[1].trim().slice(0, 60);
    return '';
  })();

  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${step.name}${summary ? `  (${summary})` : ''}\n`);

  if (!ok) {
    // Only the tail, and only on failure, so the reason is visible without
    // flooding the evidence transcript.
    // node:test names what failed under this heading, above its long details.
    const at = out.indexOf('failing tests:');
    const lines = (at < 0 ? out : out.slice(at)).split('\n').filter(Boolean);
    const tail = (at < 0 ? lines.slice(-25) : lines.slice(0, 40)).join('\n');
    const log = join(WORK, `${step.name.replace(/\W+/g, '-')}.log`);
    writeFileSync(log, out);
    process.stdout.write(`${tail}\nfull log: ${log}\n`);
  }
}

process.stdout.write(`app sweep: ${swept} of ${sweepTotal} tests passed\n`);
if (!sweepTotal || swept !== sweepTotal) failed += 1;

// Only the logs of a failed run are kept.
try { rmSync(failed ? DIST : WORK, { recursive: true, force: true, maxRetries: 5 }); } catch { /* in use: left to the system's temp clean-up */ }

if (failed) {
  process.stdout.write(`\n${failed} step${failed === 1 ? '' : 's'} failed\n`);
  process.exit(1);
}

process.stdout.write('\nBUILD GATE OK\n');

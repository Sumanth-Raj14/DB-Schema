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
 *   node scripts/verify-build-gate.mjs
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const STEPS = [
  { name: 'eslint', cmd: 'npx', args: ['eslint', '.'] },
  { name: 'node tests', cmd: 'npm', args: ['test', '--silent'] },
  { name: 'vitest', cmd: 'npx', args: ['vitest', 'run'] },
  { name: 'build', cmd: 'npm', args: ['run', 'build', '--silent'] },
];

let failed = 0;

for (const step of STEPS) {
  const r = spawnSync(step.cmd, step.args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: true,            // npx/npm are shell scripts on Windows
    maxBuffer: 64 * 1024 * 1024,
    timeout: 20 * 60 * 1000,
  });

  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const ok = r.status === 0;
  if (!ok) failed += 1;

  // A count, not the whole log: the gate needs a verdict, and an unbounded
  // transcript would blow the checker's output ceiling.
  const summary = (() => {
    const pass = out.match(/# pass (\d+)/);
    const fail = out.match(/# fail (\d+)/);
    if (pass || fail) return `pass=${pass?.[1] ?? '?'} fail=${fail?.[1] ?? '?'}`;
    const v = out.match(/Tests\s+(.+)/);
    if (v) return v[1].trim().slice(0, 60);
    return '';
  })();

  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${step.name}${summary ? `  (${summary})` : ''}\n`);

  if (!ok) {
    // Only the tail, and only on failure, so the reason is visible without
    // flooding the evidence transcript.
    const tail = out.split('\n').filter(Boolean).slice(-25).join('\n');
    process.stdout.write(`${tail}\n`);
  }
}

if (failed) {
  process.stdout.write(`\n${failed} step${failed === 1 ? '' : 's'} failed\n`);
  process.exit(1);
}

process.stdout.write('\nBUILD GATE OK\n');

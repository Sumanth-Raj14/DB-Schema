// A raw NUL byte in a source file makes git grep, ripgrep and editors treat the
// whole file as binary, so searches silently skip it. Write `\x00` instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = /\.(m?js|cjs|jsx|ts|json|css|html|md|java|py|sh|bat|ps1|ya?ml)$/i;
const SKIP = new Set(['node_modules', 'dist', 'release', 'data', 'graphify-out', 'copper-out']);

function sources(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (SOURCE.test(e.name)) out.push(p);
  }
  return out;
}

test('no source file contains a raw NUL byte', () => {
  const files = sources(root);
  assert.ok(files.length > 100, 'the walk must actually find the sources');
  assert.deepEqual(files.filter((f) => readFileSync(f).includes(0)).map((f) => f.slice(root.length)), []);
});

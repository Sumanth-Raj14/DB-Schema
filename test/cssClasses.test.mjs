import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A class name a CSS module does not have is just `undefined`: no error, no
// style, and a white box in a dark window. Seven components had one.
test('every class a component takes from a CSS module exists there', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const missing = [];
  let seen = 0;
  for (const f of fs.readdirSync(dir, { recursive: true }).filter((x) => x.endsWith('.jsx'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const [, name, css] of src.matchAll(/import (\w+) from '([^']+\.module\.css)'/g)) {
      const text = fs.readFileSync(path.join(dir, path.dirname(f), css), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const has = new Set([...text.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]));
      for (const [, cls] of src.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, 'g'))) { seen++; if (!has.has(cls)) missing.push(`${f}: ${name}.${cls}`); }
    }
  }
  assert.ok(seen > 1000, `only ${seen} uses found: the pattern no longer fits the code`);
  assert.deepEqual([...new Set(missing)], []);
});

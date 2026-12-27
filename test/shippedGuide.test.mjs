// The shipped guide (docs/USER_GUIDE.*) is generated from the in-app guide
// component. It previously drifted two major versions behind — 32KB of v2.0
// PLC-only material describing a product that no longer existed, while the
// component had grown to cover live databases, JDBC, forms, reports and an
// 81-lesson curriculum. Nothing failed when it rotted, which is why it rotted.
//
// This does not re-render the guide (that needs a browser and a running dev
// server). It asserts the shipped copy still talks about the things the app
// actually has, which is what silently stopped being true.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES } from '../src/utils/engines.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const md = readFileSync(join(ROOT, 'docs', 'USER_GUIDE.md'), 'utf8');
const html = readFileSync(join(ROOT, 'docs', 'USER_GUIDE.html'), 'utf8');

test('the shipped guide covers the features the app ships', () => {
  // Each of these was absent from the guide while being present in the product.
  const required = ['JDBC', 'ODBC', 'barcode', 'report', 'Learn', 'diagram', 'export'];
  const missing = required.filter((k) => !md.toLowerCase().includes(k.toLowerCase()));
  assert.deepEqual(missing, [],
    `the shipped guide never mentions: ${missing.join(', ')} — re-run \`npm run docs:all\``);
});

test('the shipped guide states the real engine count', () => {
  assert.ok(md.includes(`${ENGINES.length} Engines`),
    `the guide should say "${ENGINES.length} Engines" — re-run \`npm run docs:all\``);
});

test('the shipped guide is generated, not hand-edited', () => {
  assert.ok(md.includes('scripts/generate-user-guide.cjs'),
    'the do-not-edit-by-hand header is gone — was USER_GUIDE.md edited directly?');
});

test('the shipped guide is not a stub', () => {
  // It sat at ~10KB for a long time while the component was 1300 lines. A
  // regeneration that silently captures the wrong element would shrink it back.
  assert.ok(md.length > 20000, `USER_GUIDE.md is only ${md.length} bytes — extraction likely failed`);
  assert.ok(html.length > 100000, `USER_GUIDE.html is only ${html.length} bytes — extraction likely failed`);

  // The app chrome must not be in there: capturing a parent element instead of
  // the guide root pulled in the top nav and the whole lesson sidebar.
  assert.ok(!md.includes('Table Editor Diagram SQL Editor Query Builder'),
    'the app top-nav leaked into the guide — the extractor anchored on the wrong element');
});

test('the shipped binaries were regenerated alongside the text', () => {
  const age = (f) => statSync(join(ROOT, 'docs', f)).mtimeMs;
  // Generated in the same run, so allow a wide window but catch a stale binary
  // left behind from a previous version of the guide.
  const drift = Math.abs(age('USER_GUIDE.pdf') - age('USER_GUIDE.md'));
  assert.ok(drift < 60 * 60 * 1000,
    'USER_GUIDE.pdf is more than an hour out of step with USER_GUIDE.md — run `npm run docs:all`');
});

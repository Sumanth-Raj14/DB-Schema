import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envOf, isProduction, confirmProduction, ENVIRONMENTS } from '../src/utils/environment.js';
import { registerPromptHost } from '../src/utils/dialogs.js';

// confirmProduction used to read window.prompt, which Electron does not
// implement; it now asks through the in-app prompt host. Standing in for that
// host here keeps these tests about the GUARD rather than about the modal,
// and records what the user was actually shown.
function withPrompt(answer, fn) {
  const asked = [];
  const off = registerPromptHost((req) => {
    asked.push(req);
    req.resolve(answer);
  });
  try { return { result: fn(), asked }; } finally { off(); }
}
const textOf = (req) => `${req.title}
${req.message}`;

test('envOf resolves known tags and falls back to unmarked', () => {
  assert.equal(envOf({ environment: 'production' }).short, 'PROD');
  assert.equal(envOf({ environment: 'staging' }).short, 'STAGING');
  assert.equal(envOf({ environment: 'dev' }).short, 'DEV');
  assert.equal(envOf({ environment: '' }).short, '');
  assert.equal(envOf({}).short, '');
  assert.equal(envOf(null).short, '');
  assert.equal(envOf({ environment: 'nonsense' }).short, ''); // unknown → unmarked, never throws
});

test('tag matching is case-insensitive', () => {
  assert.equal(isProduction({ environment: 'PRODUCTION' }), true);
  assert.equal(isProduction({ environment: 'Production' }), true);
  assert.equal(isProduction({ environment: 'prod' }), false); // only the exact tag counts
});

test('non-production targets are never interrupted', async () => {
  for (const env of ['', 'dev', 'staging', undefined]) {
    const { result, asked } = withPrompt('anything', () => confirmProduction({ name: 'x', environment: env }, 'drop everything'));
    assert.equal(await result, true, `env=${env} should proceed`);
    assert.equal(asked.length, 0, `env=${env} must not prompt — over-prompting trains people to click through`);
  }
});

test('production requires the connection name typed exactly', async () => {
  const conn = { name: 'prod-db', environment: 'production' };
  const ask = (answer) => withPrompt(answer, () => confirmProduction(conn, 'apply 3 statements')).result;
  assert.equal(await ask('prod-db'), true);
  assert.equal(await ask('  prod-db  '), true, 'surrounding whitespace tolerated');
  assert.equal(await ask('wrong'), false);
  assert.equal(await ask(''), false);
  assert.equal(await ask('PROD-DB'), false, 'name match is exact, not case-folded');
});

test('the guard asks through the host, never through window.prompt', async () => {
  // The bug this replaced: Electron throws on window.prompt, so in the packaged
  // app the guard failed instead of asking. A window object with a prompt that
  // throws is what Electron effectively gives you.
  const conn = { name: 'prod-db', environment: 'production' };
  const prev = globalThis.window;
  globalThis.window = { prompt: () => { throw new Error('prompt() is and will not be supported'); } };
  try {
    assert.equal(await withPrompt('prod-db', () => confirmProduction(conn, 'apply 3 statements')).result, true);
  } finally { globalThis.window = prev; }
});

test('the typed-name requirement reaches the host, not just the comparison', async () => {
  // Without confirmWord the modal would accept any text on an OK click, and the
  // guard would be an OK button again.
  const conn = { name: 'prod-db', environment: 'production' };
  const { asked } = withPrompt('prod-db', () => confirmProduction(conn, 'apply 3 statements'));
  assert.equal(asked[0].confirmWord, 'prod-db');
  assert.equal(asked[0].danger, true);
});

test('cancelling the prompt refuses the action', async () => {
  const conn = { name: 'prod-db', environment: 'production' };
  assert.equal(await withPrompt(null, () => confirmProduction(conn, 'vacuum')).result, false);
});

test('with no host mounted the guard refuses rather than approving', async () => {
  // Fail closed: a missing host must never read as "the user said yes".
  const conn = { name: 'prod-db', environment: 'production' };
  assert.equal(await confirmProduction(conn, 'drop everything'), false);
});

test('the prompt states the connection and the action', () => {
  const conn = { name: 'prod-db', environment: 'production' };
  const { asked } = withPrompt('prod-db', () => confirmProduction(conn, 'run VACUUM on public.orders', 'This locks the table.'));
  const shown = textOf(asked[0]);
  assert.match(shown, /prod-db/);
  assert.match(shown, /PRODUCTION/);
  assert.match(shown, /run VACUUM on public\.orders/);
  assert.match(shown, /This locks the table\./);
});

test('ENVIRONMENTS is the single source of options', () => {
  assert.deepEqual(ENVIRONMENTS.map((e) => e.value), ['', 'dev', 'staging', 'production']);
});

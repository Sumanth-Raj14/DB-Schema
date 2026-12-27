// Project documentation makes countable claims — engines, lessons, concepts.
// Those numbers drift the moment somebody adds a feature and forgets the docs,
// and a README that undersells the tool is how "I only see a few" happens.
// These assertions compare the claims against the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES } from '../src/utils/engines.js';
import { lessons } from '../src/learn/lessons.js';
import { foundationLessons } from '../src/learn/lessonsFoundations.js';
import { advancedLessons } from '../src/learn/lessonsAdvanced.js';
import { concepts } from '../src/learn/concepts.js';
import { deepConcepts } from '../src/learn/conceptsDeep.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');

const lessonCount = lessons.length + foundationLessons.length + advancedLessons.length;
const conceptCount = concepts.length + deepConcepts.length;
const trackCount = new Set([...lessons, ...foundationLessons, ...advancedLessons].map((l) => l.track)).size;

/** Pull the number that precedes a phrase, e.g. "20 engines" → 20. */
function claimedBefore(text, phrase) {
  const at = text.indexOf(phrase);
  if (at < 0) return null;
  const before = text.slice(Math.max(0, at - 24), at);
  const digits = before.match(/(\d+)\D*$/);
  return digits ? Number(digits[1]) : null;
}

test('the README states the real engine count', () => {
  const claimed = claimedBefore(readme, ' engines');
  assert.ok(claimed !== null, 'the README should say how many engines are supported');
  assert.equal(claimed, ENGINES.length, `README claims ${claimed} engines, there are ${ENGINES.length}`);
});

test('the README states the real lesson and track counts', () => {
  assert.equal(claimedBefore(readme, ' auto-graded lessons'), lessonCount,
    `README lesson count is out of date (actual ${lessonCount})`);
  assert.equal(claimedBefore(readme, ' tracks'), trackCount,
    `README track count is out of date (actual ${trackCount})`);
});

test('the README states the real concept count', () => {
  assert.equal(claimedBefore(readme, ' concept explainers'), conceptCount,
    `README concept count is out of date (actual ${conceptCount})`);
});

test('the README describes the tool as a database workbench, not a PLC editor', () => {
  // It began as a PLC register editor; leading with that now misrepresents it.
  const firstLine = readme.split('\n')[0];
  assert.match(firstLine, /Database Workbench/i, `the title still reads: ${firstLine}`);
  // The PLC model must still be mentioned — it is a real, supported lane.
  assert.match(readme, /PLC/, 'the PLC lane should still be documented');
});

test('the two universal escape hatches are advertised', () => {
  for (const needle of ['ODBC', 'JDBC']) {
    assert.ok(readme.includes(needle), `the README never mentions ${needle}`);
  }
});

// The user guide's welcome badges state counts as fact. They were wrong: the
// banner claimed "17 Engines" long after the twentieth shipped, and claimed
// "37 Export Formats" three lines above a table headed "12 Export Formats".
//
// A number a human has to remember to update is a number that goes stale, and
// a wrong number in the first thing a new user reads costs more trust than the
// feature it undersells. So derive both from the source and fail here instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES } from '../src/utils/engines.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

const guide = read('src', 'components', 'UserGuide.jsx');

/** The integer inside a welcome badge, e.g. ">20 Engines<" -> 20. */
function badgeCount(label) {
  const re = new RegExp('>\\s*(\\d+)\\s+' + label + '\\s*<');
  const m = guide.match(re);
  assert.ok(m, `the guide no longer has a "N ${label}" badge`);
  return Number(m[1]);
}

test('the guide states the real engine count', () => {
  assert.equal(badgeCount('Engines'), ENGINES.length);
});

test('the guide states the real export-format count', () => {
  // Schema exporters live in two places. exportRowsToExcel is excluded: it
  // writes the rows of a table, not a representation of the schema.
  const utils = read('src', 'utils', 'exportUtils.js')
    .match(/export (?:const|function) export[A-Za-z0-9]+/g) || [];
  const formats = read('src', 'utils', 'formats', 'index.js')
    .match(/^export const export[A-Za-z0-9]+/gm) || [];

  const schemaExporters = utils.filter((s) => !s.endsWith('exportRowsToExcel'));
  const total = schemaExporters.length + formats.length;

  assert.ok(total > 30, `only found ${total} exporters — did the parse break?`);
  assert.equal(badgeCount('Export Formats'), total);
});

test('the guide states the real lesson and track counts', () => {
  // Written as prose ("81 lessons, ten tracks"), so check the number that is
  // actually a numeral and leave the spelled-out one alone.
  const lessonFiles = ['lessons.js', 'lessonsFoundations.js', 'lessonsAdvanced.js'];
  const ids = new Set();
  for (const f of lessonFiles) {
    for (const m of read('src', 'learn', f).matchAll(/^\s*id:\s*['"]([^'"]+)['"]/gm)) {
      ids.add(m[1]);
    }
  }
  const claimed = guide.match(/>(\d+) lessons,/);
  assert.ok(claimed, 'the guide no longer states a lesson count');
  assert.equal(Number(claimed[1]), ids.size,
    `the guide says ${claimed[1]} lessons; the curriculum has ${ids.size}`);
});

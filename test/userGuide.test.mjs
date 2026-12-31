// The guide is a promise about where things are. These keep it from drifting
// out of step with what the app actually has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lessons } from '../src/learn/lessons.js';
import { foundationLessons } from '../src/learn/lessonsFoundations.js';
import { advancedLessons } from '../src/learn/lessonsAdvanced.js';
import { ENGINES } from '../server/drivers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(join(ROOT, 'src', 'components', 'UserGuide.jsx'), 'utf8');
const ALL = [...lessons, ...foundationLessons, ...advancedLessons];

test('section numbers run 1..13 with no gaps or repeats', () => {
  const nums = [...guide.matchAll(/\/> (\d+)\. /g)].map((m) => Number(m[1]));
  assert.deepEqual(nums, Array.from({ length: nums.length }, (_, i) => i + 1),
    `section numbering is broken: ${nums.join(', ')}`);
  assert.ok(nums.length >= 13, 'the guide lost a section');
});

test('every anchor a quick link points at actually exists', () => {
  const links = [...guide.matchAll(/href="#(gs-[\w-]+)"/g)].map((m) => m[1]);
  const anchors = new Set([...guide.matchAll(/id="(gs-[\w-]+)"/g)].map((m) => m[1]));
  assert.ok(links.length > 0);
  for (const l of links) assert.ok(anchors.has(l), `quick link #${l} has no section`);
});

test('the guide names the lesson count the course actually has', () => {
  const claimed = /(\d+) lessons, ten tracks/.exec(guide);
  assert.ok(claimed, 'the Learn section should state the lesson count');
  assert.equal(Number(claimed[1]), ALL.length,
    `the guide claims ${claimed[1]} lessons but the course has ${ALL.length}`);
});

test('the guide states each track size correctly', () => {
  // Parsed without a regex: the escape sequences kept getting mangled on the way
  // into this file, and a silently-broken pattern would make the test vacuous.
  for (const track of ['Foundations', 'Beginner', 'Querying', 'Aggregation', 'Relationships', 'Design', 'Operations']) {
    const marker = '>' + track + '</span></td><td>';
    const at = guide.indexOf(marker);
    assert.ok(at > 0, `the track table is missing ${track}`);
    const rest = guide.slice(at + marker.length);
    const claimed = Number(rest.slice(0, rest.indexOf('<')));
    const actual = ALL.filter((l) => l.track === track).length;
    assert.equal(claimed, actual, `guide says ${track} has ${claimed} lessons, it has ${actual}`);
  }
});

test('every connectable engine is documented', () => {
  // The guide groups engines into families, so check the ones a user must be
  // told about by name — the two escape hatches especially.
  for (const needle of ['ODBC', 'JDBC', 'DuckDB', 'SQLite', 'Oracle', 'MongoDB']) {
    assert.ok(guide.includes(needle), `the guide never mentions ${needle}`);
  }
  assert.ok(ENGINES.jdbc, 'jdbc engine missing from the server');
  assert.ok(ENGINES.odbc, 'odbc engine missing from the server');
});

test('the JDBC section says what a JDBC connection needs', () => {
  const idx = guide.indexOf('ODBC or JDBC');
  assert.ok(idx > 0, 'no block comparing the two escape hatches');
  const block = guide.slice(idx, idx + 4000);
  for (const needle of ['jdbc:', 'Java runtime', '.jar']) {
    assert.ok(block.includes(needle), `the JDBC block never mentions ${needle}`);
  }
});

test('the guide covers what it once left out, and names buttons that exist', () => {
  for (const needle of ['Bookmark', 'Cloud discovery', 'Redis keys', 'MongoDB tools', 'Directory sign-in', 'Step through…',
    'Watch channels', 'Command-line console', 'Plug-ins', 'All schemas', 'Copy with headers', 'Show on map', 'Apply to database',
    'Server info', 'npm run lan', 'Tools &rarr; Share &amp; collaborate']) {
    assert.ok(guide.includes(needle), `the guide never mentions ${needle}`);
  }
  for (const gone of ['>Collaborate</span>', '>AI Help</span>', '>Docs</span> button']) {
    assert.ok(!guide.includes(gone), `the guide still points at ${gone}`);
  }
});

// The engine list is a promise: every engine the server can drive must be
// offerable in the UI, and every engine the UI offers must be drivable.
// A mismatch is silent — the option is simply absent, or picking it fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINES as CLIENT, ENGINE_GROUPS, chipCode } from '../src/utils/engines.js';
import { ENGINES as SERVER } from '../server/drivers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manager = readFileSync(join(ROOT, 'src', 'components', 'ConnectionManager.jsx'), 'utf8');

const clientTypes = CLIENT.map((e) => e.type);
const serverTypes = Object.keys(SERVER);

test('the client and server agree on every engine', () => {
  assert.deepEqual([...clientTypes].sort(), [...serverTypes].sort());
  assert.ok(clientTypes.length >= 20, `expected the full engine set, found ${clientTypes.length}`);
});

test('every engine appears in the connection form picker', () => {
  // The picker's groups used to be a second hand-written list of types, so an
  // engine added to the catalogue and not to that list was simply unreachable.
  // They are derived now, so this asserts the derived data rather than grepping
  // the source — and still fails if a group drops or duplicates an engine.
  const offered = ENGINE_GROUPS.flatMap((g) => g.types);
  const missing = clientTypes.filter((t) => !offered.includes(t));
  assert.deepEqual(missing, [], `these engines are supported but not offered: ${missing.join(', ')}`);
  assert.equal(offered.length, clientTypes.length, 'an engine is listed in more than one group');
  assert.ok(manager.includes('ENGINE_GROUPS.map'), 'the picker no longer renders the groups');
});

test('every engine has a chip code for its connection card', () => {
  // Also a hand-written map once: 160+ engines made it certain to fall behind,
  // so the code is derived and this checks the value every card would render.
  const blank = clientTypes.filter((t) => !chipCode(t)?.trim());
  assert.deepEqual(blank, [], `these engines would show a blank chip: ${blank.join(', ')}`);
  for (const t of clientTypes) {
    assert.ok(chipCode(t).length <= 5, `${t} chip "${chipCode(t)}" is too long for the card`);
    assert.match(chipCode(t), /^[A-Z0-9]+$/, `${t} chip "${chipCode(t)}" is not a plain code`);
  }
  // The known abbreviations must survive the derivation.
  assert.equal(chipCode('postgresql'), 'PG');
  assert.equal(chipCode('mysql'), 'MY');
  // ...and a new engine gets a readable one without anybody adding a line.
  assert.equal(chipCode('supabase'), 'SUPAB');
  assert.equal(chipCode('doris'), 'DORIS');       // not "APACH"
  assert.equal(chipCode('drill'), 'DRILL');
});

test('the two universal escape hatches are present', () => {
  // These are what make "every database" true rather than a slogan.
  assert.ok(clientTypes.includes('odbc'), 'ODBC missing');
  assert.ok(clientTypes.includes('jdbc'), 'JDBC missing');
  assert.equal(SERVER.odbc.kind, 'odbc');
  assert.equal(SERVER.jdbc.kind, 'jdbc');
});

test('every engine declares a label and a port', () => {
  for (const e of CLIENT) {
    assert.ok(e.label?.trim(), `${e.type} has no label`);
    assert.equal(typeof e.defaultPort, 'number', `${e.type} has no default port`);
  }
});

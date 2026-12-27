// Exporting and importing connection settings.
//
// One property matters more than all the others: a connections file must not
// contain passwords unless the person explicitly asked for that. These files
// get emailed and committed. The rest is about not silently overwriting a
// connection someone is using.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPORT_VERSION, SECRET_FIELDS, buildExport, parseImport,
  planImport, missingPaths, describePlan,
} from '../server/connectionPortability.js';

const ROW = {
  id: 3, name: 'prod', type: 'postgresql', host: 'db.internal', port: 5432,
  database: 'app', username: 'reader',
  password: 'ENC:secret', ssh_password: 'ENC:sshpw', ssl_key_password: 'ENC:keypw',
  ssl_mode: 'verify-full', ssl_ca: '/certs/ca.pem',
  created_at: '2026-01-01', updated_at: '2026-01-02',
};
const decrypt = (v) => String(v).replace(/^ENC:/, '');

/* ── the secrets ───────────────────────────────────────────────────────── */

test('by default NO secret leaves the app, in any form', () => {
  const doc = buildExport([ROW]);
  const text = JSON.stringify(doc);
  assert.equal(doc.containsSecrets, false);
  for (const f of SECRET_FIELDS) {
    assert.equal(doc.connections[0][f], undefined, `${f} was exported`);
  }
  // Not even the ciphertext: it is still a credential, just an inconvenient one.
  assert.ok(!text.includes('ENC:'), 'encrypted secret values leaked into the file');
  // No secret VALUE appears anywhere. The field NAMES do appear, in
  // secretsOmitted, and that is the point of them.
  for (const v of ['secret', 'sshpw', 'keypw']) {
    assert.ok(!doc.connections.some((c) => JSON.stringify(c).includes(v)), `the value "${v}" leaked`);
  }
});

test('the omitted secrets are NAMED, so the other side knows what to ask for', () => {
  // Silently dropping them means the import looks clean and then fails at
  // connect time with an authentication error that explains nothing.
  const doc = buildExport([ROW]);
  assert.deepEqual(doc.secretsOmitted.sort(), ['password', 'ssh_password', 'ssl_key_password']);
  assert.match(doc.note, /must be re-entered/);
});

test('a connection with no secrets stored reports none omitted', () => {
  const doc = buildExport([{ name: 'local', type: 'sqlite', filepath: '/tmp/a.db' }]);
  assert.deepEqual(doc.secretsOmitted, []);
  assert.equal(doc.note, '');
});

test('including secrets is opt-in and marks the file loudly', () => {
  const doc = buildExport([ROW], { includeSecrets: true, decrypt });
  assert.equal(doc.containsSecrets, true);
  assert.equal(doc.connections[0].password, 'secret', 'decrypted, not ciphertext');
  assert.match(doc.warning, /PLAIN TEXT/);
  assert.equal(doc.secretsOmitted, undefined);
});

test('exporting secrets without a way to decrypt them is refused', () => {
  // Otherwise the file would contain ciphertext labelled as a password, which
  // is worse than either alternative: useless AND still sensitive.
  assert.throws(() => buildExport([ROW], { includeSecrets: true }), /needs a decrypt function/);
});

test('local ids and timestamps are not exported', () => {
  const c = buildExport([ROW]).connections[0];
  assert.equal(c.id, undefined);
  assert.equal(c.created_at, undefined);
  assert.equal(c.updated_at, undefined);
  assert.equal(c.name, 'prod', 'but the real settings are');
  assert.equal(c.ssl_mode, 'verify-full');
});

test('empty and zero values are dropped to keep the file readable', () => {
  const c = buildExport([{ name: 'a', type: 'sqlite', host: '', port: 0, filepath: '/a.db' }]).connections[0];
  assert.deepEqual(Object.keys(c).sort(), ['filepath', 'name', 'type']);
});

/* ── reading one back ──────────────────────────────────────────────────── */

test('a file this app wrote reads back', () => {
  const doc = buildExport([ROW]);
  const r = parseImport(JSON.stringify(doc));
  assert.equal(r.ok, true);
  assert.equal(r.connections.length, 1);
  assert.equal(r.connections[0].name, 'prod');
});

test('an object is accepted as well as text', () => {
  assert.equal(parseImport(buildExport([ROW])).ok, true);
});

test('anything that is not one of our exports is refused clearly', () => {
  assert.match(parseImport('not json').error, /not a JSON file/);
  assert.match(parseImport('{"a":1}').error, /not a connection export/);
  assert.match(parseImport(null).error, /does not contain a connection export/);
  assert.match(parseImport('[1,2]').error, /not a connection export/);
});

test('a file from a newer version is refused rather than half-read', () => {
  // Importing a connection whose unknown fields were dropped produces something
  // that fails to connect for a reason nobody can see.
  const doc = { ...buildExport([ROW]), version: EXPORT_VERSION + 1 };
  assert.match(parseImport(doc).error, /newer version/);
});

test('a connection missing a name or type is caught, with its position', () => {
  const doc = buildExport([ROW]);
  doc.connections.push({ type: 'mysql' });
  assert.match(parseImport(doc).error, /Connection #2 .* no name or no type/);
});

test('the import knows whether the file it read holds secrets', () => {
  assert.equal(parseImport(buildExport([ROW])).containsSecrets, false);
  assert.equal(parseImport(buildExport([ROW], { includeSecrets: true, decrypt })).containsSecrets, true);
});

/* ── planning the import ───────────────────────────────────────────────── */

const EXISTING = [{ name: 'prod' }, { name: 'staging' }];

test('a new name is simply added', () => {
  const plan = planImport([{ name: 'dev', type: 'postgresql' }], EXISTING);
  assert.deepEqual(plan.map((p) => p.action), ['create']);
});

test('a clashing name is renamed rather than silently overwriting', () => {
  // Overwriting a connection someone is using is the failure people do not
  // forgive, so it is never the default.
  const plan = planImport([{ name: 'prod', type: 'postgresql' }], EXISTING);
  assert.equal(plan[0].action, 'create');
  assert.equal(plan[0].name, 'prod (2)');
  assert.equal(plan[0].renamedFrom, 'prod');
  assert.equal(plan[0].connection.name, 'prod (2)', 'the payload carries the new name too');
});

test('renaming skips a suffix that is itself already taken', () => {
  // Counting existing copies is not enough: "prod (2)" may already exist.
  const plan = planImport([{ name: 'prod', type: 'x' }], [{ name: 'prod' }, { name: 'prod (2)' }]);
  assert.equal(plan[0].name, 'prod (3)');
});

test('two imports of the same name do not collide with each other', () => {
  const plan = planImport([{ name: 'prod', type: 'x' }, { name: 'prod', type: 'x' }], EXISTING);
  assert.deepEqual(plan.map((p) => p.name), ['prod (2)', 'prod (3)']);
});

test('skip and overwrite are available when asked for explicitly', () => {
  assert.equal(planImport([{ name: 'prod', type: 'x' }], EXISTING, { onConflict: 'skip' })[0].action, 'skip');
  assert.equal(planImport([{ name: 'prod', type: 'x' }], EXISTING, { onConflict: 'overwrite' })[0].action, 'overwrite');
});

test('name matching is case-insensitive', () => {
  assert.equal(planImport([{ name: 'PROD', type: 'x' }], EXISTING)[0].renamedFrom, 'PROD');
});

test('an empty import plans nothing', () => {
  assert.deepEqual(planImport([], EXISTING), []);
  assert.deepEqual(planImport(null, null), []);
});

/* ── files that came from someone else's machine ───────────────────────── */

test('paths that do not exist here are reported before the first connect', () => {
  // A SQLite file or a CA certificate from another laptop is the commonest
  // reason an imported connection does not work, and the connect-time error
  // names neither the file nor the import.
  const exists = (p) => p === '/here/ok.db';
  const missing = missingPaths([
    { name: 'a', filepath: '/here/ok.db' },
    { name: 'b', filepath: '/their/laptop.db', ssl_ca: '/their/ca.pem' },
  ], exists);
  assert.equal(missing.length, 2);
  assert.deepEqual(missing.map((m) => m.field).sort(), ['filepath', 'ssl_ca']);
  assert.equal(missing[0].connection, 'b');
});

test('a jar list is checked entry by entry', () => {
  const missing = missingPaths([{ name: 'j', jdbc_jars: '/a.jar;/b.jar' }], (p) => p === '/a.jar');
  assert.equal(missing.length, 1);
  assert.equal(missing[0].path, '/b.jar');
});

test('a connection with no paths reports nothing', () => {
  assert.deepEqual(missingPaths([{ name: 'a', host: 'x' }], () => false), []);
  assert.deepEqual(missingPaths([], () => false), []);
});

/* ── the sentence ──────────────────────────────────────────────────────── */

test('the plan is summarised before anything is written', () => {
  const plan = planImport(
    [{ name: 'new', type: 'x' }, { name: 'prod', type: 'x' }, { name: 'staging', type: 'x' }],
    EXISTING, { onConflict: 'rename' },
  );
  const s = describePlan(plan);
  assert.match(s, /3 to add/);
  assert.match(s, /2 renamed to avoid a clash/);
  assert.equal(describePlan([]), 'nothing to import');
});

// The MongoDB workbench helpers: nested edits, validators, pipelines.
//
// These build command documents; the live script proves the server accepts
// them. Here the focus is the safety boundaries — a field path is never a place
// to interpolate, $unset and $set-to-null are different, and a stage typo is
// caught before it reaches the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePath, getPath, validatePath, buildUpdate, buildUpdates,
  buildJsonSchema, collModValidator, buildPipeline, cappedPipeline,
} from '../server/mongoTools.js';

/* ── paths ─────────────────────────────────────────────────────────────── */

test('a dotted path keeps array indices as numbers', () => {
  assert.deepEqual(parsePath('a.b.0.c'), ['a', 'b', 0, 'c']);
  assert.deepEqual(parsePath('name'), ['name']);
  assert.deepEqual(parsePath(''), []);
});

test('getPath reads deep, and returns undefined for a missing branch', () => {
  const doc = { a: { b: [{ c: 42 }] } };
  assert.equal(getPath(doc, 'a.b.0.c'), 42);
  assert.equal(getPath(doc, 'a.b.1.c'), undefined);
  assert.equal(getPath(doc, 'a.x.y'), undefined);
});

test('a path starting with $ is refused — it is an operator, not a field', () => {
  assert.equal(validatePath('$set').ok, false);
  assert.match(validatePath('a.$where').error, /cannot start with "\$"/);
  assert.equal(validatePath('a\0b').ok, false);
  assert.equal(validatePath('').ok, false);
  assert.equal(validatePath('a.b.0.c').ok, true);
});

/* ── nested edits ──────────────────────────────────────────────────────── */

test('setting a deep field produces a dotted $set', () => {
  assert.deepEqual(buildUpdate('items.0.qty', 5), { op: 'set', update: { $set: { 'items.0.qty': 5 } } });
});

test('clearing a field is $unset, NOT $set to null', () => {
  // Absent and present-and-null are different in Mongo; a document editor that
  // conflated them would silently change the document's shape.
  assert.deepEqual(buildUpdate('nickname'), { op: 'unset', update: { $unset: { nickname: '' } } });
  assert.deepEqual(buildUpdate('nickname', undefined).update, { $unset: { nickname: '' } });
  // Setting to an explicit null is still a $set — that is a deliberate value.
  assert.deepEqual(buildUpdate('nickname', null), { op: 'set', update: { $set: { nickname: null } } });
});

test('a bad path throws before it can reach the update', () => {
  assert.throws(() => buildUpdate('$set', 1), /cannot start with/);
});

test('several edits combine into one update with $set and $unset', () => {
  const u = buildUpdates([
    { path: 'a', value: 1 },
    { path: 'b.c', value: 'x' },
    { path: 'old', remove: true },
    { path: 'gone', value: undefined },
  ]);
  assert.deepEqual(u, { $set: { a: 1, 'b.c': 'x' }, $unset: { old: '', gone: '' } });
});

test('a combined update with only sets has no $unset key', () => {
  assert.deepEqual(buildUpdates([{ path: 'a', value: 1 }]), { $set: { a: 1 } });
});

/* ── $jsonSchema ───────────────────────────────────────────────────────── */

test('a field spec becomes a $jsonSchema validator', () => {
  const v = buildJsonSchema([
    { name: 'email', type: 'string', required: true, pattern: '^.+@.+$' },
    { name: 'age', type: 'int', min: 0, max: 150 },
    { name: 'role', type: 'string', enum: ['admin', 'user'] },
  ]);
  assert.equal(v.$jsonSchema.bsonType, 'object');
  assert.deepEqual(v.$jsonSchema.required, ['email']);
  assert.equal(v.$jsonSchema.properties.email.pattern, '^.+@.+$');
  assert.equal(v.$jsonSchema.properties.age.minimum, 0);
  assert.equal(v.$jsonSchema.properties.age.maximum, 150);
  assert.deepEqual(v.$jsonSchema.properties.role.enum, ['admin', 'user']);
});

test('an unknown BSON type is refused', () => {
  assert.throws(() => buildJsonSchema([{ name: 'x', type: 'varchar' }]), /not a BSON type/);
  assert.doesNotThrow(() => buildJsonSchema([{ name: 'x', type: 'int' }]), 'a real BSON type is fine');
});

test('a bad pattern is caught at build time, not by the server later', () => {
  assert.throws(() => buildJsonSchema([{ name: 'x', type: 'string', pattern: '[unclosed' }]), /not a valid regex/);
});

test('a field name starting with $ is refused', () => {
  assert.throws(() => buildJsonSchema([{ name: '$evil', type: 'string' }]), /cannot start with/);
  assert.throws(() => buildJsonSchema([{ type: 'string' }]), /needs a name/);
});

test('locking the shape is opt-in', () => {
  // additionalProperties:false is a strong statement and must not be the
  // default, or adding a validator would reject documents with extra fields.
  assert.equal(buildJsonSchema([{ name: 'a', type: 'int' }]).$jsonSchema.additionalProperties, undefined);
  assert.equal(buildJsonSchema([{ name: 'a', type: 'int' }], { additionalProperties: false }).$jsonSchema.additionalProperties, false);
});

test('collMod defaults to strict but moderate is available', () => {
  const strict = collModValidator('users', { $jsonSchema: {} });
  assert.equal(strict.collMod, 'users');
  assert.equal(strict.validationLevel, 'strict');
  assert.equal(strict.validationAction, 'error');
  assert.equal(collModValidator('users', {}, { level: 'moderate' }).validationLevel, 'moderate');
});

/* ── aggregation ───────────────────────────────────────────────────────── */

test('stages assemble into a pipeline', () => {
  const p = buildPipeline([
    { op: '$match', spec: { active: true } },
    { op: '$group', spec: { _id: '$country', n: { $sum: 1 } } },
    { op: '$sort', spec: { n: -1 } },
  ]);
  assert.deepEqual(p, [
    { $match: { active: true } },
    { $group: { _id: '$country', n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);
});

test('a typo in a stage operator is a clear error', () => {
  // Otherwise it reaches the server as an unrecognised field and the message
  // is about anything but the typo.
  assert.throws(() => buildPipeline([{ op: '$mtach', spec: {} }]), /not a supported pipeline stage/);
});

test('$limit and $skip take a checked number', () => {
  assert.deepEqual(buildPipeline([{ op: '$limit', spec: '25' }]), [{ $limit: 25 }]);
  assert.throws(() => buildPipeline([{ op: '$limit', spec: -1 }]), /non-negative/);
  assert.throws(() => buildPipeline([{ op: '$skip', spec: 'x' }]), /non-negative/);
});

test('a blank stage row is skipped', () => {
  assert.deepEqual(buildPipeline([{ op: '', spec: {} }, { op: '$match', spec: { a: 1 } }]), [{ $match: { a: 1 } }]);
});

test('cappedPipeline appends a limit unless the pipeline already bounds itself', () => {
  // An aggregation with no $limit can stream a whole collection into the UI.
  const capped = cappedPipeline([{ op: '$match', spec: {} }], 500);
  assert.deepEqual(capped[capped.length - 1], { $limit: 500 });
  // Already ends in $limit → left alone.
  const bounded = cappedPipeline([{ op: '$limit', spec: 10 }], 500);
  assert.deepEqual(bounded, [{ $limit: 10 }]);
  // Ends in $count → also bounded (returns one number).
  const counted = cappedPipeline([{ op: '$count', spec: 'n' }], 500);
  assert.deepEqual(counted, [{ $count: 'n' }]);
});

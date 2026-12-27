import test from 'node:test';
import assert from 'node:assert/strict';
import {
  setTableDescription,
  setColumnDescription,
  clearDescription,
} from '../src/utils/descriptions.js';

const empty = { tables: {} };

test('set + clear table description round-trips and prunes', () => {
  const ov = setTableDescription(empty, 'users', 'people');
  assert.equal(ov.tables.users.description, 'people');
  const cleared = clearDescription(ov, 'users');
  assert.deepEqual(cleared, { tables: {} });
  assert.notEqual(cleared, ov); // new object when it changed
});

test('clear column keeps sibling entries', () => {
  let ov = setColumnDescription(empty, 'users', 'id', 'pk');
  ov = setColumnDescription(ov, 'users', 'email', 'login');
  ov = setTableDescription(ov, 'users', 'people');
  const cleared = clearDescription(ov, 'users', 'id');
  assert.equal(cleared.tables.users.columns.id, undefined);
  assert.equal(cleared.tables.users.columns.email, 'login');
  assert.equal(cleared.tables.users.description, 'people');
});

test('clear is a same-object no-op when nothing stored', () => {
  assert.equal(clearDescription(empty, 'users'), empty);
  const ov = setColumnDescription(empty, 'users', 'id', 'pk');
  assert.equal(clearDescription(ov, 'users'), ov); // no table description to clear
  assert.equal(clearDescription(ov, 'users', 'nope'), ov);
});

test('empty-string description is kept, not pruned as empty', () => {
  const ov = setTableDescription(empty, 'users', '');
  const cleared = clearDescription(ov, 'users', 'someCol');
  assert.equal(cleared, ov); // column absent → no-op, '' description survives
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyScore, filterCommands } from '../src/utils/commandFilter.js';

const cmds = [
  { id: 'a', label: 'Go to Diagram', hint: 'tab erd' },
  { id: 'b', label: 'Validate Schema & Health', hint: 'health score lint' },
  { id: 'c', label: 'Go to table: Users', hint: 'users table' },
  { id: 'd', label: 'Toggle Light / Dark Theme', hint: 'appearance' },
];

test('empty query returns all commands unchanged', () => {
  assert.equal(filterCommands(cmds, '').length, 4);
  assert.equal(filterCommands(cmds, '   ').length, 4);
});

test('prefix match ranks highest', () => {
  const r = filterCommands(cmds, 'go to');
  assert.match(r[0].label, /^Go to/);
});

test('subsequence match works (non-contiguous)', () => {
  // "diag" is a substring of "Diagram"
  const r = filterCommands(cmds, 'diag');
  assert.equal(r[0].id, 'a');
});

test('matches against hint text', () => {
  const r = filterCommands(cmds, 'erd');
  assert.ok(r.some((c) => c.id === 'a'));
});

test('no match returns empty', () => {
  assert.equal(filterCommands(cmds, 'zzzzz').length, 0);
});

test('fuzzyScore: prefix > substring > none', () => {
  assert.ok(fuzzyScore('Validate', 'val') > fuzzyScore('Validate', 'date'));
  assert.equal(fuzzyScore('Validate', 'xyz'), 0);
});

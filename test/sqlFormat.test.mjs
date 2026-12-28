import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatSql } from '../src/utils/sqlFormat.js';

test('formats a simple SELECT onto clause lines with an indented select-list', () => {
  const out = formatSql('select id, name from users');
  assert.equal(out, 'SELECT\n  id,\n  name\nFROM users');
});

test('breaks JOIN / ON / WHERE / ORDER BY onto their own lines', () => {
  const out = formatSql('select a from t1 join t2 on t1.id=t2.id where x=1 order by a');
  const lines = out.split('\n');
  assert.ok(lines.some((l) => /^FROM t1$/.test(l)));
  assert.ok(lines.some((l) => /^JOIN t2$/.test(l)));
  assert.ok(lines.some((l) => /^ON /.test(l)));
  assert.ok(lines.some((l) => /^WHERE /.test(l)));
  assert.ok(lines.some((l) => /^ORDER BY /.test(l)));
});

test('uppercases reserved keywords but leaves identifiers alone', () => {
  const out = formatSql('select name from customers where status = 1');
  assert.match(out, /^SELECT/);
  assert.match(out, /\bFROM customers\b/);
  assert.match(out, /\bWHERE status = 1\b/); // "status"/"name" are identifiers, not upcased
});

test('preserves string literals exactly — a keyword inside a literal is not reflowed', () => {
  const out = formatSql("select * from t where label = 'total FROM orders WHERE x'");
  assert.ok(out.includes("'total FROM orders WHERE x'"), out);
  // The literal must remain a single contiguous token (no newline injected inside).
  assert.ok(!/'total\s*\n/.test(out));
});

test('preserves doubled single-quote escapes inside literals', () => {
  const out = formatSql("select 'it''s fine' as note from t");
  assert.ok(out.includes("'it''s fine'"), out);
});

test('does not corrupt numeric literals (masking uses non-digit sentinels)', () => {
  const out = formatSql('select * from t limit 100 offset 25');
  assert.match(out, /LIMIT 100/);
  assert.match(out, /OFFSET 25/);
});

test('a line comment keeps following SQL off the comment line', () => {
  const out = formatSql('select * from orders -- keep FROM here\nwhere total > 50');
  assert.ok(out.includes('-- keep FROM here'));
  // WHERE must not be swallowed onto the comment line.
  assert.match(out, /--[^\n]*\n[\s\S]*WHERE/);
});

test('preserves quoted identifiers verbatim', () => {
  const out = formatSql('select "Select", "From" from "Group"');
  assert.ok(out.includes('"Select"'));
  assert.ok(out.includes('"From"'));
  assert.ok(out.includes('"Group"'));
});

test('is idempotent — formatting formatted SQL yields the same text', () => {
  const inputs = [
    'select id, name, email from users where active = 1 and age > 21 order by name limit 10',
    "select * from t where note = 'a, b, FROM' /* block FROM comment */ and x = 2",
    'select a from t1 left join t2 on t1.id = t2.fk where t2.x is not null',
  ];
  for (const src of inputs) {
    const once = formatSql(src);
    const twice = formatSql(once);
    assert.equal(twice, once, `not idempotent for: ${src}`);
  }
});

test('splits multiple boolean predicates onto indented AND/OR lines', () => {
  const out = formatSql('select * from t where a = 1 and b = 2 or c = 3');
  const lines = out.split('\n');
  assert.ok(lines.some((l) => /^ {2}AND b = 2$/.test(l)), out);
  assert.ok(lines.some((l) => /^ {2}OR c = 3$/.test(l)), out);
});

test('handles empty / whitespace input', () => {
  assert.equal(formatSql(''), '');
  assert.equal(formatSql('   \n  '), '');
  assert.equal(formatSql(null), '');
  assert.equal(formatSql(undefined), '');
});

test('SQL Server names in brackets keep their words, array positions are left alone', () => {
  assert.equal(formatSql('select t.[order by], [Group By] from [my from] t where x[1] = 2 and y = 3'),
    'SELECT\n  t.[order by],\n  [Group By]\nFROM [my from] t\nWHERE x[1] = 2\n  AND y = 3');
});

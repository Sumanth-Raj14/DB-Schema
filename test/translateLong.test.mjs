import { test } from 'node:test';
import assert from 'node:assert/strict';
import { READ, WRITE, translateAny } from '../server/translateOther.js';

// The server translates in its own process, so no text may keep it busy: time has to grow with the length, not with its square.
const N = 90_000, nest = (a, m, b) => a.repeat(N / 3) + m + b.repeat(N / 3), rep = (s) => s.repeat(N / s.length);
const texts = {
  'brackets inside each other': nest('(', '1', ')'), 'lists inside each other': nest('[', '1', ']'), 'many spaces': `x${' '.repeat(N)}y`, 'open quotes': rep('"\\'), 'many minus signs': '-'.repeat(N),
  'one name many times': `SELECT ${rep('a, ')}a FROM t`, 'open comments': rep('/* '), 'many wildcards': `{"index":"t","query":{"wildcard":{"s":"${rep('*a')}"}}}`,
};
test('a long or deeply nested text is translated or refused in seconds, never thrown', () => {
  const columns = [['a', 'int', 't'], ['s', 'text', 't']], sql = { dialect: 'postgresql' };
  for (const [what, text] of Object.entries(texts)) for (const [from, to] of [...Object.keys(READ).map((language) => [{ language }, sql]), ...Object.keys(WRITE).map((language) => [sql, { language }])]) {
    const start = performance.now(), r = translateAny(text, from, to, { columns }), took = performance.now() - start;
    assert.equal(typeof (r.success ? r.sql : r.error), 'string');
    assert.doesNotMatch(r.error ?? '', /call stack/);
    assert.ok(took < 8000, `${what}, ${from.language ?? 'SQL'} to ${to.language ?? 'SQL'}: ${Math.round(took)} ms`);
  }
});

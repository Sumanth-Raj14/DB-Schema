// Generating a string that matches a pattern.
//
// This module has a property that can be checked against the real thing: every
// value it generates must be ACCEPTED by the JavaScript RegExp built from the
// same pattern. So most of these tests generate many values across many seeds
// and assert the real engine matches every one — the strongest check available.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePattern, fromRegex, canGenerate } from '../src/utils/regexGen.js';

/** A small deterministic RNG, so a failure is reproducible rather than flaky. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    // Mulberry32.
    s |= 0; s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generate `n` values for a pattern across seeds; assert every one matches. */
function assertAllMatch(pattern, n = 40) {
  const compiled = compilePattern(pattern);
  const src = pattern.replace(/^\/(.*)\/[a-z]*$/s, '$1');
  const re = new RegExp(`^(?:${src})$`);
  const samples = [];
  for (let seed = 1; seed <= n; seed++) {
    const v = compiled.generate(seeded(seed));
    assert.ok(re.test(v), `"${v}" does not match /${src}/ (seed ${seed})`);
    samples.push(v);
  }
  return samples;
}

/* ── the whole point: output matches the source regex ──────────────────── */

test('every generated value matches its pattern', () => {
  // A broad sweep. If any of these produced a non-matching value the compile
  // step throws, so reaching the assert already means they all matched — the
  // loop is here to exercise many shapes across many seeds.
  for (const p of [
    'abc',
    '[a-z]{5}',
    '[A-Z]{3}-\\d{4}',
    '\\d{3}-\\d{2}-\\d{4}',
    '(cat|dog|fish)',
    'a+b*c?',
    '[0-9a-fA-F]{8}',
    'ORD-\\d{6}',
    '(\\+\\d{1,3} )?\\d{3}-\\d{4}',
    '[^0-9]{4}',
    'v\\d+\\.\\d+\\.\\d+',
    '(ab){2,4}',
    '\\w{3,10}@\\w{3,8}\\.(com|org|net)',
  ]) {
    assertAllMatch(p);
  }
});

test('a real UK-postcode-ish pattern generates matching values', () => {
  const samples = assertAllMatch('[A-Z]{1,2}\\d[A-Z\\d]? \\d[A-Z]{2}');
  assert.ok(samples.some((s) => s.includes(' ')), 'the space is present');
});

/* ── quantifiers hit their exact bounds ────────────────────────────────── */

test('{n} produces exactly n', () => {
  for (let seed = 1; seed <= 20; seed++) {
    assert.equal(compilePattern('[a-z]{5}').generate(seeded(seed)).length, 5);
  }
});

test('{n,m} stays within the bounds', () => {
  const c = compilePattern('a{2,4}');
  for (let seed = 1; seed <= 30; seed++) {
    const len = c.generate(seeded(seed)).length;
    assert.ok(len >= 2 && len <= 4, `length ${len} out of [2,4]`);
  }
});

test('? produces zero or one', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 30; seed++) seen.add(compilePattern('ab?c').generate(seeded(seed)));
  assert.deepEqual([...seen].sort(), ['abc', 'ac'], 'both the present and absent forms appear');
});

test('+ produces at least one', () => {
  for (let seed = 1; seed <= 30; seed++) {
    assert.ok(compilePattern('a+').generate(seeded(seed)).length >= 1);
  }
});

test('* can produce zero', () => {
  const lengths = new Set();
  for (let seed = 1; seed <= 40; seed++) lengths.add(compilePattern('xa*y').generate(seeded(seed)).length);
  assert.ok(Math.min(...lengths) === 2, 'the empty repetition (just "xy") occurs');
});

/* ── classes ───────────────────────────────────────────────────────────── */

test('a negated class never emits an excluded character', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const v = compilePattern('[^0-9]{6}').generate(seeded(seed));
    assert.ok(!/[0-9]/.test(v), `"${v}" contains a digit`);
  }
});

test('a shorthand class matches its meaning', () => {
  for (let seed = 1; seed <= 20; seed++) {
    assert.match(compilePattern('\\d{4}').generate(seeded(seed)), /^\d{4}$/);
    assert.match(compilePattern('\\w{4}').generate(seeded(seed)), /^\w{4}$/);
  }
});

test('an empty class matches nothing and is refused, as in JavaScript', () => {
  // JS treats `[]` as an empty class (never matches), not — as POSIX does — a
  // literal ]. Following JS, because output is validated against JS RegExp.
  assert.equal(canGenerate('[]').ok, false);
  assert.match(canGenerate('[]').error, /matches nothing/);
});

test('a - at the class edge is a literal hyphen', () => {
  assertAllMatch('[a-]{2}');
});

/* ── alternation and groups ────────────────────────────────────────────── */

test('alternation picks one branch', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) seen.add(compilePattern('(red|green|blue)').generate(seeded(seed)));
  assert.ok(seen.size >= 2, 'more than one branch is reached across seeds');
  for (const v of seen) assert.ok(['red', 'green', 'blue'].includes(v));
});

test('a non-capturing group works like a capturing one for generation', () => {
  assertAllMatch('(?:ab)+');
});

test('alternation inside a group', () => {
  assertAllMatch('pre-(a|b|c)-post');
});

/* ── escapes and anchors ───────────────────────────────────────────────── */

test('an escaped metacharacter is a literal', () => {
  assert.equal(compilePattern('a\\.b').generate(seeded(1)), 'a.b');
  assert.equal(compilePattern('\\$\\d{2}').generate(seeded(1)).charAt(0), '$');
  assertAllMatch('\\(\\d{3}\\) \\d{3}-\\d{4}');
});

test('anchors add no characters', () => {
  assert.equal(compilePattern('^abc$').generate(seeded(1)), 'abc');
});

test('a leading and trailing slash with flags is stripped', () => {
  assert.equal(compilePattern('/abc/i').generate(seeded(1)), 'abc');
});

/* ── reproducibility ───────────────────────────────────────────────────── */

test('the same seed gives the same value', () => {
  const a = compilePattern('[a-z]{8}').generate(seeded(42));
  const b = compilePattern('[a-z]{8}').generate(seeded(42));
  assert.equal(a, b);
});

test('a compiled pattern is reusable across many values', () => {
  const c = compilePattern('\\d{3}');
  const values = Array.from({ length: 5 }, (_, i) => c.generate(seeded(i + 1)));
  assert.equal(values.length, 5);
  values.forEach((v) => assert.match(v, /^\d{3}$/));
});

/* ── the things it refuses ─────────────────────────────────────────────── */

test('unsupported features are refused, not mis-generated', () => {
  // A generator that quietly ignored a look-ahead would produce strings the
  // real regex rejects — worse than admitting it cannot.
  assert.equal(canGenerate('(?=foo)').ok, false);
  assert.match(canGenerate('(?=foo)').error, /Look-around/);
  assert.equal(canGenerate('(a)\\1').ok, false);
  assert.match(canGenerate('(a)\\1').error, /Back-references/);
  assert.equal(canGenerate('(?<name>x)').ok, false);
});

test('malformed patterns are reported clearly', () => {
  assert.equal(canGenerate('[a-z').ok, false);
  assert.equal(canGenerate('(ab').ok, false);
  assert.equal(canGenerate('*abc').ok, false);
  assert.match(canGenerate('*abc').error, /Nothing for/);
  assert.equal(canGenerate('a{3,1}').ok, false);
});

test('a valid pattern reports that it can be generated', () => {
  assert.equal(canGenerate('[A-Z]{2}\\d{4}').ok, true);
  assert.equal(canGenerate('').ok, true, 'the empty pattern generates the empty string');
});

test('fromRegex is the one-shot form', () => {
  assert.match(fromRegex('\\d{5}', seeded(1)), /^\d{5}$/);
});

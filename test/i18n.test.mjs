import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { findText, isTranslated, keyOf, translateSource } from '../src/utils/translateSource.mjs';

const keysOf = (code) => findText(code).map((f) => keyOf(f.key));

test('X1 only words written in the source are marked, never values, code or option values', () => {
  assert.deepEqual(keysOf(`const a = <p title="Close it">Hi there {name} <b>{busy ? 'Saving…' : \`Saved \${n} row\${n === 1 ? '' : 's'}\`}</b></p>`), ['Close it', 'Hi there', 'Saving…', 'Saved {0} row{1}']);
  assert.deepEqual(keysOf(`const a = <><code>SELECT all</code><option>Left join</option><option value="l">Left join</option><i className="big box" id="some id">{fn('not this')}{x === 'nor this' && y}</i></>`), ['Left join']);
  assert.deepEqual(keysOf("toast(`Added \"${x}\"`); log('no'); const T = [{ label: 'SQL Editor', id: 'a b' }]; toast('kebab-case'); api.save({ title: 'Kept as is' })"), ['Added "{0}"', 'SQL Editor']);
  assert.deepEqual(keysOf("const EVENT_NAMES = { open: 'Form opened' }; const ROWS = [['entity', 'Entity', 'Table names only']]; const f = ({ title = 'Are you sure?' }) => title; const r = { error: x || 'Query failed' }; confirm('Go on?')"), ['Form opened', 'Entity', 'Table names only', 'Are you sure?', 'Query failed', 'Go on?']);
  assert.deepEqual(keysOf("const s = { body: 'SELECT ${column} FROM t', text: 'customers', error: code }; const CITY_LIST = { a: 'New York' }"), [], 'data under the same names');
  assert.deepEqual(['/contexts/SchemaContext.jsx', '/utils/engineCatalog.js', '/components/UserGuide.jsx', '/utils/dialogs.js', '/App.jsx'].map(isTranslated), [false, false, false, true, true]);
  assert.deepEqual(keysOf('const a = <p>Don&apos;t\n   stop</p>'), ["Don't stop"]);
});

test('X1 the wrapped source still says the same in English, spaces included', async () => {
  const { code } = translateSource("const f = (n, x) => `${n} row${n === 1 ? '' : 's'} in ${x}`; const o = { label: `Found ${`${2} tables`} in ${'a'} `, title: 'Say \"it\"' }; export default o;", 'a.jsx', 'data:text/javascript,export const plural = 0; export const t = (k, ...a) => k.replace(/\\{(\\d)\\}/g, (_, i) => a[i])');
  const { default: o } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  assert.deepEqual(o, { label: 'Found 2 tables in a ', title: 'Say "it"' });
});

const LANGS = ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pl', 'ru', 'uk'];
const keys = new Set(readdirSync('src', { recursive: true }).filter((f) => isTranslated(`/${f.replaceAll('\\', '/')}`))
  .flatMap((f) => findText(readFileSync(`src/${f}`, 'utf8'), f).map((x) => keyOf(x.key))));
const SCRIPT = { ja: /[\u3040-\u30ff\u4e00-\u9fff]/, ko: /[\uac00-\ud7af]/, ru: /[а-яё]/i, uk: /[а-яіїєґ]/i };

for (const lang of LANGS) {
  test(`X1 ${lang}: every text is translated and keeps its values`, () => {
    const words = JSON.parse(readFileSync(`src/locales/${lang}.json`, 'utf8'));
    const missing = [...keys].filter((k) => !words[k]?.trim());
    assert.deepEqual(missing, [], `add these to src/locales/${lang}.json`);
    const wrong = [...keys].filter((k) => {
      const have = [...words[k].matchAll(/\{\d\}/g)].map((m) => m[0]);
      // "row{1}" is an English plural s, which another language does without.
      const need = [...k.matchAll(/(\p{L}?)(\{\d\})/gu)].filter((m) => !m[1]).map((m) => m[2]);
      return need.some((p) => !have.includes(p)) || have.some((p) => !k.includes(p));
    });
    assert.deepEqual(wrong, []);
    const same = [...keys].filter((k) => words[k] === k && /\p{L}{4}/u.test(k)).length;
    assert.ok(same < keys.size * 0.12, `${same} of ${keys.size} are still English`);
    if (SCRIPT[lang]) assert.ok([...keys].filter((k) => SCRIPT[lang].test(words[k])).length > keys.size * 0.85);
  });
}

test('X1 an English plural ending never lands on a translated word', async () => {
  assert.deepEqual(keysOf("const a = <p>{n} row{n === 1 ? '' : 's'} left, {m} match{m === 1 ? '' : 'es'}, {k} hit{s(k)}</p>"), ['row(s)', 'left,', 'match(es)', 'hit(s)']);
  const { code } = translateSource("const a = <p>{n} row{n === 1 ? '' : 's'}</p>;", 'a.jsx', 'x');
  assert.match(code, /\{" " \+ __p\("row\(s\)", "row", n === 1 \? '' : 's'\)\}/);
});

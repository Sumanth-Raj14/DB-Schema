import test from 'node:test';
import assert from 'node:assert/strict';
import { genCell } from '../src/utils/mockGen.js';
import { LOCALES } from '../src/utils/mockLocales.js';

const many = (gen, locale) => Array.from({ length: 200 }, (_, i) => genCell({ name: 'x', type: 'text' }, i, { gen, params: {} }, locale));

test('every interface language has its own names and cities', () => {
  assert.deepEqual(Object.keys(LOCALES).sort(), ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pl', 'ru', 'uk']);
  for (const [locale, list] of Object.entries(LOCALES)) {
    for (const key of ['first', 'last', 'city']) assert.equal(new Set(list[key]).size, list[key].length, `${locale} ${key}`);
    for (const city of many('city', locale)) assert.ok(list.city.includes(city), `${locale}: ${city}`);
    for (const name of many('firstname', locale)) assert.ok(list.first.includes(name), `${locale}: ${name}`);
  }
});

test('without a language the names stay English', () => {
  for (const name of many('fullname')) assert.match(name, /^[A-Za-z]+ [A-Za-z]+$/);
});

test('a full name follows the order and endings of its language', () => {
  for (const name of many('fullname', 'ja')) assert.ok(LOCALES.ja.last.includes(name.split(' ')[0]), name);
  for (const name of many('fullname', 'ko')) assert.ok(LOCALES.ko.last.includes(name[0]) && LOCALES.ko.first.includes(name.slice(1)), name);
  for (const name of many('fullname', 'ru')) {
    const [first, last] = name.split(' ');
    assert.equal(last.endsWith('а'), /[ая]$/.test(first), name);
  }
  for (const name of many('fullname', 'pl')) {
    const [first, last] = name.split(' ');
    assert.doesNotMatch(last, first.endsWith('a') ? /[sc]ki$/ : /[sc]ka$/, name);
  }
});

test('an address is plain Latin in every language', () => {
  for (const locale of Object.keys(LOCALES)) {
    for (const address of many('email', locale)) assert.match(address, /^[a-z]+\.[a-z]+\d+@[a-z.]+$/, `${locale}: ${address}`);
  }
});

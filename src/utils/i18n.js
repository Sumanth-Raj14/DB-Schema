/**
 * i18n.js — the interface language.
 *
 * The English text is the key, so there are no message names to keep in step:
 * translateSource.mjs wraps the text written in the source while the app is
 * built, and this looks it up. Text without a translation stays English.
 */
export const LANGUAGES = {
  en: 'English', fr: 'Français', de: 'Deutsch', it: 'Italiano', ja: '日本語', ko: '한국어',
  pl: 'Polski', ru: 'Русский', es: 'Español', uk: 'Українська',
};
const KEY = 'bbf_language';
const files = import.meta.glob('../locales/*.json', { import: 'default' });
let words = null;

export function language() {
  try { const saved = localStorage.getItem(KEY); return Object.hasOwn(LANGUAGES, saved ?? '') ? saved : 'en'; } catch { return 'en'; }
}

export async function loadLanguage(lang = language()) {
  words = null;
  try { if (lang !== 'en') words = await files[`../locales/${lang}.json`](); }
  catch (err) { console.error(`The ${lang} interface could not be loaded.`, err); }
  document.documentElement.lang = words ? lang : 'en';
}

/** Takes effect on a reload: see main.jsx. */
export function setLanguage(lang) {
  localStorage.setItem(KEY, lang);
  window.location.reload();
}

/** `row(s)`: English adds the ending it was given, other languages have one form. */
export const plural = (key, word, suffix) => (words && Object.hasOwn(words, key) ? words[key] : word + suffix);

export function t(key, ...args) {
  const text = words && Object.hasOwn(words, key) ? words[key] : key;
  return args.length ? text.replace(/\{(\d)\}/g, (all, i) => (i < args.length ? String(args[i]) : all)) : text;
}

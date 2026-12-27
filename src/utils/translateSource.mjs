/**
 * translateSource.mjs — find the interface text written in a source file, and
 * wrap it in a call that looks up its translation.
 *
 * It runs while the app is built, so only words in the source are ever
 * translated: a column that happens to be called "Name" is data and stays.
 * The English text is the key; text without a translation stays English.
 */
import { parseSync } from 'vite';
import MagicString from 'magic-string';

const ATTRS = /^(title|aria-label|aria-description|placeholder|alt|label|subtitle|hint|description|message|confirmLabel|cancelLabel|emptyText|heading|note|help|detail)$/;
const PROPS = /^(title|label|message|confirmLabel|cancelLabel|placeholder|hint|subtitle|description|heading|detail|desc|tip|help|note)$/;
const CALLS = /^(toast|setError|setErr|setMessage|setMsg|setNotice|setInfo)$/;
/** Words at all — not an icon, a unit, a file name or an identifier. */
const isText = (s) => /\p{L}{2}/u.test(s) && !/^(https?:|[a-z]+:\/\/|[a-z0-9]+([_./-][a-z0-9*]+)+$|[a-z]+[A-Z]\w*$|--|\.\w+$)/.test(s.trim());
const clean = (s) => s.replace(/\s+/g, ' ');
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', mdash: '—', ndash: '–', hellip: '…', middot: '·', rarr: '→', larr: '←', times: '×', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', copy: '©' };
const decode = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : ENTITY[name] ?? all));

/** The English plural ending: `n === 1 ? '' : 's'`, or a call to a helper named s. */
const ending = (n) => (n?.type === 'Literal' ? n.value : null);
const isSuffix = (n) => (n?.type === 'CallExpression' && n.callee.name === 's')
  || (n?.type === 'ConditionalExpression' && [n.consequent, n.alternate].every((x) => /^(e?s| is| was|s are|s were)?$/.test(ending(x) ?? '-')));

/** Every translatable place in a file: { start, end, key, args: [[start, end]], wrap }. */
export function findText(code, id = 'file.jsx') {
  const { program, errors } = parseSync(id, code, { lang: 'jsx' });
  if (errors.length) throw new Error(`${id}: ${errors[0].message}`);
  const found = [];
  const seen = new Set();
  const add = (n, key, extra) => { if (!seen.has(n.start) && isText(key.replace(/\{\d\}/g, ''))) { seen.add(n.start); found.push({ start: n.start, end: n.end, key, args: [], ...extra }); } };
  // The value of an expression: through ?:, ||, && and brackets, never into a call.
  const value = (n, extra) => {
    if (!n || isSuffix(n)) return;
    if (n.type === 'Literal' && typeof n.value === 'string') add(n, clean(n.value), extra);
    else if (n.type === 'TemplateLiteral') {
      const key = n.quasis.map((q, i) => clean(q.value.cooked) + (i < n.expressions.length ? `{${i}}` : '')).join('');
      add(n, key, { args: n.expressions.map((e) => [e.start, e.end]) });
      n.expressions.forEach((e) => value(e));
    } else if (n.type === 'ConditionalExpression') { value(n.consequent); value(n.alternate); }
    else if (n.type === 'LogicalExpression') { if (n.operator !== '&&') value(n.left); value(n.right); }
    else if (n.type === 'ParenthesizedExpression') value(n.expression);
  };
  // Code is not language, and an <option> without a value uses its text as one.
  const skip = (el) => {
    const name = el?.openingElement?.name?.name || '';
    return /^(code|pre|kbd|style|script|samp)$/.test(name)
      || (name === 'option' && !el.openingElement.attributes.some((a) => a.type === 'JSXSpreadAttribute' || a.name?.name === 'value'));
  };
  const walk = (n, parent) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, parent)); return; }
    if (typeof n.type !== 'string') return;
    if (n.type === 'JSXText' && !skip(parent)) {
      // JSX drops the line breaks around text; keep only spaces that are shown.
      const raw = n.value;
      const text = raw.replace(/^\s*\n\s*/, '').replace(/\s*\n\s*$/, '').replace(/\s*\n\s*/g, ' ');
      const next = parent?.children?.[parent.children.indexOf(n) + 1];
      // "row" and the "s" after it are one text, "row(s)", or another language
      // would get the English ending on its own word.
      if (next?.type === 'JSXExpressionContainer' && /\p{L}$/u.test(raw) && isSuffix(next.expression)) {
        const e = next.expression;
        const es = [ending(e.consequent), ending(e.alternate)].includes('es');
        add(n, `${decode(text)}(${es ? 'es' : 's'})`, { end: next.end, plural: decode(text), args: [[e.start, e.end]] });
      } else if (text) add(n, decode(text), { wrap: true });
    } else if (n.type === 'JSXExpressionContainer' && /^JSX(Element|Fragment)$/.test(parent?.type) && !skip(parent)) value(n.expression);
    else if (n.type === 'JSXAttribute' && ATTRS.test(n.name.name || '')) {
      if (n.value?.type === 'Literal') add(n.value, clean(decode(n.value.value)), { wrap: true });
      else value(n.value?.expression);
    } else if (n.type === 'Property' && !n.computed && PROPS.test(n.key.name || n.key.value || '') && parent?.type === 'ObjectExpression') value(n.value);
    else if (n.type === 'CallExpression' && CALLS.test(n.callee.name || n.callee.property?.name || '')) value(n.arguments[0]);
    for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end' && n[k] && typeof n[k] === 'object') walk(n[k], n);
  };
  walk(program, null);
  return found;
}

/** Outer spaces are layout, not language: they stay outside the lookup. */
const split = (key) => key.match(/^(\s*)([\s\S]*?)(\s*)$/).slice(1);
export const keyOf = (key) => split(key)[1];

export function translateSource(code, id, from) {
  const found = findText(code, id);
  if (!found.length) return null;
  const s = new MagicString(code);
  for (const f of found) {
    const [before, key, after] = split(f.key);
    const call = `${before ? `${JSON.stringify(before)} + ` : ''}__t(${JSON.stringify(key)}`;
    const tail = `)${after ? ` + ${JSON.stringify(after)}` : ''}`;
    if (f.plural) {
      s.overwrite(f.start, f.args[0][0], `{${before ? `${JSON.stringify(before)} + ` : ''}__p(${JSON.stringify(key)}, ${JSON.stringify(f.plural.trimStart())}, `);
      s.overwrite(f.args[0][1], f.end, ')}');
      continue;
    }
    const [open, close] = f.wrap ? ['{', '}'] : ['(', ')'];
    if (!f.args.length) { s.overwrite(f.start, f.end, `${open}${call}${tail}${close}`); continue; }
    // Keep the expressions where they are, so text inside them is handled too.
    let at = f.start;
    f.args.forEach(([a, b], i) => { s.overwrite(at, a, i ? ', ' : `(${call}, `); at = b; });
    s.overwrite(at, f.end, `${tail})`);
  }
  s.prepend(`import { t as __t, plural as __p } from ${JSON.stringify(from)};`);
  return { code: s.toString(), map: s.generateMap({ hires: true, source: id }) };
}

/** Long-form teaching text, which stays in English: the manual and the lessons. */
export const isManual = (id) => /[\\/](UserGuide\.jsx$|learn[\\/])/.test(id);

/** The Vite plugin: the app's own components, before React's transform. */
export function translatePlugin(root) {
  const src = `${root.replace(/\\/g, '/')}/src/`;
  return {
    name: 'interface-text',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      return file.startsWith(src) && file.endsWith('.jsx') && !isManual(file) ? translateSource(code, file, `${src}utils/i18n.js`) : null;
    },
  };
}

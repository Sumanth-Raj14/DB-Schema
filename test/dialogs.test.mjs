// Every pop-up window gets the shared behaviour in src/utils/dialog.js. This reads
// every component, so a new window that leaves it out fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

// Layers that are not windows, as file:class. A new entry needs the same kind of reason.
const NOT_A_WINDOW = new Set([
  // menus and the invisible sheet that closes them
  'DataModal:refsBackdrop', 'RowSqlMenu:backdrop', 'LiveDiagram:ctxBackdrop', 'LiveDiagram:ctxMenu',
  'ReportDesigner:menuBackdrop', 'ReportDesigner:menu', 'SchemaTree:menu', 'TableEditor:contextMenu',
  // parts of a window that is checked on its own element
  'Tour:spotlight', 'Modals:overlay', 'FormWindow:shade',
  // drawn on the page, not opened over it
  'Diagram:fixed', 'SaveConflictBar:fixed',
]);
const POPOVERS = new Set(['Virtual relationships']);   // a drop-down of the diagram's toolbar, with its own Escape
// a key being recorded; drop-down menus; the palette's own input (its page listener is Ctrl+K)
const OWN_ESCAPE = new Set(['ShortcutsModal', 'DatabaseBrowser', 'LiveDiagram', 'CommandPalette']);
const UNUSED = new Set(['RelationshipModal']);   // no screen opens it

const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.jsx')).map((f) => join(src, f));

/** The classes a style sheet pins over the page. */
function pinned(file) {
  const out = new Set();
  for (const [, selector, body] of readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/position:\s*fixed/.test(body)) for (const [, c] of selector.matchAll(/\.([A-Za-z][\w-]*)/g)) out.add(c);
  }
  return out;
}

function read(file) {
  const code = readFileSync(file, 'utf8');
  const name = relative(src, file).replace(/\\/g, '/').split('/').pop().replace('.jsx', '');
  const sheets = new Map([...code.matchAll(/import (\w+) from '(\.[^']+\.module\.css)'/g)].map((m) => [m[1], pinned(join(dirname(file), m[2]))]));
  const fixedStyles = new Set([...code.matchAll(/const (\w+) = \{[^\n]*position: 'fixed'/g)].map((m) => m[1]));
  const elements = [];
  const walk = (node, above) => {
    if (Array.isArray(node)) { node.forEach((n) => walk(n, above)); return; }
    if (!node || typeof node.type !== 'string') return;
    let here = above;
    if (node.type === 'JSXElement') {
      const attrs = node.openingElement.attributes;
      const attr = (n) => attrs.find((a) => a.type === 'JSXAttribute' && a.name.name === n);
      const text = (n) => { const v = attr(n)?.value; return v ? code.slice(v.start, v.end) : ''; };
      const el = {
        attr, text, above, below: [], line: code.slice(0, node.start).split('\n').length,
        dialog: attrs.some((a) => a.type === 'JSXSpreadAttribute' && a.argument.name === 'dialog'),
      };
      above.forEach((a) => a.below.push(el));
      elements.push(el);
      here = [...above, el];
    }
    Object.values(node).forEach((v) => { if (v && typeof v === 'object') walk(v, here); });
  };
  walk(parseSync(file, code, { lang: 'jsx' }).program, []);
  return { name, code, sheets, fixedStyles, elements };
}

const parsed = files.map(read).filter((f) => !UNUSED.has(f.name));
const at = (f, el) => `${f.name}.jsx:${el.line}`;

test('every window uses the shared behaviour, has a name and has a close button', () => {
  const wrong = [];
  let windows = 0;
  for (const f of parsed) {
    for (const el of f.elements) {
      if (/^["'](alert)?dialog["']$/.test(el.text('role')) && !el.dialog && !POPOVERS.has(el.text('aria-label').slice(1, -1))) {
        wrong.push(`${at(f, el)} writes role="dialog" by hand: spread {...dialog} instead`);
      }
      if (!el.dialog) continue;
      windows += 1;
      if (!el.attr('aria-label') && !el.attr('aria-labelledby')) wrong.push(`${at(f, el)} has no name (aria-label)`);
      if (![el, ...el.below].some((x) => x.attr('data-dialog-close'))) wrong.push(`${at(f, el)} has no data-dialog-close button, so Escape cannot close it`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(windows >= 70, `only ${windows} windows found: has the check stopped seeing them?`);
});

test('nothing drawn over the page is left out', () => {
  const wrong = [];
  for (const f of parsed) {
    for (const el of f.elements) {
      const over = [];
      for (const [, sheet, cls] of el.text('className').matchAll(/\b(\w+)\.(\w+)\b/g)) {
        if (f.sheets.get(sheet)?.has(cls) || cls === 'modal') over.push(cls);
      }
      const style = el.text('style');
      if (/position: *'fixed'/.test(style) || f.fixedStyles.has(style.slice(1, -1))) over.push('fixed');
      if (!over.length || [el, ...el.above, ...el.below].some((x) => x.dialog)) continue;
      for (const cls of over) if (!NOT_A_WINDOW.has(`${f.name}:${cls}`)) wrong.push(`${at(f, el)} (${cls}) looks like a window without {...dialog}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('no window listens for Escape for itself', () => {
  // A listener of its own answers when another window is on top, and closes both.
  const own = parsed.filter((f) => !OWN_ESCAPE.has(f.name) && /(window|document)\.addEventListener\('keydown'/.test(f.code) && f.code.includes("'Escape'"));
  assert.deepEqual(own.map((f) => f.name), []);
});

// DataModal's virtual scroll computes its spacer heights from ROW_H, so a body row
// MUST render at exactly ROW_H — otherwise the mounted block drifts against the
// spacers and the grid stutters once per row of scroll.
//
// A render test can't check this: jsdom has no layout engine, so
// getBoundingClientRect() returns zeros no matter what the CSS says. What actually
// broke was CSS specificity — `.table td` (0,1,1) silently beat `.actions` (0,1,0),
// so the cell kept 3px of vertical padding around a 22px button. These assertions
// guard that: the numbers must agree AND the rules that carry them must be able to win.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const css = read('../src/components/DataModal.module.css');
const jsx = read('../src/components/DataModal.jsx');

/** [{ selector, body }] for every top-level rule in the file (no nested at-rules here). */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selector: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(),
  body: m[2],
}));
const px = (body, prop) => {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]+)`).exec(body);
  return m ? m[1].trim() : null;
};
/** The rule that lists `sel` and actually declares `prop` (selectors repeat in this file). */
const ruleFor = (sel, prop = 'height') => {
  const r = rules.find((x) => x.selector.split(',').some((s) => s.trim() === sel) && px(x.body, prop));
  assert.ok(r, `no rule for \`${sel}\` declaring \`${prop}\` — the CSS was restructured`);
  return r;
};

const ROW_H = Number(/const ROW_H = (\d+)/.exec(jsx)[1]);

test('ROW_H matches the height pinned in the CSS', () => {
  assert.equal(px(ruleFor('.table tbody tr').body, 'height'), `${ROW_H}px`);
  assert.equal(px(ruleFor('.table tbody td').body, 'height'), `${ROW_H}px`);
});

test('the tallest body cell fits in ROW_H', () => {
  // Actions is the tallest cell: a 22px button + its own padding + the row border.
  const btnH = Number(/(\d+)px/.exec(px(ruleFor('.delBtn').body, 'height'))[1]);
  const vPad = Number(/(\d+)/.exec(px(ruleFor('.table td.actions', 'padding').body, 'padding'))[1]);
  const border = Number(/(\d+)px/.exec(px(ruleFor('.table td', 'border-bottom').body, 'border-bottom'))[1]);
  const needed = btnH + 2 * vPad + border;
  assert.ok(needed <= ROW_H, `actions cell needs ${needed}px but ROW_H is ${ROW_H}`);
});

test('body-cell padding rules out-rank `.table td`', () => {
  // `.table td` sets `padding: 3px 10px` at specificity (0,1,1). Any rule that means
  // to override it for a <td> must say `.table` too (or !important) or it just loses.
  const CELL_CLASSES = /\.(actions|checkCell|cell|rownum|editingCell|moreRow|emptyHint|vpad)\b/;
  for (const r of rules) {
    if (!px(r.body, 'padding')) continue;
    for (const sel of r.selector.split(',').map((s) => s.trim())) {
      if (!CELL_CLASSES.test(sel) || /^\.filter|thead/.test(sel)) continue;
      assert.ok(
        sel.includes('.table') || /padding\s*:[^;]*!important/.test(r.body),
        `\`${sel}\` sets padding on a body cell but cannot beat \`.table td\``,
      );
    }
  }
});

test('the grid table keeps fixed layout', () => {
  // With `auto`, column widths are re-derived from the mounted window on every
  // scroll frame and the columns jitter.
  assert.equal(px(ruleFor('.table', 'table-layout').body, 'table-layout'), 'fixed');
  assert.match(jsx, /<colgroup>/);
});

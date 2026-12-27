// The definition renderer. A report is database data turned into HTML, so the
// first tests here are the XSS and CSS-injection ones; the rest pin the layout
// rules a printed report is judged by — where pages break and what is on them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReport, createPart, createControl, addPart, addParameter, pageBox, validateReport, LIMITS } from '../src/utils/reportModel.js';
import { renderReport, labelSlot, resolveValue, conditionMatches, MAX_PAGES, RENDER_BUDGET, TOTALS_BUDGET } from '../src/utils/reportRender.js';
import { buildReportHtml } from '../src/utils/reportBuild.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const pagesOf = (html) => html.split('<div class="page').slice(1);
const bandsOf = (pageHtml) => pageHtml.split(/(?=<div class="(?:band|cell)")/).slice(1);
const partIndex = (def, kind) => def.parts.findIndex((p) => p.kind === kind);

/** A definition with `controls` in the part of `kind`, and that part's other props overridden. */
function withPart(def, kind, controls, props = {}) {
  const i = partIndex(def, kind);
  return { ...def, parts: def.parts.map((p, j) => (j === i ? { ...p, ...props, controls } : p)) };
}

test('every text that reaches the HTML is escaped: values, parameters, title, watermark, text', () => {
  const evil = '<script>alert(1)</script>';
  const img = '"><img src=x onerror=alert(1)>';
  let def = createReport({ title: `</title>${evil}` });
  def = addParameter(def, { name: 'who', default: '<b>default</b>' });
  def = withPart(def, 'detail', [
    createControl('field', { field: 'name' }),
    createControl('field', { field: ':who' }),
    createControl('text', { text: '<i>literal</i>' }),
    createControl('barcode', { field: 'name' }),
  ]);
  def = withPart(def, 'header', [createControl('field', { field: ':missing' })]);
  def.watermark = { text: '<svg onload=alert(1)>', opacity: 0.2, angle: 30 };
  // A definition straight from the designer, before validation, with a hostile id.
  def.parts[0].id = '"><script>x</script>';

  const { html } = renderReport(def, [{ name: evil }, { name: img }], { who: '<u>param</u>' });
  for (const raw of ['<script', '<img src=x', '<svg onload', '<b>', '<i>', '<u>', '</title><']) {
    assert.equal(html.includes(raw), false, `raw ${raw} reached the HTML`);
  }
  assert.match(html, /<title>&lt;\/title&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'field value escaped');
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;u&gt;param&lt;/u&gt;'), 'supplied parameter escaped');
  assert.ok(html.includes('&lt;i&gt;literal&lt;/i&gt;'));
  assert.ok(html.includes('&lt;svg onload=alert(1)&gt;'), 'watermark escaped');
  assert.ok(html.includes('data-part="&quot;&gt;&lt;script&gt;x&lt;/script&gt;"'), 'ids escaped in attributes');
});

test('the definition default is used for a parameter the caller did not supply', () => {
  let def = addParameter(createReport(), { name: 'who', default: '<b>default</b>' });
  def = withPart(def, 'detail', [createControl('field', { field: ':who' })]);
  assert.ok(renderReport(def, [{}], {}).html.includes('&lt;b&gt;default&lt;/b&gt;'));
});

test('colours and lengths that could inject CSS never reach a style attribute', () => {
  const hostile = {
    ...createControl('text', { text: 'x' }),
    foreground: 'red; background:url(https://evil.example/a)',
    background: 'url(https://evil.example/b)',
    borderColor: '#000;position:fixed',
    borderWidth: 2,
    x: '10px;position:fixed',
    w: '1e9',
    fontSize: '12px;behavior:url(x.htc)',
    rotation: 'NaN',
    align: '"><script>',
    textOpacity: '1;x:y',
    conditions: [{ field: 'q', op: 'eq', value: 1, style: { foreground: 'red;background-image:url(https://evil.example/c)', background: '}body{display:none' } }],
  };
  const def = withPart(createReport(), 'detail', [hostile]);
  def.watermark = { text: 'W', opacity: '1;background:url(https://evil.example/d)', angle: '0deg;x' };
  def.page = { size: 'A4;x', orientation: 'portrait', margin: '9;y' };
  const { html } = renderReport(def, [{ q: 1 }]);
  for (const bad of ['url(', 'position:fixed', 'behavior', 'display:none', 'x:y', '<script', 'A4;x']) {
    assert.equal(html.includes(bad), false, `${bad} reached the HTML`);
  }
  assert.match(html, /style="left:0px;top:0px;width:0px;height:20px;font-size:12px"/, 'bad values fall back, not through');
  assert.match(html, /text-align:left;opacity:1/);
});

test('conditional styles are evaluated per row', () => {
  const def = withPart(createReport(), 'detail', [createControl('field', {
    field: 'qty',
    conditions: [
      { field: 'qty', op: 'lt', value: 0, style: { foreground: 'red', bold: true } },
      { field: 'qty', op: 'gte', value: '1,000', style: { background: '#ff0' } },
    ],
  })]);
  const { html } = renderReport(def, [{ qty: -5 }, { qty: 3 }, { qty: '2,500' }]);
  const bands = bandsOf(pagesOf(html)[0]).filter((b) => b.includes('data-row'));
  assert.equal(bands.length, 3);
  assert.match(bands[0], /color:red/);
  assert.match(bands[0], /font-weight:700/);
  assert.doesNotMatch(bands[1], /color:red|background-color/);
  assert.match(bands[2], /background-color:#ff0/, '"2,500" compares as a number');
  assert.doesNotMatch(bands[2], /color:red/);
});

test('condition operators compare numbers as numbers and text as text', () => {
  const ctx = { row: { n: '10', s: 'b' }, params: new Map([['lim', 9]]) };
  const is = (field, op, value) => conditionMatches({ field, op, value, style: {} }, ctx);
  assert.ok(is('n', 'gt', 9), '"10" > 9, not "10" < "9"');
  assert.ok(is('n', 'eq', 10));
  assert.ok(is('n', 'ne', 11));
  assert.ok(is('n', 'lte', 10) && is('n', 'gte', 10) && !is('n', 'lt', 10));
  assert.ok(is('s', 'lt', 'c') && is('s', 'gt', 'a'));
  assert.ok(is(':lim', 'eq', 9), 'conditions read parameters too');
  assert.equal(is('n', 'like', 10), false);
  assert.equal(resolveValue('constructor', { row: {} }), undefined, 'prototype keys are not columns');
  assert.equal(resolveValue('__proto__', { row: {} }), undefined);
});

test('NULL, blank and missing are no value: never below or above a number, equal only to no value', () => {
  const ctx = { row: { nul: null, blank: '', spaces: '  ', n: 5 }, params: new Map() };
  const is = (field, op, value) => conditionMatches({ field, op, value, style: {} }, ctx);
  // Before: null and '' read as text "" and sorted below "10", so a blank qty lit up "qty < 10".
  for (const field of ['nul', 'blank', 'spaces', 'absent']) {
    for (const op of ['lt', 'lte', 'gt', 'gte']) assert.equal(is(field, op, 10), false, `${field} ${op} 10`);
    assert.equal(is(field, 'eq', 10), false, `${field} eq 10`);
    assert.equal(is(field, 'ne', 10), true, `${field} ne 10`);
    assert.equal(is(field, 'eq', ''), true, `${field} eq ''`);
    assert.equal(is(field, 'eq', null), true, `${field} eq null`);
    assert.equal(is(field, 'ne', null), false, `${field} ne null`);
    assert.equal(is(field, 'lte', null), false, `${field} lte null`);
  }
  // A real value against an empty threshold is no comparison either.
  assert.equal(is('n', 'gt', null), false);
  assert.equal(is('n', 'gt', ''), false);
  assert.equal(is('n', 'ne', ''), true);
  assert.equal(is('n', 'eq', null), false);
});

test('only plain decimals are numbers, equal text is equal, and long integers keep every digit', () => {
  const ctx = {
    row: { hex: '0x10', exp: '1e3', inf: 'Infinity', big: '9007199254740993', huge: '1'.repeat(40), money: '1,234.50', bad: '1,2,3', id: 123456789012345678901234567890n },
    params: new Map(),
  };
  const is = (field, op, value) => conditionMatches({ field, op, value, style: {} }, ctx);
  // Before: Number() read these as 16, 1000 and Infinity.
  assert.equal(is('hex', 'gt', 9), false, '"0x10" is text, and "0" sorts before "9"');
  assert.equal(is('hex', 'eq', 16), false);
  assert.equal(is('exp', 'eq', 1000), false);
  assert.equal(is('bad', 'eq', 123), false, 'commas only as thousands groups');
  assert.ok(is('money', 'eq', 1234.5) && is('money', 'gt', '1,234.49'));
  // Before: Infinity - Infinity is NaN, so a value was not equal to itself.
  assert.ok(is('inf', 'eq', 'Infinity'));
  assert.ok(is('inf', 'lte', 'Infinity') && is('inf', 'gte', 'Infinity'));
  // Before: both sides rounded to the same float 2^53.
  assert.ok(is('big', 'gt', '9007199254740992'));
  assert.ok(is('big', 'ne', 9007199254740992));
  assert.ok(is('huge', 'lt', `${'1'.repeat(39)}2`));
  assert.ok(is('huge', 'gt', 1e38) && is('huge', 'lt', 2e39));
  assert.ok(is('id', 'eq', '123,456,789,012,345,678,901,234,567,890'), 'a BigInt cell against a grouped string');
  assert.ok(is('id', 'gt', '123456789012345678901234567889'));
  assert.ok(is('big', 'eq', '9007199254740993.000'), 'a zero fraction is still a whole number');
});

test('justify stretches a one-line caption but never the last line of a paragraph', () => {
  const just = (text, w = 120) => {
    const def = withPart(createReport(), 'detail', [createControl('text', { text, align: 'justify', w })]);
    const style = renderReport(def, [{}]).html.match(/<div class="tx" style="([^"]*)"/)[1];
    return style;
  };
  assert.match(just('Name'), /^text-align:justify;text-align-last:justify;/, 'one line still spreads to both edges');
  // Before: text-align-last:justify went on every justified box, so these last lines were stretched.
  assert.doesNotMatch(just('First line\nlast'), /text-align-last/, 'an explicit line break');
  assert.doesNotMatch(just('A paragraph long enough to wrap inside a narrow box', 120), /text-align-last/, 'a wrapped paragraph');
  assert.match(just('A paragraph long enough to wrap inside a narrow box', 120), /^text-align:justify;/, 'still justified');
});

test('justify and fill-in are honoured; rotation and both opacities are separate', () => {
  const def = withPart(createReport(), 'detail', [
    createControl('text', { text: 'Name', align: 'justify', rotation: 15, textOpacity: 0.5, borderOpacity: 0.25, borderWidth: 1 }),
    createControl('field', { field: 'amt', align: 'right', fillIn: '*', w: 100 }),
    createControl('text', { text: 'Total', align: 'left', fillIn: '.', w: 100 }),
    createControl('text', { text: 'Mid', align: 'center', fillIn: '-', w: 100 }),
  ]);
  const { html } = renderReport(def, [{ amt: '1,250.00' }]);
  assert.match(html, /text-align:justify;text-align-last:justify;opacity:0.5/);
  assert.match(html, /transform:rotate\(15deg\)/);
  assert.match(html, /class="bd" style="border:1px solid #000000;opacity:0.25"/);
  assert.match(html, /<span class="fl"><span class="lead">\*{10,}<\/span><span class="lt">1,250.00<\/span><\/span>/, 'right: fill before the value');
  assert.match(html, /<span class="fl"><span class="lt">Total<\/span><span class="lead">\.{10,}<\/span><\/span>/, 'left: fill after the text');
  assert.match(html, /<span class="lead">-+<\/span><span class="lt">Mid<\/span><span class="lead">-+<\/span>/, 'center: both sides');
  assert.match(html, /\.lead \{ flex: 1 1 0; min-width: 0; overflow: hidden; \}/, 'the leader is clipped to the box');
});

test('lines, rects, images and barcodes render; unsafe image sources do not', () => {
  const def = withPart(createReport(), 'detail', [
    createControl('line', { w: 300, h: 0 }),
    createControl('line', { w: 0, h: 50, borderWidth: 2 }),
    createControl('rect', { background: '#eef' }),
    createControl('image', { src: PNG }),
    { ...createControl('image'), src: 'javascript:alert(1)' },
    { ...createControl('image'), src: 'https://tracker.example/pixel.png' },
    createControl('barcode', { field: 'sku', symbology: 'CODE128' }),
    createControl('barcode', { field: 'bad', symbology: 'EAN13' }),
  ]);
  const { html } = renderReport(def, [{ sku: 'ABC-123', bad: 'not digits' }]);
  assert.match(html, /border-top:1px solid #000000/);
  assert.match(html, /border-left:2px solid #000000/);
  assert.match(html, /background-color:#eef/);
  assert.equal((html.match(/<img /g) || []).length, 1, 'only the embedded image');
  assert.ok(html.includes(`<img src="${PNG}" alt="">`));
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('tracker.example'), false);
  assert.match(html, /<div class="bc"><svg /);
  assert.match(html, /<div class="bc bcErr">—<\/div>/, 'an unencodable value is a dash, not a crash');
});

test('the watermark sits behind the content on every page', () => {
  const def = withPart(createReport(), 'detail', [createControl('field', { field: 'n' })]);
  def.watermark = { text: 'DRAFT', opacity: 0.3, angle: -45 };
  const { html } = renderReport(def, Array.from({ length: 100 }, (_, n) => ({ n })));
  const pages = pagesOf(html);
  assert.ok(pages.length > 1);
  for (const p of pages) {
    const wm = p.indexOf('class="wm"');
    assert.ok(wm >= 0 && wm < p.indexOf('class="band"'), 'watermark first in paint order');
    assert.match(p, /opacity:0.3;transform:translate\(-50%,-50%\) rotate\(-45deg\)">DRAFT/);
  }
  assert.match(html, /\.band, \.cell \{[^}]*z-index: 1;/);
  assert.match(html, /\.wm \{[^}]*z-index: 0;/);
});

test('lastPageFooter replaces the footer on the final page only; @page/@pages number them', () => {
  let def = createReport();
  def = withPart(def, 'detail', [createControl('field', { field: 'n' })]);
  def = withPart(def, 'footer', [createControl('text', { text: 'FOOT' }), createControl('field', { field: '@page', x: 200 }), createControl('field', { field: '@pages', x: 300 })]);
  const plain = renderReport(def, Array.from({ length: 100 }, (_, n) => ({ n }))).html;
  const plainPages = pagesOf(plain);
  assert.equal(plainPages.length, 3, '40 rows a page on A4 with 40 px header and footer');
  assert.ok(plainPages.every((p) => p.includes('FOOT')), 'no last-page footer: the footer is on every page');

  def = addPart(def, 'lastPageFooter');
  def = withPart(def, 'lastPageFooter', [createControl('text', { text: 'LAST' })]);
  const pages = pagesOf(renderReport(def, Array.from({ length: 100 }, (_, n) => ({ n }))).html);
  assert.deepEqual(pages.map((p) => [p.includes('FOOT'), p.includes('LAST')]), [[true, false], [true, false], [false, true]]);
  assert.match(pages[1], /<div class="tx"[^>]*>2<\/div>.*<div class="tx"[^>]*>3<\/div>/, 'page 2 of 3');

  const one = pagesOf(renderReport(def, [{ n: 1 }]).html);
  assert.equal(one.length, 1);
  assert.ok(one[0].includes('LAST') && !one[0].includes('FOOT'), 'a one-page report is its own last page');
});

test('pages break where the bands say, and the last page does not force a blank sheet', () => {
  const box = pageBox(createReport().page);
  const def = withPart(createReport(), 'detail', [createControl('field', { field: 'n' })]);
  const { html, profile } = renderReport(def, Array.from({ length: 41 }, (_, n) => ({ n })));
  const pages = pagesOf(html);
  assert.equal(profile.pages, 2);
  assert.equal((pages[0].match(/data-row=/g) || []).length, 40);
  assert.equal((pages[1].match(/data-row=/g) || []).length, 1);
  assert.match(pages[1], new RegExp(`data-row="40" style="left:${box.margin}px;top:${box.margin + 40}px`), 'continues under the header');
  assert.match(html, /\.page:last-child \{ break-after: auto;/);
  assert.match(html, /@page \{ size: A4 portrait; margin: 0; \}/);
});

test('profile: time per part, and the rows whose region split across a page', () => {
  // A4 body is 1046 px less 40 + 40 header/footer = 966; 500 px rows put row 1 across the line.
  let def = withPart(createReport(), 'detail', [createControl('field', { field: 'n' })], { height: 500, keepTogether: false });
  def = addPart(def, 'section', 'Summary');
  def = withPart(def, 'section', [createControl('field', { field: 'n', aggregate: 'sum' })], { height: 30 });
  const rows = [{ n: 1 }, { n: 2 }, { n: 3 }];
  const split = renderReport(def, rows);
  assert.deepEqual(split.profile.splits, [{ part: def.parts[1].id, row: 1, page: 1 }]);
  assert.equal(split.profile.pages, 2);
  const row1 = pagesOf(split.html).map((p) => bandsOf(p).filter((b) => b.includes('data-row="1"')));
  assert.match(row1[0][0], /height:466px"><div class="bin" style="height:500px">/, 'first slice: the top 466 px');
  assert.match(row1[1][0], /height:34px"><div class="bin" style="height:500px;margin-top:-466px">/, 'second slice: the rest, shifted up');

  const parts = split.profile.parts;
  assert.deepEqual(parts.map((p) => p.kind), ['header', 'detail', 'footer', 'section']);
  assert.ok(parts.every((p) => typeof p.ms === 'number' && p.ms >= 0));
  assert.equal(parts[1].renders, 4, 'three rows, one drawn twice because it split');
  assert.equal(parts[3].renders, 1);
  assert.ok(split.profile.totalMs >= 0);
  assert.match(split.html, /<div class="tx"[^>]*>6<\/div>/, 'the summary section totals every row');

  const kept = renderReport(withPart(def, 'detail', def.parts[1].controls, { keepTogether: true }), rows);
  assert.deepEqual(kept.profile.splits, [], 'keep-together moves the row instead');
  assert.equal(kept.profile.pages, 3);

  const tall = renderReport(withPart(def, 'detail', [], { height: 2000, keepTogether: true }), [{ n: 1 }]);
  assert.deepEqual(tall.profile.splits.map((s) => s.row), [0], 'a band taller than a page has to split');
  assert.equal(tall.profile.pages, 3);
});

test('a runaway definition stops at MAX_PAGES and says so', () => {
  const def = withPart(createReport(), 'detail', [], { height: 5000 });
  def.page = { size: 'A5', orientation: 'portrait', margin: 100 };
  const { profile } = renderReport(def, [{}, {}]);
  assert.equal(profile.truncated, true);
  assert.equal(profile.pages, MAX_PAGES);
});

/** A detail band of `controls` field controls, each testing `conds` conditions. */
function heavyDetail(controls, conds) {
  const cond = { field: 'n', op: 'gt', value: 0, style: { bold: true } };
  return Array.from({ length: controls }, (_, i) => createControl('field', { field: 'n', x: i, conditions: Array(conds).fill(cond) }));
}

test('a render budget stops placing bands that the page cap alone would allow', () => {
  const def = withPart(createReport(), 'detail', heavyDetail(10, 50));
  const rows = Array.from({ length: 5000 }, (_, i) => ({ n: i + 1 }));
  const { html, profile } = renderReport(def, rows);
  // Before: all 5000 rows (125 pages, 2.5M condition tests) were drawn.
  assert.equal(profile.truncated, true);
  assert.ok(profile.pages < MAX_PAGES, 'stopped by the budget, not the page cap');
  const drawn = (html.match(/data-row=/g) || []).length;
  assert.ok(drawn > 0 && drawn < rows.length, `${drawn} rows drawn`);
  const controls = (html.match(/class="ctl"/g) || []).length;
  assert.ok(controls * 51 <= RENDER_BUDGET, `${controls} controls drawn`);

  // A 30 KB image in the band costs its bytes, not one control: fewer rows fit.
  const img = createControl('image', { src: `data:image/png;base64,${'A'.repeat(30000)}` });
  const pic = renderReport(withPart(createReport(), 'detail', [...heavyDetail(10, 50), img]), rows);
  const picRows = (pic.html.match(/data-row=/g) || []).length;
  assert.ok(picRows < drawn * 0.9, `${picRows} rows with the image vs ${drawn} without`);

  assert.equal(renderReport(def, rows.slice(0, 100)).profile.truncated, false, 'a normal report is untouched');
});

test('a truncated render totals only the rows it printed', () => {
  let def = withPart(createReport(), 'detail', heavyDetail(10, 50));
  def = addPart(def, 'lastPageFooter');
  def = withPart(def, 'lastPageFooter', [createControl('field', { field: 'n', aggregate: 'sum' }), createControl('field', { field: 'n', aggregate: 'count', x: 200 })]);
  const rows = Array.from({ length: 5000 }, (_, i) => ({ n: i + 1 }));
  const { html, profile } = renderReport(def, rows);
  assert.equal(profile.truncated, true);
  const k = (html.match(/data-row=/g) || []).length;
  const last = pagesOf(html).at(-1);
  const foot = last.slice(last.indexOf(`data-part="${def.parts.at(-1).id}"`));
  // Before: the footer summed all 5000 rows (12,502,500) under a page that ends at row k.
  assert.match(foot, new RegExp(`>${(k * (k + 1)) / 2}</div>`), 'the sum of the printed rows');
  assert.match(foot, new RegExp(`>${k}</div>`), 'the count of the printed rows');
  assert.doesNotMatch(foot, />12502500</);

  // Labels truncate the same way, and their totals follow.
  const labels = withPart(createReport(), 'detail', [...heavyDetail(10, 50), createControl('field', { field: 'n', aggregate: 'count', y: 30 })]);
  labels.labels = { rows: 10, columns: 3, hGap: 0, vGap: 0, order: 'across', doubleSided: false };
  const lab = renderReport(labels, rows);
  assert.equal(lab.profile.truncated, true);
  const cells = (lab.html.match(/class="cell"/g) || []).length;
  assert.ok(cells < rows.length);
  assert.match(lab.html, new RegExp(`>${cells}</div>`), 'a label count is of the labels printed');
});

test('a definition at every validation cap renders in bounded time', { timeout: 60000 }, () => {
  // The worst a valid file can be: as many controls and conditions as validateReport allows, all in detail bands, with totals.
  const def = createReport();
  const perPart = LIMITS.totalControls / 5;
  const conditioned = LIMITS.totalConditions / LIMITS.conditions;
  def.parts = [def.parts[0], ...Array.from({ length: 5 }, (_, p) => {
    const part = createPart('detail');
    part.controls = Array.from({ length: perPart }, (_, i) => createControl('field', {
      field: 'n', aggregate: i % 2 ? 'sum' : '',
      conditions: p === 0 && i < conditioned ? Array(LIMITS.conditions).fill({ field: 'n', op: 'gt', value: 0, style: {} }) : [],
    }));
    return part;
  }), def.parts[2]];
  assert.deepEqual(validateReport(def).errors, []);
  const rows = Array.from({ length: 100000 }, (_, i) => ({ n: i }));
  const t0 = performance.now();
  const { profile } = renderReport(def, rows);
  const ms = performance.now() - t0;
  assert.equal(profile.truncated, true);
  // Before: hundreds of millions of controls and a rows x rows total per control. Generous so a slow CI box does not flake.
  assert.ok(ms < 20000, `${Math.round(ms)} ms`);
});

test('labelSlot fills across or down the sheet', () => {
  const L = { rows: 2, columns: 3 };
  assert.deepEqual([0, 1, 2, 3, 6].map((i) => labelSlot(i, { ...L, order: 'across' })),
    [{ sheet: 0, row: 0, col: 0 }, { sheet: 0, row: 0, col: 1 }, { sheet: 0, row: 0, col: 2 }, { sheet: 0, row: 1, col: 0 }, { sheet: 1, row: 0, col: 0 }]);
  assert.deepEqual([0, 1, 2].map((i) => labelSlot(i, { ...L, order: 'down' })),
    [{ sheet: 0, row: 0, col: 0 }, { sheet: 0, row: 1, col: 0 }, { sheet: 0, row: 0, col: 1 }]);
});

test('labels mode lays rows out in the grid, back pages mirrored when double-sided', () => {
  const box = pageBox(createReport().page);
  let def = withPart(createReport(), 'detail', [createControl('field', { field: 'name' })]);
  def = withPart(def, 'header', [createControl('text', { text: 'HEADER' })]);
  def.labels = { rows: 2, columns: 3, hGap: 10, vGap: 5, order: 'across', doubleSided: false };
  const rows = Array.from({ length: 7 }, (_, i) => ({ name: `L${i}` }));
  const single = renderReport(def, rows);
  const pages = pagesOf(single.html);
  assert.equal(pages.length, 2, 'six labels a sheet');
  assert.equal(single.html.includes('HEADER'), false, 'a label sheet is all labels');
  const cellW = (box.width - 2 * box.margin - 20) / 3;
  const cellH = (box.height - 2 * box.margin - 5) / 2;
  const leftOf = (page, row) => Number(page.match(new RegExp(`data-row="${row}" style="left:([\\d.]+)px`))[1]);
  const topOf = (page, row) => Number(page.match(new RegExp(`data-row="${row}" style="left:[\\d.]+px;top:([\\d.]+)px`))[1]);
  assert.equal(leftOf(pages[0], 0), box.margin);
  assert.ok(Math.abs(leftOf(pages[0], 2) - (box.margin + 2 * (cellW + 10))) < 0.01);
  assert.ok(Math.abs(topOf(pages[0], 3) - (box.margin + cellH + 5)) < 0.01, 'row 3 starts the second line');
  assert.equal(leftOf(pages[1], 6), box.margin, 'row 6 starts sheet two');

  def.labels = { ...def.labels, doubleSided: true };
  const duplex = pagesOf(renderReport(def, rows).html);
  assert.equal(duplex.length, 4, 'front, back, front, back');
  assert.match(duplex[1], /^ back"/, 'the back page is marked');
  assert.equal(leftOf(duplex[1], 0), leftOf(duplex[0], 2), 'col 0 on the front is col 2 on the back');
  assert.equal(leftOf(duplex[1], 2), leftOf(duplex[0], 0));
  assert.equal(topOf(duplex[1], 3), topOf(duplex[0], 3), 'rows are not mirrored');
  assert.ok(duplex[1].includes('>L0<'), 'the back carries the same label');
});

test('garbage in does not throw', () => {
  for (const def of [null, undefined, 7, 'x', [], { parts: 'x' }, { parts: [null, 5, { kind: 'detail', height: 1e9, controls: [null, 5, { type: 'text', text: { a: 1 } }] }] }, { labels: {}, parts: [{ kind: 'detail', controls: 'x' }] }]) {
    const out = renderReport(def, [1, null, { a: 1 }], 'params');
    assert.match(out.html, /^<!doctype html>/);
    assert.ok(out.profile.pages >= 1);
  }
});

test('buildReportHtml still renders the simple tabular report it always did', () => {
  const html = buildReportHtml({ title: 'Sales', columns: ['a'], rows: [{ a: '<x>' }], stamp: 's' });
  assert.match(html, /<h1>Sales<\/h1>/);
  assert.ok(html.includes('<td class="">&lt;x&gt;</td>'));
});

test('totals spend their own budget: thousands of distinct totals over many rows cannot stall the render', () => {
  const rows = Array.from({ length: 100000 }, (_, i) => ({ n: i % 10 }));
  const totals = [createControl('field', { field: 'n', aggregate: 'sum' })];
  for (let i = 0; i < 4999; i++) totals.push(createControl('field', { field: `f${i}`, aggregate: 'max', x: i % 500 }));
  let def = withPart(createReport(), 'detail', [], { height: 0 });
  def = withPart(addPart(def, 'lastPageFooter'), 'lastPageFooter', totals, { height: 40 });

  const t0 = performance.now();
  const { html, profile } = renderReport(def, rows);
  const ms = performance.now() - t0;
  // Unbudgeted this was ~5000 x 100k reads, close to a minute.
  assert.ok(ms < 15000, `render took ${Math.round(ms)} ms`);
  const computed = Math.floor(TOTALS_BUDGET / rows.length);
  assert.equal(profile.skippedTotals, 5000 - computed, 'every total past the budget is counted, none silently');
  // The first total fits the budget and is the real figure: 10000 x (0+…+9).
  assert.ok(html.includes('>450000<'), 'a total within the budget still prints its value');
});

test('an ordinary report with a few totals skips none', () => {
  const rows = Array.from({ length: 100000 }, (_, i) => ({ n: 1, m: i }));
  let def = withPart(createReport(), 'detail', [], { height: 0 });
  def = withPart(addPart(def, 'lastPageFooter'), 'lastPageFooter', [
    createControl('field', { field: 'n', aggregate: 'sum' }),
    createControl('field', { field: 'm', aggregate: 'max', x: 200 }),
  ], { height: 40 });
  const { html, profile } = renderReport(def, rows);
  assert.equal(profile.skippedTotals, 0);
  assert.ok(html.includes('>100000<') && html.includes('>99999<'));
});

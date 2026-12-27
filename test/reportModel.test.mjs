// The report definition. It is read back from files people pass around, so the
// tests that matter most here are the ones that feed parseReport something it
// should refuse — and the lossless round trip the designer's Save relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REPORT_VERSION, CONTROL_TYPES, LIMITS,
  createReport, createPart, createControl, createLabels, createWatermark,
  addPart, removePart, movePart, convertControl,
  addParameter, removeParameters, duplicateParameters,
  validateReport, serializeReport, parseReport, isColor, pageBox,
} from '../src/utils/reportModel.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A definition exercising every feature the model has. */
function fullReport() {
  let r = createReport({ title: 'Everything' });
  r = addPart(r, 'lastPageFooter');
  r = addPart(r, 'section', 'Summary');
  r = addParameter(r, { name: 'region', type: 'string', default: 'North' });
  r = addParameter(r, { name: 'limit', type: 'number', default: 10 });
  r = addParameter(r, { name: 'from', type: 'date', default: '2026-01-01' });
  r = addParameter(r, { name: 'flag', type: 'boolean', default: true });
  const detail = r.parts.findIndex((p) => p.kind === 'detail');
  const controls = [
    createControl('text', { text: 'Name', x: 1.5, y: 2, w: 100, h: 20, rotation: 15, align: 'justify', fillIn: '.', textOpacity: 0.5, borderOpacity: 0.25, borderWidth: 1, borderColor: 'rgb(1,2,3)' }),
    createControl('field', {
      field: 'qty', aggregate: '', fillIn: '*', align: 'right', foreground: '#123', background: 'lightyellow', bold: true, fontSize: 14,
      conditions: [{ field: 'qty', op: 'lt', value: 0, style: { foreground: 'red', bold: true } }, { field: ':region', op: 'eq', value: 'North', style: {} }],
    }),
    createControl('image', { src: PNG, w: 50, h: 50 }),
    createControl('line', { y: 22, w: 300, h: 0 }),
    createControl('rect', { w: 300, h: 24, background: '#eef' }),
    createControl('barcode', { field: 'sku', symbology: 'EAN13' }),
  ];
  r.parts = r.parts.map((p, i) => (i === detail ? { ...p, controls, keepTogether: false } : p));
  r.watermark = { ...createWatermark(), text: 'CONFIDENTIAL', opacity: 0.2, angle: -30 };
  r.labels = { ...createLabels(), rows: 7, columns: 2, hGap: 6, vGap: 3, order: 'down', doubleSided: true };
  r.page = { size: 'Letter', orientation: 'landscape', margin: 12.5 };
  return r;
}

test('createReport is a valid, versioned definition with header, detail and footer', () => {
  const r = createReport({ title: 'Stock' });
  assert.equal(r.version, REPORT_VERSION);
  assert.equal(r.title, 'Stock');
  assert.deepEqual(r.parts.map((p) => p.kind), ['header', 'detail', 'footer']);
  assert.deepEqual(validateReport(r), { ok: true, errors: [] });
  assert.equal(createReport().title, 'Untitled report');
});

test('every control type carries the common geometry and style keys and validates', () => {
  for (const type of CONTROL_TYPES) {
    const c = createControl(type);
    for (const k of ['x', 'y', 'w', 'h', 'rotation', 'foreground', 'background', 'textOpacity', 'borderOpacity', 'align', 'conditions']) {
      assert.ok(Object.hasOwn(c, k), `${type} has ${k}`);
    }
    const r = createReport();
    r.parts[1].controls.push(c);
    assert.ok(validateReport(r).ok, `${type}: ${validateReport(r).errors}`);
  }
  assert.equal(createControl('text').fillIn, '');
  assert.equal(createControl('line').borderWidth, 1, 'a line must be visible when dropped');
  assert.throws(() => createControl('script'), /Unknown control type/);
  assert.equal(createControl('text', { evil: 1 }).evil, undefined, 'unknown props are ignored');
});

test('parts are ordered and reorder by index without touching the input', () => {
  let r = createReport();
  r = addPart(r, 'section', 'Cover');
  r = addPart(r, 'lastPageFooter');
  assert.deepEqual(r.parts.map((p) => p.kind), ['header', 'detail', 'footer', 'section', 'lastPageFooter']);
  assert.equal(r.parts[3].name, 'Cover');

  const before = r;
  const moved = movePart(r, 3, 1);
  assert.deepEqual(moved.parts.map((p) => p.kind), ['header', 'section', 'detail', 'footer', 'lastPageFooter']);
  assert.deepEqual(before.parts.map((p) => p.kind), ['header', 'detail', 'footer', 'section', 'lastPageFooter'], 'input untouched');
  assert.equal(movePart(r, 0, 99), r, 'out of range is a no-op');
  assert.equal(movePart(r, 2, 2), r);

  assert.equal(addPart(r, 'header'), r, 'a second header is refused');
  assert.equal(addPart(r, 'lastPageFooter'), r);
  assert.equal(addPart(r, 'detail').parts.length, 6, 'more detail parts are fine');
  assert.deepEqual(removePart(r, 0).parts.map((p) => p.kind), ['detail', 'footer', 'section', 'lastPageFooter']);
  assert.equal(removePart(r, -1), r);
  assert.throws(() => createPart('sidebar'), /Unknown part kind/);
});

test('convertControl keeps id, geometry, style and conditions, and names what it dropped', () => {
  const cond = { field: 'qty', op: 'gt', value: 5, style: { background: 'yellow' } };
  const text = createControl('text', { text: 'Hello', fillIn: '.', x: 10, y: 20, w: 30, h: 40, rotation: 90, foreground: '#f00', textOpacity: 0.3, conditions: [cond] });

  const asField = convertControl(text, 'field');
  assert.equal(asField.control.type, 'field');
  assert.deepEqual(asField.dropped, ['text']);
  assert.equal(asField.control.fillIn, '.', 'field can hold a fill-in, so it stays');
  for (const k of ['id', 'x', 'y', 'w', 'h', 'rotation', 'foreground', 'textOpacity']) assert.equal(asField.control[k], text[k], k);
  assert.deepEqual(asField.control.conditions, [cond]);

  const asImage = convertControl({ ...asField.control, field: 'qty', aggregate: 'sum' }, 'image');
  assert.deepEqual(asImage.dropped.sort(), ['aggregate', 'field', 'fillIn']);
  assert.equal(asImage.control.src, '');
  assert.equal(Object.hasOwn(asImage.control, 'fillIn'), false);

  const back = convertControl(createControl('rect'), 'text');
  assert.deepEqual(back.dropped, []);
  // One at a time: asField and asImage share an id, which is the point.
  for (const c of [asField.control, asImage.control, back.control]) {
    const r = createReport();
    r.parts[1].controls.push(c);
    assert.ok(validateReport(r).ok, validateReport(r).errors.join('\n'));
  }
});

test('parameters: add keeps names valid and unique; multi-select duplicate and delete', () => {
  let r = createReport();
  r = addParameter(r, { name: 'region', type: 'string' });
  r = addParameter(r, { name: 'region' });
  r = addParameter(r, { name: '9 lives!', type: 'number', default: 'nine' });
  r = addParameter(r, { type: 'teapot' });
  assert.deepEqual(r.parameters.map((p) => p.name), ['region', 'region2', '_9_lives_', 'param']);
  assert.equal(r.parameters[2].default, null, 'a default that does not fit the type is dropped');
  assert.equal(r.parameters[3].type, 'string');

  const dup = duplicateParameters(r, ['region', '_9_lives_']);
  assert.deepEqual(dup.parameters.map((p) => p.name), ['region', 'region_copy', 'region2', '_9_lives_', '_9_lives__copy', 'param']);
  assert.equal(dup.parameters[4].type, 'number');
  const again = duplicateParameters(dup, ['region']);
  assert.ok(again.parameters.some((p) => p.name === 'region_copy2'), 'a second paste does not collide');
  assert.deepEqual(removeParameters(dup, new Set(['region', 'region_copy', 'param'])).parameters.map((p) => p.name), ['region2', '_9_lives_', '_9_lives__copy']);
  assert.equal(r.parameters.length, 4, 'input untouched');

  const long = addParameter(createReport(), { name: 'x'.repeat(200) });
  const longDup = duplicateParameters(duplicateParameters(long, [long.parameters[0].name]), [long.parameters[0].name]);
  assert.ok(validateReport(longDup).ok, 'suffixes never push a name past the limit');
});

test('validateReport names each problem by path', () => {
  const r = fullReport();
  assert.deepEqual(validateReport(r).errors, []);

  const bad = structuredClone(r);
  const ctl = bad.parts.find((p) => p.kind === 'detail').controls;
  ctl[0].foreground = 'red; background:url(https://evil.example/x)';
  ctl[1].align = 'middle';
  ctl[2].src = 'javascript:alert(1)';
  ctl[3].rotation = '45';
  delete ctl[4].w;
  ctl[5].onclick = 'x';
  ctl[1].conditions[0].op = 'like';
  ctl[1].conditions[0].style.foreground = 'expression(alert(1))';
  bad.parts.push({ ...bad.parts[0] });
  bad.parameters[1].default = 'ten';
  bad.parameters.push({ ...bad.parameters[0] });
  bad.labels.rows = 0;
  bad.watermark.opacity = 2;
  const { ok, errors } = validateReport(bad);
  assert.equal(ok, false);
  const expect = [
    /controls\[0\]\.foreground: must be a colour/,
    /controls\[1\]\.align: must be one of/,
    /controls\[2\]\.src: must be empty or an embedded/,
    /controls\[3\]\.rotation: must be a number/,
    /controls\[4\]\.w: is missing/,
    /controls\[5\]\.onclick: is not a known property/,
    /conditions\[0\]\.op: must be one of/,
    /conditions\[0\]\.style\.foreground: must be a colour/,
    /parts\[5\]\.id: ".*" is used twice/,
    /parts\[5\]\.kind: only one header part is allowed/,
    /parameters\[1\]\.default: does not fit type "number"/,
    /parameters\[4\]\.name: "region" is used twice/,
    /labels\.rows: must be a whole number/,
    /watermark\.opacity: must be a number/,
  ];
  for (const re of expect) assert.ok(errors.some((e) => re.test(e)), `${re} in:\n${errors.join('\n')}`);
  assert.deepEqual(validateReport(null), { ok: false, errors: ['report: must be an object'] });

  const crowded = { ...createReport(), parts: Array.from({ length: LIMITS.parts + 1 }, () => createPart('section')) };
  assert.deepEqual(validateReport(crowded).errors, [`report.parts: has ${LIMITS.parts + 1} entries; at most ${LIMITS.parts} are allowed`]);
});

test('colours: anything that could carry CSS beyond a colour is refused', () => {
  for (const ok of ['#fff', '#ffffff', '#ffffff80', 'red', 'transparent', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)']) assert.ok(isColor(ok), ok);
  for (const bad of ['red;x:y', 'url(x)', 'expression(alert(1))', '#fff" onload="x', 'red}body{display:none', 'rgb(1,2,3);', '', null, 5, 'var(--x)']) {
    assert.equal(isColor(bad), false, String(bad));
  }
});

test('round trip is lossless over a definition using every feature', () => {
  const r = fullReport();
  const { report, errors, warnings } = parseReport(serializeReport(r));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.deepStrictEqual(report, r);
  // and stable: a second trip changes nothing either
  assert.deepStrictEqual(parseReport(serializeReport(report)).report, r);
});

test('parseReport refuses what is not a report, without throwing', () => {
  const refused = [
    undefined, null, 42, {}, '', 'not json', '[]', 'null', '"report"', '42',
    JSON.stringify({ title: 'no version' }),
    JSON.stringify({ ...createReport(), version: REPORT_VERSION + 1 }),
    JSON.stringify({ ...createReport(), version: '1' }),
    JSON.stringify({ ...createReport(), parts: 'header' }),
    JSON.stringify({ ...createReport(), parts: [null] }),
    JSON.stringify({ ...createReport(), parts: [{ kind: 'detail', controls: [{ type: 'iframe' }] }] }),
    JSON.stringify({ ...createReport(), title: { toString: 'x' } }),
    JSON.stringify({ ...createReport(), parameters: [{ name: 'a b' }] }),
    '['.repeat(200000),                      // deep nesting
    // over the part limit, with parts that are each fine on their own
    JSON.stringify({ version: 1, parts: Array.from({ length: LIMITS.parts + 1 }, () => ({ kind: 'section' })) }),
  ];
  for (const input of refused) {
    const out = parseReport(input);
    assert.equal(out.report, null, `accepted: ${String(input).slice(0, 60)}`);
    assert.ok(out.errors.length > 0);
    assert.ok(out.errors.every((e) => typeof e === 'string'));
  }
  assert.match(parseReport(JSON.stringify({ ...createReport(), version: 99 })).errors[0], /newer version/);
  assert.match(parseReport('x'.repeat(LIMITS.json + 1)).errors[0], /larger than/);
});

test('parseReport never lets __proto__ or unknown keys through', () => {
  const r = createReport();
  const hostile = serializeReport(r)
    .replace('"version": 1,', '"version": 1, "__proto__": { "polluted": true }, "extra": "<script>",')
    .replace('"keepTogether": true,', '"keepTogether": true, "__proto__": { "polluted": true },');
  const { report, errors } = parseReport(hostile);
  assert.deepEqual(errors, []);
  assert.equal({}.polluted, undefined, 'Object.prototype untouched');
  assert.equal(report.polluted, undefined);
  assert.equal(Object.hasOwn(report, '__proto__'), false);
  assert.equal(Object.hasOwn(report, 'extra'), false);
  assert.equal(Object.getPrototypeOf(report), Object.prototype);
  assert.equal(Object.hasOwn(report.parts[0], '__proto__'), false);
});

test('parseReport fills keys a minimal file leaves out, and gives missing ids', () => {
  const { report, errors } = parseReport(JSON.stringify({
    version: 1,
    parts: [{ kind: 'detail', controls: [{ type: 'field', field: 'qty', conditions: [{ field: 'qty', op: 'gt', value: 1 }] }] }],
  }));
  assert.deepEqual(errors, []);
  assert.equal(report.title, 'Untitled report');
  assert.deepEqual(report.page, { size: 'A4', orientation: 'portrait', margin: 10 });
  const c = report.parts[0].controls[0];
  assert.match(c.id, /^[\w-]+$/);
  assert.equal(c.align, 'left');
  assert.deepEqual(c.conditions[0].style, {});
  assert.ok(validateReport(report).ok);
});

test('an unversioned legacy report spec migrates forward and says what it dropped', () => {
  const legacy = {
    title: 'Sales', notes: 'Q3 only', columns: ['region', 'qty', 7, null],
    layout: 'table', groupBy: 'region', aggregates: { qty: 'sum', region: 'median' },
    page: { size: 'Letter', orientation: 'landscape' },
  };
  const { report, errors, warnings } = parseReport(JSON.stringify(legacy));
  assert.deepEqual(errors, []);
  assert.equal(report.version, REPORT_VERSION);
  assert.equal(report.title, 'Sales');
  assert.equal(report.page.size, 'Letter');
  assert.deepEqual(report.parts.map((p) => p.kind), ['header', 'section', 'detail', 'section', 'footer']);
  const detail = report.parts[2];
  assert.deepEqual(detail.controls.map((c) => c.field), ['region', 'qty'], 'non-text columns are skipped');
  assert.deepEqual(report.parts[0].controls.map((c) => c.text), ['region', 'qty']);
  assert.deepEqual(report.parts[3].controls.map((c) => [c.field, c.aggregate]), [['qty', 'sum']]);
  assert.ok(report.parts[1].controls.some((c) => c.text === 'Q3 only'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /groupBy/);

  const labels = parseReport(JSON.stringify({ columns: ['a', 'b'], layout: 'labels' }));
  assert.deepEqual(labels.report.labels, createLabels());
  assert.deepEqual(labels.warnings, [], 'nothing to warn about without a title or notes');

  assert.equal(parseReport(JSON.stringify({ columns: ['a'], title: ['x'] })).report, null, 'a bad legacy title is still refused');
});

test('a legacy labels spec keeps each value\'s caption and warns that the title and notes will not print', () => {
  const { report, errors, warnings } = parseReport(JSON.stringify({ title: 'Stock', notes: 'Aisle 4', columns: ['sku', 'qty'], layout: 'labels' }));
  assert.deepEqual(errors, []);
  const detail = report.parts.find((p) => p.kind === 'detail');
  // Before: two bare fields, so a printed label read "A-17 / 40" with no way to tell which was which.
  const line = (y) => detail.controls.filter((c) => c.y === y).map((c) => c.text ?? `[${c.field}]`);
  assert.deepEqual(line(0), ['sku', '[sku]']);
  assert.deepEqual(line(18), ['qty', '[qty]']);
  const caption = detail.controls[0];
  const field = detail.controls[1];
  assert.ok(caption.x + caption.w <= field.x, 'the caption sits beside its value, not over it');

  // Before: the title section was silently left unprinted.
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /title and notes/);
  const title = report.parts.find((p) => p.name === 'Title');
  assert.deepEqual(title.controls.map((c) => c.text), ['Stock', 'Aisle 4'], 'kept, so turning labels off brings them back');
});

test('validateReport caps the whole definition, not only each list', () => {
  // Every part and every control is inside its own cap; only the totals are over.
  const per = LIMITS.controls;
  const many = createReport();
  many.parts = Array.from({ length: Math.ceil(LIMITS.totalControls / per) + 1 }, () => {
    const p = createPart('detail');
    p.controls = Array.from({ length: per }, () => createControl('rect'));
    return p;
  });
  const controls = validateReport(many);
  assert.equal(controls.ok, false);
  assert.match(controls.errors[0], new RegExp(`report\\.parts: hold \\d+ controls in all; at most ${LIMITS.totalControls}`));

  const cond = { field: 'n', op: 'gt', value: 0, style: {} };
  const busy = createReport();
  const ctlCount = Math.floor(LIMITS.totalConditions / LIMITS.conditions) + 1;
  busy.parts[1].controls = Array.from({ length: ctlCount }, () => createControl('field', { field: 'n', conditions: Array(LIMITS.conditions).fill(cond) }));
  const conditions = validateReport(busy);
  assert.equal(conditions.ok, false);
  assert.match(conditions.errors[0], new RegExp(`hold ${ctlCount * LIMITS.conditions} conditions in all; at most ${LIMITS.totalConditions}`));

  // And the file route refuses it the same way.
  assert.equal(parseReport(serializeReport(busy)).report, null);
  // Exactly at the cap is fine.
  busy.parts[1].controls.pop();
  assert.ok(validateReport(busy).ok, validateReport(busy).errors.join('\n'));
});

test('parseReport returns errors instead of throwing on deep or odd values', () => {
  const nest = (n) => '['.repeat(n) + ']'.repeat(n);
  const inType = (type) => `{"version":1,"parts":[{"kind":"detail","controls":[{"type":${type}}]}]}`;
  const inputs = [
    // Valid JSON; before, turning the nested array into a type name overflowed the stack.
    inType(nest(100000)),
    inType(nest(LIMITS.depth + 1)),
    // Valid JSON; before, a toString that is not a function threw while choosing the schema.
    inType('{"toString":1}'),
  ];
  for (const json of inputs) {
    let out;
    assert.doesNotThrow(() => { out = parseReport(json); }, json.slice(0, 60));
    assert.equal(out.report, null, json.slice(0, 60));
    assert.ok(out.errors.length > 0 && out.errors.every((e) => typeof e === 'string'));
  }
  assert.match(parseReport(inType(nest(LIMITS.depth + 1))).errors[0], /levels deep/);
  assert.match(parseReport(inType('{"toString":1}')).errors.join('\n'), /controls\[0\]\.type: must be one of/, 'named by path, not a crash');
  // Brackets inside strings are text, not nesting, escaped quotes included.
  const text = createReport({ title: `\\"${'['.repeat(LIMITS.depth * 2)}` });
  assert.equal(parseReport(serializeReport(text)).report.title, text.title);
});

test('pageBox converts paper to px and never trusts the margin type', () => {
  assert.deepEqual(pageBox({ size: 'A4', orientation: 'portrait', margin: 10 }), { width: 793, height: 1122, margin: 38 });
  assert.deepEqual(pageBox({ size: 'A4', orientation: 'landscape', margin: 0 }), { width: 1122, height: 793, margin: 0 });
  assert.equal(pageBox({ margin: '10mm;x' }).margin, 38);
  assert.equal(pageBox(null).width, 793);
});

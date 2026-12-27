// Form specs: control inference, reconciliation against a changed table, and
// the value coercion that decides what actually reaches the database.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  inferControl, humanLabel, defaultForm, reconcileForm, moveField, patchField,
  coerceValue, displayValue, loadForms, saveForm, deleteForm,
} = await import('../src/utils/formLayout.js');
const { tableKey } = await import('../src/utils/gridPrefs.js');

const SCOPE = tableKey(1, 'public', 'orders');
const cols = [
  { name: 'id', type: 'integer', isPk: true, nullable: false },
  { name: 'customer_id', type: 'integer', isFk: true, nullable: true },
  { name: 'is_paid', type: 'boolean', nullable: true },
  { name: 'placed_at', type: 'timestamp', nullable: true },
  { name: 'due', type: 'date', nullable: true },
  { name: 'notes', type: 'text', nullable: true },
  { name: 'code', type: 'varchar', maxLength: 20, nullable: false },
];

beforeEach(() => store.clear());

test('controls are inferred from the column, longest concept first', () => {
  const got = Object.fromEntries(cols.map((c) => [c.name, inferControl(c)]));
  assert.deepEqual(got, {
    id: 'number',
    customer_id: 'select',      // an FK is a choice, even though it is an int
    is_paid: 'checkbox',
    placed_at: 'datetime',      // timestamp must not be read as "date"
    due: 'date',
    notes: 'text',
    code: 'text',
  });
  // A long varchar is a paragraph in practice; a JSON column always is.
  assert.equal(inferControl({ name: 'bio', type: 'varchar', maxLength: 4000 }), 'textarea');
  assert.equal(inferControl({ name: 'meta', type: 'jsonb' }), 'textarea');
  // Bare TEXT stays single-line: SQLite gives every string column that type.
  assert.equal(inferControl({ name: 'nm', type: 'TEXT' }), 'text');
  assert.equal(inferControl({ name: 'x', type: 'smallint' }), 'number');
  assert.equal(inferControl({}), 'text');
});

test('labels read like English, not like identifiers', () => {
  assert.equal(humanLabel('customer_id'), 'Customer id');
  assert.equal(humanLabel('placedAt'), 'Placed at');
  assert.equal(humanLabel('code'), 'Code');
  assert.equal(humanLabel('isbn_ISBN'), 'Isbn ISBN', 'an acronym keeps its case');
  assert.equal(humanLabel(''), '');
});

test('the default form covers every column, paragraphs full width', () => {
  const f = defaultForm(cols);
  assert.deepEqual(f.fields.map((x) => x.col), cols.map((c) => c.name));
  assert.equal(f.fields.find((x) => x.col === 'notes').width, 'half');
  assert.equal(defaultForm([{ name: 'meta', type: 'json' }]).fields[0].width, 'full', 'a paragraph gets the whole row');
  assert.equal(f.fields.find((x) => x.col === 'code').width, 'half');
  assert.ok(f.fields.every((x) => x.hidden === false));
});

test('a saved form reconciles against a table that has changed', () => {
  const saved = { fields: [
    { col: 'notes', label: 'Notes', control: 'textarea', width: 'full', hidden: false },
    { col: 'dropped', label: 'Gone', control: 'text', width: 'half', hidden: false },
    { col: 'id', label: 'ID', control: 'number', width: 'half', hidden: true },
  ] };
  const out = reconcileForm(saved, cols);
  const names = out.fields.map((f) => f.col);
  assert.equal(names.includes('dropped'), false, 'a field for a dropped column must go');
  assert.deepEqual(names.slice(0, 2), ['notes', 'id'], 'the designed order survives');
  assert.ok(names.includes('code'), 'a column added since must become editable, not vanish');
  assert.equal(out.fields.find((f) => f.col === 'id').hidden, true, 'design choices survive');
  // An empty or missing form falls back to the generated default.
  assert.equal(reconcileForm(null, cols).fields.length, cols.length);
  assert.equal(reconcileForm({ fields: [] }, cols).fields.length, cols.length);
});

test('fields move and patch without mutating the original', () => {
  const f = defaultForm(cols);
  const moved = moveField(f, 'is_paid', -1);
  assert.deepEqual(moved.fields.map((x) => x.col).slice(0, 3), ['id', 'is_paid', 'customer_id']);
  assert.deepEqual(f.fields.map((x) => x.col).slice(0, 3), ['id', 'customer_id', 'is_paid']);
  assert.equal(moveField(f, 'id', -1), f, 'moving past the start is a no-op');
  assert.equal(moveField(f, 'code', 1), f, 'moving past the end is a no-op');

  const patched = patchField(f, 'code', { label: 'Order code', width: 'full' });
  assert.equal(patched.fields.find((x) => x.col === 'code').label, 'Order code');
  assert.equal(f.fields.find((x) => x.col === 'code').label, 'Code');
});

test('values are coerced to what the database expects', () => {
  const num = { control: 'number' };
  const txt = { control: 'text' };
  const chk = { control: 'checkbox' };
  assert.equal(coerceValue(num, '12', { nullable: true }), 12);
  assert.equal(coerceValue(num, '', { nullable: true }), null, 'blank in a nullable column is NULL');
  assert.equal(coerceValue(txt, '', { nullable: false }), '', 'blank in a NOT NULL column stays empty text');
  assert.equal(coerceValue(num, 'abc', { nullable: true }), 'abc', 'a non-number is left for the DB to reject');
  assert.equal(coerceValue(chk, false, {}), false);
  assert.equal(coerceValue(chk, 1, {}), true);
});

test('stored values render into their control', () => {
  assert.equal(displayValue({ control: 'date' }, '2020-01-02 03:04:05'), '2020-01-02');
  assert.equal(displayValue({ control: 'datetime' }, '2020-01-02 03:04:05'), '2020-01-02T03:04');
  assert.equal(displayValue({ control: 'checkbox' }, 1), true);
  assert.equal(displayValue({ control: 'checkbox' }, 'false'), false);
  assert.equal(displayValue({ control: 'text' }, null), '');
  assert.equal(displayValue({ control: 'textarea' }, { a: 1 }), '{"a":1}');
});

test('named forms save, reload and delete per table', () => {
  saveForm(SCOPE, 'Entry', defaultForm(cols));
  const [f] = loadForms(SCOPE);
  assert.equal(f.name, 'Entry');
  assert.equal(f.fields.length, cols.length);
  assert.equal(loadForms(tableKey(1, 'public', 'other')).length, 0);
  // An unknown control is normalised rather than stored as-is.
  saveForm(SCOPE, 'Odd', { fields: [{ col: 'id', control: 'wat', width: 'huge' }] });
  const odd = loadForms(SCOPE).find((x) => x.name === 'Odd');
  assert.equal(odd.fields[0].control, 'text');
  assert.equal(odd.fields[0].width, 'half');
  deleteForm(SCOPE, 'Entry');
  assert.deepEqual(loadForms(SCOPE).map((x) => x.name), ['Odd']);
});

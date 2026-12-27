// Dragging schema objects into the editor. The decisions worth testing are the
// ones that produce SQL: a multi-table drop must never come out as a cross join,
// and an identifier must never be able to close its own quote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  serializeSelection, parseSelection, sqlForDrop, quoteIdent, quoteKindFor,
  NO_RELATIONSHIP, DRAG_MIME,
} from '../src/utils/objectDrag.js';

const orders = {
  type: 'table',
  schema: 'public',
  name: 'orders',
  columns: [{ name: 'id' }, { name: 'total' }],
  foreignKeys: [],
};
const items = {
  type: 'table',
  schema: 'public',
  name: 'order_items',
  columns: [{ name: 'id' }, { name: 'order_id' }, { name: 'qty' }],
  foreignKeys: [{ name: 'fk_oi', columns: ['order_id'], refSchema: 'public', refTable: 'orders', refColumns: ['id'] }],
};
const audit = { type: 'table', schema: 'public', name: 'audit_log', columns: [{ name: 'id' }] };

/* ── payload ─────────────────────────────────────────────────────────────── */

test('the payload round-trips through a dataTransfer string', () => {
  const back = parseSelection(serializeSelection([orders, items]));
  assert.equal(back.length, 2);
  assert.deepEqual(back[0], { type: 'table', name: 'orders', schema: 'public', columns: ['id', 'total'] });
  assert.equal(back[1].foreignKeys[0].refTable, 'orders');
});

test('the payload carries only what the drop needs', () => {
  const fat = { ...orders, rowCount: 90000, definition: 'SELECT …', indexes: [{ name: 'ix' }] };
  const back = parseSelection(serializeSelection([fat]));
  assert.equal(back[0].rowCount, undefined);
  assert.equal(back[0].definition, undefined);
  assert.equal(back[0].indexes, undefined);
});

test('a plain-text drop from elsewhere is one name, not a guess at a separator', () => {
  assert.deepEqual(parseSelection('customers'), [{ type: 'table', name: 'customers' }]);
  // Commas are part of the name, not a list: "order, items" is not two tables.
  assert.deepEqual(parseSelection('order, items'), [{ type: 'table', name: 'order, items' }]);
  assert.deepEqual(parseSelection(''), []);
  assert.deepEqual(parseSelection(null), []);
});

test('text that starts like JSON but is not ours is still one name', () => {
  assert.deepEqual(parseSelection('[not json'), [{ type: 'table', name: '[not json' }]);
});

test('an unnamed item is dropped rather than quoted as an empty identifier', () => {
  assert.equal(serializeSelection([{ type: 'table', name: '  ' }, null, 'x']), '[]');
});

/* ── quoting ─────────────────────────────────────────────────────────────── */

test('identifiers are quoted per dialect', () => {
  assert.equal(quoteIdent('orders', 'postgres'), '"orders"');
  assert.equal(quoteIdent('orders', 'mysql'), '`orders`');
  assert.equal(quoteIdent('orders', 'mssql'), '[orders]');
  assert.equal(quoteIdent('orders', null), '"orders"');
});

test('a quote inside an identifier cannot break out', () => {
  // The injection: a name carrying the closing delimiter would end the quote and
  // the rest would be parsed as SQL.
  assert.equal(quoteIdent('a"b', 'postgres'), '"a""b"');
  assert.equal(quoteIdent('a`b', 'mysql'), '`a``b`');
  assert.equal(quoteIdent('a]b', 'mssql'), '[a]]b]');
  assert.equal(quoteIdent('x"; DROP TABLE t; --', 'postgres'), '"x""; DROP TABLE t; --"');
});

test('the quoting kind comes from the catalogue, not the engine name', () => {
  assert.equal(quoteKindFor('supabase'), 'postgres');
  assert.equal(quoteKindFor('mariadb'), 'mysql');
  assert.equal(quoteKindFor('azuresql'), 'mssql');
  assert.equal(quoteKindFor('not-a-database'), null);
});

/* ── names mode ──────────────────────────────────────────────────────────── */

test('names mode is a comma-separated list for a SELECT list', () => {
  const cols = [
    { type: 'column', schema: 'public', table: 'orders', name: 'id' },
    { type: 'column', schema: 'public', table: 'orders', name: 'total' },
  ];
  assert.equal(sqlForDrop(cols, { kind: 'postgres', mode: 'names' }), '"orders"."id", "orders"."total"');
  assert.equal(sqlForDrop([orders], { kind: 'mysql', mode: 'names' }), '`public`.`orders`');
});

test('an empty selection inserts nothing at all', () => {
  assert.equal(sqlForDrop([], { mode: 'select' }), '');
  assert.equal(sqlForDrop(null, { mode: 'names' }), '');
});

/* ── select mode ─────────────────────────────────────────────────────────── */

test('one table becomes a SELECT naming its columns, not SELECT *', () => {
  assert.equal(
    sqlForDrop([orders], { kind: 'postgres', mode: 'select' }),
    'SELECT "public"."orders"."id", "public"."orders"."total"\nFROM "public"."orders";',
  );
});

test('a table with no known columns falls back to *', () => {
  const sql = sqlForDrop([{ type: 'table', name: 'orders' }], { kind: 'postgres', mode: 'select' });
  assert.equal(sql, 'SELECT *\nFROM "orders";');
});

test('two related tables join on the foreign key', () => {
  const sql = sqlForDrop([orders, items], { kind: 'postgres', mode: 'select' });
  assert.match(sql, /JOIN "public"\."order_items" ON "public"\."order_items"\."order_id" = "public"\."orders"\."id"/);
  assert.ok(!sql.includes('LEFT JOIN'), sql);
  assert.ok(!sql.includes(NO_RELATIONSHIP), sql);
  // Several tables: `t.*` each rather than an unreadable column list.
  assert.match(sql, /SELECT "public"\."orders"\.\*, "public"\."order_items"\.\*/);
});

test('the foreign key is found when the child is dropped first', () => {
  const sql = sqlForDrop([items, orders], { kind: 'postgres', mode: 'select' });
  assert.match(sql, /FROM "public"\."order_items"/);
  assert.match(sql, /JOIN "public"\."orders" ON "public"\."order_items"\."order_id" = "public"\."orders"\."id"/);
});

test('unrelated tables are NEVER a silent cross join', () => {
  const sql = sqlForDrop([orders, audit], { kind: 'postgres', mode: 'select' });
  // The failure: `FROM a, b` reads like a normal query and returns rows(a)×rows(b).
  assert.ok(!/FROM .*,/.test(sql), sql);
  assert.match(sql, /LEFT JOIN "public"\."audit_log" ON /);
  assert.ok(sql.includes(NO_RELATIONSHIP), sql);
});

test('a composite foreign key produces every equality, ANDed', () => {
  const child = {
    type: 'table',
    schema: 'public',
    name: 'line',
    foreignKeys: [{ columns: ['oid', 'seq'], refSchema: 'public', refTable: 'orders', refColumns: ['id', 'rev'] }],
  };
  const sql = sqlForDrop([orders, child], { kind: 'postgres', mode: 'select' });
  assert.match(sql, /"public"\."line"\."oid" = "public"\."orders"\."id" AND "public"\."line"\."seq" = "public"\."orders"\."rev"/);
});

test('dragged columns pick the SELECT list and imply their own FROM', () => {
  const sql = sqlForDrop([
    { type: 'column', schema: 'public', table: 'orders', name: 'id' },
    { type: 'column', schema: 'public', table: 'order_items', name: 'qty' },
  ], { kind: 'postgres', mode: 'select' });
  assert.match(sql, /^SELECT "orders"\."id", "order_items"\."qty"\n/);
  assert.match(sql, /FROM "public"\."orders"/);
  // No foreign keys travel with a column, so the join is marked rather than guessed.
  assert.ok(sql.includes(NO_RELATIONSHIP), sql);
});

test('a column dropped from a table already in the selection does not duplicate the FROM', () => {
  const sql = sqlForDrop([orders, { type: 'column', schema: 'public', table: 'orders', name: 'total' }], {
    kind: 'postgres', mode: 'select',
  });
  assert.equal(sql.match(/"public"\."orders"/g).length, 1);
  assert.ok(!sql.includes('JOIN'), sql);
});

test('the mime type is private, so a drop from another app lands on text/plain', () => {
  assert.ok(DRAG_MIME.startsWith('application/'));
});

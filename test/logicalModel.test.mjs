// Logical vs physical models. The conversions are deliberately asymmetric —
// going logical LOSES engine detail on purpose — so these tests pin exactly
// which facts have to survive each direction and a round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toLogical, toPhysical, logicalTypeOf, physicalTypeOf, isJunctionTable,
  singular, describeLogical, LOGICAL_TYPES,
} from '../src/utils/logicalModel.js';

const col = (name, type, extra = {}) => ({ name, type, nullable: true, ...extra });

const shop = {
  tables: [
    {
      name: 'customers', kind: 'table',
      columns: [col('id', 'integer', { nullable: false }), col('email', 'varchar(255)', { nullable: false, isUnique: true }), col('name', 'text')],
      primaryKey: ['id'], foreignKeys: [], indices: [], uniques: [],
    },
    {
      name: 'orders', kind: 'table',
      columns: [col('id', 'bigserial', { nullable: false }), col('customer_id', 'integer', { nullable: false }), col('total', 'numeric(10,2)')],
      primaryKey: ['id'],
      foreignKeys: [{ name: 'fk_o_c', columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
      indices: [], uniques: [],
    },
    {
      name: 'products', kind: 'table',
      columns: [col('id', 'integer', { nullable: false }), col('sku', 'text')],
      primaryKey: ['id'], foreignKeys: [], indices: [], uniques: [],
    },
    {
      // A pure junction: PK is exactly the two FKs, nothing else.
      name: 'order_products', kind: 'table',
      columns: [col('order_id', 'integer', { nullable: false }), col('product_id', 'integer', { nullable: false })],
      primaryKey: ['order_id', 'product_id'],
      foreignKeys: [
        { name: 'f1', columns: ['order_id'], refTable: 'orders', refColumns: ['id'] },
        { name: 'f2', columns: ['product_id'], refTable: 'products', refColumns: ['id'] },
      ],
      indices: [], uniques: [],
    },
  ],
};

// ── type mapping ─────────────────────────────────────────────────────────────

test('physical types map to the small logical set', () => {
  const cases = {
    'character varying(255)': 'text', text: 'text', 'nvarchar(max)': 'text',
    integer: 'integer', int4: 'integer', bigint: 'integer', 'NUMBER(10)': 'integer', bigserial: 'integer',
    'numeric(10,2)': 'decimal', 'double precision': 'decimal', money: 'decimal',
    boolean: 'boolean', bit: 'boolean', 'tinyint(1)': 'integer',
    // Postgres bit strings are binary data, not booleans.
    'bit varying': 'binary', varbit: 'binary',
    timestamptz: 'datetime', datetime2: 'datetime', date: 'date',
    uuid: 'uuid', uniqueidentifier: 'uuid',
    jsonb: 'json', bytea: 'binary', blob: 'binary',
  };
  for (const [physical, expected] of Object.entries(cases)) {
    assert.equal(logicalTypeOf(physical), expected, `${physical} should be ${expected}`);
  }
});

test('an unrecognised type lands on text rather than throwing', () => {
  assert.equal(logicalTypeOf('some_vendor_type'), 'text');
  assert.equal(logicalTypeOf(null), 'text');
});

test('every logical type has a physical spelling in every engine', () => {
  for (const engine of ['postgresql', 'mysql', 'mssql', 'sqlite', 'oracle']) {
    for (const t of LOGICAL_TYPES) {
      const p = physicalTypeOf(t, engine);
      assert.ok(p && typeof p === 'string', `${engine} has no type for ${t}`);
    }
  }
});

test('the engines genuinely differ', () => {
  // If they did not, there would be no point choosing one.
  const pg = physicalTypeOf('datetime', 'postgresql');
  const ms = physicalTypeOf('datetime', 'mssql');
  const my = physicalTypeOf('datetime', 'mysql');
  assert.notEqual(pg, ms);
  assert.notEqual(pg, my);
  assert.equal(physicalTypeOf('boolean', 'mssql'), 'bit');
  assert.equal(physicalTypeOf('boolean', 'postgresql'), 'boolean');
});

test('an unknown engine falls back rather than producing undefined', () => {
  assert.ok(physicalTypeOf('text', 'some-new-database'));
});

// ── junction detection ───────────────────────────────────────────────────────

test('a pure link table is recognised as a junction', () => {
  assert.equal(isJunctionTable(shop.tables[3]), true);
});

test('a link table WITH payload is an entity, not a junction', () => {
  // "Enrolment" with a grade is a thing in its own right, and collapsing it
  // would silently delete the grade from the model.
  const enrolment = {
    ...shop.tables[3],
    name: 'enrolments',
    columns: [...shop.tables[3].columns, col('grade', 'text')],
  };
  assert.equal(isJunctionTable(enrolment), false);
});

test('an ordinary table is not a junction', () => {
  assert.equal(isJunctionTable(shop.tables[0]), false);
  assert.equal(isJunctionTable(shop.tables[1]), false, 'one FK is not a junction');
});

// ── physical -> logical ──────────────────────────────────────────────────────

test('entities are derived, and the junction is collapsed away', () => {
  const l = toLogical(shop);
  const names = l.entities.map((e) => e.name).sort();
  assert.deepEqual(names, ['customers', 'orders', 'products']);
  assert.ok(!names.includes('order_products'), 'a junction is a relationship, not an entity');
});

test('the collapsed junction becomes one many-to-many', () => {
  const l = toLogical(shop);
  const m2m = l.relationships.filter((r) => r.cardinality === 'many-to-many');
  assert.equal(m2m.length, 1);
  assert.equal(m2m[0].through, 'order_products');
  assert.deepEqual([m2m[0].from, m2m[0].to].sort(), ['orders', 'products']);
});

test('a plain FK becomes many-to-one', () => {
  const l = toLogical(shop);
  const rel = l.relationships.find((r) => r.from === 'orders' && r.to === 'customers');
  assert.equal(rel.cardinality, 'many-to-one');
  assert.equal(rel.optional, false, 'a NOT NULL FK is a required relationship');
});

test('a unique FK is one-to-one', () => {
  const oneToOne = {
    tables: [
      { name: 'users', kind: 'table', columns: [col('id', 'int', { nullable: false })], primaryKey: ['id'], foreignKeys: [] },
      {
        name: 'profiles', kind: 'table',
        columns: [col('id', 'int', { nullable: false }), col('user_id', 'int', { nullable: false, isUnique: true })],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['user_id'], refTable: 'users', refColumns: ['id'] }],
      },
    ],
  };
  const rel = toLogical(oneToOne).relationships.find((r) => r.from === 'profiles');
  assert.equal(rel.cardinality, 'one-to-one');
});

test('a nullable FK is an optional relationship', () => {
  const s = {
    tables: [
      { name: 'a', kind: 'table', columns: [col('id', 'int', { nullable: false })], primaryKey: ['id'], foreignKeys: [] },
      {
        name: 'b', kind: 'table',
        columns: [col('id', 'int', { nullable: false }), col('a_id', 'int', { nullable: true })],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['a_id'], refTable: 'a', refColumns: ['id'] }],
      },
    ],
  };
  assert.equal(toLogical(s).relationships[0].optional, true);
});

test('the logical model carries no engine types and no schema', () => {
  const l = toLogical(shop);
  const json = JSON.stringify(l);
  assert.ok(!/varchar|numeric|bigserial|timestamptz/i.test(json),
    'an engine type leaked into the logical model');
  for (const e of l.entities) {
    for (const a of e.attributes) {
      assert.ok(LOGICAL_TYPES.includes(a.type), `${a.name} has non-logical type ${a.type}`);
    }
  }
});

test('identifiers and required flags survive the abstraction', () => {
  const l = toLogical(shop);
  const customers = l.entities.find((e) => e.name === 'customers');
  assert.equal(customers.attributes.find((a) => a.name === 'id').identifier, true);
  assert.equal(customers.attributes.find((a) => a.name === 'email').required, true);
  assert.equal(customers.attributes.find((a) => a.name === 'email').unique, true);
  assert.equal(customers.attributes.find((a) => a.name === 'name').required, false);
});

test('views are not entities', () => {
  const withView = { tables: [...shop.tables, { name: 'v', type: 'VIEW', kind: 'table', columns: [], primaryKey: [] }] };
  assert.ok(!toLogical(withView).entities.some((e) => e.name === 'v'));
});

test('collapsing can be turned off', () => {
  const l = toLogical(shop, { collapseJunctions: false });
  assert.ok(l.entities.some((e) => e.name === 'order_products'));
  assert.equal(l.relationships.filter((r) => r.cardinality === 'many-to-many').length, 0);
});

// ── logical -> physical ──────────────────────────────────────────────────────

test('a logical model becomes tables with engine-specific types', () => {
  const logical = {
    entities: [{
      name: 'people',
      attributes: [
        { name: 'id', type: 'integer', identifier: true, required: true },
        { name: 'joined', type: 'datetime', required: true },
      ],
    }],
    relationships: [],
  };
  const pg = toPhysical(logical, 'postgresql').schemas[0].tables[0];
  const ms = toPhysical(logical, 'mssql').schemas[0].tables[0];
  assert.equal(pg.columns.find((c) => c.name === 'joined').type, 'timestamptz');
  assert.equal(ms.columns.find((c) => c.name === 'joined').type, 'datetime2');
  assert.deepEqual(pg.primaryKey, ['id']);
});

test('an entity with no identifier gets a surrogate key', () => {
  // A logical model may stay silent about keys; a physical one cannot.
  const logical = { entities: [{ name: 'notes', attributes: [{ name: 'body', type: 'text' }] }], relationships: [] };
  const t = toPhysical(logical).schemas[0].tables[0];
  assert.deepEqual(t.primaryKey, ['id']);
  assert.equal(t.columns[0].name, 'id', 'the key should read first');
  assert.equal(t.columns[0].isAutoIncrement, true);
  assert.deepEqual(t.columns.map((c) => c.ordinal), [0, 1], 'ordinals must be renumbered after the unshift');
});

test('many-to-many becomes a junction table with two FKs', () => {
  const logical = {
    entities: [
      { name: 'orders', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
      { name: 'products', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
    ],
    relationships: [{ from: 'orders', to: 'products', cardinality: 'many-to-many' }],
  };
  const tables = toPhysical(logical).schemas[0].tables;
  const j = tables.find((t) => t.name === 'orders_products');
  assert.ok(j, `no junction table produced: ${tables.map((t) => t.name)}`);
  assert.deepEqual(j.primaryKey.sort(), ['order_id', 'product_id']);
  assert.equal(j.foreignKeys.length, 2);
});

test('many-to-one adds the FK column on the child side', () => {
  const logical = {
    entities: [
      { name: 'customers', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
      { name: 'orders', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
    ],
    relationships: [{ from: 'orders', to: 'customers', cardinality: 'many-to-one', optional: false }],
  };
  const orders = toPhysical(logical).schemas[0].tables.find((t) => t.name === 'orders');
  const fkCol = orders.columns.find((c) => c.name === 'customer_id');
  assert.ok(fkCol, 'the FK column should be generated');
  assert.equal(fkCol.nullable, false, 'a required relationship is NOT NULL');
  assert.equal(orders.foreignKeys[0].refTable, 'customers');
});

test('a one-to-one FK is made unique', () => {
  const logical = {
    entities: [
      { name: 'users', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
      { name: 'profiles', attributes: [{ name: 'id', type: 'integer', identifier: true }] },
    ],
    relationships: [{ from: 'profiles', to: 'users', cardinality: 'one-to-one' }],
  };
  const profiles = toPhysical(logical).schemas[0].tables.find((t) => t.name === 'profiles');
  assert.equal(profiles.columns.find((c) => c.name === 'user_id').isUnique, true,
    'without the unique constraint it is just a one-to-many');
});

// ── round trip ───────────────────────────────────────────────────────────────

test('a round trip preserves entities, keys and relationship shape', () => {
  const logical = toLogical(shop);
  const physical = toPhysical(logical, 'postgresql');
  const again = toLogical(physical);

  assert.deepEqual(
    again.entities.map((e) => e.name).sort(),
    logical.entities.map((e) => e.name).sort(),
    'entities must survive the trip',
  );
  const m2mBefore = logical.relationships.filter((r) => r.cardinality === 'many-to-many').length;
  const m2mAfter = again.relationships.filter((r) => r.cardinality === 'many-to-many').length;
  assert.equal(m2mAfter, m2mBefore, 'the many-to-many must not decay into two many-to-ones');
});

test('a round trip does NOT claim to preserve engine types', () => {
  // Abstraction is lossy on purpose. numeric(10,2) becomes "decimal" becomes
  // numeric(12,2): equivalent in kind, not identical. Pinning this stops anyone
  // relying on a fidelity the design never promised.
  const original = shop.tables.find((t) => t.name === 'orders').columns.find((c) => c.name === 'total').type;
  const back = toPhysical(toLogical(shop), 'postgresql')
    .schemas[0].tables.find((t) => t.name === 'orders')
    .columns.find((c) => c.name === 'total').type;
  assert.equal(original, 'numeric(10,2)');
  assert.equal(back, 'numeric(12,2)');
  assert.notEqual(original, back);
});

test('singular() makes readable FK names', () => {
  assert.equal(singular('orders'), 'order');
  assert.equal(singular('categories'), 'category');
  assert.equal(singular('boxes'), 'box');
  assert.equal(singular('address'), 'address', 'a word ending in ss is already singular');
  assert.equal(singular('person'), 'person');
});

test('describeLogical summarises for the UI', () => {
  const d = describeLogical(toLogical(shop));
  assert.match(d, /3 entities/);
  assert.match(d, /many-to-many/);
  assert.equal(describeLogical({ entities: [{}], relationships: [] }), '1 entity, 0 relationships');
});

test('empty and malformed input does not throw', () => {
  assert.deepEqual(toLogical(null).entities, []);
  assert.deepEqual(toLogical({}).entities, []);
  assert.deepEqual(toPhysical(null).schemas[0].tables, []);
});

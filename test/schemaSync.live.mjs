/**
 * Schema sync against a real, throwaway PostgreSQL. `public` holds tables, indexes and keys with the
 * same names as the compared schema `app`, and must not change. Not part of `npm test` (it starts a
 * server): node --test test/schemaSync.live.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { servers } from '../scripts/translateServers.mjs';
import { introspectSchema } from '../server/drivers.js';
import { buildRelationalSchema } from '../src/utils/relationalModel.js';
import { compareSchemas, syncDDL } from '../src/utils/schemaCompare.js';

const pg = createRequire(import.meta.url)('pg');

const OLD = (s) => `
  CREATE TABLE ${s}.lookup (id int PRIMARY KEY);
  CREATE TABLE ${s}.customers (id text PRIMARY KEY, name varchar(10), code int, ref_id int, n serial,
    CONSTRAINT fk_customers_ref FOREIGN KEY (ref_id) REFERENCES ${s}.lookup (id));
  CREATE UNIQUE INDEX ux_customers_code ON ${s}.customers (code);
  CREATE TABLE ${s}.a_parent (id int PRIMARY KEY);
  CREATE TABLE ${s}.b_child (id int PRIMARY KEY, parent_id int REFERENCES ${s}.a_parent (id), code int REFERENCES ${s}.customers (code));
  CREATE TABLE ${s}.c_one (id int PRIMARY KEY, two_id int);
  CREATE TABLE ${s}.d_two (id int PRIMARY KEY, one_id int REFERENCES ${s}.c_one (id));
  ALTER TABLE ${s}.c_one ADD CONSTRAINT fk_one_two FOREIGN KEY (two_id) REFERENCES ${s}.d_two (id);
  INSERT INTO ${s}.customers (id, name, code) VALUES (1, 'kept', 7);
  INSERT INTO ${s}.a_parent VALUES (1);
  INSERT INTO ${s}.b_child VALUES (1, 1, 7);
`;

// Sync has to create whole numbers, a sized decimal and two auto-numbered columns.
const NEW = `
  CREATE TABLE src.lookup (id int PRIMARY KEY);
  CREATE TABLE src.customers (id text PRIMARY KEY, name varchar(50), ref_id int, n serial, extra int, big serial, price numeric(10,2));
  CREATE INDEX ix_customers_extra ON src.customers (extra);
  CREATE TABLE src.notes (id bigserial PRIMARY KEY, customer_id text REFERENCES src.customers (id), currency_id text REFERENCES shared.currency (id), stars smallint);
  CREATE INDEX ix_notes_customer ON src.notes (customer_id);
`;

/** Everything about a schema: columns, indexes, constraints and the rows of customers. */
const snapshot = async (db, s) => {
  const q = async (sql) => (await db.query(sql, [s])).rows;
  return {
    columns: await q('SELECT table_name, column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns WHERE table_schema = $1 ORDER BY 1, ordinal_position'),
    indexes: await q('SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 ORDER BY 1'),
    constraints: await q('SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = $1::regnamespace ORDER BY 1, 2'),
    rows: (await db.query(`SELECT * FROM ${s}.customers ORDER BY id`)).rows,
  };
};

test('sync changes the compared schema and leaves the same-named tables elsewhere alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  const stops = [];
  try {
    const conn = { ...await servers(dir, stops).postgresql(), type: 'postgres' };
    const db = new pg.Client({ host: conn.host, port: conn.port, user: conn.username, password: conn.password, database: conn.database });
    await db.connect();
    stops.push(() => db.end());
    await db.query('CREATE SCHEMA app; CREATE SCHEMA src; CREATE SCHEMA shared; CREATE TABLE shared.currency (id text PRIMARY KEY)');
    await db.query(OLD('public'));
    await db.query(OLD('app'));
    await db.query(NEW);
    const before = await snapshot(db, 'public');

    const tables = async () => {
      const raw = await introspectSchema(conn);
      assert.ok(raw.success, raw.error);
      const model = buildRelationalSchema(raw, { engine: 'postgres' });
      return (name) => model.schemas.find((s) => s.name === name).tables;
    };
    let of = await tables();
    const { statements } = syncDDL(compareSchemas(of('src'), of('app')), 'postgres', { includeDestructive: true, targetSchema: 'app' });
    console.log(statements.map((s) => s.sql).join('\n'));
    let failed = null;
    for (const { sql } of statements) {   // one at a time, stopping at the first failure, as the window does
      try { await db.query(sql); } catch (e) { failed = `${e.message}\n  in: ${sql}`; break; }
    }

    assert.deepEqual(await snapshot(db, 'public'), before, 'public was changed');
    assert.equal(failed, null);
    // Each schema numbers from its own sequence: sync must not point app at src's.
    const n = await db.query("SELECT column_default FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'customers' AND column_name = 'n'");
    assert.match(n.rows[0].column_default, /app\.customers_n_seq/);
    const made = await db.query("SELECT table_name || '.' || column_name AS at, column_default AS d FROM information_schema.columns WHERE table_schema = 'app' AND column_name IN ('id', 'big') AND table_name IN ('notes', 'customers') AND column_default IS NOT NULL ORDER BY 1");
    assert.deepEqual(made.rows.map((r) => [r.at, /app\.\w+_seq/.test(r.d), r.d.includes('src')]), [['customers.big', true, false], ['notes.id', true, false]]);
    of = await tables();
    const left = compareSchemas(of('src'), of('app'));
    assert.deepEqual([left.added, left.removed, left.changed], [[], [], []]);
  } finally {
    // A teardown error must not replace the assertion that got us here.
    for (const stop of stops.reverse()) await Promise.resolve().then(stop).catch((e) => console.log(`teardown: ${e.message}`));
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`teardown: ${e.message}`); }
  }
});

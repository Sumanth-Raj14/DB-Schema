// Changing a default or a primary key on SQLite rebuilds the table. On real files:
// rows, indexes, triggers, foreign keys and views survive, and a failure at any
// point leaves the database exactly as it was.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { planRebuild, runRebuild, rewriteTable, asDefault } from '../server/sqliteRebuild.js';
import { sqliteRebuild } from '../server/drivers.js';
import { asReadOnly } from '../server/writeGate.js';

const dir = mkdtempSync(join(tmpdir(), 'rebuild-'));
const open = [];
after(() => { open.forEach((db) => db.close()); rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const make = (sql) => {
  const file = join(dir, `${++n}.db`);
  const db = new Database(file);
  db.exec(sql);
  open.push(db);
  return Object.assign(db, { file });
};
const all = (db, sql) => db.prepare(sql).all();
/** Everything in the file: the schema as written and every row with its rowid. */
const dump = (db) => ({
  schema: all(db, 'SELECT type, name, sql FROM sqlite_master ORDER BY type, name'),
  rows: all(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => [name, all(db, `SELECT * FROM "${name}"`)]),
});

const SHOP = `
  CREATE TABLE parent (
    id INTEGER PRIMARY KEY,  -- the key
    code TEXT NOT NULL,
    note TEXT CONSTRAINT note_default DEFAULT 'x' CHECK (length(note) < 9),
    qty INTEGER DEFAULT 1 COLLATE BINARY
  );
  CREATE UNIQUE INDEX parent_code ON parent (code);
  CREATE INDEX parent_note ON parent (note) WHERE note IS NOT NULL;
  CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE);
  CREATE TABLE log (what TEXT);
  CREATE TRIGGER parent_in AFTER INSERT ON parent BEGIN INSERT INTO log VALUES ('in ' || NEW.code); END;
  CREATE TRIGGER parent_out AFTER DELETE ON parent BEGIN INSERT INTO log VALUES ('out'); END;
  CREATE TRIGGER child_out AFTER DELETE ON child BEGIN INSERT INTO log VALUES ('child out'); END;
  CREATE VIEW parents AS SELECT p.id, p.code, COUNT(c.id) AS kids FROM parent p LEFT JOIN child c ON c.parent_id = p.id GROUP BY p.id;
  CREATE TRIGGER child_in AFTER INSERT ON child BEGIN UPDATE parent SET qty = qty + 1 WHERE id = NEW.parent_id; END;
  CREATE VIEW busy AS SELECT code FROM parents WHERE kids > 1;
  INSERT INTO parent (id, code, note) VALUES (1, 'a', 'n1'), (5, 'b', NULL);
  INSERT INTO child VALUES (1, 1), (2, 1), (3, 5);
  DELETE FROM log;
`;

test('a new default keeps rows, child rows, indexes, triggers, foreign keys and views', () => {
  const db = make(SHOP);
  const before = dump(db);
  const statements = runRebuild(db, { table: 'parent', defaults: { note: 'new', qty: '2 + 3' } });
  assert.equal(statements[0], 'PRAGMA foreign_keys = OFF');
  const after = dump(db);
  // Every row of every table: the cascade did not fire and no trigger ran.
  assert.deepEqual(after.rows.sort(), before.rows.sort());
  const rest = (d) => d.schema.filter((o) => !(o.type === 'table' && o.name === 'parent'));
  assert.deepEqual(rest(after), rest(before));
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'parent'").get().sql;
  assert.match(sql, /-- the key/);
  assert.match(sql, /CHECK \(length\(note\) < 9\)/);
  assert.match(sql, /COLLATE BINARY/);
  assert.doesNotMatch(sql, /note_default|'x'/);

  db.exec("INSERT INTO parent (id, code, note) VALUES (7, 'c', 'ok')");
  db.exec("INSERT INTO parent (id, code) VALUES (8, 'd')");
  assert.deepEqual(db.prepare('SELECT note, qty FROM parent WHERE id = 8').get(), { note: 'new', qty: 5 });
  assert.deepEqual(all(db, 'SELECT what FROM log').map((r) => r.what), ['in c', 'in d']);
  assert.throws(() => db.exec("INSERT INTO parent (id, code) VALUES (9, 'a')"), /UNIQUE/);
  assert.throws(() => db.exec("INSERT INTO parent (id, code, note) VALUES (9, 'z', 'much too long')"), /CHECK/);
  assert.throws(() => db.exec('INSERT INTO child VALUES (9, 999)'), /FOREIGN KEY/);
  assert.equal(all(db, 'SELECT * FROM parents').length, 4);
  assert.deepEqual(all(db, 'SELECT code FROM busy'), [{ code: 'a' }]);
  db.exec('INSERT INTO child VALUES (4, 7)');
  assert.equal(db.prepare('SELECT qty FROM parent WHERE id = 7').get().qty, 6, "another table's trigger still writes here");
  db.exec('DELETE FROM child WHERE id = 4');
  db.exec('DELETE FROM parent WHERE id = 1');
  assert.equal(all(db, 'SELECT * FROM child').length, 1, 'ON DELETE CASCADE still works');
});

test('taking a default away', () => {
  const db = make('CREATE TABLE t (a INTEGER, b TEXT NOT NULL DEFAULT (lower(\'Q\')), c INTEGER DEFAULT -1);');
  runRebuild(db, { table: 't', defaults: { b: '', c: '' } });
  assert.deepEqual(all(db, 'PRAGMA table_info(t)').map((c) => [c.dflt_value, c.notnull]), [[null, 0], [null, 1], [null, 0]]);
});

test('a new primary key, from a table constraint to two columns, keeps every rowid', () => {
  const db = make(`CREATE TABLE t (a TEXT, b INTEGER, c, CONSTRAINT pk PRIMARY KEY (a) ON CONFLICT REPLACE);
    INSERT INTO t (rowid, a, b, c) VALUES (10, 'x', 1, x'00ff'), (20, 'y', 2, 1.5);`);
  runRebuild(db, { table: 't', primaryKey: ['a', 'b'], notNull: { a: true, b: true } });
  assert.deepEqual(all(db, 'SELECT rowid AS r, a, b FROM t'), [{ r: 10, a: 'x', b: 1 }, { r: 20, a: 'y', b: 2 }]);
  assert.deepEqual(all(db, 'PRAGMA table_info(t)').map((c) => [c.name, c.pk, c.notnull]), [['a', 1, 1], ['b', 2, 1], ['c', 0, 0]]);
  runRebuild(db, { table: 't', primaryKey: [] });
  assert.deepEqual(all(db, 'PRAGMA table_info(t)').map((c) => c.pk), [0, 0, 0]);
  assert.deepEqual(all(db, 'SELECT rowid AS r FROM t'), [{ r: 10 }, { r: 20 }]);
});

test('dropping an AUTOINCREMENT key keeps the numbers; keeping it keeps the counter', () => {
  const db = make(`CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT DEFAULT 'a');
    INSERT INTO t DEFAULT VALUES; INSERT INTO t DEFAULT VALUES; INSERT INTO t DEFAULT VALUES; DELETE FROM t WHERE id = 3;`);
  runRebuild(db, { table: 't', defaults: { v: 'b' } });
  db.exec('INSERT INTO t DEFAULT VALUES');
  assert.deepEqual(all(db, 'SELECT id FROM t').map((r) => r.id), [1, 2, 4], '3 was handed out before and stays used');
  runRebuild(db, { table: 't', primaryKey: [] });
  assert.deepEqual(all(db, 'SELECT rowid AS r, id FROM t'), [{ r: 1, id: 1 }, { r: 2, id: 2 }, { r: 4, id: 4 }]);
});

test('a self-referencing table and a WITHOUT ROWID table', () => {
  const db = make(`CREATE TABLE node (id INTEGER PRIMARY KEY, up INTEGER REFERENCES node(id) ON DELETE SET DEFAULT, k TEXT);
    INSERT INTO node VALUES (1, NULL, 'a'), (2, 1, 'b');
    CREATE TABLE pair (a TEXT, b TEXT, PRIMARY KEY (a)) WITHOUT ROWID; INSERT INTO pair VALUES ('p', 'q');`);
  runRebuild(db, { table: 'node', defaults: { k: 'z' } });
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'node'").get().sql, /REFERENCES node\(id\) ON DELETE SET DEFAULT/);
  assert.deepEqual(all(db, 'PRAGMA foreign_key_check'), []);
  runRebuild(db, { table: 'pair', primaryKey: ['b'], notNull: { b: true } });
  assert.deepEqual(all(db, 'SELECT * FROM pair'), [{ a: 'p', b: 'q' }]);
});

test('a failure after the old table is already gone rolls all of it back', () => {
  const db = make(SHOP);
  const before = dump(db);
  // child points at parent(id): with the key moved to code, that is found only by the checks at the end.
  assert.throws(() => runRebuild(db, { table: 'parent', primaryKey: ['code'] }), /foreign keys of "child"/);
  assert.deepEqual(dump(db), before);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.throws(() => db.exec('INSERT INTO child VALUES (9, 999)'), /FOREIGN KEY/);
});

test('rows that do not fit the new key are refused, and nothing changes', () => {
  const db = make(`CREATE TABLE t (a INTEGER, b TEXT UNIQUE ON CONFLICT IGNORE);
    INSERT INTO t VALUES (1, 'x'), (1, 'y');`);
  const before = dump(db);
  assert.throws(() => runRebuild(db, { table: 't', primaryKey: ['a'], notNull: { a: true } }), /UNIQUE|datatype/i);
  assert.deepEqual(dump(db), before);
  db.exec('INSERT INTO t VALUES (NULL, NULL)');
  assert.throws(() => runRebuild(db, { table: 't', primaryKey: ['a'] }), /no value/);
  assert.equal(all(db, 'SELECT * FROM t').length, 3);
});

test('a table altered after the SQL was shown is not rebuilt from the old picture', () => {
  const db = make("CREATE TABLE t (a INTEGER, b TEXT); INSERT INTO t VALUES (1, 'x');");
  const change = { table: 't', defaults: { b: 'y' } };
  const shown = planRebuild(db, change).statements;
  db.exec("ALTER TABLE t ADD COLUMN later TEXT DEFAULT 'kept'");
  assert.throws(() => runRebuild(db, change, shown), /changed since/);
  assert.deepEqual(all(db, 'SELECT * FROM t'), [{ a: 1, b: 'x', later: 'kept' }]);
});

test('the server refuses to run it when read-only, and for a viewer', async () => {
  const db = make('CREATE TABLE t (a INTEGER);');
  const conn = { type: 'sqlite', filepath: db.file };
  const change = { table: 't', defaults: { a: '1' } };
  delete process.env.ALLOW_DB_WRITES;
  const shown = await sqliteRebuild(conn, change);
  assert.equal(shown.success, true, shown.error);   // reading the SQL changes nothing
  assert.equal((await sqliteRebuild(conn, change, { apply: true, expected: shown.statements })).code, 'READ_ONLY');
  process.env.ALLOW_DB_WRITES = '1';
  assert.equal((await asReadOnly(() => sqliteRebuild(conn, change, { apply: true, expected: shown.statements }))).code, 'READ_ONLY');
  assert.equal(all(db, 'PRAGMA table_info(t)')[0].dflt_value, null);
  assert.equal((await sqliteRebuild(conn, change, { apply: true, expected: shown.statements })).success, true);
  assert.equal(all(db, 'PRAGMA table_info(t)')[0].dflt_value, '1');
});

test('only the clauses asked for are touched, and a value cannot become more than a value', () => {
  assert.equal(rewriteTable('CREATE TABLE "x" (a INT NOT NULL ON CONFLICT ABORT, b DEFAULT(1) REFERENCES y ON DELETE SET DEFAULT)', 'n', { defaults: { b: '2' }, notNull: { a: false } }),
    'CREATE TABLE "n" (a INT , b  REFERENCES y ON DELETE SET DEFAULT DEFAULT 2)');
  assert.equal(asDefault("datetime('now')"), "(datetime('now'))");
  assert.equal(asDefault("'a, b'"), "'a, b'");
  for (const bad of ['1, extra INTEGER', '1); DROP TABLE t', "'open", '1 -- rest', '(1']) assert.throws(() => asDefault(bad), /not a single value/);
});

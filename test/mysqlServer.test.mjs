// What scripts/verify-mysql.mjs found against a real MySQL 8.4 and MariaDB 11.4,
// kept here as the parts that can be checked without a server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mysqlCell, mysqlDefault, executeQuery, testConnection, introspectSchema, openTxnSession, executeTransaction } from '../server/drivers.js';
import { createRoleSql, listGrantsSql } from '../server/dbRoles.js';
import { makeWriter } from '../server/exportStream.js';
import { duplicateOps } from '../server/tableOps.js';
import { splitScript } from '../src/utils/splitScript.js';
import { replaceSql, wrapView, pickSource } from '../src/utils/objectDdl.js';
import { mapType, mapTable, parseType, coerceValue } from '../src/utils/typeMap.js';
import { diffTableToDDL } from '../src/utils/ddlGenerate.js';
import { compareSchemas, syncDDL } from '../src/utils/schemaCompare.js';
import { readOnlyStatement } from '../src/utils/readOnlySql.js';
import { buildRelationalSchema } from '../src/utils/relationalModel.js';
import { generateSqlDump } from '../src/utils/sqlDumpExport.js';
import { inferControl } from '../src/utils/formLayout.js';
import { sqlBase } from '../src/utils/formats/baseType.js';

const cell = (type, value, { bytes, length = 0 } = {}) => mysqlCell({ type, length, string: () => value, buffer: () => bytes ?? null }, () => value);

test('dates and times read as the server prints them', () => {
  assert.equal(cell('DATE', '2024-03-10'), '2024-03-10');
  assert.equal(cell('DATE', undefined), '0000-00-00', 'a zero date is a value, not a missing one');
  assert.equal(cell('DATETIME', 'undefined 00:00:00'), '0000-00-00 00:00:00');
  assert.equal(cell('TIMESTAMP', '2024-03-10'), '2024-03-10 00:00:00', 'midnight keeps its time');
  assert.equal(cell('TIMESTAMP', null), null);
});

test('TIME keeps its place values, its sign and its hours past a day', () => {
  const time = (neg, days, h, m, s, micros) => {
    const b = Buffer.alloc(12);
    b[0] = neg; b.writeUInt32LE(days, 1); b[5] = h; b[6] = m; b[7] = s; b.writeUInt32LE(micros, 8);
    return b;
  };
  assert.equal(cell('TIME', '', { bytes: time(0, 0, 0, 0, 0, 1), length: 17 }), '00:00:00.000001');
  assert.equal(cell('TIME', '', { bytes: time(1, 1, 10, 56, 7, 0).subarray(0, 8), length: 10 }), '-34:56:07');
  assert.equal(cell('TIME', '', { bytes: time(0, 0, 10, 0, 0, 20000), length: 14 }), '10:00:00.020');
  assert.equal(cell('TIME', '', { bytes: time(0, 0, 10, 0, 0, 20000), length: 10 }), '10:00:00.02', 'a width that is too small cuts no digits');
  assert.equal(cell('TIME', '', { bytes: Buffer.alloc(0), length: 10 }), '00:00:00');
  assert.equal(cell('TIME', '', { bytes: Buffer.from('-01:02:03'), length: 10 }), '-01:02:03', 'text protocol');
  assert.equal(cell('TIME', ''), null);
});

test('FLOAT and BIT show the number that was stored', () => {
  assert.equal(cell('FLOAT', Math.fround(1.1)), 1.1);
  assert.equal(cell('FLOAT', Math.fround(16777217)), 16777216);
  assert.equal(cell('BIT', null, { bytes: Buffer.from([5]) }), 5);
  assert.ok(Buffer.isBuffer(cell('BIT', null, { bytes: Buffer.alloc(8, 255) })), 'past 2^53 it stays bytes');
});

test('a default is SQL, whichever server reported it', () => {
  const my = (column_default, data_type, extra = '') => mysqlDefault({ column_default, data_type, extra }, false);
  const maria = (column_default, extra = '') => mysqlDefault({ column_default, data_type: 'varchar', extra }, true);
  assert.equal(my("it's \\", 'varchar'), "'it''s \\\\'");
  assert.equal(my('7', 'int'), '7');
  assert.equal(my('uuid()', 'char', 'DEFAULT_GENERATED'), '(uuid())');
  assert.equal(my('current_timestamp', 'varchar'), "'current_timestamp'", 'text that only looks like the function');
  assert.equal(my('CURRENT_TIMESTAMP', 'timestamp', 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP'), 'CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP');
  assert.equal(maria('NULL'), null);
  assert.equal(maria("'x'"), "'x'");
  assert.equal(maria('NULL', 'on update current_timestamp()'), 'NULL ON UPDATE current_timestamp()');
});

test('a mysqldump file splits the way the mysql client splits it', () => {
  assert.deepEqual(splitScript([
    '-- a header; with a semicolon', '# and; another', '/*!40101 SET NAMES utf8mb4 */;',
    "INSERT INTO t VALUES (1,'it\\'s; one'),(2,'ends in \\\\');",
    'DELIMITER ;;', 'CREATE TRIGGER a BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.x = 1; END;;', 'DELIMITER ;',
    '/* nothing to run; */', 'SELECT 1',
  ].join('\n'), 'mysql').map((s) => s.replace(/^(?:--|#).*\n/gm, '')), [
    '/*!40101 SET NAMES utf8mb4 */',
    "INSERT INTO t VALUES (1,'it\\'s; one'),(2,'ends in \\\\')",
    'CREATE TRIGGER a BEFORE INSERT ON t FOR EACH ROW BEGIN SET NEW.x = 1; END',
    '/* nothing to run; */\nSELECT 1',
  ]);
  assert.deepEqual(splitScript('-- only a comment\n;;\n', 'mysql'), []);
});

test('SHOW CREATE output can be edited and put back', () => {
  const attrs = 'ALGORITHM=UNDEFINED DEFINER=`ro``ot`@`local host` SQL SECURITY DEFINER';
  assert.equal(wrapView('mysql', { name: 'v', body: `CREATE ${attrs} VIEW \`v\` AS select 1` }), `CREATE OR REPLACE ${attrs} VIEW \`v\` AS select 1`);
  assert.deepEqual(replaceSql('mysql', { type: 'procedure', name: 'p', definition: "CREATE DEFINER='a'@'%' PROCEDURE `p`() SELECT 1" }).statements,
    ['DROP PROCEDURE IF EXISTS `p`', "CREATE DEFINER='a'@'%' PROCEDURE `p`() SELECT 1"]);
  // A short body beside a long sql_mode: the longest text is not the source.
  assert.equal(pickSource({ Function: 'f', sql_mode: 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES', 'Create Function': 'CREATE FUNCTION f' }), 'CREATE FUNCTION f');
});

test('a backslash in a MySQL account or password stays inside its quotes', () => {
  assert.equal(createRoleSql('mysql', { name: 'a\\@localhost', password: "p\\'" }), "CREATE USER 'a\\\\'@'localhost' IDENTIFIED BY 'p\\\\'''");
  assert.equal(createRoleSql('postgres', { name: 'a', password: 'p\\' }), 'CREATE ROLE "a" LOGIN PASSWORD \'p\\\'', 'PostgreSQL has no such escape');
  assert.equal(listGrantsSql('mysql', 'a@%'), "SHOW GRANTS FOR 'a'@'%'");
});

test('types keep their range and their microseconds in another engine', () => {
  assert.deepEqual(parseType('int(10) unsigned zerofill'), { name: 'int', args: ['10'], array: false, raw: 'int(10) unsigned zerofill', unsigned: true });
  assert.equal(mapType('int unsigned', 'postgres').type, 'bigint');
  assert.equal(mapType('bigint unsigned', 'postgres').type, 'numeric(20, 0)');
  assert.equal(mapType('bigint unsigned', 'postgres', { autoIncrement: true }).type, 'bigserial');
  assert.equal(mapType('decimal(10,2) unsigned', 'postgres').type, 'numeric(10, 2)');
  assert.equal(mapType('timestamp', 'mysql').type, 'DATETIME(6)');
  assert.equal(mapType('numeric', 'mysql').type, 'DECIMAL(65, 30)', 'a bare DECIMAL would round to whole numbers');
  assert.equal(coerceValue(new Date('2024-03-10T02:30:00.123Z'), 'mysql'), '2024-03-10T02:30:00.123Z', 'the write route knows the column');
  const sized = mapTable({ columns: [{ name: 'a', type: 'character varying', maxLength: 400 }, { name: 'b', type: 'numeric', precision: 10, scale: 2 }] }, 'mysql').table.columns;
  assert.deepEqual(sized.map((c) => c.type), ['VARCHAR(400)', 'DECIMAL(10, 2)']);
  // SQL Server reports bytes, a precision and a scale for every column, and -1 for MAX.
  const mssql = [['nvarchar', -1, 0, 0], ['nvarchar', 400, 0, 0], ['decimal', 9, 18, 2], ['varchar', 20000, 0, 0]]
    .map(([type, maxLength, precision, scale], i) => ({ name: `c${i}`, type, maxLength, precision, scale }));
  assert.deepEqual(mapTable({ columns: mssql }, 'mysql').table.columns.map((c) => c.type), ['LONGTEXT', 'VARCHAR(400)', 'DECIMAL(18, 2)', 'LONGTEXT']);
  const enumCol = { name: 'a', type: "enum('x','y')", default: "'x'" };
  const same = mapTable({ columns: [enumCol, { name: 'id', type: 'int unsigned', isAutoIncrement: true }] }, 'mysql', 'mysql');
  assert.deepEqual([same.table.columns.map((c) => c.type), same.losses], [["enum('x','y')", 'int unsigned AUTO_INCREMENT'], []]);
});

test('the labels of an enum are not read as its type', () => {
  assert.equal(inferControl({ type: "enum('print','update')" }), 'text');
  assert.equal(sqlBase("enum('date','int')"), 'string');
  assert.equal(inferControl({ type: 'varchar(300)', maxLength: null }), 'textarea');
});

test('an SQL export for MySQL is MySQL', () => {
  const w = makeWriter('sql', { fields: ['a`b', 'c'], table: 't', kind: 'mysql' });
  assert.equal(w.chunk([{ 'a`b': 'x\\', c: Buffer.from([0, 255]) }]), "INSERT INTO `t` (`a``b`, `c`) VALUES ('x\\\\', X'00ff');\n");
  assert.equal(makeWriter('sql', { fields: ['a'], table: 't', kind: 'postgres' }).chunk([{ a: 'x\\' }]), 'INSERT INTO "t" ("a") VALUES (\'x\\\');\n');
});

test('changing a column restates everything it had', () => {
  const before = { name: 't', columns: [
    { name: 'id', type: 'int', nullable: false, isAutoIncrement: true },
    { name: 'a', type: 'varchar(9)', nullable: false, default: "'x'", comment: "it's" }] };
  const edited = { name: 't', columns: before.columns.map((c) => ({ name: `${c.name}2`, originalName: c.name, type: c.type, nullable: c.nullable })) };
  assert.deepEqual(diffTableToDDL(before, edited, 'mysql'), [
    'ALTER TABLE `t` CHANGE `id` `id2` int NOT NULL AUTO_INCREMENT;',
    "ALTER TABLE `t` CHANGE `a` `a2` varchar(9) NOT NULL DEFAULT 'x' COMMENT 'it''s';",
  ]);
});

test('a dump writes generated columns as columns and never as values', () => {
  const model = buildRelationalSchema({ tables: [{ schema: 's', name: 't', type: 'table', primaryKey: ['id'], columns: [
    { name: 'id', type: 'int', nullable: false }, { name: 'b', type: 'blob' },
    { name: 'g', type: 'int', generated: 'GENERATED ALWAYS AS (`id` * 2) STORED' }],
  indices: [{ name: 'ft', columns: ['b'], type: 'FULLTEXT' }, { name: 'px', columns: ['b'], columnsSql: '`b`(20)' }] }] }, { engine: 'mysql' });
  const sql = generateSqlDump(model, { 's.t': [{ id: 0, b: { type: 'Buffer', data: [] }, g: 0 }] }, { engine: 'mysql', generatedAt: 0 });
  assert.match(sql, /`g` int GENERATED ALWAYS AS \(`id` \* 2\) STORED/);
  assert.match(sql, /INSERT INTO `t` \(`id`, `b`\) VALUES\s+\(0, X''\)/);
  assert.match(sql, /NO_AUTO_VALUE_ON_ZERO/);
  assert.match(sql, /CREATE FULLTEXT INDEX `ft` ON `t` \(`b`\);\s+CREATE INDEX `px` ON `t` \(`b`\(20\)\);/);
});

test('duplicating a table names its columns when some are generated', () => {
  assert.equal(duplicateOps('mysql', { table: 't', newName: 'u', columns: ['a', 'b'] }).statements[1], 'INSERT INTO `u` (`a`, `b`) SELECT `a`, `b` FROM `t`');
  assert.equal(duplicateOps('mysql', { table: 't', newName: 'u' }).statements[1], 'INSERT INTO `u` SELECT * FROM `t`');
});

test("read-only lets MariaDB's ANALYZE SELECT through, and no other ANALYZE", () => {
  const ok = (sql) => readOnlyStatement(sql, { kind: 'mysql' }).ok;
  assert.equal(ok('ANALYZE SELECT * FROM t'), true);
  for (const sql of ['ANALYZE TABLE t', 'ANALYZE UPDATE t SET a = 1', 'ANALYZE WITH x AS (SELECT 1) DELETE FROM t', 'SET GLOBAL a = 1', 'CALL p()']) assert.equal(ok(sql), false, sql);
});

/* ── one server that has no TLS ────────────────────────────────────────── */

const mysql2 = createRequire(new URL('../server/index.js', import.meta.url))('mysql2');
process.env.ALLOW_DB_WRITES = '1';   // or the last two paths refuse before they connect
let signIns = 0;
const plain = mysql2.createServer((conn) => {
  conn.on('error', () => {});
  conn.serverHandshake({
    protocolVersion: 10, serverVersion: '8.4.0', connectionId: 1, statusFlags: 2, characterSet: 45,
    capabilityFlags: 0xffffff & ~2048,   // every capability but SSL
    authCallback: (_, cb) => { signIns += 1; cb(null, { code: 1045, message: 'signed in without encryption' }); },
  });
});
await new Promise((r) => { plain.listen(0, '127.0.0.1', r); });
after(() => new Promise((r) => { plain.close(r); }));

const paths = {
  test: (c) => testConnection(c),
  query: (c) => executeQuery(c, 'SELECT 1'),
  pooled: (c) => executeQuery({ ...c, pooled: 1 }, 'SELECT 1'),
  introspect: (c) => introspectSchema(c),
  session: (c) => openTxnSession(c),
  transaction: (c) => executeTransaction(c, [{ sql: 'SELECT 1' }]),
};
for (const [name, run] of Object.entries(paths)) {
  test(`SSL required and not offered: ${name} never sends the password in the clear`, async () => {
    const conn = { type: 'mysql', host: '127.0.0.1', port: plain._server.address().port, database: 'd', username: 'u', password: 'p', ssl: 1 };
    signIns = 0;
    await run({ ...conn, ssl_mode: 'prefer' }).catch(() => {});   // the stand-in refuses every sign-in
    assert.ok(signIns > 0, 'prefer still falls back');
    // The same account, second: a pool opened in the clear must not serve it.
    signIns = 0;
    const strict = await run({ ...conn, ssl_mode: 'require' }).catch((err) => ({ error: err.message }));
    assert.match(strict.error, /secure connection/);
    assert.equal(signIns, 0, strict.error);
  });
}

test('a column keeps its own collation when it is changed, here and by schema compare', () => {
  const before = { name: 't', columns: [
    { name: 'a', type: 'varchar(9)', nullable: true, default: "'x'", comment: 'c', collation: 'utf8mb4_bin' },
    { name: 'b', type: "enum('binary','y')", nullable: true, collation: 'utf8mb4_bin' }] };
  const edited = { name: 't', columns: before.columns.map((c) => ({ name: c.name, originalName: c.name, type: c.type, nullable: false })) };
  assert.deepEqual(diffTableToDDL(before, edited, 'mysql'), [
    "ALTER TABLE `t` CHANGE `a` `a` varchar(9) COLLATE utf8mb4_bin NOT NULL DEFAULT 'x' COMMENT 'c';",
    "ALTER TABLE `t` CHANGE `b` `b` enum('binary','y') COLLATE utf8mb4_bin NOT NULL;",
  ]);
  const stamped = { name: 't', columns: [{ name: 'u', type: 'timestamp', nullable: false, default: 'NULL ON UPDATE CURRENT_TIMESTAMP' }] };
  assert.equal(diffTableToDDL(stamped, { name: 't', columns: [{ ...stamped.columns[0], originalName: 'u', name: 'v' }] }, 'mysql')[0],
    'ALTER TABLE `t` CHANGE `u` `v` timestamp NOT NULL ON UPDATE CURRENT_TIMESTAMP;');
  // Retyped to something that takes no collation, it is left out.
  const numbered = { name: 't', columns: [{ name: 'a', originalName: 'a', type: 'int', nullable: true }, edited.columns[1]] };
  assert.equal(diffTableToDDL(before, numbered, 'mysql')[0], "ALTER TABLE `t` CHANGE `a` `a` int DEFAULT 'x' COMMENT 'c';");

  const d = compareSchemas(
    [{ name: 't', columns: [{ name: 'a', type: 'varchar(20)', nullable: true, default: "'x'" }] }],
    [{ name: 't', columns: [before.columns[0]] }],
  );
  assert.deepEqual(syncDDL(d, 'mysql').statements.map((s) => s.sql),
    ["ALTER TABLE `t` CHANGE `a` `a` varchar(20) COLLATE utf8mb4_bin DEFAULT 'x' COMMENT 'c';"]);
});

test('the drift script keeps a column read from a server as it is', async () => {
  const { diffSchemas, generateMigration } = await import('../src/utils/schemaDiff.js');
  const { compareIntrospections, computeDrift } = await import('../src/utils/introspectNormalize.js');
  const read = (nullable, more) => ({ tables: [{ name: 't', columns: [{ name: 'a', type: 'varchar(20)', nullable, default: "'x'", ...more }] }] });
  const own = { collation: 'utf8mb4_bin', comment: 'c' };
  const { diff } = compareIntrospections(diffSchemas, read(true, own), read(false, own), 'mysql', 'mysql');
  for (const [rollback, nn] of [[false, ' NOT NULL'], [true, '']]) {
    assert.ok(generateMigration(diff, 'mysql', { rollback }).includes(`MODIFY COLUMN a varchar(20) COLLATE utf8mb4_bin${nn} DEFAULT 'x' COMMENT 'c';`));
  }
  // Against the model, whose columns have only its own few types.
  const model = { measurements: [{ id: 't' }], rows: [{ sub: 't', key: 'a', dtype: 'u16', itype: 'integer', w: '1W', pk: false, nn: true, uq: false, def: "'x'", fk: '', chk: '', tag: false, ai: false }] };
  assert.match(generateMigration(computeDrift(diffSchemas, model, read(true, own), 'mysql').diff, 'mysql'), /MODIFY COLUMN a varchar\(20\) COLLATE utf8mb4_bin NOT NULL /);
  // PostgreSQL gives the length beside the name. Its own type goes into a PostgreSQL script;
  // a MSSQL script gets the model's mapping, not PostgreSQL's type.
  const pg = (nullable) => ({ tables: [{ name: 't', columns: [{ name: 'a', type: 'character varying', maxLength: 20, nullable, default: null }] }] });
  assert.ok(generateMigration(compareIntrospections(diffSchemas, pg(true), pg(false), 'postgresql', 'postgresql').diff, 'postgresql').includes('ALTER COLUMN a SET NOT NULL;'));
  const sql = generateMigration(compareIntrospections(diffSchemas, pg(true), pg(false), 'postgresql', 'postgresql').diff, 'mssql');
  assert.doesNotMatch(sql, /character varying/, sql);
});

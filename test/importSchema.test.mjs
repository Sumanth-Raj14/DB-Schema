// What the import window does with every source: read it, flatten it, and add
// it to the designer without repeating what is there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenRelational, mergeImport } from '../src/utils/formats/importModel.js';
import { fromDocuments, fromElasticMapping, fromLineProtocol } from '../src/utils/formats/fromNoSql.js';
import { fromDBML } from '../src/utils/formats/dbml.js';
import { toMermaidERD } from '../src/utils/formats/erdText.js';
import { buildRelationalSchema } from '../src/utils/relationalModel.js';
import { parseSqlDump } from '../src/utils/sqlDumpParser.js';

const EMPTY = { measurements: [], rows: [] };
const cols = (model, sub) => Object.fromEntries(model.rows.filter((r) => r.sub === sub).map((r) => [r.key, r.srcType]));
const col = (name, type, more) => ({ name, type, rawType: type, nullable: true, ...more });

test('a second import adds nothing and says how many columns were there', () => {
  const model = fromDBML('Table users {\n id integer [pk]\n name varchar(20)\n}');
  const first = mergeImport(EMPTY, { ...model, desc: 'Imported from DBML' }, ['#111']);
  assert.deepEqual([first.tables, first.added, first.already], [1, 2, 0]);
  assert.equal(first.rows[1].desc, 'Imported from DBML (varchar(20))');
  const second = mergeImport(first, { ...model, desc: 'Imported from DBML' }, ['#111']);
  assert.deepEqual([second.added, second.already], [0, 2]);
  assert.deepEqual(second.rows, first.rows);
  assert.deepEqual(second.measurements, first.measurements);
});

test('only the new column of a known table is added, under the id the table has', () => {
  const had = { measurements: [{ id: 'Users' }], rows: [{ sub: 'Users', key: 'id', desc: 'mine' }] };
  const next = mergeImport(had, fromDBML('Table users {\n id int\n age int\n}\nTable orders {\n user_id int [ref: > users.id]\n}'), ['#111']);
  assert.deepEqual(next.rows.map((r) => [r.sub, r.key]), [['Users', 'id'], ['Users', 'age'], ['orders', 'user_id']]);
  assert.equal(next.rows[0].desc, 'mine');
  assert.equal(next.rows[2].fk, 'Users.id'); // the form that the diagram follows
});

test('two schemas: links stay, a shared name gets its schema, empty and system schemas do not count', () => {
  const table = (schema, name, more) => ({ schema, name, columns: [col('id', 'bigint', { isPk: true })], ...more });
  const raw = {
    schemas: ['public', 'sales', 'empty', 'pg_catalog'], defaultSchema: 'public',
    tables: [
      table('public', 'users'), table('sales', 'users'), table('pg_catalog', 'pg_class'),
      { ...table('sales', 'orders', { foreignKeys: [{ columns: ['buyer'], refSchema: 'public', refTable: 'users', refColumns: ['id'] }, { columns: ['seller'], refTable: 'users', refColumns: ['id'] }] }), columns: [col('buyer', 'bigint'), col('seller', 'bigint')] },
      { ...table('public', 'v'), type: 'VIEW', definition: 'SELECT 1' },
    ],
  };
  const next = mergeImport(EMPTY, { ...flattenRelational(buildRelationalSchema(raw)), desc: 'Imported from shop' }, ['#111']);
  assert.deepEqual(next.measurements.map((m) => [m.id, m.objType]), [['public_users', 'table'], ['v', 'view'], ['sales_users', 'table'], ['orders', 'table']]);
  assert.deepEqual(next.rows.filter((r) => r.fk).map((r) => r.fk), ['public_users.id', 'sales_users.id']);
  assert.equal(next.rows[0].dtype, 'i32');
  assert.equal(next.rows[0].desc, 'Imported from shop (bigint)');
});

test('SQL: keys and links; a table name with a dot can still be linked to', () => {
  const sql = 'CREATE TABLE "Log.2026" (id SERIAL PRIMARY KEY); CREATE TABLE b (a_id INT NOT NULL REFERENCES "Log.2026"(id), price NUMERIC(10,2) DEFAULT 0);';
  const next = mergeImport(EMPTY, flattenRelational(buildRelationalSchema(parseSqlDump(sql))), ['#111']);
  assert.deepEqual(next.measurements.map((m) => m.id), ['log_2026', 'b']);
  assert.deepEqual(next.rows.map((r) => [r.key, r.pk, r.nn, r.ai, r.fk, r.dtype]), [['id', true, true, true, '', 'u16'], ['a_id', false, true, false, 'log_2026.id', 'u16'], ['price', false, false, false, '', 'f32']]);
  assert.match(next.rows[2].desc, /NUMERIC\(10,2\)/i);
});

test('Cassandra: a type inside a type, and a partition key in its own brackets', () => {
  const { tables: [t] } = parseSqlDump(`CREATE TABLE shop.orders (user_id uuid, day date, id timeuuid, items map<text, frozen<tuple<int, text>>>, tags set<text>, total decimal static,
    PRIMARY KEY ((user_id, day), id)) WITH CLUSTERING ORDER BY (id DESC);`);
  assert.deepEqual(t.columns.map((c) => c.name), ['user_id', 'day', 'id', 'items', 'tags', 'total']);
  assert.equal(t.columns[3].type, 'map<text, frozen<tuple<int, text>>>');
  assert.deepEqual(t.primaryKey, ['user_id', 'day', 'id']);
  // The same words as names, compared, are not types.
  assert.equal(parseSqlDump('CREATE TABLE t (map int, b int, CHECK (map < 5 AND b > 1), c int)').tables[0].columns.length, 3);
});

test('documents: one, a list, one on each line, and a whole database', () => {
  const want = { _id: 'int', name: 'string', tags: 'array' };
  assert.deepEqual(cols(fromDocuments('{"_id":1,"name":"a","tags":[]}', 'users'), 'users'), want);
  assert.deepEqual(cols(fromDocuments('[{"_id":1,"name":"a"},{"tags":[1]}, 5, "x", null]'), 'documents'), want);
  assert.deepEqual(cols(fromDocuments('\uFEFF{"_id":1,"name":null}\r\n{"name":"b","tags":[]}\n'), 'documents'), want);
  const db = fromDocuments('{"users":[{"_id":1}],"orders":[{"total":1.5}]}');
  assert.deepEqual(db.measurements.map((m) => m.id), ['orders', 'users']);
  assert.equal(db.rows[1].pk, true);
  // A document whose only field is a list of objects, among others, is a document.
  assert.deepEqual(cols(fromDocuments('[{"lines":[{"a":1}]}]'), 'documents'), { lines: 'array' });
  assert.throws(() => fromDocuments('{"a":1}\n{oops}'), /line 2/);
  assert.throws(() => fromDocuments('{ name: "x" }'), SyntaxError);
  assert.deepEqual(fromDocuments('5'), EMPTY);
});

test('documents: the answers and exports of MongoDB, CouchDB, Firestore, DynamoDB and Elasticsearch', () => {
  assert.deepEqual(cols(fromDocuments('{"_id":{"$oid":"6"},"at":{"$date":"2026"},"n":{"$numberLong":"1"}}'), 'documents'), { _id: 'objectid', at: 'date', n: 'long' });
  assert.deepEqual(cols(fromDocuments('{"total_rows":1,"rows":[{"id":"a","doc":{"_id":"a","x":true}}]}', 'c'), 'c'), { _id: 'string', x: 'boolean' });
  assert.deepEqual(cols(fromDocuments('{"documents":[{"name":"projects/p/databases/d/documents/users/u1","fields":{"age":{"integerValue":"3"},"gone":{"nullValue":null}}}]}'), 'users'), { _id: 'string', age: 'long', gone: 'unknown' });
  assert.deepEqual(cols(fromDocuments('{"Items":[{"id":{"S":"x"},"n":{"N":"1"},"m":{"M":{}}}],"Count":1}', 't'), 't'), { id: 'string', n: 'decimal', m: 'object' });
  assert.deepEqual(cols(fromDocuments('{"Item":{"id":{"S":"x"}}}\n{"Item":{"ok":{"BOOL":true}}}', 't'), 't'), { id: 'string', ok: 'boolean' });
  assert.deepEqual(cols(fromDocuments('{"size":{"S":3},"n":1}'), 'documents'), { size: 'object', n: 'int' }); // not DynamoDB
  assert.deepEqual(cols(fromDocuments('{"hits":{"hits":[{"_index":"logs","_id":"1","_source":{"m":"x"}}]}}'), 'logs'), { _id: 'string', m: 'string' });
});

test('Elasticsearch mapping: as answered, as sent, and with a type name', () => {
  const props = '{"host":{"properties":{"ip":{"type":"ip"}}},"level":{"type":"keyword"},"nick":{"type":"alias","path":"level"}}';
  const want = { _id: 'keyword', 'host.ip': 'ip', level: 'keyword' };
  assert.deepEqual(cols(fromElasticMapping(`{"logs":{"mappings":{"properties":${props}}},".kibana":{"mappings":{"properties":{"a":{"type":"text"}}}}}`), 'logs'), want);
  assert.deepEqual(cols(fromElasticMapping(`PUT /logs?pretty\n{"settings":{},"mappings":{"properties":${props}}}`), 'logs'), want);
  assert.deepEqual(cols(fromElasticMapping(`{"logs":{"mappings":{"_doc":{"properties":${props}}}}}`), 'logs'), want);
  assert.deepEqual(cols(fromElasticMapping(`{"properties":${props}}`, 'mine'), 'mine'), want);
  assert.deepEqual(cols(fromElasticMapping(`PUT _index_template/t1\n{"index_patterns":["l*"],"template":{"mappings":{"properties":${props}}}}`), 't1'), want);
  assert.deepEqual(fromElasticMapping('{"logs":{"mappings":{}}}').measurements, []);
  assert.throws(() => fromElasticMapping('{'), SyntaxError);
});

test('line protocol: tags, types, escapes and quotes', () => {
  const model = fromLineProtocol([
    '# a comment', 'CREATE DATABASE x', '',
    'my\\ motor,line\\,no=1,site=a\\ b speed=3.5,count=-2i,on=t,note="a, b=c \\"d\\" # e" 1700000000000000000',
    'my\\ motor,site=c temp=1e3,size=5u',
    'cpu value=1',
  ].join('\n'));
  assert.deepEqual(model.measurements.map((m) => m.id), ['my motor', 'cpu']);
  assert.deepEqual(cols(model, 'my motor'), { time: 'timestamptz', 'line,no': 'tag', site: 'tag', speed: 'float', count: 'integer', on: 'boolean', note: 'string', temp: 'float', size: 'unsigned' });
  assert.deepEqual(model.rows.filter((r) => r.tag).map((r) => r.key), ['line,no', 'site']);
  assert.deepEqual(fromLineProtocol('nothing here'), EMPTY);
});

test('an imported link is valid SQL and a line in the diagram text, in either form', () => {
  const next = mergeImport(EMPTY, flattenRelational(buildRelationalSchema(parseSqlDump(
    'CREATE TABLE a (b_id INT REFERENCES b(id)); CREATE TABLE b (id INT PRIMARY KEY);'))), ['#111']);
  assert.deepEqual(next.measurements.map((m) => m.id), ['b', 'a']); // b is created first
  assert.match(toMermaidERD(next.measurements, next.rows), /\bb\b \|\|--o\{ \ba\b/);
});

test('a table script from SQL Server Management Studio keeps its column types', () => {
  const { tables: [t] } = parseSqlDump('CREATE TABLE [dbo].[Emp]([Id] [int] IDENTITY(1,1) NOT NULL, [Name] [nvarchar](50) NULL, [Pay] [decimal](10, 2) NULL, [Kind] [dbo].[EmpKind] NULL, CONSTRAINT [PK_Emp] PRIMARY KEY CLUSTERED ([Id] ASC)) ON [PRIMARY]\nGO');
  assert.deepEqual(t.columns.map((c) => c.type.replace(/\s/g, '')), ['int', 'nvarchar(50)', 'decimal(10,2)', 'EmpKind']);
  assert.deepEqual(t.primaryKey, ['Id']);
});

test('a whole SQL Server script: GO between the statements, keys added afterwards', () => {
  const { tables } = parseSqlDump(`USE [Plant]
GO
SET ANSI_NULLS ON
GO
CREATE TABLE [dbo].[Dept]([Id] [int] NOT NULL)
GO
CREATE TABLE [dbo].[Emp]([Id] [int] NOT NULL, [DeptId] [int] NULL)
CREATE TABLE [old].[Emp]([Id] [bigint] NOT NULL)
GO
ALTER TABLE [dbo].[Emp]  WITH CHECK ADD  CONSTRAINT [FK_Emp_Dept] FOREIGN KEY([DeptId])
REFERENCES [dbo].[Dept] ([Id])
GO
ALTER TABLE [dbo].[Emp] CHECK CONSTRAINT [FK_Emp_Dept]
GO`);
  assert.deepEqual(tables.map((t) => `${t.schema}.${t.name} ${t.columns.map((c) => c.type)} ${t.foreignKeys.map((f) => f.refTable)}`), ['dbo.Dept int ', 'dbo.Emp int,int Dept', 'old.Emp bigint ']);
  assert.equal(mergeImport(EMPTY, flattenRelational(buildRelationalSchema({ tables })), ['#111']).tables, 3);
});

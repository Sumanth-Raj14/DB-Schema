import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translateAny } from '../server/translateOther.js';
import { dialectOf } from '../src/utils/translateDialects.js';

// Rows are compared on a real server by scripts/verify-translate-other.mjs neo4j.

const columns = [['id', 'int', 'machines', 'required'], ['name', 'text', 'machines'], ['speed', 'decimal', 'machines'], ['installed', 'date', 'machines'],
  ['id', 'int', 'faults', 'required'], ['machine_id', 'int', 'faults'], ['minutes', 'int', 'faults'], ['happened', 'timestamp', 'faults'], ['id', 'int', 'work', 'required']];
const to = (sql, from = 'postgresql', given = { columns }) => translateAny(sql, dialectOf(from), dialectOf('neo4j'), given);
const back = (text, target = 'postgresql', given = { columns }) => translateAny(text, dialectOf('neo4j'), dialectOf(target), given);
const flat = (r) => { assert.ok(r.success, r.error); return r.sql.replace(/\s+/g, ' '); };

test('joins, groups and the order of the clauses', () => {
  assert.equal(flat(to('SELECT m.name, count(f.id) AS n FROM machines m LEFT JOIN faults f ON f.machine_id = m.id GROUP BY m.name HAVING count(f.id) > 1 ORDER BY n DESC')),
    'MATCH (m:machines) OPTIONAL MATCH (f:faults) WHERE f.machine_id = m.id WITH m.name AS name, count(f.id) AS n WHERE n > 1 RETURN name, n ORDER BY n DESC');
  assert.equal(flat(to('SELECT m.name FROM machines m LEFT JOIN faults f ON f.machine_id = m.id WHERE f.id IS NULL')), 'MATCH (m:machines) OPTIONAL MATCH (f:faults) WHERE f.machine_id = m.id WITH * WHERE f.id IS NULL RETURN m.name AS name');
});

test('where Neo4j has another answer than SQL', () => {
  assert.match(flat(to('SELECT sum(minutes) AS s FROM faults')), /CASE WHEN count\(f\.minutes\) > 0 THEN sum\(f\.minutes\) END AS s/, 'the sum of nothing is NULL and not 0');
  assert.match(flat(back('MATCH (f:faults) RETURN sum(f.minutes) AS s')), /COALESCE\(SUM\(f\.minutes\), 0\) AS s/);
  assert.match(flat(to("SELECT id FROM faults WHERE happened >= '2026-03-01'")), /f\.happened >= localdatetime\('2026-03-01T00:00:00'\)/, 'a DATE is never before a LOCAL DATETIME');
  assert.match(back("MATCH (m:machines) WHERE m.installed = '2024-01-15' RETURN m.id").notes.join(), /Neo4j never finds these equal/);
  assert.match(flat(back("MATCH (f:faults) RETURN 'x' AS what, count(*) AS n")), /HAVING COUNT\(\*\) > 0/, 'no rows, no group');
  assert.match(flat(back("MATCH (m:machines) WHERE m.name =~ 'a|b' RETURN m.id")), /~ '\^\(a\|b\)\$'/, 'a pattern is all of the text');
});

test('a relationship becomes the one column that looks like a key, and says so', () => {
  const r = back('MATCH (a:faults)-[:ON]->(m:machines)<-[:ON]-(b:faults) RETURN a.id AS a, b.id AS b');
  assert.equal(flat(r), 'SELECT a.id AS a, b.id AS b FROM faults AS a JOIN machines AS m ON a.machine_id = m.id JOIN faults AS b ON b.machine_id = m.id AND a.id <> b.id', 'one relationship is not used twice');
  assert.match(r.notes.join(), /faults\.machine_id = machines\.id/);
  assert.match(flat(back('MATCH (f:faults)-[:ON]->(m:machines) RETURN f.id AS id, m.name ORDER BY id')), /ORDER BY f\.id$/, 'both tables have an id');
  assert.match(back('MATCH (m:machines)-[:NEXT]->(w:work) RETURN m.name').error, /the relationship NEXT: no column seems to join machines and work/);
  assert.match(back('MATCH (m:machines)<-[:ON]-(f:faults) RETURN m.name', 'postgresql', {}).error, /the relationship ON, as the columns of .* are not known/);
  assert.match(flat(back('MATCH (m:machines) OPTIONAL MATCH (m)<-[:ON]-(f:faults) RETURN m.name AS name, count(f) AS n')), /COUNT\(f\.id\) AS n FROM machines AS m LEFT JOIN faults AS f ON f\.machine_id = m\.id GROUP BY m\.name/);
});

test('a CALL { } sees only the names it was given', () => {
  assert.match(flat(back('MATCH (m:machines) CALL () { MATCH (m:machines) RETURN count(*) AS n } RETURN m.id AS id, n')), /SELECT COUNT\(\*\) AS n FROM machines AS m2 \) AS t/);
  assert.match(flat(back('MATCH (m:machines) CALL (m) { MATCH (f:faults {machine_id: m.id}) RETURN count(*) AS n } RETURN m.id AS id, n')), /LATERAL \( SELECT COUNT\(\*\) AS n FROM faults AS f WHERE f\.machine_id = m\.id \)/);
  assert.match(back('MATCH (m:machines) CALL { RETURN m.id AS x } RETURN x').error, /m, which is not defined/);
});

test('names and texts cannot leave their place', () => {
  // \u0060 is a backtick to Cypher, also between backticks.
  assert.match(flat(to('SELECT id AS "a`b\\u0060c" FROM machines')), /AS `a``b\\u005cu0060c`$/);
  assert.match(flat(to("SELECT id FROM machines WHERE name = 'x\\'' OR 1=1 //'")), /m\.name = 'x\\\\\\' OR 1=1 \/\/'/);
  assert.match(to("SELECT id FROM machines WHERE installed > DATE '2026'') RETURN 1 //'").error, /the date/);
  assert.match(flat(back('MATCH (m:`x"y`) RETURN m.id AS `a"b`')), /m\.id AS "a""b" FROM "x""y" AS m/);
  assert.match(flat(back(String.raw`MATCH (m:machines) WHERE m.name = 'it\'s \u0027' RETURN m.id`)), /m\.name = 'it''s '''/);
});

test('what has no place in the other language is refused by its name', () => {
  for (const [text, what] of [['MATCH (a:machines)-[*1..3]-(b) RETURN a', /a path of variable length/], ['MATCH p = shortestPath((a:machines)-[*]-(b:machines)) RETURN p', /shortestPath/], ['MATCH (m:machines) SET m.speed = 1', /SET \(only queries that read/],
    ['MATCH (n) RETURN n', /without a label/], ['MATCH (m:machines) WHERE m.id = $id RETURN m', /the parameter \$id/], ['CALL db.labels()', /CALL of a procedure/], ['MATCH (m:machines) RETURN collect(m)', /collect\(\) of whole nodes/]]) assert.match(back(text).error, what, text);
  assert.match(to("SELECT regexp_replace(name, 'a', 'b') FROM machines").error, /REGEXP_REPLACE, which Cypher has only in the APOC library/);
  assert.match(back('MATCH (m:machines').error, /not complete/);
});

test('from another SQL dialect and into one', () => {
  assert.equal(flat(to('SELECT TOP 2 name FROM machines ORDER BY id', 'mssql')), 'MATCH (m:machines) RETURN m.name AS name ORDER BY m.id LIMIT 2');
  assert.equal(flat(back('MATCH (m:machines) RETURN m.name AS name ORDER BY m.id LIMIT 2', 'mssql')), 'SELECT TOP 2 m.name FROM machines AS m ORDER BY m.id');
});

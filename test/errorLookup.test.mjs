import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupError, ERROR_TABLE, SEVERITIES } from '../src/utils/errorLookup.js';

/**
 * Codes the feature exists to explain. Listed here rather than derived from the
 * table so that quietly deleting an entry fails the suite instead of shrinking
 * what the test checks.
 */
const MUST_COVER = {
  postgres: ['23505', '23503', '23502', '23514', '42601', '42P01', '42703', '42501', '40P01', '53100', '53300', '55P03', '08006', '25006'],
  mysql: ['1062', '1452', '1048', '1064', '1146', '1054', '1045', '1205', '1213', '1040', '2003', '1021', '1290', '3819'],
  mssql: ['2627', '547', '515', '102', '208', '207', '229', '1205', '9002', '1222', '3906', '1105', '17809'],
  sqlite: ['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_READONLY', 'SQLITE_CONSTRAINT', 'SQLITE_FULL'],
  oracle: ['ORA-00001', 'ORA-02291', 'ORA-01400', 'ORA-02290', 'ORA-00942', 'ORA-00904', 'ORA-00060', 'ORA-00054'],
};

test('every error people actually hit is in the table', () => {
  for (const [engine, codes] of Object.entries(MUST_COVER)) {
    for (const code of codes) {
      assert.ok(ERROR_TABLE[engine][code], `${engine} is missing ${code}`);
    }
  }
});

test('every table entry is complete — an entry with a blank field is worse than no entry', () => {
  for (const [engine, table] of Object.entries(ERROR_TABLE)) {
    for (const [code, entry] of Object.entries(table)) {
      const where = `${engine} ${code}`;
      // Lengths, not just presence: a one-word "meaning" is a stub that passes
      // a non-empty check and still sends the user back to a search engine.
      for (const [field, min] of [['title', 8], ['meaning', 40], ['whatToDo', 40]]) {
        assert.equal(typeof entry[field], 'string', `${where}: ${field} is not a string`);
        assert.ok(entry[field].trim().length > min, `${where}: ${field} is empty or a stub`);
      }
      assert.ok(SEVERITIES.includes(entry.severity), `${where}: severity "${entry.severity}" is not one of ${SEVERITIES}`);
      if (entry.aliases) {
        assert.ok(entry.aliases.length > 0, `${where}: empty aliases array`);
        for (const alias of entry.aliases) {
          assert.equal(lookupError(engine, alias)?.code, code, `${where}: alias ${alias} does not resolve back`);
        }
      }
    }
  }
});

test('lookup returns only the documented fields, not the table internals', () => {
  const hit = lookupError('mysql', 'ER_DUP_ENTRY');
  assert.deepEqual(Object.keys(hit).sort(), ['code', 'meaning', 'severity', 'title', 'whatToDo']);
  assert.equal(hit.code, '1062');
});

// Raw text as the drivers and server tools actually print it. Callers have this,
// not a tidy code, so this is the path that matters most.
const RAW = [
  ['postgres', 'error: duplicate key value violates unique constraint "users_email_key" (SQLSTATE 23505)', '23505'],
  ['postgres', 'org.postgresql.util.PSQLException: ERROR: relation "ordrs" does not exist\n  Position: 15\n  SQLState: 42P01', '42P01'],
  ['postgres', 'ERROR: deadlock detected\n  DETAIL: Process 1234 waits for ShareLock...\n  SQLSTATE[40P01]', '40P01'],
  ['mysql', "Error: ER_DUP_ENTRY: Duplicate entry 'bob@example.com' for key 'users.email'", '1062'],
  ['mysql', 'ERROR 1213 (40001): Deadlock found when trying to get lock; try restarting transaction', '1213'],
  ['mysql', 'Cannot add or update a child row: a foreign key constraint fails (`shop`.`orders`, CONSTRAINT `fk_user`) errno: 1452', '1452'],
  ['mysql', "Error: ER_ACCESS_DENIED_ERROR: Access denied for user 'root'@'localhost' (using password: YES)", '1045'],
  ['mssql', 'Msg 547, Level 16, State 0, Line 1\nThe INSERT statement conflicted with the FOREIGN KEY constraint "FK_orders_users".', '547'],
  ['mssql', 'Msg 208, Level 16, State 1, Line 3\nInvalid object name \'dbo.Ordrs\'.', '208'],
  ['sqlite', 'SqliteError: SQLITE_BUSY: database is locked', 'SQLITE_BUSY'],
  ['sqlite', 'Error: SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: users.email', 'SQLITE_CONSTRAINT_UNIQUE'],
  ['oracle', 'ORA-02291: integrity constraint (SCOTT.FK_EMP_DEPT) violated - parent key not found', 'ORA-02291'],
  ['oracle', 'Error: ORA-00942: table or view does not exist', 'ORA-00942'],
];

for (const [engine, message, expected] of RAW) {
  test(`${engine}: finds ${expected} inside "${message.slice(0, 48).replace(/\n/g, ' ')}..."`, () => {
    const hit = lookupError(engine, message);
    assert.ok(hit, 'no match');
    assert.equal(hit.code, expected);
  });
}

test('the anchored code wins over a decoy number elsewhere in the message', () => {
  // "Line 547" is a line number, but 547 is also a real SQL Server error code.
  // An unanchored scan would explain a unique violation as a foreign key one.
  const hit = lookupError('mssql', 'Msg 2627, Level 14, State 1, Line 547');
  assert.equal(hit.code, '2627');
  assert.match(hit.title, /[Uu]nique/);
});

test('a number inside the data is not mistaken for a code', () => {
  // The duplicated value here happens to read as a MySQL errno.
  assert.equal(lookupError('mysql', "Duplicate entry '1062' for key 'users.email'"), null);
  assert.equal(lookupError('postgres', 'ERROR: value too long for type character varying(42601)'), null);
});

test('the engine decides the meaning — the same number says different things', () => {
  // MySQL 1205 is a plain lock timeout; SQL Server 1205 is a deadlock victim.
  // Explaining one as the other sends the user after the wrong problem.
  assert.match(lookupError('mysql', '1205').title, /timeout/i);
  assert.match(lookupError('mssql', '1205').title, /deadlock/i);
  assert.equal(lookupError('postgres', '1062'), null, '1062 means nothing to PostgreSQL');
  assert.equal(lookupError('mysql', '23505'), null, 'SQLSTATEs are not MySQL errnos');
  assert.equal(lookupError('sqlite', '2627'), null);
});

test('engine names from the connection catalog are accepted', () => {
  // The catalog spells these 'postgresql' and 'mariadb'; a silent null here
  // would look like an unknown code rather than a wiring mistake.
  assert.equal(lookupError('postgresql', '23505').code, '23505');
  assert.equal(lookupError('mariadb', 'ER_DUP_ENTRY').code, '1062');
  assert.equal(lookupError('SQL Server', 'Msg 515, Level 16').code, '515');
  assert.equal(lookupError('PostGreSQL', '42P01').code, '42P01');
});

test('a lower-case SQLSTATE still resolves', () => {
  assert.equal(lookupError('postgres', '42p01').code, '42P01');
});

test('an unlisted SQLite extended code falls back to its base code', () => {
  // SQLite keeps adding extended result codes; the base explanation is still
  // the useful half, and better than null.
  assert.equal(lookupError('sqlite', 'SQLITE_READONLY_DBMOVED').code, 'SQLITE_READONLY');
  assert.equal(lookupError('sqlite', 'SQLITE_CONSTRAINT_TRIGGER').code, 'SQLITE_CONSTRAINT');
  assert.equal(lookupError('sqlite', 'SQLITE_NOT_A_REAL_CODE'), null);
});

test('oracledb reports the number alone, without the ORA- prefix', () => {
  assert.equal(lookupError('oracle', 1).code, 'ORA-00001');
  assert.equal(lookupError('oracle', '942').code, 'ORA-00942');
});

test('unknown input returns null rather than a guess', () => {
  assert.equal(lookupError('postgres', '99999'), null);
  assert.equal(lookupError('postgres', 'ERROR: something nobody has seen before'), null);
  assert.equal(lookupError('mysql', 'ER_MADE_UP_NAME'), null);
  assert.equal(lookupError('oracle', 'ORA-99999'), null);
});

test('missing or malformed arguments return null, never throw', () => {
  assert.equal(lookupError('postgres', null), null);
  assert.equal(lookupError('postgres', undefined), null);
  assert.equal(lookupError('postgres', ''), null);
  assert.equal(lookupError('postgres', '   '), null);
  assert.equal(lookupError(null, '23505'), null);
  assert.equal(lookupError('', '23505'), null);
  assert.equal(lookupError('mongodb', '23505'), null, 'no table for that engine');
});

test('transient errors are marked so the UI can say "retry"', () => {
  for (const [engine, code] of [['postgres', '40P01'], ['mysql', '1213'], ['mssql', '1205'], ['sqlite', 'SQLITE_BUSY'], ['oracle', 'ORA-00060']]) {
    assert.equal(lookupError(engine, code).severity, 'transient', `${engine} ${code}`);
  }
  for (const [engine, code] of [['postgres', '53300'], ['mysql', '1040'], ['mssql', '9002'], ['sqlite', 'SQLITE_FULL']]) {
    assert.equal(lookupError(engine, code).severity, 'critical', `${engine} ${code}`);
  }
  assert.equal(lookupError('postgres', '23505').severity, 'error');
});

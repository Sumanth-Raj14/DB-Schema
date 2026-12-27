import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripDelimiters, isKeyword, MARIADB_KEYWORDS } from '../src/utils/dialectQuirks.js';

// A script that never touches the delimiter must come back untouched, byte for
// byte — the caller is entitled to skip the rewrite entirely on `changed`.
test('a script with no DELIMITER command is returned unchanged', () => {
  const sql = 'SELECT 1;\nSELECT 2;\n';
  const r = stripDelimiters(sql);
  assert.equal(r.sql, sql);
  assert.equal(r.changed, false);
  assert.equal(r.delimiter, ';');
  assert.deepEqual(r.statements, ['SELECT 1', 'SELECT 2']);
});

test('a $$ procedure body stays one statement and keeps its inner semicolons', () => {
  const sql = [
    'DELIMITER $$',
    'CREATE PROCEDURE add_order(IN cust INT, IN amount DECIMAL(10,2))',
    'BEGIN',
    '  DECLARE total DECIMAL(10,2);',
    '  START TRANSACTION;',
    '  INSERT INTO orders (customer_id, amount) VALUES (cust, amount);',
    '  SELECT SUM(amount) INTO total FROM orders WHERE customer_id = cust;',
    '  UPDATE customers SET lifetime_value = total WHERE id = cust;',
    '  COMMIT;',
    'END$$',
    'DELIMITER ;',
    '',
  ].join('\n');

  const r = stripDelimiters(sql);

  // The failure this exists to prevent: sending `DELIMITER $$` to a driver, or
  // splitting the body at the semicolons the custom delimiter existed to hide.
  assert.equal(r.statements.length, 1);
  assert.ok(!/DELIMITER/i.test(r.sql), 'the client command must not reach the server');
  assert.ok(!r.sql.includes('$$'), 'the custom delimiter must not survive');
  assert.match(r.sql, /END;/, 'END$$ becomes END;');
  assert.match(r.statements[0], /^CREATE PROCEDURE add_order/);
  assert.match(r.statements[0], /COMMIT;\nEND$/, 'inner semicolons are preserved');
  assert.equal(r.changed, true);
  assert.equal(r.delimiter, ';');
});

test('a // delimiter is handled the same as $$', () => {
  const sql = [
    'DELIMITER //',
    'CREATE TRIGGER audit_ins BEFORE INSERT ON orders FOR EACH ROW',
    'BEGIN',
    '  SET NEW.created_at = NOW();',
    '  INSERT INTO audit_log (what) VALUES (\'order\');',
    'END//',
    'DELIMITER ;',
    '',
  ].join('\n');

  const r = stripDelimiters(sql);
  assert.equal(r.statements.length, 1);
  assert.ok(!r.sql.includes('//'));
  assert.match(r.sql, /END;/);
  assert.match(r.statements[0], /^CREATE TRIGGER audit_ins/);
  assert.equal(r.changed, true);
});

test('restoring the delimiter mid-script makes semicolons split again', () => {
  const sql = [
    'DELIMITER $$',
    'SELECT 1; SELECT 2$$',
    'DELIMITER ;',
    'SELECT 3;',
    'SELECT 4;',
    '',
  ].join('\n');

  const r = stripDelimiters(sql);
  // Before the restore the semicolons are body text; after it they terminate.
  assert.deepEqual(r.statements, ['SELECT 1; SELECT 2', 'SELECT 3', 'SELECT 4']);
  assert.equal(r.delimiter, ';');
  assert.equal(r.changed, true);
});

test('an unrestored custom delimiter is reported so the caller knows the session state', () => {
  const r = stripDelimiters('DELIMITER $$\nSELECT 1$$\n');
  assert.equal(r.delimiter, '$$');
  assert.deepEqual(r.statements, ['SELECT 1']);
});

test('DELIMITER inside a string literal is data, not a command', () => {
  const sql = [
    'INSERT INTO docs (body) VALUES (\'',
    'DELIMITER $$',
    'END$$',
    '\');',
    'SELECT 1;',
    '',
  ].join('\n');

  const r = stripDelimiters(sql);
  // A line-start match is not enough: the word is inside a multi-line literal,
  // so rewriting it would silently corrupt the row being inserted.
  assert.equal(r.sql, sql);
  assert.equal(r.changed, false);
  assert.equal(r.statements.length, 2);
  assert.match(r.statements[0], /DELIMITER \$\$/);
});

test('DELIMITER inside a comment is ignored', () => {
  const sql = '-- DELIMITER $$\nSELECT 1;\n';
  const r = stripDelimiters(sql);
  assert.equal(r.sql, sql);
  assert.equal(r.changed, false);
});

test('a quoted DELIMITER argument is accepted the way the mysql client accepts it', () => {
  const r = stripDelimiters('DELIMITER \'$$\'\nSELECT 1$$\n');
  assert.equal(r.delimiter, '$$');
  assert.deepEqual(r.statements, ['SELECT 1']);
});

test('empty and nullish input do not throw', () => {
  for (const v of ['', null, undefined]) {
    const r = stripDelimiters(v);
    assert.equal(r.sql, '');
    assert.equal(r.changed, false);
    assert.deepEqual(r.statements, []);
  }
});

test('MariaDB-only keywords are not keywords on MySQL', () => {
  // The failure: quoting rules derived from MySQL applied to a MariaDB server,
  // where `page_checksum` and `returning` are reserved and must be quoted.
  for (const w of ['PAGE_CHECKSUM', 'PERSISTENT', 'RETURNING', 'NEXTVAL', 'DELETE_DOMAIN_ID']) {
    assert.equal(isKeyword(w, 'mariadb'), true, `${w} on mariadb`);
    assert.equal(isKeyword(w, 'mysql'), false, `${w} on mysql`);
  }
});

test('shared SQL keywords hold on both engines, ordinary identifiers on neither', () => {
  for (const engine of ['mysql', 'mariadb']) {
    assert.equal(isKeyword('select', engine), true);
    assert.equal(isKeyword('GROUP', engine), true);
    assert.equal(isKeyword('customer_id', engine), false);
    assert.equal(isKeyword('status', engine), false);
  }
});

test('isKeyword is case- and whitespace-insensitive and tolerates junk input', () => {
  assert.equal(isKeyword('  nextval  ', 'mariadb'), true);
  assert.equal(isKeyword('NextVal', 'MariaDB'), true);
  assert.equal(isKeyword('', 'mariadb'), false);
  assert.equal(isKeyword(null, 'mariadb'), false);
});

test('an unknown engine answers from the shared set only', () => {
  assert.equal(isKeyword('SELECT', undefined), true);
  assert.equal(isKeyword('NEXTVAL', undefined), false);
  assert.equal(isKeyword('NEXTVAL', 'postgresql'), false);
});

test('MARIADB_KEYWORDS is a real, uppercase, duplicate-free list', () => {
  assert.ok(MARIADB_KEYWORDS.length > 30);
  assert.equal(new Set(MARIADB_KEYWORDS).size, MARIADB_KEYWORDS.length);
  for (const w of MARIADB_KEYWORDS) assert.equal(w, w.toUpperCase());
  for (const w of ['SEQUENCE', 'SYSTEM_TIME', 'VERSIONING', 'INVISIBLE', 'SKIP', 'LOCKED']) {
    assert.ok(MARIADB_KEYWORDS.includes(w), w);
  }
});

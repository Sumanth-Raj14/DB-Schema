import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConnEnv } from '../server/connEnv.js';

test('resolves ${VAR} placeholders from the provided env', () => {
  const env = { DB_HOST: 'db.internal', DB_PASS: 's3cret', DB_PORT: '5544' };
  const out = resolveConnEnv({ type: 'postgresql', host: '${DB_HOST}', password: '${DB_PASS}', port: '${DB_PORT}', database: 'app' }, env);
  assert.equal(out.host, 'db.internal');
  assert.equal(out.password, 's3cret');
  assert.equal(out.port, 5544); // numeric coercion
  assert.equal(out.database, 'app');
});

test('leaves unknown placeholders and non-placeholder values untouched', () => {
  const out = resolveConnEnv({ type: 'mysql', host: 'localhost', username: '${MISSING}' }, {});
  assert.equal(out.host, 'localhost');
  assert.equal(out.username, '${MISSING}'); // unresolved → left as-is
});

test('embedded placeholder within a string', () => {
  const out = resolveConnEnv({ type: 'sqlite', filepath: '${DATA_DIR}/app.db' }, { DATA_DIR: '/var/data' });
  assert.equal(out.filepath, '/var/data/app.db');
});

// The JDBC driver catalogue and downloader. JDBC already worked, but only if
// you sourced the jar, knew its driver class and knew that vendor's URL syntax.
// This is what turns "supports any database" from a slogan into a feature, so
// the catalogue data itself has to be right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JDBC_CATALOG, CATALOG_BY_ID, mavenUrl, jarName, buildJdbcUrl,
  downloadDriver, removeDriver, installedDrivers, driversDir,
} from '../server/jdbcCatalog.js';

test('the catalogue is well-formed', () => {
  assert.ok(JDBC_CATALOG.length >= 20, `only ${JDBC_CATALOG.length} drivers`);
  const ids = new Set();
  for (const e of JDBC_CATALOG) {
    assert.ok(e.id && !ids.has(e.id), `duplicate or missing id: ${e.id}`);
    ids.add(e.id);
    assert.ok(e.name?.trim(), `${e.id} has no name`);
    assert.ok(e.group?.includes('.'), `${e.id} has an implausible group: ${e.group}`);
    assert.ok(e.artifact?.trim(), `${e.id} has no artifact`);
    assert.ok(e.driverClass?.includes('.'), `${e.id} has an implausible driver class`);
    assert.match(e.url, /^jdbc:/, `${e.id} URL template must start with jdbc:`);
  }
});

test('versions are pinned, never a range or "latest"', () => {
  // A driver that silently upgrades under a production connection is a support
  // call waiting to happen.
  for (const e of JDBC_CATALOG) {
    assert.doesNotMatch(e.version, /latest|LATEST|RELEASE|\[|\]|\+/,
      `${e.id} version "${e.version}" is not pinned`);
    assert.match(e.version, /^\d/, `${e.id} version should start with a digit`);
  }
});

test('mavenUrl builds a real Maven Central path', () => {
  const pg = CATALOG_BY_ID.postgresql;
  assert.equal(mavenUrl(pg),
    'https://repo1.maven.org/maven2/org/postgresql/postgresql/42.7.3/postgresql-42.7.3.jar');
});

test('mavenUrl converts every dot in the group to a slash', () => {
  const mssql = CATALOG_BY_ID.mssql;
  const url = mavenUrl(mssql);
  assert.ok(url.includes('/com/microsoft/sqlserver/mssql-jdbc/'), url);
  // Only the GROUP segment gets flattened. The version legitimately keeps its
  // dots (12.6.1.jre11), as does the hostname.
  const groupPath = url.split('/maven2/')[1].split('/' + mssql.artifact + '/')[0];
  assert.ok(!groupPath.includes('.'), `group path still has dots: ${groupPath}`);
  assert.equal(groupPath, 'com/microsoft/sqlserver');
});

test('buildJdbcUrl fills the template', () => {
  const url = buildJdbcUrl(CATALOG_BY_ID.postgresql, { host: 'db.internal', port: 5432, database: 'shop' });
  assert.equal(url, 'jdbc:postgresql://db.internal:5432/shop');
});

test('buildJdbcUrl leaves visible placeholders rather than "undefined"', () => {
  // "jdbc:postgresql://undefined:5432/undefined" looks like a valid URL and
  // fails confusingly; a visible {host} tells the user what is missing.
  const url = buildJdbcUrl(CATALOG_BY_ID.postgresql, {});
  assert.match(url, /\{host\}/);
  assert.match(url, /\{database\}/);
  assert.doesNotMatch(url, /undefined/);
});

test("buildJdbcUrl falls back to the vendor's default port", () => {
  const url = buildJdbcUrl(CATALOG_BY_ID.mysql, { host: 'h', database: 'd' });
  assert.ok(url.includes(':3306/'), url);
});

test('SQL Server keeps its semicolon parameter syntax', () => {
  // Not every vendor uses host:port/db; getting this wrong is exactly the
  // knowledge the catalogue exists to remove.
  const url = buildJdbcUrl(CATALOG_BY_ID.mssql, { host: 'h', port: 1433, database: 'd' });
  assert.equal(url, 'jdbc:sqlserver://h:1433;databaseName=d;encrypt=false');
});

test('file-based drivers do not force a port into the URL', () => {
  for (const id of ['sqlite', 'h2', 'duckdb']) {
    const url = buildJdbcUrl(CATALOG_BY_ID[id], { database: '/tmp/x.db' });
    assert.doesNotMatch(url, /\{port\}/, `${id} left an unfilled {port}`);
  }
});

test('driversDir honours the env override so tests never touch the real one', () => {
  const prev = process.env.JDBC_DRIVERS_DIR;
  process.env.JDBC_DRIVERS_DIR = join(tmpdir(), 'jdbc-test-dir');
  try {
    assert.ok(driversDir().includes('jdbc-test-dir'));
  } finally {
    if (prev === undefined) delete process.env.JDBC_DRIVERS_DIR; else process.env.JDBC_DRIVERS_DIR = prev;
  }
});

test('downloadDriver writes a jar and reports its size (stubbed fetch)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdbcdl-'));
  const prev = process.env.JDBC_DRIVERS_DIR;
  process.env.JDBC_DRIVERS_DIR = dir;
  try {
    // A minimal well-formed "jar": zip files start with PK.
    const body = new Blob([Buffer.from('PKrest-of-a-jar')]);
    const fetchImpl = async () => ({ ok: true, status: 200, body: body.stream() });
    const r = await downloadDriver('postgresql', { fetchImpl });
    assert.equal(r.alreadyPresent, false);
    assert.ok(existsSync(r.jar), 'the jar was not written');
    assert.ok(r.size > 0);

    const again = await downloadDriver('postgresql', { fetchImpl });
    assert.equal(again.alreadyPresent, true, 'a second download should be a no-op');
  } finally {
    if (prev === undefined) delete process.env.JDBC_DRIVERS_DIR; else process.env.JDBC_DRIVERS_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a response that is not a jar is discarded, not saved', async () => {
  // Maven proxies and captive portals return HTML with a 200. Saving that as a
  // .jar surfaces much later as an unreadable JVM error.
  const dir = mkdtempSync(join(tmpdir(), 'jdbcdl-'));
  const prev = process.env.JDBC_DRIVERS_DIR;
  process.env.JDBC_DRIVERS_DIR = dir;
  try {
    const body = new Blob([Buffer.from('<!DOCTYPE html><html>nope</html>')]);
    const fetchImpl = async () => ({ ok: true, status: 200, body: body.stream() });
    await assert.rejects(() => downloadDriver('mysql', { fetchImpl }), /not a jar/);
    assert.equal(existsSync(join(dir, jarName(CATALOG_BY_ID.mysql))), false,
      'the bad download must not be left on disk');
  } finally {
    if (prev === undefined) delete process.env.JDBC_DRIVERS_DIR; else process.env.JDBC_DRIVERS_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an HTTP failure explains itself', async () => {
  // Must run against an empty drivers dir: a real jar on disk short-circuits
  // the download before fetch is ever called, and the test would pass vacuously.
  const dir = mkdtempSync(join(tmpdir(), 'jdbcerr-'));
  const prev = process.env.JDBC_DRIVERS_DIR;
  process.env.JDBC_DRIVERS_DIR = dir;
  try {
    const fetchImpl = async () => ({ ok: false, status: 404, body: null });
    await assert.rejects(() => downloadDriver('h2', { fetchImpl }), /404/);
  } finally {
    if (prev === undefined) delete process.env.JDBC_DRIVERS_DIR; else process.env.JDBC_DRIVERS_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown driver id is refused', async () => {
  await assert.rejects(() => downloadDriver('not-a-driver', { fetchImpl: async () => ({}) }), /Unknown driver/);
});

test('installedDrivers lists what is on disk, and removeDriver removes it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdbcinst-'));
  const prev = process.env.JDBC_DRIVERS_DIR;
  process.env.JDBC_DRIVERS_DIR = dir;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, jarName(CATALOG_BY_ID.h2)), 'PKx');
    const list = installedDrivers();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'h2');

    assert.equal(removeDriver('h2').removed, true);
    assert.equal(installedDrivers().length, 0);
    assert.equal(removeDriver('h2').removed, false, 'removing twice is not an error');
  } finally {
    if (prev === undefined) delete process.env.JDBC_DRIVERS_DIR; else process.env.JDBC_DRIVERS_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────
//  Migration interop: turn a schema diff into Flyway and Liquibase
//  change artifacts. Reuses generateMigration() for the SQL bodies
//  so all dialect/view/constraint logic stays in one place.
// ─────────────────────────────────────────────────────────────
import { generateMigration } from './schemaDiff.js';

const indent = (text, pad) => String(text).split('\n').map(l => pad + l).join('\n');
const slug = (s) => String(s || 'change').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'change';

// Flyway: a versioned forward script (V<version>__<desc>.sql) and, for Flyway Teams,
// an undo script (U<version>__<desc>.sql). Returns an array of { filename, content }.
export function toFlyway(diff, dialect, { version = '1', description = 'schema_change' } = {}) {
  const desc = slug(description);
  const forward = generateMigration(diff, dialect, { rollback: false });
  const undo = generateMigration(diff, dialect, { rollback: true });
  return [
    { filename: `V${version}__${desc}.sql`, content: `-- Flyway forward migration (${dialect})\n${forward}\n` },
    { filename: `U${version}__${desc}.sql`, content: `-- Flyway undo migration (${dialect})\n${undo}\n` },
  ];
}

// Liquibase YAML changelog with an embedded rollback. One changeSet, dialect-scoped.
export function toLiquibaseYaml(diff, dialect, { changeSetId = '1', author = 'plc-schema-editor' } = {}) {
  const forward = generateMigration(diff, dialect, { rollback: false });
  const rollback = generateMigration(diff, dialect, { rollback: true });
  // Liquibase dbms names differ slightly from our dialect ids.
  const DBMS = { postgresql: 'postgresql', mysql: 'mysql', sqlite: 'sqlite', mssql: 'mssql', clickhouse: 'clickhouse' };
  const dbms = DBMS[dialect] || dialect;
  return {
    filename: `changelog-${changeSetId}.yaml`,
    content:
`databaseChangeLog:
  - changeSet:
      id: "${changeSetId}"
      author: ${author}
      changes:
        - sql:
            dbms: ${dbms}
            splitStatements: true
            stripComments: false
            sql: |
${indent(forward, '              ')}
      rollback:
        - sql:
            sql: |
${indent(rollback, '              ')}
`,
  };
}

// Liquibase XML changelog (the most widely used Liquibase format).
export function toLiquibaseXml(diff, dialect, { changeSetId = '1', author = 'plc-schema-editor' } = {}) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const forward = generateMigration(diff, dialect, { rollback: false });
  const rollback = generateMigration(diff, dialect, { rollback: true });
  return {
    filename: `changelog-${changeSetId}.xml`,
    content:
`<?xml version="1.0" encoding="UTF-8"?>
<databaseChangeLog
    xmlns="http://www.liquibase.org/xml/ns/dbchangelog"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.liquibase.org/xml/ns/dbchangelog
      http://www.liquibase.org/xml/ns/dbchangelog/dbchangelog-latest.xsd">
  <changeSet id="${changeSetId}" author="${author}">
    <sql dbms="${dialect}" splitStatements="true">${esc(forward)}</sql>
    <rollback>
      <sql>${esc(rollback)}</sql>
    </rollback>
  </changeSet>
</databaseChangeLog>
`,
  };
}

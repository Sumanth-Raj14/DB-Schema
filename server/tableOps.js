/**
 * tableOps.js — truncate, duplicate and drop a table.
 *
 * The three things every tree in every competing tool offers on right-click,
 * and none of which were reachable here without writing the statement by hand.
 *
 * Each one has an engine difference that matters:
 *
 *   TRUNCATE   SQLite has no TRUNCATE at all — `DELETE FROM t` is the
 *              equivalent, and it is NOT the same operation (it fires triggers
 *              and does not reset a sequence), which is worth saying out loud.
 *   DUPLICATE  `CREATE TABLE x AS SELECT * FROM y` copies rows but NOT the
 *              primary key, indexes or constraints. Presenting that as "a copy
 *              of the table" is the lie that bites later.
 *   DROP       destructive, and on Postgres it can cascade to views.
 */

function q(kind, name) {
  const raw = String(name ?? '');
  if (!raw.trim()) throw new Error('An empty name cannot be used as an identifier.');
  if (raw.includes('\0')) throw new Error('That name contains a null byte.');
  if (kind === 'mysql') return `\`${raw.replace(/`/g, '``')}\``;
  if (kind === 'mssql') return `[${raw.replace(/]/g, ']]')}]`;
  return `"${raw.replace(/"/g, '""')}"`;
}

function qualify(kind, schema, name) {
  // QuestDB has one schema, and does not accept its name here.
  return schema && kind !== 'questdb' ? `${q(kind, schema)}.${q(kind, name)}` : q(kind, name);
}

/**
 * Empty a table.
 *
 * @returns {{statements, exact, note}}
 *   `exact` is false when the engine has no TRUNCATE and the statement is a
 *   DELETE instead — a different operation wearing the same button.
 */
export function truncateOps(kind, { schema, table, restartIdentity = false, cascade = false }) {
  const target = qualify(kind, schema, table);

  if (kind === 'sqlite') {
    // SQLite has no TRUNCATE. DELETE FROM is the closest thing and differs in
    // ways that matter: it fires triggers, it is transactional, and it leaves
    // AUTOINCREMENT where it was unless sqlite_sequence is also cleared.
    const statements = [`DELETE FROM ${target}`];
    if (restartIdentity) statements.push(`DELETE FROM sqlite_sequence WHERE name = '${String(table).replace(/'/g, "''")}'`);
    return {
      statements,
      exact: false,
      note: 'SQLite has no TRUNCATE, so this is a DELETE: it fires triggers and is undone by a rollback.',
    };
  }

  if (kind === 'postgres') {
    const bits = [`TRUNCATE TABLE ${target}`];
    if (restartIdentity) bits.push('RESTART IDENTITY');
    // CASCADE also truncates every table with a foreign key to this one, which
    // is a much larger action than the button suggests.
    if (cascade) bits.push('CASCADE');
    return {
      statements: [bits.join(' ')],
      exact: true,
      note: cascade ? 'CASCADE also empties every table that references this one.' : '',
    };
  }

  if (kind === 'mysql' || kind === 'mssql' || kind === 'oracle' || kind === 'questdb') {
    // None of these accept RESTART IDENTITY; all of them reset the counter as
    // part of TRUNCATE anyway, so asking for it is not an error, just a no-op.
    return {
      statements: [`TRUNCATE TABLE ${target}`],
      exact: true,
      note: restartIdentity ? 'This engine always resets the identity counter on TRUNCATE.' : '',
    };
  }

  return { statements: [`DELETE FROM ${target}`], exact: false, note: 'No TRUNCATE on this engine; using DELETE.' };
}

/**
 * Copy a table.
 *
 * `withData` false copies the shape only. Either way this is a SHALLOW copy:
 * `CREATE TABLE AS SELECT` carries column names and types and nothing else —
 * no primary key, no indexes, no foreign keys, no defaults on most engines.
 * Saying so is the difference between a useful button and a trap.
 */
export function duplicateOps(kind, { schema, table, newName, withData = true, columns = [] }) {
  if (!newName || !String(newName).trim()) throw new Error('The copy needs a name.');
  if (String(newName).toLowerCase() === String(table).toLowerCase()) {
    throw new Error('The copy needs a different name from the original.');
  }
  const src = qualify(kind, schema, table);
  const dst = qualify(kind, schema, newName);

  if (kind === 'mysql') {
    // MySQL is the one engine that can copy the STRUCTURE properly, indexes and
    // all, via CREATE TABLE ... LIKE. Using CTAS here instead would throw that
    // away for no reason.
    const statements = [`CREATE TABLE ${dst} LIKE ${src}`];
    // Generated columns are not in `columns`: MySQL computes them and refuses a value.
    const cols = columns.map((c) => q(kind, c)).join(', ');
    if (withData) statements.push(`INSERT INTO ${dst}${cols && ` (${cols})`} SELECT ${cols || '*'} FROM ${src}`);
    return {
      statements,
      structureComplete: true,
      note: 'MySQL copies indexes and keys with CREATE TABLE ... LIKE.',
    };
  }

  if (kind === 'questdb') {
    return {
      statements: [`CREATE TABLE ${dst} (LIKE ${src})`, ...(withData ? [`INSERT INTO ${dst} SELECT * FROM ${src}`] : [])],
      structureComplete: true,
      note: 'QuestDB copies the time column, partitioning, deduplication and indexes too.',
    };
  }

  if (kind === 'mssql') {
    // SQL Server has no CTAS; SELECT ... INTO is its equivalent.
    const where = withData ? '' : ' WHERE 1 = 0';
    return {
      statements: [`SELECT * INTO ${dst} FROM ${src}${where}`],
      structureComplete: false,
      note: 'Only the columns are copied — no primary key, indexes or constraints.',
    };
  }

  // Oracle and SQLite have no WITH NO DATA.
  const none = kind === 'oracle' || kind === 'sqlite' ? ' WHERE 1 = 0' : ' WITH NO DATA';
  return {
    statements: [`CREATE TABLE ${dst} AS SELECT * FROM ${src}${withData ? '' : none}`],
    structureComplete: false,
    note: 'Only the columns are copied — no primary key, indexes or constraints.',
  };
}

/** Drop a table. */
export function dropTableOps(kind, { schema, table, cascade = false }) {
  const target = qualify(kind, schema, table);
  if (kind === 'oracle') {
    // Oracle has no IF EXISTS, and spells cascade differently.
    return { statements: [`DROP TABLE ${target}${cascade ? ' CASCADE CONSTRAINTS' : ''}`], exact: true, note: '' };
  }
  const tail = cascade && kind === 'postgres' ? ' CASCADE' : '';
  return {
    statements: [`DROP TABLE IF EXISTS ${target}${tail}`],
    exact: true,
    note: cascade ? 'CASCADE also drops every view and constraint that depends on this table.' : '',
  };
}

/** Rename a table — the fourth thing every tree offers. */
export function renameTableOps(kind, { schema, table, newName }) {
  if (!newName || !String(newName).trim()) throw new Error('The new name is required.');
  const src = qualify(kind, schema, table);
  switch (kind) {
    case 'mysql':
    case 'questdb':
      return { statements: [`RENAME TABLE ${src} TO ${qualify(kind, schema, newName)}`] };
    case 'mssql':
      // sp_rename takes the new name UNQUALIFIED — passing schema.name renames
      // it to a table literally called "schema.name".
      // The old one needs its schema, or a table outside dbo is not found.
      return { statements: [`EXEC sp_rename '${src.replace(/'/g, "''")}', '${String(newName).replace(/'/g, "''")}'`] };
    default:
      // Postgres, SQLite and Oracle all take the bare new name here too.
      return { statements: [`ALTER TABLE ${src} RENAME TO ${q(kind, newName)}`] };
  }
}

/** Everything the tree can offer for this engine. */
export function availableOps(kind) {
  const known = ['postgres', 'mysql', 'mssql', 'oracle', 'sqlite', 'duckdb', 'questdb'];
  if (!known.includes(kind)) return [];
  return ['truncate', 'duplicate', 'rename', 'drop'];
}

/** Does this operation destroy data? */
export function isDestructive(op) {
  return op === 'truncate' || op === 'drop';
}

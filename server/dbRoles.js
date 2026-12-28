/**
 * dbRoles.js — database users, roles and privileges.
 *
 * The app has its OWN accounts (who may use this workbench). This is the other
 * thing entirely: the accounts inside the database being administered. Every
 * competing tool has a security node; this had none, so granting a colleague
 * read access meant leaving for a terminal.
 *
 * Every engine spells this differently and none of it is parameterisable —
 * `GRANT SELECT ON x TO $1` is not valid SQL anywhere, because a role name is
 * an identifier, not a value. So identifiers are QUOTED, and the quoting is
 * the security boundary. That is what the tests here concentrate on.
 */
import { nPrefix } from '../src/utils/rowSql.js';

/** Quote an identifier for one engine, escaping the closing character. */
export function quoteIdent(kind, name) {
  const raw = String(name ?? '');
  if (!raw.trim()) throw new Error('An empty name cannot be used as an identifier.');
  // A NUL byte truncates the statement in some client libraries.
  if (raw.includes('\0')) throw new Error('That name contains a null byte.');

  switch (kind) {
    case 'mysql':
      return `\`${raw.replace(/`/g, '``')}\``;
    case 'mssql':
      return `[${raw.replace(/]/g, ']]')}]`;
    default: // postgres, oracle, sqlite, standard
      return `"${raw.replace(/"/g, '""')}"`;
  }
}

/**
 * A password is a literal, not an identifier — quote it as a string.
 * MySQL reads a backslash as an escape, so there it is doubled as well: left
 * single, one at the end of a value would take the closing quote with it.
 */
export function quoteLiteral(value, kind) {
  let raw = String(value ?? '');
  if (raw.includes('\0')) throw new Error('That value contains a null byte.');
  if (kind === 'mysql') raw = raw.replace(/\\/g, '\\\\');
  return `${nPrefix(kind, raw)}'${raw.replace(/'/g, "''")}'`;
}

/** MySQL names an account 'user'@'host', two literals. */
function mysqlAccount(name) {
  const { user, host } = splitMysqlName(name);
  return `${quoteLiteral(user, 'mysql')}@${quoteLiteral(host, 'mysql')}`;
}

/** Privileges worth offering, per object kind. */
export const TABLE_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
export const SCHEMA_PRIVILEGES = ['USAGE', 'CREATE'];
export const DATABASE_PRIVILEGES = ['CONNECT', 'CREATE', 'TEMPORARY'];

/** Only the privileges this engine actually understands. */
export function privilegesFor(kind, scope = 'table') {
  if (scope === 'schema') return kind === 'postgres' ? SCHEMA_PRIVILEGES : [];
  if (scope === 'database') {
    if (kind === 'postgres') return DATABASE_PRIVILEGES;
    if (kind === 'mysql') return ['ALL PRIVILEGES', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP'];
    return [];
  }
  if (kind === 'mysql') return ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'INDEX', 'ALTER'];
  if (kind === 'mssql') return ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'ALTER', 'CONTROL'];
  return TABLE_PRIVILEGES;
}

/** Validate a privilege against the engine's list — never interpolate free text. */
function checkPrivileges(kind, privileges, scope) {
  const allowed = new Set(privilegesFor(kind, scope).map((p) => p.toUpperCase()));
  const list = (Array.isArray(privileges) ? privileges : [privileges]).filter(Boolean);
  if (!list.length) throw new Error('Choose at least one privilege.');
  const out = [];
  for (const p of list) {
    const up = String(p).toUpperCase().trim();
    // A privilege is a KEYWORD, so it cannot be quoted — it has to come from a
    // fixed list or it is an injection point.
    if (!allowed.has(up)) throw new Error(`"${p}" is not a privilege this engine accepts here.`);
    out.push(up);
  }
  return out;
}

/* ── listing ───────────────────────────────────────────────────────────── */

/** The query that lists roles/users, per engine. */
export function listRolesSql(kind) {
  switch (kind) {
    case 'postgres':
      return `SELECT rolname AS name, rolsuper AS is_superuser, rolcanlogin AS can_login,
                     rolcreatedb AS can_create_db, rolcreaterole AS can_create_role
                FROM pg_roles
               WHERE rolname NOT LIKE 'pg\\_%'
               ORDER BY rolname`;
    case 'mysql':
      return `SELECT CONCAT(user, '@', host) AS name, user AS username, host,
                     (user = 'root') AS is_superuser, TRUE AS can_login
                FROM mysql.user ORDER BY user, host`;
    case 'mssql':
      return `SELECT name, type_desc AS kind,
                     IIF(type IN ('S','U','G'), 1, 0) AS can_login
                FROM sys.database_principals
               WHERE name NOT LIKE '##%' AND name NOT LIKE 'db_%'
               ORDER BY name`;
    case 'oracle':
      return `SELECT username AS name, account_status FROM all_users ORDER BY username`;
    default:
      return null;   // sqlite and the NoSQL engines have no role system
  }
}

/** The query that lists granted privileges. */
export function listGrantsSql(kind, roleName = null) {
  switch (kind) {
    case 'postgres': {
      const filter = roleName ? ` AND grantee = ${quoteLiteral(roleName)}` : '';
      return `SELECT grantee, table_schema AS schema, table_name AS object, privilege_type AS privilege
                FROM information_schema.role_table_grants
               WHERE table_schema NOT IN ('pg_catalog','information_schema')${filter}
               ORDER BY grantee, table_schema, table_name, privilege_type`;
    }
    case 'mysql':
      return roleName
        ? `SHOW GRANTS FOR ${mysqlAccount(roleName)}`
        : `SELECT grantee AS grantee, table_schema AS \`schema\`, table_name AS object, privilege_type AS privilege
             FROM information_schema.table_privileges ORDER BY grantee`;
    case 'mssql':
      return `SELECT USER_NAME(p.grantee_principal_id) AS grantee,
                     OBJECT_SCHEMA_NAME(p.major_id) AS [schema], OBJECT_NAME(p.major_id) AS [object],
                     p.permission_name AS privilege, p.state_desc AS state
                FROM sys.database_permissions p
               WHERE p.class = 1 AND p.major_id > 0 ORDER BY grantee`;
    default:
      return null;
  }
}

/* ── statements ────────────────────────────────────────────────────────── */

/**
 * CREATE a role/user.
 *
 * The password is a literal and is quoted as one. It is never logged by the
 * caller — the returned SQL is executed, not echoed back to the client.
 *
 * SQL Server keeps passwords with the server and users in the database, except
 * where the database is `contained` (or on Azure).
 */
export function createRoleSql(kind, { name, password, canLogin = true, contained = false }) {
  const id = quoteIdent(kind, name);
  switch (kind) {
    case 'postgres': {
      const bits = [canLogin ? 'LOGIN' : 'NOLOGIN'];
      if (password) bits.push(`PASSWORD ${quoteLiteral(password)}`);
      return `CREATE ROLE ${id} ${bits.join(' ')}`;
    }
    case 'mysql': {
      const target = mysqlAccount(name);
      return password
        ? `CREATE USER ${target} IDENTIFIED BY ${quoteLiteral(password, 'mysql')}`
        : `CREATE USER ${target}`;
    }
    case 'mssql':
      if (!canLogin) return `CREATE ROLE ${id}`;
      if (!password) return `CREATE USER ${id} WITHOUT LOGIN`;
      return contained
        ? `CREATE USER ${id} WITH PASSWORD = ${quoteLiteral(password, kind)}`
        : `CREATE LOGIN ${id} WITH PASSWORD = ${quoteLiteral(password, kind)}; CREATE USER ${id} FOR LOGIN ${id}`;
    case 'oracle':
      if (!password) throw new Error('Oracle requires a password when creating a user.');
      return `CREATE USER ${id} IDENTIFIED BY ${quoteLiteral(password)}`;
    default:
      throw new Error(`${kind} has no role system.`);
  }
}

export function dropRoleSql(kind, name) {
  const id = quoteIdent(kind, name);
  if (kind === 'mysql') return `DROP USER ${mysqlAccount(name)}`;
  if (kind === 'oracle') return `DROP USER ${id} CASCADE`;
  // The login stays: it may be a user of other databases on the server.
  if (kind === 'mssql') return `IF (SELECT type FROM sys.database_principals WHERE name = ${quoteLiteral(name, kind)}) = 'R' DROP ROLE ${id} ELSE DROP USER ${id}`;
  return `DROP ROLE ${id}`;
}

export function setPasswordSql(kind, name, password, { contained = false } = {}) {
  if (!password) throw new Error('A password is required.');
  const id = quoteIdent(kind, name);
  switch (kind) {
    case 'postgres': return `ALTER ROLE ${id} PASSWORD ${quoteLiteral(password)}`;
    case 'mysql': return `ALTER USER ${mysqlAccount(name)} IDENTIFIED BY ${quoteLiteral(password, 'mysql')}`;
    case 'mssql': return `ALTER ${contained ? 'USER' : 'LOGIN'} ${id} WITH PASSWORD = ${quoteLiteral(password, kind)}`;
    case 'oracle': return `ALTER USER ${id} IDENTIFIED BY ${quoteLiteral(password)}`;
    default: throw new Error(`${kind} has no role system.`);
  }
}

/**
 * GRANT or REVOKE.
 *
 * `scope` is 'table' | 'schema' | 'database'. Privileges come from a fixed
 * list; the role and object are quoted identifiers.
 */
export function grantSql(kind, {
  action = 'GRANT', privileges, scope = 'table', schema, object, role, withGrantOption = false,
}) {
  const verb = String(action).toUpperCase() === 'REVOKE' ? 'REVOKE' : 'GRANT';
  const privs = checkPrivileges(kind, privileges, scope).join(', ');
  const grantee = kind === 'mysql' ? mysqlAccount(role) : quoteIdent(kind, role);

  let target;
  if (scope === 'database') {
    target = kind === 'mysql' ? `${quoteIdent(kind, schema || object)}.*` : `DATABASE ${quoteIdent(kind, object)}`;
  } else if (scope === 'schema') {
    target = `SCHEMA ${quoteIdent(kind, schema || object)}`;
  } else {
    if (!object) throw new Error('A table is required.');
    target = schema ? `${quoteIdent(kind, schema)}.${quoteIdent(kind, object)}` : quoteIdent(kind, object);
  }

  const head = `${verb} ${privs} ON ${target}`;
  if (verb === 'REVOKE') return `${head} FROM ${grantee}`;
  return `${head} TO ${grantee}${withGrantOption ? ' WITH GRANT OPTION' : ''}`;
}

/** MySQL identifies an account as user@host; the parts are quoted separately. */
export function splitMysqlName(name) {
  const raw = String(name ?? '');
  const at = raw.lastIndexOf('@');
  if (at === -1) return { user: raw, host: '%' };
  return { user: raw.slice(0, at), host: raw.slice(at + 1) || '%' };
}

/** Does this engine have a role system at all? */
export function supportsRoles(kind) {
  return ['postgres', 'mysql', 'mssql', 'oracle'].includes(kind);
}

/**
 * errorLookup.js — turn a vendor error code into plain words and a next step.
 *
 * A driver hands back "SQLSTATE 23505" or "Msg 547" or "ER_DUP_ENTRY" and the
 * user goes to a search engine. This is the table that search would have found,
 * held locally so the answer appears next to the failed statement instead.
 *
 * Deliberately a code table and nothing more. Classifying by prose ("violates
 * unique constraint") was tempting, because node-postgres puts the SQLSTATE on
 * the error object rather than in the message — but prose matching is exactly
 * where a confidently wrong explanation comes from, and a wrong explanation is
 * worse than none. Callers that have the error object should pass `err.code`,
 * `err.errno` or `err.number`; callers that only have text get a hit whenever
 * the code is embedded in it. Anything else returns null.
 *
 * Connection-level failures (ECONNREFUSED, DNS, TLS) are classified from the
 * driver's message by server/connectionErrors.js. This table overlaps it only
 * where the server itself reports a numbered code for the same condition.
 *
 * Extension included on purpose: this module is loaded under plain Node ESM by
 * the tests and may be loaded by the server, neither of which resolves
 * extensionless paths the way Vite does.
 */

/**
 * severity says what kind of problem it is, not how loud to be about it:
 *   'error'     — the statement was rejected; fix the statement or the data.
 *   'transient' — nothing is wrong with the statement; retrying may succeed.
 *   'critical'  — the server or its environment is in trouble; every statement
 *                 of this shape keeps failing until an operator intervenes.
 * The UI colours the badge from this, so the set is exported rather than
 * repeated as string literals at the call sites.
 */
export const SEVERITIES = ['error', 'transient', 'critical'];

/**
 * ERROR_TABLE[engine][code] = { title, meaning, whatToDo, severity, aliases? }
 *
 * `aliases` carries the symbolic name a driver may report instead of the
 * number (mysql2 sets `err.code` to 'ER_DUP_ENTRY', not 1062), so one entry
 * answers both spellings rather than being duplicated and drifting.
 */
export const ERROR_TABLE = {
  // PostgreSQL reports a five-character SQLSTATE. The class (first two chars)
  // is stable across versions, so these do not need revisiting per release.
  postgres: {
    '23505': {
      title: 'Unique constraint violated',
      meaning: 'A row you inserted or updated has a value that already exists in a column (or set of columns) marked UNIQUE or PRIMARY KEY. The constraint name in the message tells you which one.',
      whatToDo: 'Query the table for the duplicate value first. Either change the value, update the existing row instead of inserting, or use INSERT ... ON CONFLICT if a collision is expected.',
      severity: 'error',
    },
    '23503': {
      title: 'Foreign key constraint violated',
      meaning: 'Either you inserted a child row pointing at a parent that does not exist, or you deleted/updated a parent row that children still reference.',
      whatToDo: 'Insert the parent row first, or correct the key you are referencing. For a delete, remove the children first or declare the constraint ON DELETE CASCADE if that is the intent.',
      severity: 'error',
    },
    '23502': {
      title: 'NOT NULL constraint violated',
      meaning: 'A column declared NOT NULL received NULL — usually a column left out of an INSERT that has no DEFAULT, or an UPDATE that cleared it.',
      whatToDo: 'Supply a value for the column named in the message, give the column a DEFAULT, or drop the NOT NULL if the column really is optional.',
      severity: 'error',
    },
    '23514': {
      title: 'CHECK constraint violated',
      meaning: 'The row failed a CHECK expression on the table — a range, a format, or a relationship between columns that the table refuses to store.',
      whatToDo: 'Read the constraint definition (\\d+ table in psql) to see what it demands, then fix the value. Do not drop the constraint to make the insert pass unless the rule itself is wrong.',
      severity: 'error',
    },
    '23P01': {
      title: 'Exclusion constraint violated',
      meaning: 'The row overlaps an existing row in a way an EXCLUDE constraint forbids — typically overlapping date or number ranges such as a double-booked slot.',
      whatToDo: 'Find the overlapping row with a range query and adjust one of the two ranges.',
      severity: 'error',
    },
    '42601': {
      title: 'Syntax error in the SQL',
      meaning: 'The parser could not read the statement. The position in the message is where it gave up, which is usually just after the real mistake.',
      whatToDo: 'Look just before the reported position. Common causes: a missing comma, an unclosed quote or parenthesis, or a reserved word used as an identifier without double quotes.',
      severity: 'error',
    },
    '42P01': {
      title: 'Table or view does not exist',
      meaning: 'No relation of that name is visible. It may be missing, misspelled, or in a schema that is not on your search_path.',
      whatToDo: 'Check the spelling and the schema: SELECT * FROM pg_tables WHERE tablename = \'...\'. Qualify the name (schema.table) or add the schema to search_path. Remember unquoted names fold to lower case.',
      severity: 'error',
    },
    '42703': {
      title: 'Column does not exist',
      meaning: 'The column is not on any table in the FROM clause. Often a typo, a column dropped by a migration, or a reference to an alias that is not in scope.',
      whatToDo: 'Check the column list for the table. If the column was created with quotes and mixed case, it must be quoted the same way every time it is referenced.',
      severity: 'error',
    },
    '42P07': {
      title: 'Object already exists',
      meaning: 'A CREATE statement names a table, index or other object that is already there — usually a migration run twice.',
      whatToDo: 'Use CREATE ... IF NOT EXISTS for a re-runnable migration, or drop the existing object if it is a leftover from a failed attempt.',
      severity: 'error',
    },
    '42501': {
      title: 'Permission denied',
      meaning: 'The role you are connected as lacks the privilege this statement needs on that object. The connection is fine; the grant is missing.',
      whatToDo: 'Check with \\dp in psql, then GRANT the specific privilege to your role. Confirm you are connected as the role you think you are (SELECT current_user).',
      severity: 'error',
    },
    '40P01': {
      title: 'Deadlock detected',
      meaning: 'Two transactions each hold a lock the other needs. PostgreSQL broke the tie by killing yours; the other one continued.',
      whatToDo: 'Retry the transaction — most deadlocks succeed on a second attempt. To stop them recurring, make every transaction lock rows in the same order.',
      severity: 'transient',
    },
    '40001': {
      title: 'Serialization failure',
      meaning: 'A concurrent transaction changed data yours depended on, and under SERIALIZABLE or REPEATABLE READ the result could not be made consistent.',
      whatToDo: 'Retry the whole transaction from the start. This is the expected cost of serializable isolation, not a bug — the retry loop belongs in the application.',
      severity: 'transient',
    },
    '55P03': {
      title: 'Lock not available',
      meaning: 'Another session holds a lock on the row or table and you asked not to wait (NOWAIT), or lock_timeout expired first.',
      whatToDo: 'Find the blocker in pg_locks joined to pg_stat_activity, then wait for it, retry, or raise lock_timeout. A long-running blocker is usually an uncommitted transaction left open.',
      severity: 'transient',
    },
    '57014': {
      title: 'Query cancelled',
      meaning: 'The statement was stopped — either statement_timeout expired or someone called pg_cancel_backend.',
      whatToDo: 'If it timed out, the query is too slow: check the plan with EXPLAIN and look for a missing index. Raise statement_timeout only once you know the query is meant to take that long.',
      severity: 'transient',
    },
    '53100': {
      title: 'Disk full',
      meaning: 'The server could not write — the filesystem holding the data directory, WAL or a temporary file is out of space.',
      whatToDo: 'This is an operator problem, not a query problem. Free space on the data volume, check for WAL piling up behind an inactive replication slot, and look for huge temp files from a spilling sort.',
      severity: 'critical',
    },
    '53200': {
      title: 'Out of memory',
      meaning: 'The server could not allocate memory for this query, usually a sort, hash join or aggregate larger than it can hold.',
      whatToDo: 'Reduce the rows the query processes, or lower work_mem if many sessions each took a large allocation. Check the host is not over-committed.',
      severity: 'critical',
    },
    '53300': {
      title: 'Too many connections',
      meaning: 'The server has reached max_connections. The database is healthy; there is simply no slot free for you.',
      whatToDo: 'Look at pg_stat_activity for idle-in-transaction sessions leaking from an application. Put a pooler (PgBouncer) in front rather than raising max_connections, which costs memory per slot.',
      severity: 'critical',
    },
    '08006': {
      title: 'Connection failure',
      meaning: 'The connection to the server broke or could not be completed — the server went away mid-statement, or the network dropped.',
      whatToDo: 'Retry once; if it repeats, check the server is up and look in its log for a crash or a restart around that time.',
      severity: 'critical',
    },
    '08001': {
      title: 'Could not establish a connection',
      meaning: 'The client never reached the server: wrong host or port, the server is not listening, or a firewall is in the way.',
      whatToDo: 'Check host and port, that the server is running, and that listen_addresses and pg_hba.conf allow your address.',
      severity: 'critical',
    },
    '28P01': {
      title: 'Password authentication failed',
      meaning: 'The server was reached and rejected the credentials for that role.',
      whatToDo: 'Check the user name and password. If the password is right, check which pg_hba.conf line matched — scram-sha-256 against a user whose password was stored under md5 fails this way until the password is set again.',
      severity: 'error',
    },
    '3D000': {
      title: 'Database does not exist',
      meaning: 'The server is running but has no database with that name. Names are case-sensitive once quoted.',
      whatToDo: 'List databases (\\l in psql) and check the spelling, or create it. A common cause is connecting with the user name as the database name by default.',
      severity: 'error',
    },
    '25006': {
      title: 'Read-only transaction',
      meaning: 'A write was attempted in a transaction marked READ ONLY, or on a hot standby replica, which never accepts writes.',
      whatToDo: 'Point the connection at the primary, or drop the READ ONLY from the transaction. If this is a replica by design, the application is writing to the wrong connection.',
      severity: 'error',
    },
    '22P02': {
      title: 'Invalid input syntax for type',
      meaning: 'A literal or parameter could not be parsed as the column\'s type — an empty string sent to an integer column is the classic case.',
      whatToDo: 'Look at the value quoted in the message. Send NULL rather than \'\' for a missing number or date, and cast explicitly where the type is ambiguous.',
      severity: 'error',
    },
    '22001': {
      title: 'Value too long for column',
      meaning: 'A string is longer than the varchar(n) or char(n) it was written to. PostgreSQL refuses rather than silently truncating.',
      whatToDo: 'Widen the column, or trim the value. If the length limit is arbitrary, plain text has no length penalty in PostgreSQL.',
      severity: 'error',
    },
    '22003': {
      title: 'Numeric value out of range',
      meaning: 'The number does not fit the column type — most often an integer column handed a value past 2,147,483,647, or a numeric(p,s) with too many digits.',
      whatToDo: 'Widen the column (integer to bigint) or check for an overflow in the calculation that produced the value.',
      severity: 'error',
    },
    '22012': {
      title: 'Division by zero',
      meaning: 'A division or modulo had zero on the right. PostgreSQL raises rather than returning NULL or infinity.',
      whatToDo: 'Guard the divisor: NULLIF(divisor, 0) makes the result NULL instead of an error.',
      severity: 'error',
    },
  },

  // MySQL and MariaDB report a numeric errno plus a symbolic name; drivers
  // differ about which one lands on `err.code`, so both resolve here.
  mysql: {
    '1062': {
      title: 'Duplicate entry',
      meaning: 'A UNIQUE or PRIMARY KEY index already holds the value. The message names the key and quotes the duplicate value.',
      whatToDo: 'Look up the existing row by that value. Use INSERT ... ON DUPLICATE KEY UPDATE if overwriting is intended, or fix the value.',
      aliases: ['ER_DUP_ENTRY'],
      severity: 'error',
    },
    '1452': {
      title: 'Foreign key constraint fails (child row)',
      meaning: 'An insert or update points at a parent row that does not exist in the referenced table.',
      whatToDo: 'Create the parent row first, or correct the key value. Check the referenced column is indexed and the two columns have identical types and collations — a mismatch makes every reference fail.',
      aliases: ['ER_NO_REFERENCED_ROW_2'],
      severity: 'error',
    },
    '1451': {
      title: 'Foreign key constraint fails (parent row)',
      meaning: 'You tried to delete or update a parent row that child rows still reference.',
      whatToDo: 'Delete or re-point the children first, or declare the constraint ON DELETE CASCADE if that is the intended behaviour.',
      aliases: ['ER_ROW_IS_REFERENCED_2'],
      severity: 'error',
    },
    '1048': {
      title: 'Column cannot be null',
      meaning: 'A NOT NULL column received NULL. In strict mode this is an error; without strict mode MySQL would have silently stored a zero or empty string instead.',
      whatToDo: 'Supply a value, give the column a DEFAULT, or drop the NOT NULL. Do not turn strict mode off to make it pass — that only hides the bad data.',
      aliases: ['ER_BAD_NULL_ERROR'],
      severity: 'error',
    },
    '3819': {
      title: 'Check constraint violated',
      meaning: 'The row failed a CHECK constraint. MySQL only enforces these from 8.0.16 onward, so the same insert may have been accepted on an older server.',
      whatToDo: 'Read the constraint in SHOW CREATE TABLE and fix the value to satisfy it.',
      aliases: ['ER_CHECK_CONSTRAINT_VIOLATED'],
      severity: 'error',
    },
    '1064': {
      title: 'Syntax error',
      meaning: 'The parser rejected the statement. The message quotes the text from where it stopped, which is just after the actual mistake.',
      whatToDo: 'Look at the token before the quoted fragment. Reserved words used as identifiers need backticks, and the server version matters — newer syntax fails this way on an older server.',
      aliases: ['ER_PARSE_ERROR'],
      severity: 'error',
    },
    '1146': {
      title: 'Table does not exist',
      meaning: 'No such table in the current database. On Linux, table names are case-sensitive unless lower_case_table_names is set, which is a frequent surprise when moving a dump from Windows or macOS.',
      whatToDo: 'Check SHOW TABLES and the spelling, including case. Confirm you are in the database you think you are (SELECT DATABASE()).',
      aliases: ['ER_NO_SUCH_TABLE'],
      severity: 'error',
    },
    '1054': {
      title: 'Unknown column',
      meaning: 'The column is not on any table in the query. Also raised when a column alias is used in a WHERE clause, where aliases are not yet in scope.',
      whatToDo: 'Check the column list with DESCRIBE. If you are filtering on an alias, repeat the expression in WHERE or wrap the query and filter outside it.',
      aliases: ['ER_BAD_FIELD_ERROR'],
      severity: 'error',
    },
    '1050': {
      title: 'Table already exists',
      meaning: 'A CREATE TABLE names a table that is already there, usually a migration applied twice.',
      whatToDo: 'Use CREATE TABLE IF NOT EXISTS for re-runnable migrations, or drop the leftover table from a half-finished attempt.',
      aliases: ['ER_TABLE_EXISTS_ERROR'],
      severity: 'error',
    },
    '1045': {
      title: 'Access denied for user',
      meaning: 'The server was reached and rejected the credentials. MySQL accounts are user plus host, so the same password can work from one machine and fail from another.',
      whatToDo: 'Check the password, and check the account exists for the host you are connecting from (SELECT user, host FROM mysql.user). Connecting to localhost uses a socket, 127.0.0.1 uses TCP, and they can match different accounts.',
      aliases: ['ER_ACCESS_DENIED_ERROR'],
      severity: 'error',
    },
    '1142': {
      title: 'Command denied on table',
      meaning: 'You are logged in, but the account has no privilege for this operation on that table.',
      whatToDo: 'Run SHOW GRANTS to see what the account actually has, then GRANT the specific privilege and FLUSH PRIVILEGES if you edited the tables directly.',
      aliases: ['ER_TABLEACCESS_DENIED_ERROR'],
      severity: 'error',
    },
    '1044': {
      title: 'Access denied to database',
      meaning: 'The account cannot use that database at all — the grant covers a different schema, or none.',
      whatToDo: 'GRANT the privileges on that database to the account, or connect as one that already has them.',
      aliases: ['ER_DBACCESS_DENIED_ERROR'],
      severity: 'error',
    },
    '1205': {
      title: 'Lock wait timeout exceeded',
      meaning: 'Another transaction held a row lock for longer than innodb_lock_wait_timeout (50 seconds by default). Nothing is deadlocked; yours simply gave up waiting.',
      whatToDo: 'Find the holder in INFORMATION_SCHEMA.INNODB_TRX — it is usually a transaction left open without a commit. Shorten transactions rather than raising the timeout.',
      aliases: ['ER_LOCK_WAIT_TIMEOUT'],
      severity: 'transient',
    },
    '1213': {
      title: 'Deadlock found',
      meaning: 'Two transactions each wait on a lock the other holds. InnoDB rolled yours back to break the cycle.',
      whatToDo: 'Retry the transaction. To stop it recurring, have every transaction touch rows in the same order; SHOW ENGINE INNODB STATUS prints the last deadlock in full.',
      aliases: ['ER_LOCK_DEADLOCK'],
      severity: 'transient',
    },
    '1040': {
      title: 'Too many connections',
      meaning: 'The server has hit max_connections and will not accept another client.',
      whatToDo: 'Check SHOW PROCESSLIST for sleeping connections an application never returned to its pool. Fix the pool before raising max_connections.',
      aliases: ['ER_CON_COUNT_ERROR'],
      severity: 'critical',
    },
    '2002': {
      title: 'Cannot connect through local socket',
      meaning: 'The client tried the Unix socket and nothing was listening — the server is down, or its socket file is somewhere other than where the client looked.',
      whatToDo: 'Confirm the server is running, then check the socket path matches on both sides. Connecting to 127.0.0.1 instead of localhost forces TCP and sidesteps the socket entirely.',
      aliases: ['CR_CONNECTION_ERROR'],
      severity: 'critical',
    },
    '2003': {
      title: 'Cannot connect to server (connection refused)',
      meaning: 'Nothing accepted a TCP connection on that host and port: the server is down, bound to another address, or behind a firewall.',
      whatToDo: 'Check the server is running and the port is right, then check bind-address — a server bound to 127.0.0.1 only is invisible from other machines.',
      aliases: ['CR_CONN_HOST_ERROR'],
      severity: 'critical',
    },
    '2006': {
      title: 'Server has gone away',
      meaning: 'The connection died mid-statement, usually because the statement exceeded max_allowed_packet or the server restarted or timed the session out.',
      whatToDo: 'If you were sending a large blob or a huge INSERT, raise max_allowed_packet. Otherwise look at the server error log around that moment for a restart.',
      aliases: ['CR_SERVER_GONE_ERROR'],
      severity: 'critical',
    },
    '2013': {
      title: 'Lost connection during query',
      meaning: 'The link dropped while the query was running — a network blip, a killed thread, or the server crashing on that statement.',
      whatToDo: 'Retry once. If the same statement always kills the connection, treat it as a server-side crash and check the error log rather than the client.',
      aliases: ['CR_SERVER_LOST'],
      severity: 'critical',
    },
    '1021': {
      title: 'Disk full',
      meaning: 'The filesystem holding the data directory or temporary files has no space left. MySQL waits for space rather than failing fast, so statements may hang before they error.',
      whatToDo: 'Free space on the data volume. Large temporary tables from an un-indexed join are a common cause of a sudden fill.',
      aliases: ['ER_DISK_FULL'],
      severity: 'critical',
    },
    '1114': {
      title: 'The table is full',
      meaning: 'The table hit a size ceiling — the tablespace could not grow, or a MEMORY table reached max_heap_table_size.',
      whatToDo: 'For InnoDB, free space or allow the tablespace to autoextend. For a MEMORY table, raise max_heap_table_size or move the work to disk.',
      aliases: ['ER_RECORD_FILE_FULL'],
      severity: 'critical',
    },
    '1290': {
      title: 'Server is running with --read-only',
      meaning: 'The server refuses writes from ordinary accounts. This is how a replica protects itself from being written to directly.',
      whatToDo: 'Send the write to the primary. Only clear read_only if this server really is meant to take writes — doing it on a replica splits the data.',
      aliases: ['ER_OPTION_PREVENTS_STATEMENT'],
      severity: 'error',
    },
    '1406': {
      title: 'Data too long for column',
      meaning: 'A value is longer than the column. In strict mode it is rejected; without strict mode MySQL truncates and warns instead, which is how data quietly goes missing.',
      whatToDo: 'Widen the column or shorten the value. Note the limit is in bytes for some types, so multi-byte characters hit it sooner than the character count suggests.',
      aliases: ['ER_DATA_TOO_LONG'],
      severity: 'error',
    },
    '1264': {
      title: 'Out of range value for column',
      meaning: 'The number does not fit the column type — a value past the limit of INT, or more digits than the DECIMAL allows.',
      whatToDo: 'Widen the type (INT to BIGINT, or UNSIGNED if the value is simply large and positive) or fix the calculation that overflowed.',
      aliases: ['ER_WARN_DATA_OUT_OF_RANGE'],
      severity: 'error',
    },
    '1049': {
      title: 'Unknown database',
      meaning: 'The server is reachable but has no schema of that name.',
      whatToDo: 'Run SHOW DATABASES and check the spelling and case, or create the schema.',
      aliases: ['ER_BAD_DB_ERROR'],
      severity: 'error',
    },
  },

  // SQL Server numbers errors; the driver exposes it as `err.number`, and the
  // server prints it as "Msg <n>, Level <l>, State <s>, Line <l>".
  mssql: {
    '2627': {
      title: 'Unique or primary key constraint violated',
      meaning: 'The row duplicates a value in a PRIMARY KEY or UNIQUE constraint. The message names the constraint and the object.',
      whatToDo: 'Find the existing row with that key. Use MERGE or an existence check if an insert-or-update was intended.',
      severity: 'error',
    },
    '2601': {
      title: 'Duplicate key in a unique index',
      meaning: 'Same collision as 2627, but the uniqueness came from a unique index rather than a declared constraint — so the constraint list on the table will not explain it.',
      whatToDo: 'Look at the indexes, not the constraints: sp_helpindex on the table names the unique index at fault.',
      severity: 'error',
    },
    '547': {
      title: 'Statement conflicted with a FOREIGN KEY or CHECK constraint',
      meaning: 'One error number covers both. The message says which: a FOREIGN KEY conflict means the referenced row is missing (or still referenced, on a delete); a CHECK conflict means the value failed a rule on the table.',
      whatToDo: 'Read the constraint name in the message. For a foreign key, insert the parent first or fix the key; for a check, fix the value to satisfy the rule.',
      severity: 'error',
    },
    '515': {
      title: 'Cannot insert NULL',
      meaning: 'A column that does not allow nulls received NULL, usually because the INSERT left it out and it has no default.',
      whatToDo: 'Supply the column named in the message, add a DEFAULT constraint, or allow nulls if the column really is optional.',
      severity: 'error',
    },
    '102': {
      title: 'Incorrect syntax',
      meaning: 'The parser rejected the batch near the quoted token. With T-SQL the real mistake is often earlier — a missing comma or an unterminated string earlier in the batch.',
      whatToDo: 'Check the line the message names and the statement before it. Also check compatibility level: newer syntax fails this way on a database left at an old level.',
      severity: 'error',
    },
    '208': {
      title: 'Invalid object name',
      meaning: 'The table, view or procedure was not found. Most often the default schema is not the one holding the object, or the connection is on the wrong database.',
      whatToDo: 'Qualify the name as schema.object (usually dbo.) and confirm the database in the connection string.',
      severity: 'error',
    },
    '207': {
      title: 'Invalid column name',
      meaning: 'The column is not on the referenced tables. Also appears when a string was quoted with double quotes, which T-SQL reads as an identifier rather than a literal.',
      whatToDo: 'Check the column list. Use single quotes for string literals — "abc" is a column name to SQL Server, \'abc\' is text.',
      severity: 'error',
    },
    '229': {
      title: 'Permission denied on object',
      meaning: 'The login connected, but the database user it maps to lacks SELECT, INSERT or similar on that object.',
      whatToDo: 'GRANT the specific permission to the user or a role it belongs to. Check the login is mapped to the database user you expect — an orphaned user after a restore produces exactly this.',
      severity: 'error',
    },
    '262': {
      title: 'Permission denied in database',
      meaning: 'The operation needs a database-level permission (CREATE TABLE, ALTER, and so on) that the user does not have.',
      whatToDo: 'Grant the database-level permission, or add the user to a role such as db_ddladmin that already carries it.',
      severity: 'error',
    },
    '1205': {
      title: 'Chosen as the deadlock victim',
      meaning: 'Two sessions each held a lock the other needed. SQL Server rolled your transaction back so the other could finish. Note MySQL uses 1205 for a plain lock timeout — the number means different things on the two engines.',
      whatToDo: 'Retry the transaction. If it recurs, capture the deadlock graph from the system_health Extended Events session and make both paths lock in the same order.',
      severity: 'transient',
    },
    '1222': {
      title: 'Lock request time out period exceeded',
      meaning: 'Another session held the lock longer than your LOCK_TIMEOUT allowed. Nothing deadlocked; your statement stopped waiting.',
      whatToDo: 'Find the blocker with sp_who2 or sys.dm_exec_requests. An open transaction with no commit is the usual culprit.',
      severity: 'transient',
    },
    '9002': {
      title: 'Transaction log is full',
      meaning: 'The log file cannot grow any further, so no transaction can commit. Under the FULL recovery model this almost always means log backups have stopped running.',
      whatToDo: 'Check log_reuse_wait_desc in sys.databases for what is holding the log. Usually the fix is to take a log backup; growing the file only buys time.',
      severity: 'critical',
    },
    '1105': {
      title: 'Could not allocate space — filegroup is full',
      meaning: 'The data file cannot grow: the disk is full, autogrowth is off, or the file hit its MAXSIZE.',
      whatToDo: 'Free disk space or raise the file size and autogrowth settings. If it is tempdb, a spilling query is the cause rather than the data.',
      severity: 'critical',
    },
    '3906': {
      title: 'Database is read-only',
      meaning: 'The database is marked READ_ONLY, or is a readable secondary in an availability group, and will not accept writes.',
      whatToDo: 'Point the write at the primary, or ALTER DATABASE ... SET READ_WRITE if the flag is a leftover from a restore or a maintenance window.',
      severity: 'error',
    },
    '18456': {
      title: 'Login failed for user',
      meaning: 'Authentication was rejected. The reason is deliberately vague to the client; the real state number is only written to the server error log.',
      whatToDo: 'Check the credentials and that SQL Server authentication is enabled if you are not using Windows auth. The error log entry gives the state code that says which part failed.',
      severity: 'error',
    },
    '4060': {
      title: 'Cannot open the database requested by the login',
      meaning: 'The login is valid but has no access to the database named in the connection string, or that database is offline or missing.',
      whatToDo: 'Check the database name, that it is online, and that the login is mapped to a user in it.',
      severity: 'error',
    },
    '17809': {
      title: 'Maximum user connections reached',
      meaning: 'The server has hit its user connection limit and is refusing new ones.',
      whatToDo: 'Look for an application leaking connections, then fix its pool. Raising the limit without that just delays the next outage.',
      severity: 'critical',
    },
    '8152': {
      title: 'String or binary data would be truncated',
      meaning: 'A value is longer than the column. On SQL Server 2019 and later the newer message (2628) also names the table and column; the old 8152 does not, which is why it is so tedious to chase.',
      whatToDo: 'Compare the lengths of the incoming values against the column definitions. A quick way is to select MAX(LEN(col)) from the source for each mapped column.',
      severity: 'error',
    },
    '8134': {
      title: 'Divide by zero',
      meaning: 'A division or modulo had zero on the right.',
      whatToDo: 'Guard the divisor with NULLIF(divisor, 0), which yields NULL instead of raising.',
      severity: 'error',
    },
    '245': {
      title: 'Conversion failed',
      meaning: 'An implicit conversion could not be done — most often text that is not a number compared against or inserted into a numeric column.',
      whatToDo: 'Find the offending value with TRY_CONVERT, which returns NULL rather than failing, then fix the data or make the comparison explicit.',
      severity: 'error',
    },
  },

  // SQLite returns symbolic result codes. Drivers surface the extended code
  // (SQLITE_CONSTRAINT_UNIQUE) when they have one; lookup falls back to the
  // base code for extended codes not listed here.
  sqlite: {
    SQLITE_BUSY: {
      title: 'Database is locked',
      meaning: 'Another connection holds a lock on the database file. SQLite allows one writer at a time, and the second writer gets this rather than waiting forever.',
      whatToDo: 'Set a busy timeout so writers queue instead of failing, and keep write transactions short. Switching the file to WAL mode lets readers continue while one writer works.',
      severity: 'transient',
    },
    SQLITE_LOCKED: {
      title: 'Table is locked',
      meaning: 'Different from BUSY: the conflict is inside the same database connection, typically a write attempted while a read cursor over the same table is still open.',
      whatToDo: 'Finish or close the open statement before writing. Collect the rows you need first, then write, rather than writing while iterating a result set.',
      severity: 'transient',
    },
    SQLITE_READONLY: {
      title: 'Database is read-only',
      meaning: 'The file was opened read-only, or the operating system will not let this process write it — file permissions, a read-only mount, or a missing write permission on the containing directory (SQLite needs that to create its journal).',
      whatToDo: 'Check the file permissions and the directory permissions, and that the connection was not opened with a read-only flag.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT: {
      title: 'Constraint violated',
      meaning: 'The row broke a constraint on the table. The message text says which kind; the extended result code names it precisely.',
      whatToDo: 'Read the message — it names the table and column. Then fix the value rather than dropping the constraint.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT_UNIQUE: {
      title: 'UNIQUE constraint failed',
      meaning: 'The value already exists in a column or index marked UNIQUE.',
      whatToDo: 'Use INSERT ... ON CONFLICT DO UPDATE if overwriting is intended, or change the value. The message names the exact column after the colon.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT_PRIMARYKEY: {
      title: 'PRIMARY KEY constraint failed',
      meaning: 'A row with that primary key is already in the table.',
      whatToDo: 'Let the key be assigned by the table (INTEGER PRIMARY KEY autoincrements) rather than supplying it, or update the existing row.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT_FOREIGNKEY: {
      title: 'FOREIGN KEY constraint failed',
      meaning: 'A referenced parent row is missing, or a parent still has children. Worth knowing: SQLite only enforces foreign keys when PRAGMA foreign_keys = ON, which is off by default — so the same data may have loaded cleanly elsewhere.',
      whatToDo: 'Insert the parent first or fix the key. SQLite does not name the constraint, so check each foreign key on the table in the schema.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT_NOTNULL: {
      title: 'NOT NULL constraint failed',
      meaning: 'A column declared NOT NULL received NULL. The message names the table and column.',
      whatToDo: 'Supply the value or give the column a DEFAULT.',
      severity: 'error',
    },
    SQLITE_CONSTRAINT_CHECK: {
      title: 'CHECK constraint failed',
      meaning: 'The row failed a CHECK expression declared on the table.',
      whatToDo: 'Read the constraint in the table definition (SELECT sql FROM sqlite_master) and fix the value to satisfy it.',
      severity: 'error',
    },
    SQLITE_FULL: {
      title: 'Database or disk is full',
      meaning: 'The filesystem holding the database, its journal, or the temporary directory has no space left.',
      whatToDo: 'Free space on the volume. Remember the write-ahead log and the rollback journal live next to the database file and need room of their own.',
      severity: 'critical',
    },
    SQLITE_CANTOPEN: {
      title: 'Unable to open the database file',
      meaning: 'The path does not exist, points at a directory, or the process cannot reach it. SQLite will create a missing file but not a missing directory.',
      whatToDo: 'Check the path — relative paths resolve against the process working directory, which is rarely what you expect. Confirm the parent directory exists and is writable.',
      severity: 'critical',
    },
    SQLITE_CORRUPT: {
      title: 'Database disk image is malformed',
      meaning: 'The file is damaged. Usual causes are a crash on a filesystem that lied about flushing, or the file being copied while a write was in progress.',
      whatToDo: 'Restore from a backup. Failing that, the sqlite3 shell can sometimes dump what is readable: .recover into a fresh database. Never copy a live database file — use the backup API or VACUUM INTO.',
      severity: 'critical',
    },
    SQLITE_NOTADB: {
      title: 'File is not a database',
      meaning: 'The header does not look like SQLite. The file is something else, is truncated to nothing, or is encrypted with a key this build does not have.',
      whatToDo: 'If it is a SQLCipher file, enter its encryption key in the connection. Otherwise check you opened the right path and that the file is not empty or zero-length from a failed download.',
      severity: 'critical',
    },
    SQLITE_PERM: {
      title: 'Access permission denied',
      meaning: 'The operating system refused access to the file. This is file permissions, not SQL privileges — SQLite has no users or grants.',
      whatToDo: 'Check the ownership and mode of the file and its directory for the account the process runs as.',
      severity: 'error',
    },
    SQLITE_IOERR: {
      title: 'Disk I/O error',
      meaning: 'A read or write to the file failed underneath SQLite — failing hardware, a network filesystem, or a container volume that went away.',
      whatToDo: 'Check the storage and the system log. SQLite on NFS or an SMB share is a known source of these; keep the database on local disk.',
      severity: 'critical',
    },
    SQLITE_ERROR: {
      title: 'SQL error',
      meaning: 'The catch-all for statements SQLite could not prepare: a syntax error, an unknown table, or an unknown column all arrive as this one code. The message text is what distinguishes them.',
      whatToDo: 'Read the message — "no such table", "no such column" and "syntax error near" each point straight at the problem.',
      severity: 'error',
    },
    SQLITE_MISMATCH: {
      title: 'Datatype mismatch',
      meaning: 'A value could not be stored in the target. SQLite is otherwise forgiving about types, so this almost always means a non-integer written to an INTEGER PRIMARY KEY, which is the one column that insists.',
      whatToDo: 'Check the value going into the rowid or INTEGER PRIMARY KEY column.',
      severity: 'error',
    },
    SQLITE_TOOBIG: {
      title: 'Value too large',
      meaning: 'A string or blob exceeded the build\'s maximum length, or the statement itself was longer than the SQL length limit.',
      whatToDo: 'Store large payloads as files and keep a path in the row, or split the oversized statement.',
      severity: 'error',
    },
  },

  // Oracle codes are written ORA-nnnnn. The driver reports the number alone as
  // `err.errorNum`, so both spellings resolve.
  oracle: {
    'ORA-00001': {
      title: 'Unique constraint violated',
      meaning: 'The row duplicates a value in a unique constraint or unique index. The message names the constraint as owner.constraint_name, not the column.',
      whatToDo: 'Look the constraint up in ALL_CONSTRAINTS and ALL_CONS_COLUMNS to find which columns it covers, then fix the value or use MERGE.',
      severity: 'error',
    },
    'ORA-02291': {
      title: 'Parent key not found',
      meaning: 'An insert or update references a parent row that does not exist.',
      whatToDo: 'Insert the parent first, or correct the key. The constraint name in the message leads to the referenced table in ALL_CONSTRAINTS.',
      severity: 'error',
    },
    'ORA-02292': {
      title: 'Child record found',
      meaning: 'You tried to delete a parent row that child rows still reference.',
      whatToDo: 'Delete or re-point the children first, or recreate the constraint with ON DELETE CASCADE if that is the intent.',
      severity: 'error',
    },
    'ORA-01400': {
      title: 'Cannot insert NULL',
      meaning: 'A NOT NULL column received NULL. Oracle treats an empty string as NULL, so inserting \'\' into a mandatory column fails here too.',
      whatToDo: 'Supply a real value. If the value came through as an empty string, remember Oracle cannot tell that from NULL.',
      severity: 'error',
    },
    'ORA-02290': {
      title: 'Check constraint violated',
      meaning: 'The row failed a CHECK constraint on the table.',
      whatToDo: 'Read SEARCH_CONDITION in ALL_CONSTRAINTS for the named constraint and fix the value.',
      severity: 'error',
    },
    'ORA-00900': {
      title: 'Invalid SQL statement',
      meaning: 'The statement is not valid SQL at all — often a PL/SQL block sent down a plain SQL call, or a trailing semicolon where the driver does not expect one.',
      whatToDo: 'Drop the trailing semicolon from a single statement sent through a driver, and wrap PL/SQL in BEGIN ... END; executed as an anonymous block.',
      severity: 'error',
    },
    'ORA-00942': {
      title: 'Table or view does not exist',
      meaning: 'The object is missing, or it exists but you have no privilege on it — Oracle reports both identically so that a user cannot probe for objects they cannot see.',
      whatToDo: 'Check ALL_OBJECTS for the name. If another schema owns it, qualify it as owner.table and make sure a grant and a synonym exist.',
      severity: 'error',
    },
    'ORA-00904': {
      title: 'Invalid identifier',
      meaning: 'A column name is not recognised. Unquoted identifiers fold to upper case, so a column created as "id" with quotes must always be referenced as "id" with quotes.',
      whatToDo: 'Check the column in ALL_TAB_COLUMNS, including its case. This is also what a reserved word used as a column name produces.',
      severity: 'error',
    },
    'ORA-00955': {
      title: 'Name is already used by an existing object',
      meaning: 'A CREATE statement names an object that already exists in the schema. Oracle has one namespace for tables, views and synonyms, so the clash may be with a different kind of object than you expect.',
      whatToDo: 'Query ALL_OBJECTS for the name to see what already holds it, then rename or drop it.',
      severity: 'error',
    },
    'ORA-01031': {
      title: 'Insufficient privileges',
      meaning: 'The statement needs a privilege the user lacks. Privileges granted through a role do not apply inside a definer-rights PL/SQL unit, which is a common surprise.',
      whatToDo: 'Check SESSION_PRIVS and USER_TAB_PRIVS. For a stored procedure, grant the privilege directly to the user rather than through a role.',
      severity: 'error',
    },
    'ORA-01017': {
      title: 'Invalid username or password',
      meaning: 'Authentication was refused. On 12c and later, passwords are case-sensitive, which trips up credentials carried over from an older database.',
      whatToDo: 'Check the password exactly, including case. Check the account is not locked or expired (ACCOUNT_STATUS in DBA_USERS).',
      severity: 'error',
    },
    'ORA-00060': {
      title: 'Deadlock detected',
      meaning: 'Two sessions each wait on a lock the other holds. Oracle rolled back the statement that detected it — note it rolls back the statement, not the whole transaction, so yours is still open.',
      whatToDo: 'Roll back and retry the transaction explicitly; do not simply re-run the statement. A trace file written to the diagnostic destination names both sessions.',
      severity: 'transient',
    },
    'ORA-00054': {
      title: 'Resource busy',
      meaning: 'Another session holds a lock and you asked for NOWAIT, or the wait timed out. DDL asks for an exclusive lock, so an ALTER TABLE against a busy table fails this way.',
      whatToDo: 'Find the holder in V$LOCK joined to V$SESSION, or run the DDL in a quiet window. Oracle 11g and later accept ALTER ... WAIT n to queue instead of failing.',
      severity: 'transient',
    },
    'ORA-12541': {
      title: 'TNS: no listener',
      meaning: 'Nothing is listening at that host and port — the listener process is down or on another port.',
      whatToDo: 'Check the listener is running (lsnrctl status) and that the host and port in the connect descriptor match it.',
      severity: 'critical',
    },
    'ORA-12514': {
      title: 'TNS: listener does not know that service',
      meaning: 'The listener answered but has no service registered under that name. Usually the database has not registered yet after a restart, or the service name is wrong.',
      whatToDo: 'Run lsnrctl services to see the names actually registered, and use one of those. A pluggable database is reached by its service name, not the container\'s SID.',
      severity: 'critical',
    },
    'ORA-12170': {
      title: 'TNS: connect timeout',
      meaning: 'The connection attempt did not complete in time — usually a firewall dropping the packets silently rather than refusing them.',
      whatToDo: 'Check the network path to the host and port. A refused connection fails fast; a timeout points at a firewall or a wrong address.',
      severity: 'critical',
    },
    'ORA-00018': {
      title: 'Maximum number of sessions exceeded',
      meaning: 'The instance has reached its SESSIONS limit and cannot start another.',
      whatToDo: 'Look for an application leaking sessions in V$SESSION before raising the parameter, which needs a restart and more memory.',
      severity: 'critical',
    },
    'ORA-12516': {
      title: 'Listener found no available handler',
      meaning: 'The listener is up and the service is registered, but every process handler is busy — in practice the instance is at its PROCESSES limit.',
      whatToDo: 'Same cause as session exhaustion: find what is holding connections open. Raising PROCESSES is a restart and should follow the leak, not replace fixing it.',
      severity: 'critical',
    },
    'ORA-01653': {
      title: 'Unable to extend — tablespace full',
      meaning: 'The tablespace cannot grow: no free extent, autoextend off, or the datafile hit MAXSIZE or the filesystem ran out.',
      whatToDo: 'Check DBA_FREE_SPACE, then add a datafile or turn on autoextend. If the filesystem is full, that comes first.',
      severity: 'critical',
    },
    'ORA-16000': {
      title: 'Database open for read-only access',
      meaning: 'The database is a physical standby or was opened read-only, so it refuses writes.',
      whatToDo: 'Direct writes to the primary. A standby being written to usually means a connection string pointing at the wrong service.',
      severity: 'error',
    },
    'ORA-01555': {
      title: 'Snapshot too old',
      meaning: 'A long-running query needed a consistent view of data whose undo has already been overwritten by other transactions.',
      whatToDo: 'Shorten the query or raise UNDO_RETENTION and the undo tablespace size. Committing inside a loop that keeps a cursor open is the classic way to cause this.',
      severity: 'transient',
    },
    'ORA-01722': {
      title: 'Invalid number',
      meaning: 'Text could not be converted to a number — typically a string column compared against a numeric literal, where Oracle tries to convert every row and chokes on the first non-numeric one.',
      whatToDo: 'Quote the literal so the comparison stays textual, or use TO_NUMBER with a DEFAULT ... ON CONVERSION ERROR clause to find the bad rows.',
      severity: 'error',
    },
    'ORA-12899': {
      title: 'Value too large for column',
      meaning: 'A value exceeds the column width. VARCHAR2 lengths are in bytes by default, so multi-byte characters hit the limit before the character count does.',
      whatToDo: 'Widen the column, or declare it with CHAR semantics (VARCHAR2(50 CHAR)) if the limit is meant to be characters.',
      severity: 'error',
    },
  },
};

/**
 * Callers pass whatever string their connection record holds, and this repo's
 * engine catalog says 'postgresql' and 'mariadb' where the lookup table says
 * 'postgres' and 'mysql'. Normalising here rather than at the call sites keeps
 * a mismatch from silently returning null, which would look like an unknown
 * code rather than a wiring mistake.
 */
const ENGINE_ALIASES = {
  postgres: 'postgres',
  postgresql: 'postgres',
  pg: 'postgres',
  redshift: 'postgres',
  cockroachdb: 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
  mssql: 'mssql',
  sqlserver: 'mssql',
  'sql server': 'mssql',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  oracle: 'oracle',
};

/**
 * Patterns that pull a code out of raw driver text, anchored on the label the
 * driver prints before it. Anchoring matters: "Msg 2627, Level 14, State 1,
 * Line 547" contains two numbers that are both valid SQL Server error codes,
 * and an unanchored scan would happily explain it as the wrong one.
 */
const CODE_PATTERNS = {
  postgres: [
    /\bSQLSTATE\W{0,3}([0-9A-Z]{5})\b/i,
    /\bcode\W{1,3}([0-9A-Z]{5})\b/i,
  ],
  mysql: [
    /\b((?:ER|CR)_[A-Z0-9_]+)\b/,
    /\berrno\W{1,3}(\d{3,4})\b/i,
    /\bERROR\s+(\d{3,4})\b/i,
    /\bcode\W{1,3}(\d{3,4})\b/i,
  ],
  mssql: [
    /\bMsg\s+(\d{2,5})\b/i,
    /\b(?:error|number)\W{1,3}(\d{2,5})\b/i,
  ],
  sqlite: [
    /\b(SQLITE_[A-Z]+(?:_[A-Z]+)*)\b/,
  ],
  oracle: [
    /\bORA-?\s?(\d{4,5})\b/i,
  ],
};

/** code -> canonical code, for the symbolic names drivers report instead. */
const ALIAS_INDEX = Object.fromEntries(
  Object.entries(ERROR_TABLE).map(([engine, table]) => [
    engine,
    new Map(
      Object.entries(table).flatMap(([code, entry]) =>
        (entry.aliases || []).map((alias) => [alias.toUpperCase(), code]),
      ),
    ),
  ]),
);

/** Map a caller's engine string onto a table key, or null if we have no table. */
function normalizeEngine(engineKind) {
  if (!engineKind) return null;
  return ENGINE_ALIASES[String(engineKind).trim().toLowerCase()] || null;
}

/** Resolve one candidate token to a canonical code in that engine's table. */
function resolve(engine, candidate) {
  const table = ERROR_TABLE[engine];
  const key = candidate.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(table, key)) return key;

  const aliased = ALIAS_INDEX[engine].get(key);
  if (aliased) return aliased;

  // oracledb reports the number alone (err.errorNum === 1), while every
  // document and error message writes it as ORA-00001.
  if (engine === 'oracle' && /^\d{1,5}$/.test(key)) {
    const padded = `ORA-${key.padStart(5, '0')}`;
    if (Object.prototype.hasOwnProperty.call(table, padded)) return padded;
  }

  // SQLite has around thirty extended result codes layered on a dozen base
  // ones, and new ones arrive with new releases. Rather than listing them all,
  // an unlisted extended code degrades to its base: SQLITE_READONLY_DBMOVED
  // still gets explained as a read-only database, which is the useful half.
  if (engine === 'sqlite' && key.startsWith('SQLITE_')) {
    let base = key;
    while (base.lastIndexOf('_') > 'SQLITE'.length) {
      base = base.slice(0, base.lastIndexOf('_'));
      if (Object.prototype.hasOwnProperty.call(table, base)) return base;
    }
  }

  return null;
}

/**
 * Explain a vendor error code in plain words.
 *
 * @param {string} engineKind 'postgres' | 'mysql' | 'mssql' | 'sqlite' | 'oracle'
 *   (the catalog spellings 'postgresql' and 'mariadb' are accepted too).
 * @param {string|number} codeOrMessage a bare code, or the raw driver message
 *   with the code embedded in it.
 * @returns {{code: string, title: string, meaning: string, whatToDo: string, severity: string}|null}
 *   null when nothing matched — never a guess.
 */
export function lookupError(engineKind, codeOrMessage) {
  const engine = normalizeEngine(engineKind);
  if (!engine || codeOrMessage == null) return null;

  const text = String(codeOrMessage).trim();
  if (!text) return null;

  // The whole input first, because a caller holding err.code passes exactly
  // that; only then the patterns that dig a code out of prose.
  const candidates = [text];
  for (const pattern of CODE_PATTERNS[engine]) {
    const m = pattern.exec(text);
    if (m) candidates.push(m[1]);
  }

  for (const candidate of candidates) {
    const code = resolve(engine, candidate);
    if (!code) continue;
    const { title, meaning, whatToDo, severity } = ERROR_TABLE[engine][code];
    return { code, title, meaning, whatToDo, severity };
  }
  return null;
}

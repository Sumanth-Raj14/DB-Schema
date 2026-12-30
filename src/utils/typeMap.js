/**
 * typeMap.js — carry a column's type from one engine to another.
 *
 * Copying a table between engines needs the DDL rebuilt, not reprinted: a
 * PostgreSQL `timestamp with time zone` pasted into MySQL is a syntax error,
 * and `text` in Oracle is a column you cannot index the way you expect.
 *
 * The important thing this module does is **admit when a conversion loses
 * something**. Several of these are not equivalences:
 *
 *   timestamptz → MySQL DATETIME    the time zone is gone. Not converted —
 *                                   GONE. Every value silently becomes a local
 *                                   time with no record of which zone it was.
 *   text        → Oracle CLOB       stored out of line; comparisons and indexes
 *                                   behave differently.
 *   jsonb       → MSSQL NVARCHAR    it is now a string; no JSON operators.
 *   uuid        → MySQL CHAR(36)    four times the storage, and no validation.
 *
 * A tool that performs these quietly is worse than one that refuses, because
 * the data looks fine until someone asks it a question about a time zone. So
 * every mapping carries a `loss` note, and the caller is expected to show them.
 */

/** Break "numeric(10,2)" into its name and arguments. */
export function parseType(raw) {
  const whole = String(raw ?? '').trim();
  // MySQL writes these after the length: int(10) unsigned zerofill.
  const s = whole.replace(/(?:\s+(?:unsigned|signed|zerofill))+$/i, '');
  const unsigned = /\sunsigned\b/i.test(whole.slice(s.length)) ? { unsigned: true } : {};
  const m = /^([a-zA-Z_][\w\s]*?)\s*(?:\(([^)]*)\))?\s*(\[\])?$/.exec(s);
  if (!m) return { name: s.toLowerCase(), args: [], array: false, raw: whole, ...unsigned };
  return {
    name: m[1].trim().toLowerCase(),
    args: m[2] ? m[2].split(',').map((x) => x.trim()) : [],
    array: !!m[3],
    raw: whole,
    ...unsigned,
  };
}

/** The families every engine's types collapse into. */
const FAMILY = {
  // integers
  smallint: 'int2', int2: 'int2', tinyint: 'int1', year: 'int2',
  integer: 'int4', int: 'int4', int4: 'int4', mediumint: 'int4',
  bigint: 'int8', int8: 'int8',
  serial: 'serial4', serial4: 'serial4', bigserial: 'serial8', serial8: 'serial8',
  smallserial: 'serial2',
  // exact and approximate numerics
  numeric: 'decimal', decimal: 'decimal', money: 'decimal', smallmoney: 'decimal',
  real: 'float4', float4: 'float4',
  'double precision': 'float8', float8: 'float8', double: 'float8', float: 'float8',
  // text
  char: 'char', character: 'char', nchar: 'char', bpchar: 'char',
  varchar: 'varchar', 'character varying': 'varchar', nvarchar: 'varchar', varchar2: 'varchar',
  text: 'text', ntext: 'text', clob: 'text', longtext: 'text', mediumtext: 'text', tinytext: 'text',
  // time
  date: 'date',
  time: 'time', 'time without time zone': 'time',
  timestamp: 'timestamp', datetime: 'timestamp', 'timestamp without time zone': 'timestamp',
  datetime2: 'timestamp', smalldatetime: 'timestamp',
  timestamptz: 'timestamptz', 'timestamp with time zone': 'timestamptz', datetimeoffset: 'timestamptz',
  // the rest
  boolean: 'bool', bool: 'bool', bit: 'bool',
  uuid: 'uuid', uniqueidentifier: 'uuid',
  json: 'json', jsonb: 'json',
  bytea: 'blob', blob: 'blob', varbinary: 'blob', binary: 'blob', longblob: 'blob', mediumblob: 'blob', tinyblob: 'blob', image: 'blob', rowversion: 'blob',
  xml: 'xml',
};

/** What each target engine calls each family. `null` = no direct equivalent. */
const TARGET = {
  postgres: {
    int1: 'smallint', int2: 'smallint', int4: 'integer', int8: 'bigint',
    serial2: 'smallserial', serial4: 'serial', serial8: 'bigserial',
    decimal: 'numeric', float4: 'real', float8: 'double precision',
    char: 'char', varchar: 'varchar', text: 'text',
    date: 'date', time: 'time', timestamp: 'timestamp', timestamptz: 'timestamptz',
    bool: 'boolean', uuid: 'uuid', json: 'jsonb', blob: 'bytea', xml: 'xml',
  },
  mysql: {
    int1: 'TINYINT', int2: 'SMALLINT', int4: 'INT', int8: 'BIGINT',
    serial2: 'SMALLINT AUTO_INCREMENT', serial4: 'INT AUTO_INCREMENT', serial8: 'BIGINT AUTO_INCREMENT',
    decimal: 'DECIMAL', float4: 'FLOAT', float8: 'DOUBLE',
    char: 'CHAR', varchar: 'VARCHAR', text: 'LONGTEXT',
    // Without the (6) MySQL rounds every value to the second.
    date: 'DATE', time: 'TIME(6)', timestamp: 'DATETIME(6)', timestamptz: 'DATETIME(6)',
    bool: 'TINYINT(1)', uuid: 'CHAR(36)', json: 'JSON', blob: 'LONGBLOB', xml: 'LONGTEXT',
  },
  mssql: {
    int1: 'TINYINT', int2: 'SMALLINT', int4: 'INT', int8: 'BIGINT',
    serial2: 'SMALLINT IDENTITY(1,1)', serial4: 'INT IDENTITY(1,1)', serial8: 'BIGINT IDENTITY(1,1)',
    decimal: 'DECIMAL', float4: 'REAL', float8: 'FLOAT',
    char: 'NCHAR', varchar: 'NVARCHAR', text: 'NVARCHAR(MAX)',
    date: 'DATE', time: 'TIME', timestamp: 'DATETIME2', timestamptz: 'DATETIMEOFFSET',
    bool: 'BIT', uuid: 'UNIQUEIDENTIFIER', json: 'NVARCHAR(MAX)', blob: 'VARBINARY(MAX)', xml: 'XML',
  },
  oracle: {
    int1: 'NUMBER(3)', int2: 'NUMBER(5)', int4: 'NUMBER(10)', int8: 'NUMBER(19)',
    serial2: 'NUMBER(5) GENERATED BY DEFAULT AS IDENTITY',
    serial4: 'NUMBER(10) GENERATED BY DEFAULT AS IDENTITY',
    serial8: 'NUMBER(19) GENERATED BY DEFAULT AS IDENTITY',
    decimal: 'NUMBER', float4: 'BINARY_FLOAT', float8: 'BINARY_DOUBLE',
    char: 'CHAR', varchar: 'VARCHAR2', text: 'CLOB',
    date: 'DATE', time: 'INTERVAL DAY TO SECOND', timestamp: 'TIMESTAMP',
    timestamptz: 'TIMESTAMP WITH TIME ZONE',
    bool: 'NUMBER(1)', uuid: 'RAW(16)', json: 'CLOB', blob: 'BLOB', xml: 'XMLTYPE',
  },
  sqlite: {
    // SQLite has type AFFINITY, not types. Everything collapses to five, and
    // pretending otherwise would suggest a precision it does not enforce.
    int1: 'INTEGER', int2: 'INTEGER', int4: 'INTEGER', int8: 'INTEGER',
    serial2: 'INTEGER', serial4: 'INTEGER', serial8: 'INTEGER',
    decimal: 'NUMERIC', float4: 'REAL', float8: 'REAL',
    char: 'TEXT', varchar: 'TEXT', text: 'TEXT',
    date: 'TEXT', time: 'TEXT', timestamp: 'TEXT', timestamptz: 'TEXT',
    bool: 'INTEGER', uuid: 'TEXT', json: 'TEXT', blob: 'BLOB', xml: 'TEXT',
  },
  questdb: {
    // SHORT and BYTE cannot hold NULL, so nothing is made smaller than INT.
    int1: 'INT', int2: 'INT', int4: 'INT', int8: 'LONG', serial2: 'INT', serial4: 'INT', serial8: 'LONG',
    decimal: 'DECIMAL', float4: 'FLOAT', float8: 'DOUBLE',
    char: 'VARCHAR', varchar: 'VARCHAR', text: 'VARCHAR',
    date: 'TIMESTAMP', time: 'VARCHAR', timestamp: 'TIMESTAMP', timestamptz: 'TIMESTAMP',
    bool: 'BOOLEAN', uuid: 'UUID', json: 'VARCHAR', blob: 'BINARY', xml: 'VARCHAR',
  },
};

/** QuestDB's own type names, in words the table above knows. */
const FROM_QUEST = {
  symbol: 'text', string: 'text', long: 'bigint', short: 'smallint', byte: 'smallint', timestamp_ns: 'timestamp', date: 'timestamp',
  float: 'real', ipv4: 'text', long128: 'text', long256: 'text', interval: 'text',
};

/** Families whose target keeps the (length) or (precision, scale). */
const KEEPS_ARGS = new Set(['char', 'varchar', 'decimal']);

/**
 * Conversions that lose something, and what.
 *
 * Keyed `family→engine`. Only the ones that genuinely lose information are
 * here: a note on every row would be noise nobody reads.
 */
const LOSS = {
  'timestamptz→mysql': 'MySQL DATETIME has no time zone. Every value becomes a bare local time and the zone is gone, not converted.',
  'timestamptz→sqlite': 'Stored as text. Nothing enforces the format, and comparisons are string comparisons.',
  'timestamp→sqlite': 'Stored as text. Nothing enforces the format, and comparisons are string comparisons.',
  'uuid→mysql': 'Stored as CHAR(36): four times the space, and nothing validates the format.',
  'uuid→sqlite': 'Stored as text; nothing validates the format.',
  'uuid→oracle': 'RAW(16) holds the bytes but not the dashes — the text form has to be reassembled on read.',
  'json→mssql': 'Stored as a string. The JSON operators and indexes do not apply.',
  'json→oracle': 'Stored as a CLOB. The JSON operators and indexes do not apply.',
  'json→sqlite': 'Stored as text.',
  'text→oracle': 'CLOB is stored out of line; comparisons, indexes and LIKE behave differently from VARCHAR2.',
  'bool→oracle': 'Oracle has no boolean. NUMBER(1) holds 0/1 and nothing stops a 2 being written.',
  'bool→sqlite': 'INTEGER holds 0/1 and nothing stops another value being written.',
  'bool→mysql': 'TINYINT(1) holds 0/1 and nothing stops another value being written.',
  'float8→sqlite': 'REAL is a double, but SQLite applies affinity rather than a strict type.',
  'decimal→sqlite': 'NUMERIC affinity does not enforce precision or scale — rounding differs from the source.',
  'xml→mysql': 'Stored as text; no XML functions.',
  'xml→sqlite': 'Stored as text; no XML functions.',
  'timestamptz→questdb': 'Stored in UTC. The zone it was written with is gone.',
  'bool→questdb': 'QuestDB has no empty yes/no value: NULL becomes false.',
  'date→questdb': 'Stored as midnight UTC of that day.',
  'time→oracle': 'Oracle has no TIME. An interval is the closest thing and is not the same.',
};

/**
 * Convert one type.
 *
 * @returns {{type, family, loss, unknown}}
 *   `loss` is a sentence when the conversion is not an equivalence.
 *   `unknown` means the source type was not recognised and was passed through
 *   verbatim — which will probably fail, and saying so beats guessing.
 */
export function mapType(sourceType, toEngine, { autoIncrement = false } = {}) {
  const parsed = parseType(sourceType);
  const target = TARGET[toEngine];
  if (!target) return { type: parsed.raw, family: null, loss: '', unknown: true };

  // information_schema reports a PostgreSQL array column's data_type as the
  // literal string "ARRAY" — not "text[]". Without this it falls through as an
  // unknown type and lands in the target DDL as a column of type ARRAY.
  if (parsed.name === 'array') {
    return toEngine === 'postgres'
      ? { type: 'text[]', family: 'text', loss: '', unknown: false }
      : {
        type: toEngine === 'sqlite' ? 'TEXT' : (TARGET[toEngine].json || 'TEXT'),
        family: 'text',
        unknown: false,
        loss: 'An array column, which only PostgreSQL has. It becomes a single text/JSON column and the element type is not enforced.',
      };
  }

  let family = FAMILY[parsed.name];
  let args = parsed.args;
  if (/^max$/i.test(args[0])) { args = []; if (family === 'varchar') family = 'text'; }   // SQL Server: no limit

  // No other engine has UNSIGNED, so the values need the next size up. A counter
  // stays a BIGINT: only an integer can count, and none reaches 2^63.
  if (parsed.unsigned && /^int/.test(family)) {
    family = { int1: 'int2', int2: 'int4', int4: 'int8', int8: autoIncrement ? 'int8' : 'decimal' }[family];
    args = family === 'decimal' ? ['20', '0'] : [];
  }

  // A column marked auto-increment by introspection rather than by its type
  // name — MySQL reports `int` plus an EXTRA flag, not `serial`.
  if (autoIncrement && family && /^int/.test(family)) {
    family = { int1: 'serial2', int2: 'serial2', int4: 'serial4', int8: 'serial8' }[family] || 'serial4';
  }

  if (!family) {
    // An enum, a domain, a geometry, a vector: real types this does not know.
    // Passed through and FLAGGED, because a silent guess produces a table that
    // is subtly the wrong shape.
    return {
      type: parsed.raw,
      family: null,
      unknown: true,
      loss: `"${parsed.raw}" is not a type this converter recognises. It was copied verbatim and may not exist on the target.`,
    };
  }

  let type = target[family];
  if (KEEPS_ARGS.has(family) && args.length && !/\(/.test(type) && (toEngine !== 'questdb' || family === 'decimal')) {
    type = `${type}(${args.join(', ')})`;
  }
  // A bare DECIMAL holds any number in PostgreSQL, and whole numbers in MySQL.
  if (family === 'decimal' && !args.length && toEngine === 'mysql') type = 'DECIMAL(65, 30)';
  if (family === 'decimal' && !args.length && (toEngine === 'questdb' || toEngine === 'mssql')) type = 'DECIMAL(38, 10)';
  // A varchar with no length is legal in Postgres and not in the others.
  if (family === 'varchar' && !parsed.args.length && !['postgres', 'sqlite', 'questdb'].includes(toEngine)) {
    type = `${type}(255)`;
  }

  // SQL Server and Oracle stop at 4000 characters, and a MySQL row at 65,535 bytes.
  if (family === 'varchar' && Number(args[0]) > 4000 && target.varchar !== target.text && toEngine !== 'postgres') type = target.text;

  const loss = LOSS[`${family}→${toEngine}`] || '';
  if (parsed.array) {
    // Only PostgreSQL has real array columns.
    return toEngine === 'postgres'
      ? { type: `${type}[]`, family, loss, unknown: false }
      : {
        type: toEngine === 'sqlite' ? 'TEXT' : (TARGET[toEngine].json || 'TEXT'),
        family,
        unknown: false,
        loss: `${parsed.raw} is an array, which only PostgreSQL has. It becomes a single text/JSON column and the element type is not enforced.`,
      };
  }
  return { type, family, loss, unknown: false };
}

/** (a)(b) is not: the first bracket closes before the end. */
function wholeInParens(s) {
  if (!s.startsWith('(')) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth += 1;
    else if (s[i] === ')') depth -= 1;
    if (depth === 0) return i === s.length - 1;
  }
  return false;
}

/**
 * Carry a column DEFAULT across engines, or drop it.
 *
 * Defaults are engine-specific expressions, and copying one verbatim is how a
 * cross-engine transfer fails: PostgreSQL writes a serial's default as
 * `nextval('t_id_seq'::regclass)`, which in SQLite is a syntax error at the
 * first bracket. Found by running a real transfer, not by reading the manual.
 *
 * Only three shapes survive, because only three mean the same thing
 * everywhere: a literal, a boolean, and "now".
 *
 * @returns {{value, dropped, note}}
 */
export function mapDefault(raw, toEngine, { family = null } = {}) {
  if (raw === null || raw === undefined || raw === '') return { value: null, dropped: false, note: '' };
  // SQL Server prints them as ((1)), (N'x') and (getdate()).
  let d = String(raw).trim();
  while (wholeInParens(d)) d = d.slice(1, -1).trim();
  d = d.replace(/^N(?=')/, '');

  // A sequence default is the identity, which the type mapping already turned
  // into the target's own auto-increment. Keeping it would double up.
  if (/^nextval\(/i.test(d) || /AUTO_INCREMENT/i.test(d) || /IDENTITY/i.test(d)) {
    return { value: null, dropped: true, note: '' };
  }

  // "now" is spelled four ways and means the same thing.
  if (/^(now\(\)|current_timestamp|getdate\(\)|sysdatetime\(\)|sysdate|localtimestamp)/i.test(d)) {
    const now = { postgres: 'now()', mysql: 'CURRENT_TIMESTAMP(6)', mssql: 'GETDATE()', oracle: 'SYSTIMESTAMP', sqlite: 'CURRENT_TIMESTAMP' };
    return { value: now[toEngine] || 'CURRENT_TIMESTAMP', dropped: false, note: '' };
  }
  if (/^current_date/i.test(d)) return { value: 'CURRENT_DATE', dropped: false, note: '' };

  // A boolean literal, in whichever spelling.
  if (/^(true|false)$/i.test(d) || (family === 'bool' && /^[01]$/.test(d))) {
    const isTrue = /^true$/i.test(d) || d === '1';
    const bool = (toEngine === 'postgres' || toEngine === 'questdb') ? (isTrue ? 'true' : 'false') : (isTrue ? '1' : '0');
    return { value: bool, dropped: false, note: '' };
  }

  // A plain number or a quoted string is portable. Postgres appends a cast
  // (`'x'::text`) which nothing else understands, so it is stripped.
  const stripped = d.replace(/::[a-zA-Z_][\w\s]*(\(\d+(,\s*\d+)?\))?$/, '').trim();
  if (/^-?\d+(\.\d+)?$/.test(stripped)) return { value: stripped, dropped: false, note: '' };
  if (/^'([^']|'')*'$/.test(stripped)) return { value: stripped, dropped: false, note: '' };
  if (/^null$/i.test(stripped)) return { value: null, dropped: false, note: '' };

  // Anything else is an expression — a function call, a cast, a generated
  // column. Dropped rather than guessed at, and SAID so: a default that
  // silently disappears changes what a later INSERT stores.
  return {
    value: null,
    dropped: true,
    note: `The default \`${d}\` is an expression this converter cannot translate, so the column has no default at the target.`,
  };
}

/**
 * The type with its size. PostgreSQL reports `character varying` and, beside it,
 * 400. SQL Server gives every column both sizes: the length is in bytes, which
 * for nvarchar is only wider than needed, and -1 for MAX.
 */
function sizedType(c) {
  const family = FAMILY[parseType(c.type).name];
  if (/\(/.test(c.type ?? '') || !KEEPS_ARGS.has(family)) return c.type;
  if (family === 'decimal') return c.precision != null && c.scale != null ? `${c.type}(${c.precision}, ${c.scale})` : c.type;
  if (Number(c.maxLength) === -1) return 'text';
  return c.maxLength > 0 ? `${c.type}(${c.maxLength})` : c.type;
}

/**
 * Convert a whole table definition.
 * @returns {{table, losses}}  `losses` is one entry per column that lost something.
 */
export function mapTable(table, toEngine, fromEngine) {
  const losses = [];
  // MySQL to MySQL there is nothing to convert, only something to lose. Not so
  // for PostgreSQL: a serial's default names a sequence that is at the source.
  if (fromEngine === 'mysql' && toEngine === 'mysql') {
    const same = (table.columns || []).map((c) => ({ ...c, sourceType: c.type, type: c.isAutoIncrement ? `${c.type} AUTO_INCREMENT` : c.type }));
    return { table: { ...table, columns: same }, losses };
  }
  if (fromEngine === 'mssql' && toEngine === 'mssql') {
    const same = (table.columns || []).map((c) => ({ ...c, sourceType: c.type, type: c.type === 'rowversion' ? 'binary(8)' : c.isAutoIncrement ? `${c.type} IDENTITY(1,1)` : c.type }));
    return { table: { ...table, columns: same }, losses };
  }
  // No type table for this target: every type goes over as the source spells it.
  if (!TARGET[toEngine]) {
    if (toEngine !== fromEngine) {
      losses.push({ column: '*', from: fromEngine || '', to: toEngine, note: 'Column types are not converted for this target: each is written as the source names it. Check them before creating the table.', unknown: true });
    }
    return { table: { ...table, columns: (table.columns || []).map((c) => ({ ...c, sourceType: c.type })) }, losses };
  }
  if (toEngine === 'questdb' && table.primaryKey?.length) {
    losses.push({ column: table.primaryKey.join(', '), from: 'PRIMARY KEY', to: '', note: 'QuestDB has no primary keys. A second copy of a row is kept, unless the key has the time column in it.', unknown: false });
  }
  const columns = (table.columns || []).map((c) => {
    const known = fromEngine === 'questdb' && FROM_QUEST[parseType(c.type).name];
    const r = mapType(known || sizedType(c), toEngine, { autoIncrement: !!(c.isAutoIncrement ?? c.autoIncrement) });
    if (r.loss) losses.push({ column: c.name, from: c.type, to: r.type, note: r.loss, unknown: r.unknown });

    const d = mapDefault(c.default ?? c.columnDefault, toEngine, { family: r.family });
    if (d.note) losses.push({ column: c.name, from: c.type, to: r.type, note: d.note, unknown: false });

    return {
      ...c,
      type: r.type,
      default: d.value,
      // The source type is kept so the UI can show "text → LONGTEXT" rather
      // than only the result.
      sourceType: c.type,
    };
  });
  return { table: { ...table, columns }, losses };
}

/**
 * Coerce a VALUE read from one engine into something the target driver can bind.
 *
 * Types are only half of a cross-engine copy; the values have to survive too.
 * A PostgreSQL `jsonb` column comes back as a parsed JavaScript object and an
 * array column as a JavaScript array — and better-sqlite3 can bind only null,
 * numbers, strings, bigints and buffers. It rejects an object with "You cannot
 * specify named parameters in two different objects", which names neither the
 * column nor the reason. Found by running a real transfer.
 *
 * @returns the value, converted for `toEngine`.
 */
export function coerceValue(value, toEngine) {
  if (value === null || value === undefined) return null;

  if (typeof value === 'boolean') {
    // PostgreSQL and QuestDB have a real boolean; the others take 0/1.
    return toEngine === 'postgres' || toEngine === 'questdb' ? value : (value ? 1 : 0);
  }

  if (value instanceof Date) {
    return toEngine === 'postgres' ? value : value.toISOString();
  }

  const B = globalThis.Buffer;
  if ((B && B.isBuffer(value)) || value instanceof Uint8Array) return value;

  if (typeof value === 'object') {
    // JSON and array columns. The type mapping already made the target column
    // text or JSON, so the text form is what belongs in it.
    return JSON.stringify(value);
  }

  if (typeof value === 'bigint') {
    // SQLite binds a BigInt only in its own mode; a string keeps every digit,
    // which Number would not past 2^53.
    return toEngine === 'sqlite' ? String(value) : value;
  }

  return value;
}

/** Coerce a whole row (array form). */
export function coerceRow(row, toEngine) {
  return (row || []).map((v) => coerceValue(v, toEngine));
}

/** Every engine this can target. */
export function targetEngines() {
  return Object.keys(TARGET);
}

/**
 * mssql.js — SQL Server, through tedious.
 *
 * tedious runs one request at a time and refuses a second one, so the statements
 * of a connection wait for each other here. It also reads decimals and money as
 * JavaScript numbers and times as Dates with milliseconds, which loses digits:
 * those types are read again from the bytes, as the server would print them.
 */
import { createRequire } from 'node:module';
import net from 'node:net';

const require = createRequire(import.meta.url);

let tds;
function load() {
  if (!tds) {
    const parser = require('tedious/lib/value-parser');
    const read = parser.readValue;
    parser.readValue = (buf, offset, meta, options) => {
      const r = read(buf, offset, meta, options);   // throws while the value is still arriving
      if (r.value !== null && EXACT.test(meta.type.name)) r.value = exact(buf, offset, meta);
      return r;
    };
    tds = require('tedious');
  }
  return tds;
}

const EXACT = /^(DecimalN|NumericN|Money|SmallMoney|MoneyN|DateTime|SmallDateTime|DateTimeN|Time|Date|DateTime2|DateTimeOffset)$/;
const DAY = 86400;
const FROM_1900 = 693595;   // days from 0001-01-01, where the newer types start
const pad = (n, width = 2) => String(n).padStart(width, '0');
const date = (days) => new Date((days - 719162) * DAY * 1000).toISOString().slice(0, 10);
const time = (ticks, scale) => {
  const s = Math.floor(ticks / 10 ** scale);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${scale ? `.${pad(ticks % 10 ** scale, scale)}` : ''}`;
};
const fixed = (n, scale) => {
  const digits = pad(n < 0n ? -n : n, scale + 1);
  return `${n < 0n ? '-' : ''}${digits.slice(0, digits.length - scale)}${scale ? `.${digits.slice(-scale)}` : ''}`;
};

/** One value as SQL Server prints it. The layouts are from [MS-TDS] 2.2.5.5. */
function exact(buf, at, { type: { name }, scale }) {
  const size = /N$|^(Time|Date|DateTime2|DateTimeOffset)$/.test(name) ? buf[at++] : { Money: 8, SmallMoney: 4, DateTime: 8, SmallDateTime: 4 }[name];
  switch (name) {
    case 'DecimalN':
    case 'NumericN': {
      let n = 0n;
      for (let i = size - 1; i > 0; i--) n = n * 256n + BigInt(buf[at + i]);
      return fixed(buf[at] ? n : -n, scale);
    }
    case 'Money':
    case 'SmallMoney':
    case 'MoneyN':
      return fixed(size === 4 ? BigInt(buf.readInt32LE(at)) : BigInt(buf.readInt32LE(at)) * 2n ** 32n + BigInt(buf.readUInt32LE(at + 4)), 4);
    case 'DateTime':
    case 'SmallDateTime':
    case 'DateTimeN':
      return size === 4 ? `${date(buf.readUInt16LE(at) + FROM_1900)} ${time(buf.readUInt16LE(at + 2) * 60, 0)}`
        // Counted in 1/300 of a second.
        : `${date(buf.readInt32LE(at) + FROM_1900)} ${time(Math.round(buf.readUInt32LE(at + 4) * 10 / 3), 3)}`;
    case 'Time': return time(buf.readUIntLE(at, size), scale);
    case 'Date': return date(buf.readUIntLE(at, 3));
    case 'DateTime2': return `${date(buf.readUIntLE(at + size - 3, 3))} ${time(buf.readUIntLE(at, size - 3), scale)}`;
    default: {   // DateTimeOffset: stored in UTC, with the minutes to add
      const minutes = buf.readInt16LE(at + size - 2);
      const day = DAY * 10 ** scale;
      const ticks = buf.readUIntLE(at, size - 5) + minutes * 60 * 10 ** scale;
      const zone = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
      return `${date(buf.readUIntLE(at + size - 5, 3) + Math.floor(ticks / day))} ${time(((ticks % day) + day) % day, scale)} ${zone}`;
    }
  }
}

function typeFor(TYPES, value) {
  if (typeof value === 'boolean') return TYPES.Bit;
  if (typeof value === 'bigint') return TYPES.BigInt;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return TYPES.Float;
    return value >= -2147483648 && value <= 2147483647 ? TYPES.Int : Number.isSafeInteger(value) ? TYPES.BigInt : TYPES.Float;
  }
  if (value instanceof Date) return TYPES.DateTime2;
  if (value instanceof Uint8Array) return TYPES.VarBinary;
  return TYPES.NVarChar;
}

/** The server may answer with several errors, and the first is the reason: "…See previous errors." comes last. */
function readable(err) {
  // Over a pipe the server's own words are lost with the connection.
  if (err?.cause?.code === 'EPIPE') return Object.assign(new Error('The server closed the connection. It does that when the sign-in name or the password is wrong.'), { code: 'ELOGIN' });
  if (!err?.errors?.length) return err;
  return Object.assign(new Error(err.errors.map((e) => e.message).join('\n')), { code: err.code ?? err.errors[0].code });
}

/** Where the server is: HOST, HOST\INSTANCE (found by asking the host), or \\.\pipe\… on this computer. */
function address(conn) {
  const host = String(conn.host ?? '').trim();
  const pipe = /^(?:np:)?(\\\\\.\\pipe\\.+)$/i.exec(host)?.[1];
  // A pipe on this computer sends nothing over a network, and LocalDB refuses to encrypt one.
  if (pipe) return { server: 'localhost', options: { encrypt: false, connector: async () => { const s = net.connect(pipe); await new Promise((ok, no) => { s.once('connect', ok); s.once('error', no); }); return s; } } };
  const [server, instanceName] = host.split('\\');
  return { server, options: instanceName && [undefined, null, '', 1433, '1433'].includes(conn.port) ? { instanceName } : { port: Number(conn.port) || 1433 } };
}

/** Rows are kept by name: an expression has none, and two columns may share one. */
function names(columns) {
  const seen = new Set();
  return columns.map(({ colName }, i) => {
    let name = colName || `Column ${i + 1}`;
    for (let n = 2; seen.has(name); n++) name = `${colName}_${n}`;
    seen.add(name);
    return name;
  });
}
const record = (columns, fields) => Object.fromEntries(columns.map((c, i) => [fields[i], c.value]));

/**
 * How to sign in. A user typed as DOMAIN\name is a Windows account (a SQL login cannot hold a
 * backslash). 'entra' is Microsoft Entra ID: an application's id@tenant and its secret or, left
 * empty, whoever the computer running this app is signed in to Azure as.
 */
export function signIn(conn) {
  const userName = String(conn.username ?? '');
  const password = conn.password ?? '';
  if ((conn.auth_mode ?? conn.authMode) === 'entra') {
    if (!userName && !password) return { type: 'azure-active-directory-default', options: {} };
    const at = userName.lastIndexOf('@');
    if (at < 1 || !password) throw new Error('For Microsoft Entra ID, leave both fields empty, or enter CLIENT_ID@TENANT_ID and the client secret.');
    return { type: 'azure-active-directory-service-principal-secret', options: { clientId: userName.slice(0, at), tenantId: userName.slice(at + 1), clientSecret: password } };
  }
  const slash = userName.indexOf('\\');
  if (slash > 0) return { type: 'ntlm', options: { domain: userName.slice(0, slash), userName: userName.slice(slash + 1), password } };
  return { type: 'default', options: { userName: conn.username, password } };
}

/** A connection: { query(sql, params), stream(sql, size), cancel(), end(), on(event, fn) }. `options` are tedious's own. */
export async function openMssql(conn, options = {}) {
  const { Connection, Request, TYPES } = load();
  const at = address(conn);
  const authentication = signIn(conn);
  // A token must not cross the network unprotected, and Azure refuses it anyway.
  const protect = authentication.type.startsWith('azure-') && !options.encrypt && { encrypt: true, trustServerCertificate: false };
  const connection = new Connection({
    server: at.server,
    authentication,
    options: { database: conn.database || undefined, requestTimeout: 0, maxRetriesOnTransientErrors: 0, ...options, ...protect, ...at.options },
  });
  // A connection the server drops while nothing runs would otherwise stop the whole app.
  connection.on('error', () => {});
  let closed = false;
  connection.on('end', () => { closed = true; });
  await new Promise((ok, no) => { connection.connect((err) => (err ? no(readable(err)) : ok())); });

  const run = (sql, params) => new Promise((ok, no) => {
    const sets = [];
    const request = new Request(sql, (err, rowCount) => {
      if (err) { no(readable(err)); return; }
      // Several result sets: the first is the one shown, as for MySQL.
      const { rows = [], fields = [] } = sets[0] ?? {};
      ok({ rows, fields, rowCount: sets.length ? rows.length : rowCount ?? 0, sets });
    });
    // An empty value would be declared as varbinary(0), which the server calls a broken message.
    params.forEach((v, i) => request.addParameter(`p${i}`, typeFor(TYPES, v), v ?? null, v instanceof Uint8Array ? { length: v.length || 1 } : undefined));
    request.on('columnMetadata', (columns) => {
      sets.push({ rows: [], fields: names(columns) });
    });
    request.on('row', (columns) => {
      const set = sets.at(-1);
      set.rows.push(record(columns, set.fields));
    });
    // A SET or a temporary table lasts only inside sp_executesql, which is what values are bound with.
    if (params.length) connection.execSql(request); else connection.execSqlBatch(request);
  });

  /** One query a page at a time: the server waits while a page is being written out. */
  const stream = (sql, size) => {
    let rows = [], fields = [], done = false, failure = null, wake = () => {};
    const request = new Request(sql, (err) => { failure = err && readable(err); done = true; wake(); });
    request.on('columnMetadata', (columns) => { fields = names(columns); });
    request.on('row', (columns) => { rows.push(record(columns, fields)); if (rows.length >= size) { request.pause(); wake(); } });
    connection.execSqlBatch(request);
    return async () => {
      while (!done && rows.length < size) await new Promise((r) => { wake = r; });
      if (failure) throw failure;
      const page = rows;
      rows = [];
      if (!done) request.resume();
      return { success: true, rows: page, fields, done };
    };
  };

  let last = Promise.resolve();
  return {
    stream,
    query(sql, params = []) {
      const mine = last.then(() => run(sql, params));
      last = mine.catch(() => {});
      return mine;
    },
    cancel: () => connection.cancel(),
    end: () => connection.close(),
    /** As if just signed in: no open transaction, setting or temporary table. */
    reset: () => new Promise((ok, no) => { connection.reset((err) => (err ? no(readable(err)) : ok())); }),
    get closed() { return closed; },
    on: (event, fn) => connection.on(event, fn),
  };
}

/** The last `n` rows of a stream, newest first, without holding the rest. */
export async function newestRows(next, n) {
  let rows = [], page;
  do { page = await next(); rows = [...rows, ...page.rows].slice(-n); } while (!page.done);
  return { rows: rows.reverse(), fields: page.fields };
}

/** The plan as XML. With `analyze` the statement really runs, and is rolled back. */
export async function mssqlPlan(db, sql, analyze) {
  if (analyze) await db.query('BEGIN TRANSACTION');
  await db.query(analyze ? 'SET STATISTICS XML ON' : 'SET SHOWPLAN_XML ON');
  try {
    const { sets } = await db.query(sql);
    const plan = sets.findLast((s) => /XML Showplan$/.test(s.fields[0]));
    return { success: true, rows: plan?.rows ?? [], fields: plan?.fields ?? [] };
  } finally {
    await db.query(analyze ? 'SET STATISTICS XML OFF' : 'SET SHOWPLAN_XML OFF').catch(() => {});
    if (analyze) await db.query('IF @@TRANCOUNT > 0 ROLLBACK').catch(() => {});
  }
}

/**
 * cliConsole.js — the database's own command-line program (psql, mysql, sqlcmd)
 * run for one saved connection.
 *
 * The program knows nothing of this app's read-only protections and can run
 * other programs from its own prompt, so it is offered only to the person at
 * this computer, and only when the app and the connection both allow writing.
 */
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { resolveKind, ENGINES } from './drivers.js';
import { modeOf } from './sslConfig.js';
import { isPublicHost } from './webMode.js';

const PROGRAMS = { postgres: 'psql', mysql: 'mysql', mssql: 'sqlcmd' };
export const programFor = (conn) => PROGRAMS[resolveKind(conn.type)] || null;

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
/** Not a server people sign in to, not one on a network, and not another site's page. */
export function isLocalRequest(req, env = process.env) {
  const { origin, 'sec-fetch-site': site } = req.headers;
  return env.WEB_MODE !== '1' && env.REQUIRE_AUTH !== '1' && !isPublicHost(env.HOST)
    && LOOPBACK.includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for']
    && !(origin && origin !== 'file://' && site && site !== 'same-origin');
}

/** A saved value the program could take for an option, or psql for a whole connection string. */
function plain(label, value, kind) {
  const text = String(value ?? '');
  if (/^-|[\0\r\n]/.test(text) || (kind === 'mssql' && text.startsWith('/'))
    || (kind === 'postgres' && label === 'database' && /=|:\/\//.test(text))) {
    throw new Error(`The ${label} of this connection reads as an option to the command-line program, so it was not started.`);
  }
  return text;
}

/** What to run: the program, its arguments as a list, and its environment. */
export function consoleCommand(conn, password, env = process.env) {
  const kind = resolveKind(conn.type);
  const program = PROGRAMS[kind];
  const host = plain('host', conn.host || '127.0.0.1', kind);
  const port = Number(conn.port) || ENGINES[conn.type]?.defaultPort;
  const user = plain('user name', conn.username, kind);
  const database = plain('database', conn.database, kind);
  const mode = modeOf(conn);
  const [ca, cert, key] = [conn.ssl_ca, conn.ssl_cert, conn.ssl_key];
  // Settings for these programs left in the environment would send the session, and its password, elsewhere.
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(PG|MYSQL_|SQLCMD|API_TOKEN$)/i.test(name)));
  const command = env[`${program.toUpperCase()}_PATH`] || program;

  if (kind === 'postgres') {
    // Through a tunnel, or by address, the certificate still names the real server.
    const named = plain('server name', conn.ssl_server_name || conn.signedFor?.host, kind);
    return {
      program,
      command,
      // -w: a prompt for a password would wait where nobody can see it.
      args: ['-X', '-w', '-P', 'pager=off'],
      env: {
        ...own, PGHOST: host, PGPORT: String(port), PGUSER: user, PGDATABASE: database, PGPASSWORD: password,
        ...(named && isIP(host) && { PGHOST: named, PGHOSTADDR: host }),
        PGSSLMODE: mode, ...(ca && { PGSSLROOTCERT: ca }), ...(cert && { PGSSLCERT: cert }), ...(key && { PGSSLKEY: key }),
        PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '10',
      },
    };
  }
  if (kind === 'mysql') {
    const maria = conn.type === 'mariadb';
    const tls = {
      require: maria ? '--ssl' : '--ssl-mode=REQUIRED',
      'verify-ca': maria ? '--ssl-verify-server-cert' : '--ssl-mode=VERIFY_CA',
      'verify-full': maria ? '--ssl-verify-server-cert' : '--ssl-mode=VERIFY_IDENTITY',
    }[mode];
    return {
      program,
      command,
      args: [
        `--host=${host}`, `--port=${port}`, `--user=${user}`, ...(database ? [`--database=${database}`] : []),
        '--protocol=TCP', '--connect-timeout=10', '--default-character-set=utf8mb4',
        // Answer at once, in tables, and go on after a mistake.
        '--unbuffered', '--table', '--force', '--no-beep',
        ...(tls ? [tls] : []), ...(ca ? [`--ssl-ca=${ca}`] : []), ...(cert ? [`--ssl-cert=${cert}`] : []), ...(key ? [`--ssl-key=${key}`] : []),
      ],
      env: { ...own, MYSQL_PWD: password },
    };
  }
  // A named instance or LocalDB is found by its name; a port would override it.
  const server = /\\|^\(/.test(host) ? host : `tcp:${host},${port}`;
  return {
    program,
    command,
    args: [
      '-S', server, ...(user ? ['-U', user] : ['-E']), ...(database ? ['-d', database] : []),
      // -X: no shell or editor commands. -f: UTF-8 both ways.
      '-X', '-f', '65001', '-l', '10',
      ...(mode.startsWith('verify') ? ['-N'] : [...(mode === 'require' ? ['-N'] : []), '-C']),
    ],
    env: { ...own, SQLCMDPASSWORD: password },
  };
}

/** The engine's own dump program for a connection: the console's host, TLS and password handling. */
export function dumpCommand(conn, password, env = process.env) {
  const session = consoleCommand(conn, password, env);
  const program = session.program === 'psql' ? 'pg_dump' : 'mysqldump';
  const command = env[`${program.toUpperCase()}_PATH`] || program;
  if (program === 'pg_dump') {
    return { program, command, env: session.env, args: ['-w', '-F', 'p', '--no-owner', '--no-privileges'] };
  }
  return {
    program,
    command,
    env: session.env,
    args: [
      ...session.args.filter((a) => /^--(host|port|user|protocol|default-character-set|ssl)/.test(a)),
      // One snapshot for every InnoDB table, and what mysqldump leaves out unless asked.
      '--single-transaction', '--routines', '--events',
      String(conn.database),
    ],
  };
}

/**
 * pg_dump and mysqldump on Windows read PGPASSWORD / MYSQL_PWD in the ANSI code page, so a
 * password with other letters is refused. A file is read byte for byte: such a password goes
 * into one, in a private folder the caller empties when the program is done.
 */
export async function passwordInFile(dump, password, dir) {
  const secret = String(password ?? '');
  if (!/[^\x20-\x7e]/.test(secret) || /[\r\n]/.test(secret)) return dump;
  const file = join(dir, 'auth');
  const { PGPASSWORD, MYSQL_PWD, ...env } = dump.env;
  if (dump.program === 'pg_dump') {
    await writeFile(file, `*:*:*:*:${secret.replace(/[\\:]/g, '\\$&')}\n`, { mode: 0o600 });
    return { ...dump, env: { ...env, PGPASSFILE: file } };
  }
  await writeFile(file, `[client]\npassword="${secret.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\n`, { mode: 0o600 });
  // The option file has to be named first.
  return { ...dump, env, args: [`--defaults-extra-file=${file}`, ...dump.args] };
}

/**
 * The tool's and the server's versions, when the tool is the older of the two; otherwise null.
 * pg_dump refuses a server of a later major version. MySQL and MariaDB number their versions
 * separately, so a tool of one says nothing about a server of the other.
 */
export function olderDumpTool(program, toolText, serverText) {
  const pg = program === 'pg_dump';
  const tool = pg ? /\(PostgreSQL\) (\d+)/.exec(toolText)
    : /Distrib (\d+)\.(\d+)/.exec(toolText) || /(?:from|Ver) (\d+)\.(\d+)/.exec(toolText);
  const server = pg ? /^(\d+)/.exec(serverText) : /^(\d+)\.(\d+)/.exec(serverText);
  if (!tool || !server || (!pg && /\d-MariaDB/i.test(toolText) !== /MariaDB/i.test(serverText))) return null;
  const older = Number(tool[1]) - Number(server[1]) || (pg ? 0 : Number(tool[2]) - Number(server[2]));
  return older < 0 ? { tool: tool.slice(1).join('.'), server: server.slice(1).join('.') } : null;
}

export const CONSOLE_LIMITS = { idleMs: 30 * 60_000, maxMs: 12 * 60 * 60_000, most: 4 };
const sessions = new Map();

/** Run the program, sending what it prints down `stream`, until either side ends. */
export function startConsole(connId, { program, command, args, env }, stream, spawnFn = spawn) {
  const id = randomUUID();
  const child = spawnFn(command, args, { env, windowsHide: true });
  const pipes = [child.stdout, child.stderr];
  for (const pipe of pipes) {
    pipe.setEncoding('utf8');
    pipe.on('data', (text) => {
      stream.send({ type: 'output', text });
      // A window that reads slowly stops the program, so nothing piles up here and nothing is lost.
      if (stream.behind()) {
        for (const p of pipes) p.pause();
        stream.drained(() => { for (const p of pipes) p.resume(); });
      }
    });
  }
  child.stdin.on('error', () => { /* it has already exited */ });
  child.on('error', (err) => stream.end({
    type: 'error',
    error: err.code === 'ENOENT'
      ? `The ${program} program was not found on this computer. Install it and add its folder to PATH, or set ${program.toUpperCase()}_PATH to the full path of the program, then restart the app.`
      : `${program} could not be started: ${err.message}`,
  }));
  child.on('close', (code) => stream.end({ type: 'end', reason: 'exit', code }));
  child.on('spawn', () => stream.send({ type: 'ready', id }));
  sessions.set(id, { child, stream, connId: String(connId) });
  stream.stopped.then(() => { sessions.delete(id); child.kill(); });
}

/** One line typed into a running console. False when there is no such console on this connection. */
export function typeInto(connId, id, text) {
  const session = sessions.get(id);
  if (!session || session.connId !== String(connId)) return false;
  session.stream.touch();
  session.child.stdin.write(`${text}\n`);
  return true;
}

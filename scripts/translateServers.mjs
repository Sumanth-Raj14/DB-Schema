/**
 * Throwaway database servers for the translation checks, each started on a free
 * port in `dir`. What has to be done to stop one is added to `stops`.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const mysql = createRequire(new URL('../server/index.js', import.meta.url))('mysql2/promise');
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
export const freePort = () => new Promise((ok, no) => { const s = createServer().on('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** MySQL needs MYSQL_BIN_DIR, SQL Server is LocalDB; both give null where they are not there. */
export function servers(dir, stops) {
  async function postgresql(flags = []) {
    const port = await freePort();
    const pg = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync', ...flags], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port, persistent: false, onLog() {}, onError() {} });
    await pg.initialise(); await pg.start();
    stops.push(() => pg.stop());
    await pg.createDatabase('t');
    return { type: 'postgresql', host: '127.0.0.1', port, username: 'v', password: 'v', database: 't' };
  }
  async function mysqlServer() {
    const bin = process.env.MYSQL_BIN_DIR && ['mysqld.exe', 'mysqld'].map((n) => join(process.env.MYSQL_BIN_DIR, 'bin', n)).find(existsSync);
    if (!bin) return null;
    const data = `--datadir=${join(dir, 'my')}`;
    await new Promise((ok, no) => { spawn(bin, ['--no-defaults', '--initialize-insecure', data], { stdio: 'ignore' }).on('exit', (c) => (c ? no(new Error(`mysqld ${c}`)) : ok())); });
    const port = await freePort();
    const p = spawn(bin, ['--no-defaults', data, `--port=${port}`, '--bind-address=127.0.0.1', '--mysqlx=OFF', ...(process.platform === 'win32' ? ['--no-monitor'] : [`--socket=${join(dir, 's.sock')}`])], { stdio: 'ignore' });
    const open = () => mysql.createConnection({ host: '127.0.0.1', port, user: 'root' });
    stops.push(async () => { const gone = new Promise((r) => { p.on('exit', r); }); await open().then((c) => c.query('SHUTDOWN')).catch(() => p.kill()); await Promise.race([gone, sleep(10000)]); });
    for (let i = 0; ; i++) { try { const c = await open(); await c.query("CREATE DATABASE t; ".trim().replace(/;$/, '')); await c.end(); break; } catch (e) { if (i > 100) throw e; await sleep(200); } }
    return { type: 'mysql', host: '127.0.0.1', port, username: 'root', password: '', database: 't' };
  }
  async function mssql() {
    const root = 'C:/Program Files/Microsoft SQL Server';
    const exe = existsSync(root) && readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => b - a).map((v) => join(root, v, 'Tools/Binn/SqlLocalDB.exe')).find(existsSync);
    if (!exe) return null;
    const name = `plc_t${Math.random().toString(36).slice(2, 8)}`;
    const run = (...a) => execFileSync(exe, a, { encoding: 'utf8' });
    run('create', name);
    stops.push(() => { run('stop', name, '-k'); run('delete', name); rmSync(join(process.env.LOCALAPPDATA, 'Microsoft/Microsoft SQL Server Local DB/Instances', name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
    run('start', name);
    execFileSync('powershell', ['-NoProfile', '-Command', `$c = New-Object System.Data.SqlClient.SqlConnection 'Server=(localdb)\\${name};Integrated Security=true'; $c.Open(); $q = $c.CreateCommand(); $q.CommandText = "CREATE LOGIN t_sa WITH PASSWORD = 'Throwaway-1', CHECK_POLICY = OFF; ALTER SERVER ROLE sysadmin ADD MEMBER t_sa"; [void]$q.ExecuteNonQuery()`]);
    return { type: 'mssql', host: run('info', name).match(/np:(\S+)/)[1], port: 1433, username: 't_sa', password: 'Throwaway-1', database: 'tempdb' };
  }
  return { postgresql, mysqlServer, mssql };
}

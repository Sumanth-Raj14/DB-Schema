#!/usr/bin/env node
/**
 * dbwb — the workbench from a terminal.
 *
 * Everything the app can do is already in the server modules; the only thing
 * missing was a way to invoke it without a browser. That is what makes the tool
 * usable from cron, CI, a Makefile or a pipe — DBeaver and Valentina both ship
 * this and it is the difference between a GUI and a tool.
 *
 * It talks to the same app database and drivers as the server, so a connection
 * saved in the UI is immediately usable here by name.
 *
 *   dbwb connections
 *   dbwb query <connection> "SELECT 1"        [--format csv|json|table] [--write]
 *   dbwb script <connection> <file.sql>
 *   dbwb report <connection> "<sql>"       [--out r.html] [--title "..."] [--group-by col]
 *   dbwb tables <connection>
 *   dbwb form [<name>] [--param=name=value]    open a form of a shared project
 *   dbwb jobs                                  list scheduled jobs
 *   dbwb run-job <id>                          run one now
 *   dbwb drivers                               list JDBC drivers
 *   dbwb install-driver <id>
 *
 * Exit codes: 0 success, 1 failure, 2 usage. A non-zero exit is what makes this
 * usable in CI, so every failure path sets one.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));
const cmd = positional[0];

const flagValue = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const out = (s) => process.stdout.write(`${s}\n`);
const die = (msg, code = 1) => { process.stderr.write(`${msg}\n`); process.exit(code); };

const USAGE = `dbwb — database workbench, headless

  dbwb connections                       list saved connections
  dbwb tables <connection>               list tables
  dbwb query <connection> "<sql>"        run SQL
  dbwb script <connection> <file.sql>    run a file
  dbwb report <connection> "<sql>"       build an HTML report (--out, --title, --group-by)
  dbwb form                              list the forms of shared projects
  dbwb form <name> [--param=name=value]  open one in the browser (--url, --desktop, --print-url)
  dbwb jobs                              list scheduled jobs
  dbwb run-job <id>                      run a scheduled job now
  dbwb drivers                           list JDBC drivers
  dbwb install-driver <id>               download a JDBC driver

Options
  --format=table|csv|json   output shape (default: table)
  --write                   allow statements that modify data
  --database=<name>         override the connection's database
  --limit=<n>               truncate output to n rows

<connection> is a saved connection's name or id.`;

/** Look up a connection by id or name, so scripts can use a stable name. */
async function findConnection(ref) {
  const { getDb } = await import('../server/db.js');
  const db = getDb();
  const byId = /^\d+$/.test(String(ref))
    ? db.prepare('SELECT * FROM connections WHERE id = ?').get(Number(ref))
    : null;
  const row = byId || db.prepare('SELECT * FROM connections WHERE name = ? COLLATE NOCASE').get(String(ref));
  if (!row) {
    const names = db.prepare('SELECT name FROM connections ORDER BY name').all().map((r) => r.name);
    die(`No connection called "${ref}".${names.length ? `\nKnown: ${names.join(', ')}` : ''}`);
  }
  // Secrets are stored encrypted. decryptConnSecrets mutates the row in place,
  // matching how the HTTP routes use it.
  const { decryptConnSecrets } = await import('../server/crypto.js');
  decryptConnSecrets(row);
  return row;
}

function render(rows, fields, format, limit) {
  const list = limit ? rows.slice(0, limit) : rows;
  if (!list.length) { out('(no rows)'); return; }
  const cols = fields?.length ? fields : Object.keys(list[0]);

  if (format === 'json') { out(JSON.stringify(list, null, 2)); return; }

  const cell = (v) => (v === null || v === undefined ? '' : String(v));
  if (format === 'csv') {
    // Quote anything containing a delimiter, quote or newline — the usual CSV
    // rule, so the output survives being piped into a spreadsheet.
    const esc = (v) => {
      const s = cell(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    out(cols.map(esc).join(','));
    for (const r of list) out(cols.map((c) => esc(r[c])).join(','));
    return;
  }

  const widths = cols.map((c) => Math.max(c.length, ...list.map((r) => cell(r[c]).length)));
  const line = (chars) => out(widths.map((w, i) => chars.repeat(w + 2)).join('+'));
  const row = (vals) => out(vals.map((v, i) => ` ${cell(v).padEnd(widths[i])} `).join('|'));
  row(cols);
  line('-');
  for (const r of list) row(cols.map((c) => r[c]));
  out(`(${list.length}${rows.length > list.length ? ` of ${rows.length}` : ''} row${list.length === 1 ? '' : 's'})`);
}

async function main() {
  if (!cmd || flags.has('--help') || flags.has('-h')) { out(USAGE); process.exit(cmd ? 0 : 2); }

  const format = flagValue('format', 'table');
  const limit = Number(flagValue('limit', 0)) || 0;

  switch (cmd) {
    case 'connections': {
      const { getDb } = await import('../server/db.js');
      const rows = getDb().prepare('SELECT id, name, type, host, port, database FROM connections ORDER BY name').all();
      render(rows, ['id', 'name', 'type', 'host', 'port', 'database'], format, limit);
      break;
    }

    case 'tables': {
      if (!positional[1]) die('Which connection? See `dbwb connections`.', 2);
      const conn = await findConnection(positional[1]);
      const { introspectSchema } = await import('../server/drivers.js');
      const r = await introspectSchema({ ...conn, database: flagValue('database', conn.database) });
      if (!r.success) die(r.error);
      render(
        (r.tables || []).map((t) => ({ schema: t.schema, name: t.name, type: t.type, columns: (t.columns || []).length })),
        ['schema', 'name', 'type', 'columns'], format, limit,
      );
      break;
    }

    case 'form': {
      // A form is a window, so the terminal's part is finding it and opening it.
      const { getDb } = await import('../server/db.js');
      const forms = getDb().prepare("SELECT i.id, i.name, p.name AS project FROM project_items i JOIN projects p ON p.id = i.project_id WHERE i.kind = 'form' ORDER BY p.name, i.name").all();
      const want = positional[1];
      if (!want) { render(forms, ['id', 'name', 'project'], format, limit); break; }
      const project = flagValue('project', '');
      const found = forms.filter((f) => (String(f.id) === want || f.name.toLowerCase() === want.toLowerCase()) && (!project || f.project.toLowerCase() === project.toLowerCase()));
      if (!found.length) die(`No form called "${want}" in a shared project. \`dbwb form\` lists them.`);
      if (found.length > 1) die(`Several projects have a form called "${want}": ${found.map((f) => f.project).join(', ')}. Add --project=<name>.`);
      const params = new URLSearchParams({ form: String(found[0].id) });
      for (const a of args.filter((x) => x.startsWith('--param='))) {
        const [name, ...value] = a.slice(8).split('=');
        if (!name || !value.length) die(`Write a parameter as --param=name=value, not "${a}".`, 2);
        params.set(name, value.join('='));
      }
      const { spawn } = await import('node:child_process');
      const { fileURLToPath } = await import('node:url');
      if (flags.has('--desktop')) {
        const { default: electron } = await import('electron');
        spawn(electron, [fileURLToPath(new URL('../electron/main.js', import.meta.url)), `--${params}`], { detached: true, stdio: 'ignore', env: { ...process.env, NODE_ENV: 'production' } }).unref();
        break;
      }
      const url = `${flagValue('url', process.env.DBWB_URL || 'http://localhost:3042').replace(/\/+$/, '')}/#${params}`;
      out(url);
      if (flags.has('--print-url')) break;
      if (!/^https?:\/\//.test(url)) die('--url must start with http:// or https://', 2);
      const [program, list] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
      spawn(program, list, { detached: true, stdio: 'ignore' }).on('error', () => die('No browser could be opened. Open the address above yourself.')).unref();
      break;
    }

    case 'report': {
      // The GUI could already render and print a report; this is the same
      // builder from a terminal, which is what makes it usable from cron or a
      // Makefile. Always read-only: a report is a read.
      if (!positional[1] || !positional[2]) {
        die('Usage: dbwb report <connection> "<sql>" [--out file.html] [--title "..."] [--group-by col]', 2);
      }
      const conn = await findConnection(positional[1]);
      const { executeQuery } = await import('../server/drivers.js');
      const r = await executeQuery(
        { ...conn, database: flagValue('database', conn.database) },
        positional[2],
        { readOnly: true },
      );
      if (!r.success) die(r.error || 'Query failed');

      const { buildReportHtml, reportFileName } = await import('../src/utils/reportBuild.js');
      const rows = r.rows || [];
      const columns = r.fields?.length
        ? r.fields.map((f) => (typeof f === 'string' ? f : f.name))
        : Object.keys(rows[0] || {});
      const title = flagValue('title', `${conn.name} report`);
      const html = buildReportHtml({
        title,
        columns,
        rows,
        groupBy: flagValue('group-by', ''),
        notes: flagValue('notes', ''),
        stamp: new Date().toISOString(),
      });

      const out = flagValue('out', '');
      if (out) {
        writeFileSync(out, html, 'utf8');
        process.stdout.write(`${out} — ${rows.length} row(s)
`);
      } else {
        // No --out: write to stdout so it can be piped, which is the point of
        // having this on the command line at all.
        process.stdout.write(html);
      }
      void reportFileName;
      break;
    }

    case 'query':
    case 'script': {
      if (!positional[1] || !positional[2]) die(`Usage: dbwb ${cmd} <connection> ${cmd === 'query' ? '"<sql>"' : '<file.sql>'}`, 2);
      const conn = await findConnection(positional[1]);
      let sql = positional[2];
      if (cmd === 'script') {
        try { sql = readFileSync(positional[2], 'utf8'); }
        catch (e) { die(`Could not read ${positional[2]}: ${e.message}`); }
      }
      const { executeQuery } = await import('../server/drivers.js');
      // The server is read-only unless ALLOW_DB_WRITES=1; on the command line the
      // operator's own --write flag is that opt-in, for this process only.
      if (flags.has('--write')) process.env.ALLOW_DB_WRITES = '1';
      const started = Date.now();
      const r = await executeQuery(
        { ...conn, database: flagValue('database', conn.database) },
        sql,
        { readOnly: !flags.has('--write') },
      );
      if (!r.success) {
        // Name the flag. Engines word this differently — Postgres says
        // "read-only transaction", SQLite "readonly database" — so match both
        // rather than leaving the user to guess which flag they are missing.
        const hint = /read[ -]?only/i.test(r.error || '')
          ? '\nThis connection is open read-only. Add --write to allow statements that modify data.'
          : '';
        die(`${r.error}${hint}`);
      }
      // A write returns driver bookkeeping (changes/lastInsertRowid) rather than
      // a result set; printing that as a table is noise, so summarise it.
      const rows = r.rows || [];
      const isWriteReceipt = rows.length === 1
        && Object.keys(rows[0]).every((k) => ['changes', 'lastInsertRowid', 'affectedRows'].includes(k));
      if (isWriteReceipt) {
        const n = rows[0].changes ?? rows[0].affectedRows ?? 0;
        out(`OK (${n} row${n === 1 ? '' : 's'} affected, ${Date.now() - started}ms)`);
      } else if (rows.length || r.fields?.length) {
        render(rows, r.fields, format, limit);
      } else {
        out(`OK (${r.affected ?? 0} row${r.affected === 1 ? '' : 's'} affected, ${Date.now() - started}ms)`);
      }
      break;
    }

    case 'jobs': {
      const { getDb } = await import('../server/db.js');
      const { listJobs } = await import('../server/scheduler.js');
      render(
        listJobs(getDb()).map((j) => ({
          id: j.id, name: j.name, schedule: j.schedule, enabled: j.enabled,
          last: j.last_status || '', next: j.next_run || '',
        })),
        ['id', 'name', 'schedule', 'enabled', 'last', 'next'], format, limit,
      );
      break;
    }

    case 'run-job': {
      if (!positional[1]) die('Usage: dbwb run-job <id>', 2);
      const { getDb } = await import('../server/db.js');
      const { runJob } = await import('../server/scheduler.js');
      const { executeQuery } = await import('../server/drivers.js');
      const db = getDb();
      const job = db.prepare('SELECT * FROM scheduled_jobs WHERE id = ?').get(Number(positional[1]));
      if (!job) die(`No job with id ${positional[1]}.`);
      const r = await runJob(db, job, {
        getConnection: (id) => findConnection(String(id)),
        executeQuery,
      });
      out(`${job.name}: ${r.status}${r.rowCount != null ? ` (${r.rowCount} rows)` : ''}`);
      if (!r.ok) die(r.error || 'The job failed.');
      break;
    }

    case 'drivers': {
      const { JDBC_CATALOG, installedDrivers } = await import('../server/jdbcCatalog.js');
      const have = new Set(installedDrivers().map((d) => d.id));
      render(
        JDBC_CATALOG.map((d) => ({
          id: d.id, name: d.name, version: d.version, installed: have.has(d.id) ? 'yes' : '',
        })),
        ['id', 'name', 'version', 'installed'], format, limit,
      );
      break;
    }

    case 'install-driver': {
      if (!positional[1]) die('Usage: dbwb install-driver <id>  (see `dbwb drivers`)', 2);
      const { downloadDriver } = await import('../server/jdbcCatalog.js');
      try {
        const r = await downloadDriver(positional[1]);
        out(`${r.alreadyPresent ? 'Already installed' : 'Installed'}: ${r.jar} (${(r.size / 1024 / 1024).toFixed(1)} MB)`);
      } catch (e) { die(e.message); }
      break;
    }

    default:
      die(`Unknown command "${cmd}".\n\n${USAGE}`, 2);
  }
}

main().then(
  () => process.exit(0),
  (err) => die(err?.stack || String(err)),
);

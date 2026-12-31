# Plug-ins

A plug-in adds a database engine or a panel to the app.

**A plug-in runs with the server's own rights.** An engine plug-in is JavaScript loaded into the
server process: it can read and change anything the server's account can, including the saved
connections and their passwords, and nothing limits it. Install only code you would be willing to
paste into the server itself, and let only the server's owner write to the plug-in folder.

## Where they go

One folder on the machine that runs the server, and nowhere else. Nothing in the app installs,
uploads or downloads a plug-in.

| How the server runs | Folder |
|---|---|
| From a checkout (`npm run server`) | `server/data/plugins` |
| Desktop app | `plugins` inside the app's user-data folder |
| Anywhere, to choose another | set `PLUGINS_DIR` |

On a shared server (one that asks for sign-in or listens on the network) plug-ins are off until it
is started with `PLUGINS=1`: someone who may write through a file database could otherwise put a
file into the folder, and it would run at the next start.

**Tools → Plug-ins** in the app shows the folder, what was loaded, and what was not and why.
Each plug-in is one sub-folder holding a `plugin.json`. Restart the server after any change.
A plug-in that cannot load is reported and skipped.

## `plugin.json`

| Field | Meaning |
|---|---|
| `id` | lower-case letters, digits and hyphens; unique |
| `label` | the name people see |
| `kind` | `"engine"` or `"panel"` |
| `main` | engine: the module to load (default `index.mjs`) |
| `port`, `fileBased` | engine: the default port, or `true` to ask for a file path in place of host and port |
| `page` | panel: the HTML file (default `index.html`) |

## Engine plug-ins

The module exports three functions. Each gets the connection as
`{ host, port, database, username, password, filepath }`, and each reports a failure by throwing.

```js
export async function test(connection) {}              // resolves if the connection works
export async function tables(connection) {
  return [{ name: 'people', schema: 'main', type: 'table',   // schema and type are optional
            columns: [{ name: 'id', type: 'integer', nullable: false, primaryKey: true }] }];
}
export async function query(connection, sql, { params, readOnly }) {
  return { rows: [{ id: 1 }], fields: ['id'] };        // fields is optional; values must be JSON
}
```

The engine is listed under **Plug-ins** in the engine picker. Connections are saved with the type
`plugin:<id>`.

- The language is SQL. The data grid sends `SELECT * FROM "schema"."table" ... LIMIT ? OFFSET ?`
  with the numbers in `params`.
- The app's read-only gate applies before `query` is called: unless the server allows writes and the
  signed-in person may write, only a single plainly read-only statement gets through. `readOnly` is
  passed so the plug-in can open its own session that way too. Sign-in and roles apply as for any
  other engine.
- SSH tunnels and proxies work: `host` and `port` are then the local end.
- Transactions, cancelling, query plans and server information are not offered for plug-in engines.
- Calls have no time limit of their own.
- Import only Node's built-in modules, or packages installed in the plug-in's own folder.
- An error thrown later, from a timer or a promise nobody awaits, is logged and the server carries
  on. A plug-in that calls `process.exit`, loops forever or uses up the memory still takes the
  server with it.

## Panel plug-ins

One self-contained HTML page, opened from **Tools → Plug-ins** in a sandboxed frame. It has an origin
of its own, so it cannot use the signed-in session or read what the app stores, and its content
policy allows no network requests. Scripts and styles must be written inside the page; images and
fonts as `data:` addresses.

The page's address carries a key that changes on every restart and is given only to people who can
use the app. Do not put secrets in a panel page.

## Examples

In [`examples/plugins`](../examples/plugins), which the server does not load by itself. Copy a folder
into the plug-in folder and restart:

- `json-folder`: an engine that reads a folder of `.json` files as tables.
- `hello-panel`: a panel that turns a list of values into an SQL `IN (...)` list.

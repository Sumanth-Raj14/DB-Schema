# Competitor coverage — Valentina Studio, DBeaver, DbSchema

What this tool has, what it does not, measured against three published feature
lists. Written 2026-10-01. **Most of what it calls missing has been built since**,
including the report designer, forms and scripts. For today's state, row by row, run
`node scripts/verify-feature-coverage.mjs`; what each feature is proven by is in
[`GATES.md`](GATES.md).

Verdicts are deliberately blunt:

| | meaning |
|---|---|
| **✅ Have** | Present and covered by tests. |
| **🟡 Partial** | Something real exists, but narrower than the competitor's. The gap is named. |
| **❌ Missing** | Not in the tree. |
| **⬜ Different product** | Belongs to a product category this is not (report designer, forms runtime, or a vendor's own database server). Listed so the decision is explicit rather than an oversight. |

---

## 1. Databases — now settled

All three lists were merged into one catalogue: `src/utils/engineCatalog.js`,
**176 engines**, read by both the connection picker and the server dispatcher so
they cannot drift apart.

| Tier | Count | What it means |
|---|---|---|
| Bundled driver | **76** | Connects out of the box. Mostly Postgres-/MySQL-/TDS-wire forks and services — Supabase, Neon, TiDB, SingleStore, CrateDB, ScyllaDB, FerretDB, Valkey, OpenSearch and the rest answer an existing protocol. Time series: QuestDB, InfluxDB 1–3, TimescaleDB, GreptimeDB, Prometheus and its family, OpenTSDB, Graphite. |
| One-click JDBC | **40** | Manage → Drivers downloads the jar from Maven Central. **All 41 catalogue jars verified reachable** — `node scripts/verify-drivers.mjs`. |
| Bring-your-own jar | **58** | Vendor does not publish to Maven Central. The URL template and driver class are pre-filled; only the jar is yours to supply. |
| Escape hatches | **2** | ODBC (any installed driver) and generic JDBC. |

Three engines were **downgraded** from one-click after live checks: CUBRID and
MonetDB publish no verifiable JDBC artifact to Maven Central, and Central answers
403 for Ingres' licensed jar. Vertica's pinned version was a pre-existing 404 and
is fixed. Claiming a download that 404s is worse than asking for a jar.

**Not included as engines, on purpose:**

| Item | Why |
|---|---|
| ValentinaDB / Valentina Server (DuckDB, SQLite, ValentinaDB modes) | ⬜ A vendor's own proprietary server. No public wire protocol or JDBC driver. |
| DBeaver's "DDL" virtual driver | 🟡 Covered differently — **Reverse Engineer** already imports structure from raw SQL without a server. |
| Parquet as a *connection* | 🟡 Parquet is read/written as data (export in the grid and SQL results), not mounted as a datasource. DuckDB can query Parquet files today. |

---


## 1b. Built since this document was written (2026-10-01)

Nine items, each gate-verified (lint · 1908 node tests · 172 vitest · build):

| Built | What it is |
|---|---|
| **In-app prompts** | `window.prompt` **throws in Electron**, and seven call sites used it — including `confirmProduction`, the guard that stands between a user and a production database. In the packaged desktop app it failed instead of asking. Replaced with a real modal (`utils/dialogs.js`, `PromptHost.jsx`); mutation-tested by restoring `window.prompt` and watching the suite go red. **This was a live safety bug, not a feature gap.** |
| **Destructive-statement confirm** | The inspector already found `DELETE`/`UPDATE` with no `WHERE`, `DROP` and `TRUNCATE` — and the statement ran anyway. Now it stops the Run button. Deliberately only those three: a confirmation shown every run is one nobody reads. |
| **Spreadsheet paste into the grid** | Paste a block from Excel / Sheets straight into the data grid. Real TSV parsing, so a cell containing a tab, newline or quote does not shear the row. Clipped to the rows and columns that exist, all-or-nothing on failure. |
| **SQLite diagnose** | `PRAGMA integrity_check` and `foreign_key_check`, as a read — it no longer needs the server in write mode to ask whether a file is corrupt. Required refining the write gate: an allow-list of read-only PRAGMAs, because `PRAGMA optimize` and `wal_checkpoint` **write** despite looking like queries. |
| **Workspaces** | Name the set of SQL tabs, dashboards, grid filters and layouts you have open, and come back to it. A snapshot of the state keys that already persisted — so nothing else had to learn about workspaces. |
| **SQL function browser** | Per-dialect function reference in the editor, searchable, click to insert. Answers the question autocomplete cannot: *what is this engine's version of `GROUP_CONCAT`?* |
| **Query translation** | A query written for one engine, rewritten for another. Between PostgreSQL, MySQL, SQL Server, SQLite and DuckDB the rules are checked by running both queries and comparing the rows. For Oracle and the warehouses the rules were never run on a real server, and the window says so. For the other SQL engines only the grammar is translated, not functions and dates. Engines without SQL go through the AI assistant, which has not been tried against a real model. Known differences are named under the result. |
| **Per-column number formatting** | Thousands separators, fixed decimals, currency, percent and file size, chosen per column and remembered. Display only — editing, filtering and export keep the stored value. |
| **Saved import mappings** | Name a column mapping and reuse it next month. Stored by source column **name**, not position, so a supplier adding a column at the front cannot silently shift every mapping by one. |
| **`dbwb report`** | The existing report builder from the command line, to stdout or `--out`, for cron and Makefiles. |

## 2. Valentina Studio — gaps

### 2.1 Covered

Schema snapshot · source control history · SQL diff · dump/load for Postgres,
MySQL, SQL Server, SQLite, DuckDB (`pg_dump` and native paths) · SSH/SSL
connections · bookmarks and favourites with import/export · snippets · tips and
tooltips · keyboard shortcuts (remappable) · dark theme · contextual menus ·
server admin for SQL Server, MySQL/MariaDB, PostgreSQL and MongoDB (users,
roles, server state, session monitor, disconnect, server parameters, logs) ·
MongoDB schema editor, command editor and collection editor · PostgreSQL
notification channels, domains, UDTs, identity columns · tree / column / diagram
schema modes · forward and reverse engineering · live diagramming · visual query
builder generating SELECT / INSERT / UPDATE / DELETE · data editor with filter,
sort, multi-value column search, bulk update, mock data, cell viewer, JSON and
image editors, go-to-parent · grid export to CSV / Excel / HTML / JSON / SQL /
XML / Parquet · database documentation generation · data transfer between
connections, in batches · ODBC import · import wizard · SQL editor with
autocomplete, snippets, EXPLAIN, formatting, query cancellation, result charts,
theme support.

### 2.2 Missing

> **Correction, same day.** Three rows above were first scored ❌ or 🟡 and are
> marked ✅ now. They were already built; the first pass grepped for the
> *feature's name* rather than its implementation, which finds nothing when the
> code calls it something else. Re-verified by reading the implementations.


| Feature | Verdict | Note |
|---|---|---|
| **Localization** (French, German, Italian, Japanese, Korean, Polish, Russian, Spanish, Ukrainian) | ❌ | English only; no i18n framework in `package.json`. This is the single largest named gap by item count — 9 of Valentina's rows. |
| ~~Workspaces~~ | ✅ **Built** | Tools → Workspaces. Saves SQL tabs, dashboards, grid filters and layouts as a named set. |
| **Bonjour / mDNS localhost server discovery** | ❌ | Cloud discovery exists; LAN auto-discovery does not. |
| **Cloud sync of bookmarks and snippets** (Google Drive, Dropbox) | ❌ | Connections can be exported/imported as a file; no cloud sync. |
| **SQLCipher encrypt / decrypt / change key** | ❌ | No SQLCipher support at all. |
| **SQLite diagnose** | 🟡 | Compact is **already present** — `POST /maintenance` runs VACUUM / ANALYZE / REINDEX per engine. Only the diagnose half (`PRAGMA integrity_check`, `foreign_key_check`) is missing. |
| **Error look-up** (explain a vendor error code) | ❌ | Errors are classified and shown, never looked up by code. |
| ~~SQL function browser~~ | ✅ **Built** | Editor toolbar → Functions. Dialect-filtered, searchable, click to insert. |
| **Errors console panel** | 🟡 Covered differently | `Run all` already reports each statement separately (`stmtResults`, with its own tab row), and query history records failures. A third view of the same information was not worth building — say so if you want the accumulating panel specifically. |
| ~~Multiple cursors in the SQL editor~~ | ✅ | **Already present** — CodeMirror 6's `basicSetup` ships `allowMultipleSelections`, so Alt+click, Alt+drag (rectangular) and Ctrl+D (select next occurrence) all work today. My first pass grepped for the string "multiCursor" and wrongly scored it missing. Undiscoverable, though — it belongs in the shortcuts sheet. |
| **Visual SQL parameters panel / placeholders in SQL text** | ❌ | Parameters are supported on the wire, not as an editor panel. |
| **Warning on unsafe commands** | 🟡 | The read-only gate refuses writes outright and production connections require typed confirmation — a different, stricter mechanism, but no "this is a DELETE without WHERE" warning. |
| ~~Import wizard: save / load mapping~~ | ✅ **Built** | Named mappings per table, stored by source column name. |
| ~~Paste table data from Excel into the grid~~ | ✅ **Built** | Click a cell to anchor, then paste. |
| ~~Data editor layouts~~ | ✅ | **Already present** — `src/utils/gridPrefs.js` has `saveLayout`/`loadLayouts`/`deleteLayout`/`applyLayout`, named and persisted per table, alongside named filters. Scored missing in error. |
| **Explicit transaction mode in the data editor** | 🟡 | The server half exists and is tested — `openTxnSession`/`txnExec` with real read-only sessions, exposed as `api.txnExec`. Only the grid's manual-commit UI is missing. |
| ~~Data formatting options~~ | ✅ **Built** | Per-column thousands / decimals / currency / percent / file size, remembered per table. |
| **Database-specific cell editors** — SQL Server `RowVersion`, `DateTimeOffset`, `SmallDateTime`, `UniqueIdentifier`, `VarBinary`, `Image`; PostgreSQL `Geometry`, `Enum`, array editor | 🟡 | The cell viewer renders these and arrays/geometry have some handling; there are no dedicated per-type editors. |
| **MySQL Workbench `.mwb` diagram import** | ❌ | DBML, Prisma, JSON Schema, Mermaid, GraphQL, Protobuf and Avro import; not `.mwb`. |
| **Virtual links** (relationships that exist only in the tool) | 🟡 | Virtual foreign keys exist in the live ERD; they do not flow into the query editor, data editor or autocompletion the way Valentina's do. |
| ~~CLI report printing~~ | ✅ **Built** | `dbwb report <conn> "<sql>" [--out file.html]`. |

### 2.3 Different product — not planned unless you say so

Roughly **40 % of Valentina's list** is a report-and-forms builder bolted onto
the workbench. It is a Crystal-Reports-class product in its own right:

| Area | Rows | Note |
|---|---|---|
| **Reports editor** — visual designer, controls with rotation/opacity/justification, multi-part reports, labels, watermarks, conditional styles, report parameters, profiling | ~35 | This tool has `ReportModal`: a tabular report with preview, HTML download and Print/Save-as-PDF. No designer. Export to PostScript and `.odt` also absent. |
| **Forms & layouts** — visual form designer, drag-drop controls and layouts, subforms, object dictionary, non-modal forms, control library (Button, Checkbox, Combobox, ListView, SpinBox…) | ~45 | `RecordForm` edits one row. There is no form designer or runtime. |
| **Script editor** — JavaScript and Python scripting, recursive imports, code templates, `QProcess` shelling out to bash/PowerShell/AppleScript, `QSysInfo` | ~20 | None. Note this is an arbitrary-code-execution surface; adding it is a security decision, not just a feature. |
| **Project manager** — projects holding datasources, reports, resources, forms and scripts, locally or on Valentina Server | ~12 | None. |
| **ValentinaDB / Valentina Server administration** — register databases, manage licences, backups, INI file, diagnose/clone/compact/defragment | ~30 | Vendor-specific server. |

---

## 3. DBeaver — gaps beyond the engine list

Everything in DBeaver's datasource list is now in the catalogue. What remains:

| Feature | Verdict | Note |
|---|---|---|
| Driver manager downloading jars | ✅ | Maven Central, pinned versions, jar verified as a real zip before use. |
| Generic "DDL" file datasource | 🟡 | Reverse Engineer covers reading structure from SQL files. |
| Windows WMI, DBF, Raima, FileMaker as engines | ✅ | In the catalogue as bring-your-own-jar. |
| Cloud explorer for AWS/GCP/Azure resources | 🟡 | `CloudDiscoveryModal` discovers instances; no full cloud resource browser. |
| ER diagram export to `.mwb` / import from Workbench | ❌ | See above. |

---

## 4. State as of 2026-10-05

`GATES.md` is the authority; `node scripts/verify-feature-coverage.mjs` re-measures
this on demand. **248 of 391 rows implemented (63%)**, up from 226 (58%).
74 gates — **58 met, 14 unmet, 2 abandoned**, measured by
`gate-check --reverify` over the whole ledger. One of the 14 is P14, the whole
build gate: when measured, `test/ui/AppMounts.test.jsx` — a component test being
written at the same time, outside the report work — failed one case (lint, node
tests pass). Rerun P14 once that test lands; nothing else in this section moves.

**The report designer is closed against its gate titles, word by word.** B11
(model and renderer), B39 (visual designer), B40 (report scripts), B41 (print
log) and B42 (profiling) each pass a CHECK that was shown to fail when what it
names is broken: 71 mutations of the source in a scratch copy, one per title
word, 64 caught. The 7 that survived were not passed — they became their own
gates (B43–B45). Three vendor rows that had been filed under those gates although
no title claims them became B46–B48. 22 report rows moved to implemented.

| Open | Rows | What it needs |
|---|---|---|
| **B12 Forms designer + runtime** | 71 | A product in its own right. Weeks. |
| X1 Localization | 9 | Translators for 9 languages — I will not invent Korean database terminology. |
| X3 Bonjour / mDNS | 3 | A LAN to verify against, and a dependency choice. |
| X6 Python report scripts | 3 | Pyodide in the browser (a large dependency) or Python on the server (a code-execution surface). |
| X4 Cloud sync | 2 | Google Drive / Dropbox OAuth credentials. |
| X2 SQLCipher | 1 | A SQLCipher-enabled `better-sqlite3` native build — changes every SQLite connection. |
| X5 Server-side dump store | 1 | A product decision: dumps currently stream to your filesystem. |
| B43 Printed position, every detail part | 1 | Built, unproven: the renderer can ignore a control's x/y, or skip a second detail part, and every test still passes. Needs the test. |
| B44 The logged printer is the one used | 1 | Print through Electron to the chosen printer instead of the system dialog (which can change it unseen), and a test of the `printers:list` bridge — removing it breaks nothing today. |
| B45 Render time per region | 0 | Built, unproven: a zeroed timer passes, because the tests only ask for `ms >= 0`. Draw counts and page splits are proven. |
| B46 Report objects support JavaScript | 1 | Not built: per-control scripts and expressions, run in the sandboxed worker. |
| B47 Report from JSON data | 1 | Not built: JSON rows as a data source. Valentina means JSON *data*; JSON report *definitions* already save and load. |
| B48 Multi-column reports | 1 | Not built: columns with column header and footer. The label half of that row — across/down order and gaps — is built. |

**8 rows still point at gates that are met** — B8 (4), B26 (3), B35 (1) — and so
count as open above. They need the same title-against-mutation pass before they
move to implemented; at least two (the `$$` auto-pair and the lamp icon) are not
in their gate's title at all.

Z1/Z2 — 34 ValentinaDB rows — remain abandoned: proprietary, no public protocol.

## 4. Still open, and what each one needs from you

These five are the remainder. Each is blocked on a decision rather than on effort,
so none was built on a guess:

| Item | What it actually needs |
|---|---|
| **Localization** (9 languages) | The scaffolding is a day. The translations are not: I would be inventing Korean, Japanese, Polish and Ukrainian wording for database terms, and wrong terminology in a tool that writes SQL is worse than English. Needs a translator or a translation service — say the word and I will build the i18n layer with an English catalogue ready to fill. |
| **SQLCipher encrypt / decrypt** | Requires swapping `better-sqlite3` for a SQLCipher-enabled native build. That is a dependency change affecting every SQLite connection in the app, so it is your call, not mine. |
| **Bonjour / mDNS discovery** | Needs either a new dependency or a raw multicast implementation, plus a LAN to verify against. Cloud discovery already exists. |
| **Cloud sync of bookmarks and snippets** | Needs Google Drive / Dropbox OAuth app credentials. I cannot obtain or verify those here, and shipping an unverified OAuth flow is how you get a feature that fails only in production. |
| **MySQL Workbench `.mwb` import** | Buildable (a `.mwb` is a zip of XML) but niche — DBML, Prisma, JSON Schema, Mermaid, GraphQL, Protobuf and Avro already import. Worth doing only if you actually have `.mwb` files. |

## 5. Recommended order, if you want these

1. **Localization scaffolding** — 9 named languages, and it changes every string site, so it is cheapest before more UI lands.
2. **Workspaces** — small, high daily value, and all the pieces already persist individually.
3. **Transaction mode in the grid** + **unsafe-command warning** — the two safety features real users expect from a workbench.
4. **Excel paste into the grid**, **import mapping save/load**, **data editor layouts** — small, self-contained.
5. **SQLCipher**, **SQLite diagnose/compact**, **error look-up**, **function browser** — independent, each a day or less.
6. **Multiple cursors**, **errors console**, **parameters panel** — SQL editor polish.
7. **Report designer / forms / scripting / project manager** — only if you want this to also be a reporting product. Each is weeks, not days.

---

*Engine counts are asserted by `test/engineCatalog.test.mjs` and the jar URLs by
`scripts/verify-drivers.mjs`, so the numbers above fail the build if they drift.*

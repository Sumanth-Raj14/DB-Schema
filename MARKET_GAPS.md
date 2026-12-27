# MARKET_GAPS.md — what this workbench still lacks vs the commercial tools

Audited 2026-09-06/07 against **DBeaver (CE+EE), DataGrip, Valentina Studio, DbSchema, Navicat
Premium, TablePlus, HeidiSQL, pgAdmin, SSMS, Toad, Beekeeper Studio, Aqua Data Studio**.

Method: six survey agents listed 25–40 real capabilities per tool and searched this repo for each;
every candidate then went to a second agent whose job was to **refute** the claim by finding an
implementation, defaulting to "already present" when uncertain. 137 candidates → **125 verified**
→ 112 confirmed missing, 13 partial. Every confirmed item cites a `file:line`.

This supersedes an earlier 12-item list produced from memory rather than from an audit — two of
those items (schema-aware autocomplete, the EXPLAIN plan tree) were already implemented.

---

## Tier 1 — would be felt daily

**All 15 done.** Every Tier-1 gap is closed, unit-tested, and verified against a live engine
(`npm run verify:live`).

| Gap | Effort | Evidence |
|---|---|---|
| ~~**Editable query results** — edit/insert/delete in the SQL editor's own result grid~~ | medium | **DONE** — src/utils/resultEdit.js + SqlEditor.jsx |
| ~~**Object DDL editors** — create/alter/drop views, functions, procedures, triggers, sequences on a live connection~~ | medium | **DONE** — src/utils/objectDdl.js (34 tests) + ObjectEditorModal.jsx; verify-objects.mjs runs both the replace and recreate paths on live SQLite + PostgreSQL |
| ~~**Restore** — run a `.sql` dump or backup against a connection~~ | medium | **DONE** — server/routes/backup.js /restore + RestoreModal.jsx + verify-roles-style live proof (verify-restore.mjs) |
| ~~**Open / save `.sql` files in the editor**~~ | small | **DONE** — SqlEditor.jsx Open/Download |
| ~~**Grid clipboard** — copy a cell rectangle / rows as TSV~~ | small | **DONE** — src/utils/delimitedText.js toClipboardTsv |
| ~~**Configurable CSV** — delimiter, quote char, encoding, date format, on both import and export~~ | medium | **DONE** — src/utils/delimitedText.js (39 tests) |
| ~~**Import breadth** — Excel `.xlsx`, XML, fixed-width; update-vs-insert mode~~ | medium | **DONE** — xlsxRead.js (no dependency: native `DecompressionStream`), xmlParse.js, fixedWidth.js, upsertSql.js; verify-import.mjs proves skip/upsert/update on live SQLite + PostgreSQL |
| ~~**Bind / named parameters in the console**, with a value prompt~~ | medium | **DONE** — src/utils/sqlParams.js (28 tests) |
| ~~**EXPLAIN ANALYZE (actual plan)**, and any plan at all on SQL Server / Oracle~~ | medium | **DONE** — routes/query.js explainWrap + sessionPlan (MSSQL/Oracle) |
| ~~**Users, roles, GRANT / REVOKE**~~ | large | **DONE** — server/dbRoles.js + routes/roles.js + DbRolesModal.jsx; verify-roles.mjs proves grants take effect by connecting AS the role |
| ~~**BLOB in a cell** — load a file in, save the bytes out~~ | small | **DONE** — CellViewer.jsx saveToFile/loadFromFile |
| ~~**Multi-column sort + frozen/pinned columns** in the grid~~ | small | **DONE** — src/utils/gridSort.js (24 tests); sort and frozen columns both wired into the grid (FrozenColumns.test.jsx, and live in verify-ui-wiring.mjs) |
| ~~**Reverse FK navigation** — from a parent row to the child rows referencing it~~ | medium | **DONE** — src/utils/references.js (16 tests) + DataModal reverse-FK menu |
| ~~**Per-connection session settings** — init/bootstrap SQL, keep-alive, arbitrary driver properties~~ | small | **DONE** — server/sessionSettings.js + drivers.js; verify-session.mjs proves the init SQL reaches the query's own session and cannot weaken read-only |
| ~~**Execute to file** — stream a large result straight to disk~~ | medium | **DONE** — routes/export.js + exportStream.js + downloadStream.js; verify-export.mjs proves it streams (no Content-Length) and stays snapshot-consistent while 5000 rows are inserted mid-export |

## Tier 2 — matters at scale or in specific shops

**13 of 14 addressed (AWS IAM done; Kerberos/Entra/SSPI deferred as unverifiable).**

- **PARTIAL — AWS IAM done, the rest deferred as unverifiable here**: `server/awsSigV4.js` (15 tests) implements SigV4 and the RDS IAM auth token, and the token is proved correct against **AWS's own published `get-vanilla` test-suite vector** — signature `5fa00fa3…fbf31` to the byte, on this machine, with no AWS account. Wired end to end: an `aws-iam` connection mints a fresh 15-minute token per connect (never stored) for PostgreSQL and MySQL, credentials from the connection or the AWS environment; columns, encryption and UI all in place. **Kerberos (GSSAPI), Entra ID (device flow) and SQL Server integrated auth (Windows SSPI) are NOT built** — each needs infrastructure this machine does not have (a KDC, a tenant, a domain), so they could be wired but not proven, and I will not ship an unverifiable auth path claiming the same evidence as everything else.
- ~~**SSL client certificates and `sslmode` selection**~~ — **DONE**: `src/utils/sslModes.js` + `server/sslConfig.js` (24 tests). All six libpq modes, CA/client cert/key/passphrase, and a `servername` override for the tunnel case. `verify-ssl.mjs` builds a real CA and a decoy certificate and proves against a live TLS PostgreSQL that require/verify-ca/verify-full are three *different* guarantees.
- ~~**Lazy per-schema introspection**~~ — **DONE**: `server/lazyModel.js` (26 tests) + an `outline` level and a schema filter threaded through every PostgreSQL catalogue query. Measured on 600 tables across 12 schemas: the outline is **4.2x faster and 19.3x smaller** (44KB vs 857KB), and loading schema-by-schema reconstructs the identical 600 tables / 3011 columns. The default is unchanged — a database under 200 objects still loads whole in one go, so nobody clicks twice for a small one.

  The property the design rests on is that a partial model is **marked** and **refused** by anything that would misread it: a schema comparison against a partial model would report every unloaded table as deleted and offer to drop them. `requireComplete()` guards compare and both exports, and the header carries a badge rather than letting a half-loaded database look like a small one. `verify-lazy.mjs` proves all of it.
- ~~**Blocking / lock-chain view with kill-the-blocker**, plus perf-tuning reports~~ — **DONE**: `server/lockChain.js` (23 tests) builds the wait-for graph, names the ROOT blocker rather than the nearest one, and reports deadlock cycles instead of nominating a culprit inside them; `server/perfReports.js` adds 8 PostgreSQL and 4 MySQL reports. `verify-locks.mjs` builds a real three-deep pile-up, checks the middle session is *not* offered as a root, kills the root, and confirms the chain shortens and drains.
- ~~**Multi-table data transfer that creates the target tables**~~ — **DONE**: `src/utils/typeMap.js` (40 tests) + `src/utils/transferPlan.js` (26 tests) + `POST /data/transfer-schema`. Orders tables so parents precede children, reports a cycle rather than mis-ordering it, converts types for the target engine, and **names every conversion that changes meaning** — a `timestamptz` landing in MySQL loses its zone and the data looks fine afterwards. Preview writes nothing; an existing target is skipped by default.

  `verify-transfer.mjs` copies PostgreSQL → SQLite (two engines that agree about almost nothing) and found four real bugs no unit test reached: the source schema `public` being carried into SQLite, a `nextval(...)` default copied verbatim, `jsonb` arriving as a JS object the driver cannot bind, and Postgres reporting an array column's type as the literal `ARRAY`.
- ~~**Report depth** — runtime parameters, calculated fields, multi-level grouping~~ — **DONE**: `src/utils/calcExpr.js` (23 tests) is a real expression parser — NOT eval, so a shared report cannot smuggle a `fetch` or reach a global; own-properties-only column lookup, so a field named `constructor` is null rather than the Object constructor. `src/utils/reportGroups.js` (15 tests) nests grouping to any depth with a subtotal at each level and a grand total. `reportBuild.js` folds calculated columns into the rows and renders multi-level groups (11 integration tests), with the old single-group path left untouched. Wired into ReportModal as a "Then by" level and a calculated-fields editor with live validation. Runtime `:params` feed the expressions. (Sub-reports: not built — a niche of a niche.)
- ~~**Data generator depth** — reverse-regex patterns, whole-schema population~~ — **DONE**: `src/utils/regexGen.js` (23 tests) is a small regex engine run backwards — parse a pattern, emit a matching string — validated by generating across 40 seeds and asserting the *real* JS RegExp accepts every one. `src/utils/seedPlan.js` (14 tests) fills a whole schema parents-first, DRAWING each foreign-key value from a parent that exists (composite keys as a unit, self-references backwards-only, cycles reported). `verify-seed.mjs` inserts 475 generated rows into a live PostgreSQL with every FK and a regex CHECK **enforced** — the server accepting them is the proof. Both wired into MockDataModal as a "Pattern (regex)" generator. (Locale-aware wordlists: the existing generator already ships name/company/city/country sets; not expanded further.)
- ~~**Object dependencies** — "what depends on this view"~~ — **DONE**: `server/dependencies.js` (26 tests). Transitive both ways with depth, cycle-safe, plus a topological drop/create order. Wired into the object editor so DROP names what it breaks. `verify-deps.mjs` checks the graph against PostgreSQL's own `DROP ... RESTRICT` verdict and then *runs* the generated drop order.
- ~~**Snippet / live-template library**~~ — **DONE**: `src/utils/snippets.js` (31 tests) + `SnippetPicker.jsx`. `${name}` / `${name:default}` / `$0`, a repeated placeholder filled in once, escaped `\${...}` for a snippet about placeholders, and 12 built-ins chosen for the syntax nobody remembers (recursive CTE, window rank, find-duplicates, orphan rows). A user's snippet shadows a built-in of the same prefix. The picker previews the expansion as you type, because inserting something unseen into a half-written statement is how snippets get a bad name.
- ~~**Multi-schema diagram** — one ERD spanning several schemas~~ — **DONE**: `src/utils/multiSchemaLayout.js` (15 tests) lays each schema out on its own, packs the clusters into a grid, and shifts them into place — proved (against the real force layout, not a stub) that tables from different schemas never overlap and each node stays inside its schema's box. Cross-schema references are separated from internal ones and drawn between clusters; a reference into an unloaded schema is dropped rather than left as a line to nowhere. Wired into LiveDiagram: when the shown tables span >1 schema, each becomes a labelled cluster.
- ~~**Cross-connection searchable query history**; connection settings export/import; object filters and bookmarks; truncate/duplicate/drop from the tree; generate INSERT/UPDATE/MERGE from a selected row~~ — **DONE**, all five:
  - `GET /history/search` across every connection, with the LIKE wildcards escaped so a search for `100%` does not match everything.
  - `server/connectionPortability.js` (24 tests) — exports carry **no secrets** unless explicitly asked for, and name what they left out; imports are previewed and rename on a clash rather than overwriting.
  - `src/utils/objectFilter.js` (26 tests) — substring / glob / regex / negation / `type:` / `schema:` facets, AND-ed, ranked so an exact match leads; bookmarks keyed per connection+schema+name and pruned when objects vanish.
  - `server/tableOps.js` (17 tests) — truncate, duplicate, rename, drop, declaring the engine differences (SQLite has no TRUNCATE; only MySQL copies indexes; `sp_rename` takes an unqualified name).
  - `src/utils/rowSql.js` (29 tests) — INSERT / UPDATE / DELETE / MERGE from a row, refusing to emit an UPDATE or DELETE with no WHERE.

  `verify-portability.mjs` proves the export/import and search round trip through the real HTTP layer.
- **NOT BUILT — deliberately, because it cannot be verified here.** Real PL/pgSQL / PL/SQL line stepping needs the `pldbgapi` extension (PostgreSQL) or `DBMS_DEBUG_JDWP` (Oracle) installed and enabled on the target server, attaching to a second live session. This machine has neither, so anything built would be scaffolding I could not prove steps a single line — and every other feature in this file is backed by a live run against a real engine. I will not break that standard for one item. The transaction-scoped script debugger from Tier 1 remains; a real line-stepper is the honest remaining gap, and it is a server-infrastructure gap, not a code one.
- ~~**MongoDB depth** — nested document editing, `$jsonSchema` validators, visual aggregation builder~~ — **DONE**: `server/mongoTools.js` (19 tests) — dotted-path edits that emit `$set`/`$unset` (clearing a field is `$unset`, never `$set`-to-null; a `$`-prefixed path is refused as an operator), a `$jsonSchema` builder, and a pipeline assembler that rejects a bogus stage. `POST /data/mongo` runs them. `verify-mongo-depth.mjs` proves against a REAL mongod that the validator rejects each kind of bad document and accepts a good one, a nested `$set` reaches one field inside an array, `$unset` removes rather than nulls, and a built pipeline returns the right groups.
- ~~**Redis depth** — per-type editors, SLOWLOG~~ — **DONE**: `server/redisTypeOps.js` (20 tests) reads and edits each of the six types with its OWN commands and reply shape — HGETALL's flat field/value array, ZRANGE WITHSCORES' member/score pairs, a list edited by position with LSET, the marker+LREM idiom for deleting a list element, ZADD's score-before-member order — plus TTL (EXPIRE/PERSIST) and SLOWLOG parsing. `verify-redis-depth.mjs` round-trips every type through the real `redis` client against the RESP wire-protocol server (extended for the type commands). (Live pub/sub and MONITOR are streaming and were not built — they need a persistent subscriber socket the wire-server helper does not model.)

## Tier 3 — niche

- ~~**Keymap remapping**~~ — **DONE** (reachable since 2026-09-25 — see "Built but unreachable"
  below): `src/utils/keymap.js` (29 tests) + `ShortcutsModal.jsx` + `useKeymap`. One canonical chord
  form (Ctrl and ⌘ → `Mod`, fixed modifier order, letters keep Shift while shifted symbols carry
  it), context scopes, conflict detection that ignores deliberate shadows, and remapping that asks
  before taking another command's chord. App, the command palette, the SQL editor and the diagram
  all dispatch through the live keymap.
- ~~**HTTP tunnel script**~~ — already present: `server/proxyTunnel.js` does SOCKS5/SOCKS4/HTTP
  CONNECT, offered in the connection dialog. (Recorded here because the audit listed it as missing.)
- **NOT built, and why**: **encrypted/SQLCipher files** — this build links stock SQLite (`PRAGMA key`
  is a no-op), so an encrypted file cannot be truly opened or verified here; **UI localisation** — an
  i18n framework with no translations is scaffolding, deliberately not added; **spatial viewer on
  basemap tiles** — needs external tile servers the sandbox CSP blocks; **embedded native shell**,
  **plugin/extension API**, **free-canvas forms editor** — very large, and Valentina's own DB engine
  is a competitor's proprietary engine, not a feature to copy.

---

## Built but unreachable — found 2026-09-25, now wired

An audit that scanned for code no user can reach (modules with no production
importer, server routes no frontend file calls) found **14 features recorded
above as DONE that no user could actually use**: the engines and routes were
built and tested, but nothing in the UI called them. Marking them DONE was
wrong; each is now wired, has a component test, and is driven end to end
through the real UI by `scripts/verify-ui-wiring.mjs` (real browser, real
server, throwaway SQLite / PostgreSQL / MongoDB / RESP / LDAP), which reads
every effect back from the engine.

| Feature | Where a user finds it now |
|---|---|
| `object-filters` — object filter + bookmarks | Databases → object tree → Filter box / right-click → Bookmark |
| `table-ops` — truncate / duplicate / rename / drop | Databases → object tree → right-click a table |
| `row-sql` — row → INSERT / UPDATE / DELETE / MERGE | Data grid → the `</>` button on a row, or Copy as SQL for a selection |
| `frozen-columns` — frozen / pinned columns | Data grid → the pin in a column heading |
| `schema-seed` — FK-aware whole-schema test data | Databases → More → Generate test data (whole schema) |
| `redis-types` — per-type Redis editors + SLOWLOG | Databases → More → Redis keys & slow log (new `POST /data/redis`) |
| `conn-portability` — connection export / import | Databases → Export… / Import… |
| `transfer-schema` — multi-table transfer creating targets | Databases → More → Copy tables to another connection |
| `mongo-depth` — aggregation / `$jsonSchema` / nested edits | Databases → More → MongoDB tools |
| `history-search` — cross-connection history search | SQL Editor → Query History → search |
| `keymap-remap` — keymap remapping | Tools → Keyboard shortcuts (or `?`) |
| `cloud-discovery` — AWS / GCP / Azure discovery | Databases → Cloud… |
| `ldap-signin` — LDAP / directory sign-in | Sign-in screen → Use directory account |
| `git-diff-show` — git log / show / diff of a script | SQL Editor → Git log |

Bugs the wiring and the live run found in code that was already "done":
- **MongoDB edits could not select any document.** A filter on `_id` arrived as a
  plain string (or a literal `{"$oid":…}` object) and never matched an ObjectId;
  filters, stage specs and values are now decoded as Extended JSON.
- **Whole-schema seeding collided with existing rows**, and on PostgreSQL left each
  sequence behind the seeded ids so the next ordinary INSERT failed. Keys now
  continue after `MAX()`, and sequences are moved past them.
- **The keymap advertised commands that did not exist** (find, grid copy, tab
  switching) and mislabelled `Mod+Shift+Enter` (it is Explain, not "run
  statement"); the palette, editor and diagram also kept hardcoded key checks, so
  a remap would have done nothing. Now every listed command is dispatched through
  the live keymap — a test fails if one is not — and an unbound command no
  longer fires on a bare modifier press.
- **`ddlKind` did not know CockroachDB, YugabyteDB or TimescaleDB** (it matched
  `cockroach`, never the real type `cockroachdb`), so the object editor and the
  driver-property allow-list treated them as unknown engines.

## Claims that turned out to be WRONG (already implemented)

Recorded because they are the kind of thing an audit gets wrong in the confident direction:

- **Charts and BI dashboards** — both exist: `ResultChart.jsx:13-18`, and `DashboardView.jsx:383-399`
  saves multi-query chart panels.
- **Per-connection read-only mode** — exists *and is the default*, enforced server-side.
- **Offline / model-first schema design** — this is the app's original core (`TableEditor.jsx`).
- **Model ⇄ database synchronisation** — `introspectNormalize.js:105-116` `computeDrift`.
- **Explicit NULL marker in the grid** — already renders distinctly from an empty string.
- **Per-column value statistics** — exists as a Stats panel (just not in the column header).
- **HTML result export** — `reportBuild.js:109`.
- **Schema-aware SQL autocomplete** and the **EXPLAIN plan tree** — both long since implemented.

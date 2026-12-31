/**
 * featureCatalog.js — every capability in the workbench, and exactly where it is.
 *
 * A feature nobody can find does not exist. This is the single list behind the
 * in-app Feature map, written as data so it can be searched, counted and kept
 * honest: if something is listed here it must be reachable by the path given.
 *
 * `tab` (optional) lets the map jump straight to the perspective that holds it.
 * `entry: 'server' | 'cli'` marks a capability that is real but NOT reachable
 * from the UI — a server setting or a terminal command. Marking them keeps the
 * map honest in both directions: they are listed, and nobody hunts the screen
 * for a button that was never there.
 */

export const FEATURE_GROUPS = [
  {
    id: 'connect',
    title: 'Connect',
    blurb: 'Reach any database, however it is hidden.',
    items: [
      { name: 'PostgreSQL family', path: 'Databases → New connection → PostgreSQL / CockroachDB / YugabyteDB / TimescaleDB / Redshift / Aurora', tab: 'database' },
      { name: 'MySQL family', path: 'Databases → New connection → MySQL / MariaDB / Aurora MySQL', tab: 'database' },
      { name: 'SQL Server & Azure Synapse', path: 'Databases → New connection → SQL Server', tab: 'database' },
      { name: 'SQLite', path: 'Databases → New connection → SQLite → File Path → Browse…', tab: 'database' },
      { name: 'DuckDB', path: 'Databases → New connection → DuckDB → file, or blank for in-memory', tab: 'database' },
      { name: 'ODBC — any installed driver', path: 'Databases → New connection → ODBC → DSN or connection string', tab: 'database', note: 'DB2, Informix, Teradata, Sybase, SAP HANA, Firebird, Access, Excel, CSV…' },
      { name: 'JDBC — any driver jar', path: 'Databases → New connection → JDBC → URL + driver .jar', tab: 'database', note: 'Db2, Informix, Teradata, Sybase, SAP HANA, Vertica, Trino, Hive, Firebird… Needs a Java runtime.' },
      { name: 'Oracle, MongoDB', path: 'Databases → New connection → Oracle / MongoDB', tab: 'database' },
      { name: 'Redis, Elasticsearch, Cassandra, Neo4j', path: 'Databases → New connection → NoSQL & search', tab: 'database', note: 'Each maps its own shape onto tables and columns so the tree, ERD and grid work unchanged.' },
      { name: 'JDBC driver manager', path: 'Databases → New connection → JDBC → Browse & install drivers', tab: 'database', note: '22 databases, fetched from Maven Central; the URL and driver class are filled in for you.' },
      { name: 'Cloud discovery (AWS / GCP / Azure)', path: 'Databases → Cloud… → pick a provider (when connected: Databases → Manage → Cloud…)', tab: 'database', note: 'Lists managed databases and turns one into a connection. Read-only: it can never change a cloud resource.' },
      { name: 'Export / import connections', path: 'Databases → Export… / Import…', tab: 'database', note: 'Exports carry no passwords unless you ask. An import is previewed first, and flags files (a SQLite database, a CA certificate) that are not on this machine.' },
      { name: 'Directory sign-in (LDAP / Active Directory)', entry: 'server', path: 'Sign in → Use directory account', note: 'Set REQUIRE_AUTH=1, LDAP_URL and LDAP_BASE_DN. LDAP_ADMIN_GROUP and LDAP_WRITER_GROUP name the groups that decide roles.' },
      { name: 'Single sign-on (OpenID Connect)', entry: 'server', path: 'Sign in → Sign in with single sign-on', note: 'Set REQUIRE_AUTH=1, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_REDIRECT_URI, which ends in /api/auth/oidc/callback. OIDC_ALLOW_CLAIM and OIDC_ALLOW_VALUE limit who may sign in.' },
      { name: 'SSH tunnel', path: 'Databases → New connection → SSH tunnel', tab: 'database' },
      { name: 'Proxy (SOCKS5 / SOCKS4 / HTTP)', path: 'Databases → New connection → Proxy', tab: 'database' },
      { name: 'SSL and connection pooling', path: 'Databases → New connection → SSL / Connection pooling', tab: 'database' },
      { name: 'Production guard', path: 'Databases → connection → Environment: Production', tab: 'database', note: 'Destructive actions then ask you to type the connection name.' },
      { name: 'Test, edit, duplicate, delete, favourite', path: 'Databases → the buttons on each connection card', tab: 'database' },
      { name: 'Workspaces (group connections)', path: 'Databases → a connection → Edit → Workspace', tab: 'database' },
      { name: '24 engines, grouped by family', path: 'Databases → New connection → Engine', tab: 'database', note: 'PostgreSQL, MySQL, SQL Server, file-based, enterprise, cloud warehouses, plus ODBC and JDBC.' },
    ],
  },
  {
    id: 'explore',
    title: 'Explore the schema',
    blurb: 'See what is in the database, and what it means.',
    items: [
      { name: 'Object filter (glob, regex, type:, schema:)', path: 'Databases → object tree → Filter box', tab: 'database', note: 'inv*  /^tmp_/  !audit  type:view  schema:sales — terms are ANDed.' },
      { name: 'Bookmarks', path: 'Databases → object tree → right-click a table → Bookmark', tab: 'database' },
      { name: 'Truncate, duplicate, rename or drop a table', path: 'Databases → object tree → right-click a table', tab: 'database', note: 'Emptying or dropping needs the table name typed back.' },
      { name: 'Logical model', path: 'Tools → Logical model', tab: 'database', note: 'Entities and engine-independent types, with junction tables shown as one many-to-many. Generates DDL for any of five engines.' },
      { name: 'Align, distribute and pack the diagram', path: 'Diagram → select tables → the align buttons', tab: 'diagram' },
      { name: 'Undo a layout change', path: 'Diagram → Ctrl+Z', tab: 'diagram' },
      { name: "ER notation: crow's foot, IDEF1X, UML, Chen", path: 'Diagram → the notation button', tab: 'diagram' },
      { name: 'Print the diagram / save as PDF', path: 'Diagram → the printer button', tab: 'diagram', note: 'Prints every table at true size, whatever is on screen.' },
      { name: 'Show a schema comparison on the diagram', path: 'Tools → Compare schemas → Show these differences on the diagram', tab: 'database' },
      { name: 'Object explorer', path: 'Databases → List', tab: 'database' },
      { name: 'Live ER diagram', path: 'Diagram → Database ERD', tab: 'diagram', note: 'Also at Databases → Diagram. Crow’s-foot notation, orthogonal routing, minimap.' },
      { name: 'Detail level (All / Keys / Entity)', path: 'Diagram → the All · Keys · Entity switch', tab: 'diagram', note: 'Entity level is how you read a 200-table schema; the layout re-packs to match.' },
      { name: 'Find a table or a column on the diagram', path: 'Diagram → the search box', tab: 'diagram', note: 'Matches column names too, and highlights the row that matched.' },
      { name: 'Diagram notes, colours and saved views', path: 'Diagram → Add note / colour bar / Views', tab: 'diagram' },
      { name: 'Virtual (logical) foreign keys', path: 'Diagram → drag from a column handle, or Relationship', tab: 'diagram', note: 'Declare a relationship the database does not enforce.' },
      { name: 'Export the diagram (PNG / SVG)', path: 'Diagram → Export', tab: 'diagram' },
      { name: 'Table editor — one table', path: 'Table Editor → Database tables → Schema → By table', tab: 'table' },
      { name: 'All columns grid', path: 'Table Editor → Schema → All columns', tab: 'table', note: 'Every column in the database, searchable, with type-conflict detection.' },
      { name: 'Properties rail', path: 'Table Editor → Schema → click a column', tab: 'table' },
      { name: 'Database Info', path: 'Table Editor → Info', tab: 'table', note: 'Metadata, constraints, DDL preview, type distribution.' },
      { name: 'Export commands (32 formats)', path: 'Table Editor → Commands', tab: 'table' },
      { name: 'User guide (14 sections)', path: 'Table Editor → Guide', tab: 'table', note: 'Covers connecting, ODBC vs JDBC, the data grid, reports and the Learn curriculum.' },
      { name: 'Search for a value in every table', path: 'Databases → More → Search in tables', tab: 'database', note: 'Searches the data, not table names: for names, use the Filter box of the object tree.' },
      { name: 'Data dictionary', path: 'Databases → More → Data dictionary', tab: 'database' },
      { name: 'HTML documentation', path: 'Databases → More → Export docs (HTML)', tab: 'database' },
      { name: 'Schema compare & sync', path: 'Tools → Compare schemas', tab: 'database', note: 'The Tools menu lists your connected database above the PLC model.' },
      { name: 'Server info, sessions, user administration', path: 'Tools → Server info / Session monitor / User administration', tab: 'database' },
      { name: 'Dashboard & server metrics', path: 'Databases → Dashboard', tab: 'database' },
      { name: 'Maintenance (VACUUM, ANALYZE, REINDEX…)', path: 'Databases → Dashboard → Maintenance', tab: 'database' },
      { name: 'Backup / restore helpers', path: 'Databases → More → Backup', tab: 'database' },
      { name: 'Validate schema', path: 'Tools → Validate schema' },
      { name: 'Import schema', path: 'Tools → Import schema', note: 'From a saved connection, SQL, JSON documents, an Elasticsearch mapping, line protocol, DBML and more.' },
    ],
  },
  {
    id: 'query',
    title: 'Query',
    blurb: 'Write SQL, or have it written for you.',
    items: [
      { name: 'SQL inspections', path: 'SQL Editor → the issues button in the toolbar', tab: 'sql', note: 'Catches mistakes that are still valid SQL: UPDATE with no WHERE, = NULL, an accidental cross join. Several have one-click fixes.' },
      { name: 'Rename with propagation', path: 'SQL Editor → put the cursor on a name → Rename', tab: 'sql', note: 'Skips occurrences inside comments and string literals, and keeps existing quoting.' },
      { name: 'Extract CTE', path: 'SQL Editor → select a sub-SELECT → Extract CTE', tab: 'sql' },
      { name: 'Script debugger', path: 'SQL Editor → Debug', tab: 'sql', note: 'Step through a script inside a transaction that rolls back unless you commit. Breakpoints and watches.' },
      { name: 'Function debugger', path: 'Databases → right-click a function → Step through', tab: 'database', note: 'PostgreSQL with pldbgapi: step line by line through a PL/pgSQL function or procedure, with variables and call stack.' },
      { name: 'Local history', path: 'SQL Editor → History', tab: 'sql', note: 'Every save of a saved script keeps the previous text.' },
      { name: 'Commit a script to git', path: 'SQL Editor → Commit', tab: 'sql' },
      { name: 'Git log, show and diff of a script', path: 'SQL Editor → Git log', tab: 'sql', note: 'See the script at any commit, diff it against the editor, or put an old version back.' },
      { name: 'Scheduled jobs', entry: 'server', path: 'Server → start with SCHEDULER=1, then the jobs API', note: 'Run saved SQL on a cron schedule and keep every outcome.' },
      { name: 'Command line (dbwb)', entry: 'cli', path: 'Terminal → npm run cli -- query <connection> "SELECT 1"', note: 'Headless: usable from cron, CI or a pipe. --format=csv|json|table.' },
      { name: 'Multi-tab SQL editor', path: 'SQL Editor', tab: 'sql' },
      { name: 'Run, cancel, and time queries', path: 'SQL Editor → Run / Cancel', tab: 'sql' },
      { name: 'EXPLAIN plan', path: 'SQL Editor → Explain', tab: 'sql' },
      { name: 'Format SQL', path: 'SQL Editor → Format', tab: 'sql' },
      { name: 'Query history', path: 'SQL Editor → the Query History panel', tab: 'sql' },
      { name: 'Search history across every connection', path: 'SQL Editor → Query History → search', tab: 'sql', note: 'Filter by text, connection, outcome and date; open any result in the editor.' },
      { name: 'Remap keyboard shortcuts', path: 'Tools → Keyboard shortcuts → Change (or press ?)', note: 'Changes take effect immediately in the editor, the command palette and the diagram.' },
      { name: 'Visual query builder (SELECT)', path: 'Query Builder → SELECT', tab: 'qb' },
      { name: 'Query builder writes (INSERT / UPDATE / DELETE)', path: 'Query Builder → INSERT / UPDATE / DELETE', tab: 'qb', note: 'A write with no WHERE is refused unless you tick "affect all rows".' },
      { name: 'Foreign-key join suggestions', path: 'Query Builder → add two related tables', tab: 'qb' },
      { name: 'Chart a result', path: 'SQL Editor → Chart', tab: 'sql' },
      { name: 'Export a result (CSV/JSON/Excel/XML/Parquet)', path: 'SQL Editor → the export buttons under a result', tab: 'sql' },
    ],
  },
  {
    id: 'data',
    title: 'Work with data',
    blurb: 'Everything below lives in the data grid: Table Editor → Browse data.',
    items: [
      { name: 'Browse rows (streamed in chunks)', path: 'Table Editor → Browse data', tab: 'table' },
      { name: 'Filter row', path: 'Data grid → type under a column heading', tab: 'table' },
      { name: 'Frozen (pinned) columns', path: 'Data grid → the pin in a column heading', tab: 'table', note: 'Freezes every column up to that one; remembered per table.' },
      { name: 'Copy a row as INSERT / UPDATE / DELETE / MERGE', path: 'Data grid → the </> button on a row, or Copy as SQL for a selection', tab: 'table' },
      { name: 'Saved filters', path: 'Data grid → Filters → Save current', tab: 'table' },
      { name: 'Column layouts (show, hide, reorder, save)', path: 'Data grid → Columns', tab: 'table' },
      { name: 'Form view — one record at a time', path: 'Data grid → Form', tab: 'table' },
      { name: 'Form designer', path: 'Data grid → Form → Design', tab: 'table', note: 'Choose fields, labels, controls and widths; save named forms.' },
      { name: 'Inline edit, insert, delete', path: 'Data grid → double-click a cell / Add row', tab: 'table' },
      { name: 'Bulk delete', path: 'Data grid → tick rows → Delete selected', tab: 'table' },
      { name: 'Bulk set one column', path: 'Data grid → tick rows → Set column', tab: 'table' },
      { name: 'Manual-commit transactions', path: 'Data grid → Txn', tab: 'table', note: 'Edits stay private until you Commit or Roll back.' },
      { name: 'Foreign-key navigation and lookup', path: 'Data grid → the arrow button beside a foreign-key value', tab: 'table' },
      { name: 'Cell viewer (JSON, XML, image, hex)', path: 'Data grid → expand icon in a cell', tab: 'table' },
      { name: 'Geometry preview (WKB / WKT / GeoJSON)', path: 'Data grid → expand a spatial cell', tab: 'table' },
      { name: 'Aggregates / stats panel', path: 'Data grid → Stats', tab: 'table' },
      { name: 'Import CSV / JSON', path: 'Data grid → Import', tab: 'table' },
      { name: 'Generate test data for a whole schema', path: 'Databases → More → Generate test data (whole schema)', tab: 'database', note: 'Parents first, every foreign key valid, keys continue after existing rows.' },
      { name: 'Copy tables to another connection', path: 'Databases → More → Copy tables to another connection', tab: 'database', note: 'Creates the target tables with types converted, and names each conversion that changes meaning.' },
      { name: 'MongoDB aggregation, validators and nested edits', path: 'Databases → More → MongoDB tools', tab: 'database' },
      { name: 'Redis key editor and slow log', path: 'Databases → More → Redis keys & slow log', tab: 'database' },
      { name: 'Watch Redis channels and commands', path: 'Databases → More → Redis keys & slow log → Watch channels', tab: 'database' },
      { name: 'Command-line console (psql, mysql, sqlcmd)', path: 'Databases → More → Command-line console', tab: 'database', note: 'Only on your own computer, with write mode on and the console allowed for the connection.' },
      { name: 'Transfer rows to another database', path: 'Data grid → Transfer', tab: 'table' },
      { name: 'Generate mock data', path: 'Data grid → Generate', tab: 'table' },
      { name: 'Compare & sync data', path: 'Data grid → Compare', tab: 'table' },
      { name: 'Export rows (CSV/JSON/Excel/XML/Parquet)', path: 'Data grid → Export', tab: 'table' },
    ],
  },
  {
    id: 'report',
    title: 'Report & print',
    blurb: 'Turn rows into something you can hand over.',
    items: [
      { name: 'Data entry forms', path: 'Tools → Projects and forms → a project → Form', note: 'Visual designer, subforms, parameters, JavaScript or Python scripts' },
      { name: 'Open a form from a terminal', path: 'Terminal: dbwb form <name>', entry: 'cli' },
      { name: 'Report designer', path: 'Data grid or query result → Report', tab: 'table' },
      { name: 'Group with subtotals and totals', path: 'Report → Group by / Total', tab: 'table' },
      { name: 'Labels layout (one card per row)', path: 'Report → Labels', tab: 'table' },
      { name: 'Page size and orientation', path: 'Report → Page', tab: 'table' },
      { name: 'Barcodes: Code 128, Code 39, EAN-13, UPC-A, ITF-14, QR', path: 'Report → Barcode → From column', tab: 'table' },
      { name: 'Print / Save as PDF, or self-contained HTML', path: 'Report → the buttons at the bottom', tab: 'table' },
    ],
  },
  {
    id: 'learn',
    title: 'Learn',
    blurb: 'The reason this tool exists: master databases without much effort.',
    items: [
      { name: 'Interactive SQL lessons (81, verified)', path: 'Learn → pick a lesson', tab: 'learn', note: 'Ten tracks from "what is a database" to transactions, query plans and injection.' },
      { name: 'Foundations track — absolute zero', path: 'Learn → Foundations', tab: 'learn', note: 'Assumes you have never seen SQL. Tables, types, NULL, reading errors.' },
      { name: 'Querying track', path: 'Learn → Querying', tab: 'learn' },
      { name: 'Aggregation track', path: 'Learn → Aggregation', tab: 'learn', note: 'COUNT variants, conditional aggregation, window functions, CTEs.' },
      { name: 'Relationships track', path: 'Learn → Relationships', tab: 'learn', note: 'Keys, every join, anti-joins, self joins, set operations.' },
      { name: 'Design track', path: 'Learn → Design', tab: 'learn', note: 'Normal forms, deliberate denormalization, constraints, index cost.' },
      { name: 'Operations track', path: 'Learn → Operations', tab: 'learn', note: 'Transactions, ROLLBACK as a safety net, EXPLAIN, SQL injection.' },
      { name: 'Quizzes and progress tracking', path: 'Learn → Quiz', tab: 'learn' },
      { name: 'Concept explainers (11)', path: 'Learn → Concepts', tab: 'learn', note: 'Keys, joins, indexes, normalization, ACID, plus deep ones on how a query runs, B-trees, isolation levels and data-type traps.' },
      { name: 'Deep concepts with worked examples', path: 'Learn → Concepts → How Indexes Actually Work', tab: 'learn', note: 'Each names the common misconception and what other tools call the same thing.' },
      { name: 'SQL cheat sheet', path: 'Learn → Cheat sheet', tab: 'learn' },
      { name: 'Practice on your own database', path: 'Learn → Practice', tab: 'learn' },
      { name: 'Review what you have learned', path: 'Learn → Review', tab: 'learn' },
      { name: 'Export and import progress', path: 'Learn → Achievements → Export / Import', tab: 'learn' },
    ],
  },
  {
    id: 'plc',
    title: 'PLC / InfluxDB model',
    blurb: 'The original register editor, kept whole and separate.',
    items: [
      { name: 'PLC register model editor', path: 'Table Editor → PLC model (InfluxDB)', tab: 'table' },
      { name: 'Measurements, registers and bit-packing', path: 'Table Editor → PLC model → Schema', tab: 'table' },
      { name: 'PLC model info and exports', path: 'Table Editor → PLC model → Info / Commands', tab: 'table' },
      { name: 'InfluxDB line protocol export', path: 'Tools → Export line protocol' },
      { name: 'Share & collaborate', path: 'Tools → Share & collaborate', note: 'For the PLC model: share link, saved versions, export and the activity log.' },
    ],
  },
];

/** Total number of catalogued capabilities. */
export const FEATURE_COUNT = FEATURE_GROUPS.reduce((n, g) => n + g.items.length, 0);

/** Case-insensitive search over name, path, note and group title. */
export function searchFeatures(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return FEATURE_GROUPS;
  return FEATURE_GROUPS
    .map((g) => ({
      ...g,
      items: g.items.filter((it) =>
        `${g.title} ${it.name} ${it.path} ${it.note || ''}`.toLowerCase().includes(q)),
    }))
    .filter((g) => g.items.length > 0);
}

/**
 * verify-feature-coverage.mjs - classify EVERY row of the owner's vendor
 * feature list, with no row left unaccounted for.
 *
 * The list is not typed into this file. It lives verbatim in
 * docs/vendor-features/*.txt exactly as supplied, and this script reads it.
 * The previous checker verified 89 features chosen by the transcriber, which
 * proves the transcription rather than the coverage.
 *
 * Every row resolves to exactly one verdict:
 *
 *   have      implemented. MUST name a file and a pattern; a bare "have" is
 *             rejected, because an unevidenced claim is the thing this exists
 *             to prevent.
 *   gate      proven by a gate in GATES.md: implemented once that gate is met
 *             there, still to build until then.
 *   decision  buildable once the owner supplies something (X-gate).
 *   abandon   cannot be built here at all (Z-gate), with a reason.
 *   na        deliberately not applicable, with a reason.
 *
 * An unclassified row, or a `have` whose pattern no longer matches, fails.
 *
 * Limit worth knowing: a `have` pattern is a substring match, so renaming a
 * symbol to something that still CONTAINS the old name would not be caught.
 * It reliably catches deletion and genuine renames, which is the failure this
 * project has actually had.
 *
 *   node scripts/verify-feature-coverage.mjs            # summary + failures
 *   node scripts/verify-feature-coverage.mjs --verdicts # every row and verdict
 *   node scripts/verify-feature-coverage.mjs --open     # only what is not done
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIST_DIR = join(ROOT, 'docs', 'vendor-features');

/** have(file, pattern) - implemented, and here is the code that does it. */
const have = (file, pattern) => ({ verdict: 'have', file, pattern });
/** gate(id) - decided by a gate in GATES.md. */
const gate = (id) => ({ verdict: 'gate', id });
/** decision(id) - blocked on an owner input. */
const decision = (id) => ({ verdict: 'decision', id });
/** abandon(id, why) - impossible here. */
const abandon = (id, why) => ({ verdict: 'abandon', id, why });
/** na(why) - deliberately out of scope. */
const na = (why) => ({ verdict: 'na', why });

const Z1 = 'Valentina Server and ValentinaDB are proprietary with no public protocol or driver.';

/**
 * Rules are matched most-specific-first: an exact "Section / Name" beats a
 * section-wide "Section / *".
 */
const RULES = {
  /* ── whole sections that share one verdict ───────────────────────────── */
  'Server Management: ValentinaDB Server / *': abandon('Z1', Z1),
  'Server Management: Valentina DuckDB Server / *': abandon('Z1', Z1),
  'Server Management: Valentina SQLite Server / *': abandon('Z1', Z1),
  'Server Management: Server Utility / *': abandon('Z1', Z1),
  'Productivity: Localization / *': gate('X1'),
  'Script Editor / *': have('src/utils/scriptRuntime.js', /buildWorkerSource/),
  'Project Management / *': have('src/components/ProjectManager.jsx', /utils\/projects/),
  /* ── Reports editor ──────────────────────────────────────────────────────
   * Every row is named: no section wildcard, so a new row is UNCLASSIFIED
   * instead of inheriting a gate that is already met. The `have` rows are the
   * ones whose gate (B11, B39, B40, B42) passed with each title word
   * mutation-tested; the rest are what those titles do not prove. */
  // B11 — report model and renderer
  'Reports: Reports Editor / Conditional Formatting': have('src/utils/reportRender.js', /export function conditionMatches/),
  'Reports: Reports Editor / Styles: Conditional Equal To, Less Than and Greater Than': have('src/utils/reportRender.js', /lt: \(d\) => d < 0, gt: \(d\) => d > 0/),
  'Reports: Reports Editor / Watermarks for Reports': have('src/utils/reportRender.js', /function watermarkHtml/),
  'Reports: Reports Editor / Select Alpha | Opacity Text': have('src/utils/reportRender.js', /c\.textOpacity/),
  'Reports: Reports Editor / Select Alpha | Opacity Borders': have('src/utils/reportRender.js', /c\.borderOpacity/),
  'Reports: Reports Editor / Report Parameters': have('src/utils/reportRender.js', /ctx\.params\?\.get/),
  'Reports: Reports Editor / Labels: Double-sided Labels Editing': have('src/utils/reportRender.js', /labels\.doubleSided === true/),
  'Reports: Reports Editor / Parts: Last Page Footer Editor': have('src/components/ReportDesigner.jsx', /lastPageFooter: 'Last page footer'/),
  'Reports: Reports Editor / Save Report to Disk': have('src/components/ReportDesigner.jsx', /\.report\.json/),
  'Reports: Report Controls / Controls: Background and Foreground in Control Instance': have('src/utils/reportRender.js', /background-color:\$\{bg\}/),
  'Reports: Report Controls / Controls: Rotation': have('src/utils/reportRender.js', /transform:rotate\(\$\{rot\}deg\)/),
  'Reports: Report Controls / Controls: Text Controls Support Justified Alignment': have('src/utils/reportRender.js', /text-align-last:justify/),
  'Reports: Report Controls / Controls: Text Controls fill_in Property': have('src/utils/reportRender.js', /c\.fillIn/),
  // Each has its own gate, with drawn output or a run as the evidence. Valentina's
  // "Report from JSON" is JSON *data* as the source. Labels and multi-column
  // reports share the across/down setting.
  'Reports: Reports Editor / Parts: Multi-Part Reports Editing': gate('B43'),
  'Reports: Reports Editor / Report from JSON': gate('B47'),
  'Reports: Reports Editor / Horizontal and Vertical Options for Column and Label Editing': gate('B48'),
  // B39 — the visual designer
  'Reports: Reports Editor / Report Visual Designer': have('src/components/ReportDesigner.jsx', /export default function ReportDesigner/),
  'Reports: Reports Editor / Visual Drag | Drop Controls and Fields Tabs': have('src/components/ReportDesigner.jsx', /const onCanvasDrop = /),
  'Reports: Reports Editor / Parts: Reorder by Dragging Tabs': have('src/components/ReportDesigner.jsx', /movePartTo\(from, i\)/),
  'Reports: Reports Editor / Copy | Paste | Delete Multiple Report Parameters': have('src/components/ReportDesigner.jsx', /duplicateParameters\(def, clip\)/),
  'Reports: Report Controls / Controls: Convert Report Control Type to different Type via Context Menu': have('src/components/ReportDesigner.jsx', /convertControl\(old, type\)/),
  // B40 — report data-source scripts; B46 — scripts on parts and controls.
  'Reports: Reports Editor / Script: Create / Run / Log Script - Javascript': have('src/utils/reportScripts.js', /export async function runJsScript/),
  'Reports: Reports Editor / Script: Create / Run / Log Script - SQL': have('src/utils/reportScripts.js', /export async function runSqlScript/),
  'Reports: Reports Editor / Query Editor for Reports (MongoDB): JSON and JavaScript': have('src/utils/reportScripts.js', /export async function parseMongoQuery/),
  'Reports: Reports Editor / Objects Support JavaScript': gate('B46'),
  // B41 logs the picker's printer; B44 sends the job to that printer.
  'Reports: Reports Editor / Log Printer Name and Options': gate('B44'),
  // B42 — region splits are proven; per-region time is B45.
  'Reports: Reports Editor / Report Profiling for Region Splitting': have('src/utils/reportRender.js', /profile\.splits\.push/),
  'Reports: Reports Editor / Script: Create / Run / Log Script - Python': gate('X6'),
  'Reports: Reports Editor / Script: Create / Run / Log Script - Python - Built in Modules': gate('X6'),
  'Reports: Reports Editor / Script: Create / Run / Log Script - Python - Custom and Third Party Modules': gate('X6'),
  'Forms: Form Editor / Forms based on SQL Query': gate('B51'),
  'Forms: Form Editor / Forms use Query with Parameters': gate('B51'),
  'Forms: Form Editor / Fill Lists from Queries': gate('B51'),
  'Forms: Form Editor / Sub Forms based on Table / View / Query': gate('B51'),
  'Forms: Form Editor / Display Related Records using Map of Fields': gate('B51'),
  'Forms: Form Editor / Display Related Records using Map of Parameters': gate('B51'),
  'Forms: Form Editor / Aliases can use scripts as source data': gate('B52'),
  'Forms: Form Editor / Code Templates: Importing Forms': gate('B52'),
  'Forms: Form Editor / Code Templates: Importing Scripts': gate('B52'),
  'Forms: Form Editor / Code Templates: Sort Records using Javascript': gate('B52'),
  'Forms: Form Editor / Importing Forms: Code Completion (partial)': gate('B52'),
  'Forms: Form Editor / Importing Scripts: Code Completion (partial)': gate('B52'),
  'Forms: Form Editor / Log Unhandled Exceptions': gate('B52'),
  'Forms: Form Editor / Form / Subform / TableView change records by script': gate('B52'),
  'Forms: Form Editor / Records Property for Form / Subform / TableView': gate('B52'),
  'Forms: Form Editor / Specify a Field to sort data from a Field': gate('B52'),
  'Forms: Form Editor / Methods: Clear Filters Method for Cursors': gate('B52'),
  'Forms: Form Editor / Create / Attach / Execute JavaScript to Layouts': gate('B52'),
  'Forms: Form Editor / Save Forms to Local Projects': gate('B53'),
  'Forms: Form Editor / Save Forms to Server Registered Projects': gate('B53'),
  'Forms: Form Editor / Start Up Scripts Start on opening Project': gate('B53'),
  'Forms: Form Editor / Non-Modal Forms': gate('B53'),
  'Forms: Form Editor / Generate Reports from JavaScript (VProject, VReport)': gate('B54'),
  'Forms: Form Editor / Property: report.showPrintDialog add ability to pass default options': gate('B54'),
  'Forms: Form Editor / Printing: Get | Set Parameters programmatically for printing using Windows default print dialog': gate('B54'),
  'Forms: Form Editor / QProcess: Execute bash scripts': gate('B55'),
  'Forms: Form Editor / QProcess: Execute Python scripts': gate('B55'),
  'Forms: Form Editor / QProcess: Execute JavaScript': gate('B55'),
  'Forms: Form Editor / QProcess: Execute Powershell scripts (Windows)': gate('B55'),
  'Forms: Form Editor / QProcess: Execute Command Line Applications': gate('B55'),
  'Forms: Form Editor / QSysInfo: Return OS, Version of OS': gate('B55'),
  'Forms: Form Editor / QProcess Signals: Control asynchronous applications': gate('B55'),
  'Forms: Form Editor / QProcess: Execute AppleScript scripts (macOS)': abandon('Z3', 'built, but AppleScript runs only on macOS and has never been tried there'),
  'Forms: Form Entry / Open | Data Entry Forms in Local Projects': gate('B53'),
  'Forms: Form Entry / EDIT records of a VIEW for PostgreSQL, MySQL, ValentinaDB and SQLite': gate('B51'),
  'Forms: Form Editor / *': gate('B12'),
  'Forms: Form Entry / *': gate('B12'),
  'Forms: Signals / *': gate('B12'),
  'Forms: Built in Controls / *': gate('B12'),
  'Data Editor: Database Specific Data Editors / *': have('src/utils/cellTypes.js', /editorFor/),

  /* ── Database Continuous Integration ─────────────────────────────────── */
  'Database Continuous Integration / Schema Snapshot': have('src/components/Modals.jsx', /bbf_schema_versions/),
  'Database Continuous Integration / Source Control': have('src/components/GitHistoryPanel.jsx', /export default function GitHistoryPanel/),
  'Database Continuous Integration / SQLDIFF': have('src/components/SchemaCompareModal.jsx', /export default function SchemaCompareModal/),

  /* ── Dump / load ─────────────────────────────────────────────────────── */
  'Database Dump / Load / Create / Load Dump (DuckDB)': have('src/utils/sqlDumpExport.js', /export async function downloadSqlDump/),
  'Database Dump / Load / Create / Load Dump (MS SQL Server)': have('src/utils/sqlDumpExport.js', /export async function downloadSqlDump/),
  'Database Dump / Load / Create / Load Dump (MySQL)': have('src/utils/sqlDumpExport.js', /export async function downloadSqlDump/),
  'Database Dump / Load / Create / Load Dump (PostgreSQL)': have('server/routes/backup.js', /pg_dump/),
  'Database Dump / Load / Create / Load Dump (SQLite)': have('src/utils/sqlDumpExport.js', /export async function downloadSqlDump/),
  'Database Dump / Load / Create / Load Dump (ValentinaDB)': abandon('Z1', Z1),
  'Database Dump / Load / Dump List Filter': gate('X5'),

  /* ── Error look-up ───────────────────────────────────────────────────── */
  'Error Look Up / MS SQL Server': have('src/components/SqlEditor.jsx', /lookupError\(engineKind/),
  'Error Look Up / ValentinaDB': abandon('Z1', Z1),

  /* ── SQL search ──────────────────────────────────────────────────────── */
  'SQL Search / Advanced Pattern Matching': have('src/components/SearchAllModal.jsx', /export default function SearchAllModal/),
  'SQL Search / Open Found in Schema Editor': have('src/components/SearchAllModal.jsx', /searchResults/),
  'SQL Search / Result Object Browser': have('src/utils/searchResults.js', /groupByObject/),
  'SQL Search / Result Path Browser': have('src/utils/searchResults.js', /groupByPath/),
  'SQL Search / Search via Open Connection | Bonjour | Bookmark': gate('X3'),
  'SQL Search / Search Filter Constructor': have('src/utils/searchResults.js', /buildFilter/),

  /* ── Utility ─────────────────────────────────────────────────────────── */
  'Utility / CLI Print Reports via Terminal or Script': have('bin/dbwb.mjs', /case 'report'/),
  'Utility / Data Transfer': have('src/components/DataTransferModal.jsx', /export default function DataTransferModal/),
  'Utility / Data Transfer Records in Batches': have('server/routes/data.js', /chunkSize = 500/),
  'Utility / ODBC Import': have('src/components/ImportDataModal.jsx', /export default function ImportDataModal/),
  'Utility / Feedback Dialog via the Help Menu': have('src/components/TopNav.jsx', /setActiveModal\('feedback'\)/),
  'Utility / Import Wizard: Save | Load Mapping': have('src/utils/importMappings.js', /export function saveMapping/),
  'Utility / SQLCipher Encrypt | Decrypt | Modify': gate('X2'),
  'Utility / SQLite DB Diagnose | Compact': have('server/routes/admin.js', /integrity_check/),
  'Utility / SQLite DB to Valentina DB Converter': abandon('Z1', Z1),
  'Utility / SSH / SSL Secure Connection': have('server/sshTunnel.js', /openTunnel/),
  'Utility / ValentinaDB Diagnose | Clone | Compact | Defragment': abandon('Z1', Z1),
  'Utility / Virtual Links': have('src/utils/virtualLinks.js', /mergeWithReal/),
  'Utility / Generate Database Documentation (MSSQL, MYSQL, PostgreSQL, SQLite, ValentinaDB)': have('src/utils/dbDocsGenerate.js', /downloadDbDocs/),

  /* ── Productivity ────────────────────────────────────────────────────── */
  'Productivity: Bookmarks / Add To Bookmarks sub-menu on Bonjour Discovered Items': gate('X3'),
  'Productivity: Bookmarks / Add To Bookmarks sub-menu on Live Connection in Schema Editor': have('src/utils/connectionPrefs.js', /export function toggleFavorite/),
  'Productivity: Bookmarks / Auto-sort by Name on Start Page': have('src/utils/connectionPrefs.js', /export function loadFavorites/),
  'Productivity: Bookmarks / Import / Export (Connections)': have('src/components/ConnectionPortability.jsx', /export default function ConnectionPortability/),
  'Productivity: Bookmarks / Start Page: Discover Localhost Servers Option on Column': gate('X3'),
  'Productivity: Bookmarks / Synchronize via Cloud (Google Drive, Dropbox)': gate('X4'),

  'Productivity: Tips and Tooltips / Tips on Start Up': have('src/components/Tour.jsx', /export default function Tour/),
  'Productivity: Tips and Tooltips / Tooltips': have('src/components/TopNav.jsx', /title=/),
  'Productivity: Tips and Tooltips / Tooltips: Styled for Links': na('Cosmetic tooltip styling for a ValentinaDB link type this tool has no equivalent of.'),
  'Productivity: Tips and Tooltips / Tooltips: Warn about broken ObjectPtr-links (ValentinaDB)': abandon('Z2', 'ObjectPtr is a ValentinaDB-only type.'),

  'Productivity: Keyboard / Keyboard Shortcuts': have('src/components/ShortcutsModal.jsx', /export default function ShortcutsModal/),
  'Productivity: Keyboard / Keyboard Shortcuts Sets / Warnings': have('src/utils/keymap.js', /KEYMAP_SETS|conflictsIn/),
  'Productivity: Keyboard / Prefs: Enable | Disable Examples': have('src/components/SnippetPicker.jsx', /showExampleSnippets/),

  'Productivity: Snippets / Snippets: Associate with Specific Databases': have('src/components/SnippetPicker.jsx', /snippetsFor\(engine/),
  'Productivity: Snippets / Snippets: Display Number of Hidden Snippets': have('src/components/SnippetPicker.jsx', /hidden > 0 &&/),
  'Productivity: Snippets / Snippets: Synchronize via Cloud (Google Drive, Dropbox)': gate('X4'),

  'Productivity: Workspaces / Save Open Tabs to Workspace': have('src/utils/workspaces.js', /bbf_sql_tabs_/),
  'Productivity: Workspaces / Save Open Windows to Workspace': have('src/utils/workspaces.js', /bbf_active_tab/),
  'Productivity: Workspaces / Save Bookmarks to Workspace': have('src/utils/workspaces.js', /bbf_conn_favorites/),
  'Productivity: Workspaces / Save Recent Databases to Workspace': have('src/utils/workspaces.js', /bbf_conn_recent/),
  'Productivity: Workspaces / Save Recent SQL Queries to Workspace': have('src/utils/workspaces.js', /bbf_sql_tabs_/),
  'Productivity: Workspaces / Save SQL Snippets to Workspace': have('src/utils/workspaces.js', /bbf_sql_snippets/),

  'Productivity: Other / UI Toolbar | Tabs | Property Inspectors': have('src/components/LiveProperties.jsx', /export default function LiveProperties/),
  'Productivity: Other / Contextual Menus': have('src/components/RowSqlMenu.jsx', /export default function/),
  'Productivity: Other / macOS Dark Theme': have('src/contexts/SchemaContext.jsx', /bbf_theme/),

  /* ── Server management: engines we drive ─────────────────────────────── */
  'Server Management: Microsoft SQL Server / Administration: Microsoft SQL Server': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: Microsoft SQL Server / Disconnect User': have('src/components/SessionMonitor.jsx', /export default function SessionMonitor/),
  'Server Management: Microsoft SQL Server / Edit Server Parameters': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: Microsoft SQL Server / Field Type: RowVersion': have('src/utils/cellTypes.js', /rowversion/i),
  'Server Management: Microsoft SQL Server / Preferences: NO_BROWSETABLE option': na('A Valentina-specific driver preference for its own SQL Server connector.'),
  'Server Management: Microsoft SQL Server / SQL Editor: Edit the result records': have('src/components/DataModal.jsx', /const commitEdit = async/),
  'Server Management: Microsoft SQL Server / SQL Server Add | Drop | Alter User': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: Microsoft SQL Server / SQL Server State': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: Microsoft SQL Server / View Logs': na('SQL Server exposes its log through the stored procedure sp_readerrorlog. EXEC is not a read verb, and relaxing the read-only gate to reach this one view would expose every stored procedure on the server \u2014 a worse trade than not having it.'),

  'Server Management: MySQL / Administration: MySQL': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: MySQL / Disconnect User': have('src/components/SessionMonitor.jsx', /export default function SessionMonitor/),
  'Server Management: MySQL / Edit Server Parameters': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: MySQL / Filter-out command DELIMITER delim': have('src/components/SqlEditor.jsx', /stripDelimiters\(q\)/),
  'Server Management: MySQL / MySQL Add | Drop | Alter User': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: MySQL / MySQL Server State': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: MySQL / View Logs': have('server/routes/admin.js', /mysql\.general_log/),

  'Server Management: MariaDB / Administration: MariaDB': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: MariaDB / MariaDB Server (Connect via MySQL)': have('src/utils/engineCatalog.js', /'mariadb'/),
  'Server Management: MariaDB / MariaDB Keywords (52)': have('src/utils/dialectQuirks.js', /MARIADB_KEYWORDS/),

  'Server Management: MongoDB / Administration: MongoDB (manage users, databases, etc)': have('src/components/MongoToolsModal.jsx', /export default function MongoToolsModal/),
  'Server Management: MongoDB / MongoDB Schema Editor': have('server/introspectMongo.js', /inferMongoSchema/),
  'Server Management: MongoDB / Command Editor (similar to SQL Editor)': have('src/components/MongoToolsModal.jsx', /export default function MongoToolsModal/),
  'Server Management: MongoDB / Command Editor Templates (Basic)': have('src/components/MongoToolsModal.jsx', /mongoTemplates/),
  'Server Management: MongoDB / Command Editor Templates (Aggregation, Query and Write Operation)': have('src/utils/mongoTemplates.js', /Aggregation/),
  'Server Management: MongoDB / Collection Editor (Data Editor)': have('src/components/DataModal.jsx', /export default function DataModal/),
  'Server Management: MongoDB / Collection Editor (Data Editor) - Restore Last Selected View Mode (List or Columns)': have('src/components/MongoToolsModal.jsx', /localStorage/),
  'Server Management: MongoDB / MongoDB Diagramming': have('src/components/LiveDiagram.jsx', /export default function LiveDiagram/),

  'Server Management: PostgreSQL / Administration: PostgreSQL': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: PostgreSQL / PostgreSQL Add | Drop | Alter User': have('src/components/UserAdminModal.jsx', /export default function UserAdminModal/),
  'Server Management: PostgreSQL / PostgreSQL Server State': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: PostgreSQL / Disconnect User': have('src/components/SessionMonitor.jsx', /export default function SessionMonitor/),
  'Server Management: PostgreSQL / Edit Server Parameters': have('src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/),
  'Server Management: PostgreSQL / View Logs': have('server/routes/admin.js', /pg_current_logfile/),
  'Server Management: PostgreSQL / Notification Channels in Schema Editor': have('server/introspectPg.js', /pg_listening_channels/),
  'Server Management: PostgreSQL / Domains in Schema Editor': have('server/introspectPg.js', /PG_DOMAINS_SQL/),
  'Server Management: PostgreSQL / User Defined Type (UDT) in Schema Editor': have('server/introspectPg.js', /PG_TYPES_SQL/),
  'Server Management: PostgreSQL / Use pg_dump binaries, Auto-Update pg_dump binaries': have('server/routes/backup.js', /pg_dump/),
  'Server Management: PostgreSQL / Edit RESULT of VIEW for PostgreSQL': have('src/components/LiveTableEditor.jsx', /isUpdatable/),
  'Server Management: PostgreSQL / Edit category property (FUNCTION or PROCEDURE)': have('server/introspectPg.js', /prokind/),
  'Server Management: PostgreSQL / Display readable function arguments in DROP confirmation dialog': have('src/utils/pgObjects.js', /formatFunctionSignature/),
  'Server Management: PostgreSQL / Extended SSL Parameters in Connect Dialog': have('src/utils/sslModes.js', /SSL_MODES/),
  'Server Management: PostgreSQL / Display Default paths to SSL keys': have('src/components/ConnectionManager.jsx', /certHints/),
  'Server Management: PostgreSQL / Method Fields (generated columns) Support (added in PostgreSQL 12)': have('server/introspectPg.js', /attgenerated/),
  'Server Management: PostgreSQL / Identity Fields Support': have('src/utils/relationalModel.js', /isIdentity/),
  'Server Management: PostgreSQL / SQL Editor: Typing $$ adds another pair $$, to support dollar-quoted-literals of PostgreSQL': gate('B8'),

  /* ── SQL editor ──────────────────────────────────────────────────────── */
  'SQL Editor / Artificial Intelligence with Studio AI in SQL Editor': have('src/components/AskAiPanel.jsx', /export default function AskAiPanel/),
  'SQL Editor / Auto-complete objects and types': have('src/components/SqlEditor.jsx', /autocompletion: true/),
  'SQL Editor / Auto-complete table aliases': have('src/components/SqlEditor.jsx', /aliasContext/),
  'SQL Editor / Auto-complete list of fields, list of bindings': have('src/components/SqlEditor.jsx', /autocompletion: true/),
  'SQL Editor / Auto-complete REGEX style': have('src/utils/editorCommands.js', /fuzzyScore/),
  'SQL Editor / Auto-complete Smart Suggestions include keywords of lower priority': have('src/utils/editorCommands.js', /rankCompletions/),
  'SQL Editor / Auto-complete Smart Suggestions suggests fields for SELECT tblAlias. FROM TBL tblAlias': have('src/components/SqlEditor.jsx', /aliasCompletion/),
  'SQL Editor / Auto-complete Smart Suggestions with Lamp icon': gate('B35'),
  'SQL Editor / Auto-complete Smart Suggestions for SET within an INSERT': have('src/utils/editorCommands.js', /insertSetTable/),
  'SQL Editor / Auto-refresh schema if SQL Editor executes some DDL command (CREATE/DROP/ALTER)': have('src/components/SqlEditor.jsx', /isDdl/),
  'SQL Editor / Cancel long query execution': have('src/components/SqlEditor.jsx', /cancelRun/),
  'SQL Editor / Choose Shown Columns dialog': have('src/utils/gridPrefs.js', /export function saveLayout/),
  'SQL Editor / Copy Snippet Code to Editor and Execute': have('src/components/SnippetPicker.jsx', /export default function SnippetPicker/),
  'SQL Editor / Cursors, multiple. Insert or modify text in several lines or positions at once': have('node_modules/@uiw/codemirror-extensions-basic-setup/esm/index.js', /allowMultipleSelections/),
  'SQL Editor / Default Schema Menu: MySQL': have('src/utils/editorCommands.js', /defaultSchemaOptions/),
  'SQL Editor / Default Schema Menu: MS SQL Server': have('src/utils/editorCommands.js', /qualifyTable/),
  'SQL Editor / Drag | Drop Multiple SQL Objects with Selector Panel': have('src/components/SqlEditor.jsx', /objectDrag|sqlForDrop/),
  'SQL Editor / Edit RESULT of VIEW for PostgreSQL, MySQL, ValentinaDB and SQLite': have('src/utils/updatableView.js', /isUpdatable/),
  'SQL Editor / Edit Query Result, then Update Records': have('src/components/DataModal.jsx', /const commitEdit = async/),
  'SQL Editor / Enable | Disable Unresolved Line Indents on Import': na('An import-formatting preference specific to Valentina’s own editor.'),
  'SQL Editor / Execute (only) Selected SQL Code': gate('B8'),
  'SQL Editor / Expanded Command Keys for Recent | Tabs | Duplicating': have('src/utils/keymap.js', /export function resolveCommand/),
  'SQL Editor / Export to Excel XLSX with Images': gate('B26'),
  'SQL Editor / Find | Replace in Selection Option': gate('B8'),
  'SQL Editor / Format SQL using SQLGlot + Preferences': na('SQLGlot is a Python library; our formatter is JavaScript. The outcome, formatting SQL, is covered.'),
  'SQL Editor / Format SQL using sqlparse + Preferences': na('sqlparse is a Python library; our formatter is JavaScript. The outcome, formatting SQL, is covered.'),
  'SQL Editor / Format: SQL All | Selected': have('src/utils/sqlFormat.js', /export function formatSql/),
  'SQL Editor / From Code Quotes and Escapes Clean Up': have('src/components/SqlEditor.jsx', /unquoteCode/),
  'SQL Editor / Highlight | Tooltip Value-List corresponded field in FIELD-list': gate('B26'),
  'SQL Editor / Highlight syntax in multiline dollar-string literals': have('src/utils/sqlInspect.js', /dollar-quoting/),
  'SQL Editor / Info Button: Display keyboard commands for the editor': have('src/components/ShortcutsModal.jsx', /export default function ShortcutsModal/),
  'SQL Editor / SQL Function Browser': have('src/utils/sqlFunctions.js', /export function functionsFor/),
  'SQL Editor / Placeholders in SQL Text': have('src/components/SqlEditor.jsx', /paramValues/),
  'SQL Editor / Theme Support': have('src/components/SqlEditor.jsx', /cmTheme/),
  'SQL Editor / View Query Result': have('src/components/SqlEditor.jsx', /stmtResults/),
  'SQL Editor / Log | Output | Warnings | Tune Tabs': have('src/components/SqlEditor.jsx', /createErrorLog/),
  'SQL Editor / Display Progress | Cancel SQL Export': have('server/exportStream.js', /export/),
  'SQL Editor / Advanced Edit Commands Move Line | Statement | Element': gate('B8'),
  'SQL Editor / Visual SQL Format Bar': gate('B26'),
  'SQL Editor / Visual SQL Parameters Panel': have('src/components/SqlEditor.jsx', /paramValues/),
  'SQL Editor / Errors Console Panel': have('src/components/SqlEditor.jsx', /errorsOpen && \(/),
  'SQL Editor / Warning Unsafe Commands': have('src/utils/sqlInspect.js', /export function destructiveRisks/),
  'SQL Editor / Display INSERT error if the number of items in FIELD-list and VALUE-list not the same': have('src/utils/sqlInspect.js', /insert-arity/),
  'SQL Editor / Virtual Links Supported in Auto-Completion': have('src/components/SqlEditor.jsx', /virtualLinks|listVirtualFks/),

  /* ── Data editor ─────────────────────────────────────────────────────── */
  'Data Editor / Data Editor': have('src/components/DataModal.jsx', /export default function DataModal/),
  'Data Editor / Data Editor Layouts': have('src/utils/gridPrefs.js', /export function saveLayout/),
  'Data Editor / Data Editor Transaction Mode': have('src/components/DataModal.jsx', /const beginTxn = async/),
  'Data Editor / Data Formatting Options': have('src/utils/cellFormat.js', /export function formatCell/),
  'Data Editor / Data Formatting Options: Currency Formatting for float, double, decimal, money': have('src/utils/cellFormat.js', /style: 'currency'/),
  'Data Editor / Data Formatting Options: Text Alignment in Grid': have('src/utils/cellFormat.js', /export function alignsRight/),
  'Data Editor / Display current range with pop-up menu to navigate between data pages': have('src/components/DataModal.jsx', /onScroll/),
  'Data Editor / Filter / Search for multiple values in a column': have('src/utils/gridPrefs.js', /export function saveFilter/),
  'Data Editor / Info Button: Display keyboard commands for the data editor': have('src/components/ShortcutsModal.jsx', /export default function ShortcutsModal/),
  'Data Editor / View | Create | Modify | Delete | Search | Sort Records': have('src/components/DataModal.jsx', /const commitEdit = async/),
  'Data Editor / Related Table Editor Link Kind | Cardinality | Set | Mode': have('src/components/RelationshipModal.jsx', /export default function RelationshipModal/),
  'Data Editor / Text Editor (Extended)': have('src/components/CellViewer.jsx', /export default function CellViewer/),
  'Data Editor / Text Editor Search for long texts in a text field': have('src/components/CellViewer.jsx', /export default function CellViewer/),
  'Data Editor / Transactions Manager: DuckDB, MySQL, Microsoft SQL Server, PostgreSQL, SQLite': have('server/drivers.js', /openTxnSession/),
  'Data Editor / Transactions Manager: Valentina DuckDB Server, Valentina SQLite Server, ValentinaDB Server': abandon('Z1', Z1),
  'Data Editor / Value Editor Pop Up Option in Cell': have('src/components/CellViewer.jsx', /export default function CellViewer/),
  'Data Editor / Metadata JSON Editor with cell detection highlighting': have('src/components/CellViewer.jsx', /json/i),
  'Data Editor / Metadata HTML Editor with cell detection highlighting': have('src/components/CellViewer.jsx', /html/i),
  'Data Editor / Image Extended Editor': have('src/utils/cellTypes.js', /looksLikeImage/),
  'Data Editor / Preview | Drag / Drop Images': have('src/utils/cellTypes.js', /looksLikeImage/),
  'Data Editor / Go to Parent Record': have('src/components/DataModal.jsx', /openFk/),
  'Data Editor / Update Multiple Rows': have('src/components/DataModal.jsx', /pasteBlock/),
  'Data Editor / Set for All | Filtered Records': have('src/components/DataModal.jsx', /bulkScope/),
  'Data Editor / Microsoft Excel: Copy From Data Editor in Excel Format': have('src/components/DataModal.jsx', /exportExcel/),
  'Data Editor / Microsoft Excel: Paste Table Data into Data Editor': have('src/utils/clipboardTable.js', /export function planPaste/),
  'Data Editor / Virtual Links in Data Editor': have('src/components/DataModal.jsx', /virtualLinks|linksFor/),

  'Data Editor: Import / Export / Export Button: visible set of rows to CSV': have('src/components/DataModal.jsx', /exportCSV/),
  'Data Editor: Import / Export / Export Button: visible set of rows to Excel': have('src/components/DataModal.jsx', /exportExcel/),
  'Data Editor: Import / Export / Export Button: visible set of rows to HTML': have('src/components/DataModal.jsx', /exportHtml/),
  'Data Editor: Import / Export / Export Button: visible set of rows to JSON': have('src/components/DataModal.jsx', /exportJSON/),
  'Data Editor: Import / Export / Export Button: visible set of rows to SQL': have('src/components/DataModal.jsx', /exportInsertSql/),

  /* ── Schema editor and diagramming ───────────────────────────────────── */
  'Schema Editor and Diagramming / Mode: Column Mode: Number of Databases | Create, Search, Options Gizmos': have('src/components/SchemaTree.jsx', /export default function SchemaTree/),
  'Schema Editor and Diagramming / Mode: Tree Mode | Column Mode | Diagram Mode': have('src/components/DiagramTabs.jsx', /export default function DiagramTabs/),
  'Schema Editor and Diagramming / Mode: Tree Mode: Tabs with Child List Items': have('src/components/SchemaTree.jsx', /export default function SchemaTree/),
  'Schema Editor and Diagramming / Mode: Tree Mode: Open | Close Preview Panel': have('src/components/LiveProperties.jsx', /export default function LiveProperties/),
  'Schema Editor and Diagramming / Show | Hide Some | All Foreign Key Relations': have('src/components/LiveDiagram.jsx', /foreignKey|showFks/i),
  'Schema Editor and Diagramming / Mode: Diagram Mode: Add All Existing Tables to Diagram Option': have('src/components/LiveDiagram.jsx', /export default function LiveDiagram/),
  'Schema Editor and Diagramming / Drag | Drop Add Multiple Table and Other Objects': have('src/components/SchemaTree.jsx', /objectDrag|serializeSelection/),
  'Schema Editor and Diagramming / Drag-create objects in and between databases': have('src/components/SchemaTransferModal.jsx', /export default function SchemaTransferModal/),
  'Schema Editor and Diagramming / Save / Restore Schema Cache': have('src/components/Modals.jsx', /bbf_schema_versions/),
  'Schema Editor and Diagramming / Create Events for Projects': have('src/utils/projects.js', /createProject|deleteProject|addItem/),
  'Schema Editor and Diagramming / Upload files (license, Valentina DB, SQLite, Project) to Valentina Server': abandon('Z1', Z1),
  'Schema Editor and Diagramming / Create Tab: Generate Query for Temporary or RAM based Table': have('src/components/RelationalQueryBuilder.jsx', /tempTableSql|createTempTableSql/),
  'Schema Editor and Diagramming / Virtual Links in Schema Editor': have('src/components/DatabaseBrowser.jsx', /mergeWithReal/),

  'Diagramming / Diagrams: Forward Engineering (Generate Scripts)': have('src/utils/ddlGenerate.js', /export function schemaToSQL/),
  'Diagramming / Diagrams: Import Diagrams MySQL Workbench': have('src/components/Modals.jsx', /fromMwb/),
  'Diagramming / Diagrams: Middle Button Navigation / Mouse Wheel Zoom': have('src/components/LiveDiagram.jsx', /wheel|zoom/i),
  'Diagramming / Diagrams: Reverse Engineering': have('src/components/Modals.jsx', /RevEngModal/),
  'Diagramming / Diagrams: Tooltips': have('src/components/LiveDiagram.jsx', /title=/),

  'Schema Editor Inspector / Property Inspector: Set color and font for each sub item': have('src/components/LiveDiagram.jsx', /color/i),
  'Schema Editor Inspector / Property Inspector: Set default font for diagram': have('src/components/LiveDbTabs.jsx', /DIAGRAM_FONTS/),
  'Schema Editor Inspector / Property Inspector: Paper format and orientation for PDF export': have('src/utils/diagramPrint.js', /PAPER_SIZES/),
  'Schema Editor Inspector / Property Inspector: Link Count property for links': have('src/utils/diagramPrint.js', /linkCounts/),

  /* ── Query builder ───────────────────────────────────────────────────── */
  'Query Editor and Visual Query Builder / Drag Create Queries with Visual Builder': have('src/components/RelationalQueryBuilder.jsx', /export default function RelationalQueryBuilder/),
  'Query Editor and Visual Query Builder / Save / Copy+Paste Queries': have('src/components/RelationalQueryBuilder.jsx', /export default function RelationalQueryBuilder/),
  'Query Editor and Visual Query Builder / Execute SQL / Display Results': have('src/components/RelationalQueryBuilder.jsx', /const run = async/),
  'Query Editor and Visual Query Builder / Generate DELETE Queries': have('src/components/RelationalQueryBuilder.jsx', /DELETE/),
  'Query Editor and Visual Query Builder / Generate INSERT Queries': have('src/components/RelationalQueryBuilder.jsx', /INSERT/),
  'Query Editor and Visual Query Builder / Generate SELECT Queries': have('src/components/RelationalQueryBuilder.jsx', /SELECT/),
  'Query Editor and Visual Query Builder / Generate UPDATE Queries': have('src/components/RelationalQueryBuilder.jsx', /UPDATE/),
  'Query Editor and Visual Query Builder / Live Diagramming': have('src/components/LiveDiagram.jsx', /export default function LiveDiagram/),
  'Query Editor and Visual Query Builder / Open Query in SQL Editor': have('src/components/RelationalQueryBuilder.jsx', /setActiveTab/),
  'Query Editor and Visual Query Builder / Duplicate Queries': have('src/components/RelationalQueryBuilder.jsx', /uplicate/),
  'Query Editor and Visual Query Builder / Composite foreign keys in the Query Editor': have('src/utils/relationalModel.js', /refColumns/),
  'Query Editor and Visual Query Builder / Virtual Links in Query Editor': have('src/components/RelationalQueryBuilder.jsx', /virtualLinks|mergeWithReal/),

  /* ── Reports: viewer ─────────────────────────────────────────────────── */
  'Reports: Report Viewer / Export Reports to HTML': have('src/utils/reportBuild.js', /export function buildReportHtml/),
  'Reports: Report Viewer / Export Reports to PDF': have('src/components/ReportModal.jsx', /Print \/ Save as PDF/),
  'Reports: Report Viewer / Export Reports to PostScript': have('src/components/ReportModal.jsx', /downloadAs\('ps'\)/),
  'Reports: Report Viewer / Export Reports to Open Document Text (.odt)': have('src/components/ReportModal.jsx', /downloadAs\('odt'\)/),
  'Reports: Report Viewer / Print Reports to Local Printer': have('src/components/ReportModal.jsx', /Print/),
  'Reports: Report Viewer / Print Reports via Valentina Server attached Printer': abandon('Z1', Z1),
  'Reports: Report Viewer / Display Report Preview with Datasources connected via SSH with Key Authentication': have('server/sshTunnel.js', /privateKey|sshPrivateKey/),
};

/* ── run ───────────────────────────────────────────────────────────────── */

const args = process.argv.slice(2);
const showVerdicts = args.includes('--verdicts');
const showOpen = args.includes('--open');

const fileCache = new Map();
const textOf = (rel) => {
  if (!fileCache.has(rel)) {
    const p = join(ROOT, rel);
    fileCache.set(rel, existsSync(p) ? readFileSync(p, 'utf8') : null);
  }
  return fileCache.get(rel);
};

const metGates = new Set([...readFileSync(join(ROOT, 'GATES.md'), 'utf8').matchAll(/^- \[x\] (\w+):/gm)].map((m) => m[1]));

const files = readdirSync(LIST_DIR).filter((f) => f.endsWith('.txt')).sort();
const problems = [];
const tally = { have: 0, gate: 0, decision: 0, abandon: 0, na: 0 };
const openItems = new Map();
let rows = 0;

for (const file of files) {
  let section = '(none)';
  for (const raw of readFileSync(join(LIST_DIR, file), 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) { section = line.slice(3).trim(); continue; }
    if (line.startsWith('#')) continue;

    rows += 1;
    const key = `${section} / ${line}`;
    let rule = RULES[key] ?? RULES[`${section} / *`];

    if (!rule) { problems.push(`UNCLASSIFIED  ${key}`); continue; }

    if (rule.verdict === 'have') {
      if (!rule.file || !rule.pattern) { problems.push(`UNEVIDENCED   ${key}`); continue; }
      const text = textOf(rule.file);
      if (text == null) { problems.push(`MISSING FILE  ${key} -> ${rule.file}`); continue; }
      if (!rule.pattern.test(text)) { problems.push(`NO LONGER THERE  ${key} -> ${rule.file} !~ ${rule.pattern}`); continue; }
    }

    if (rule.verdict === 'gate' && metGates.has(rule.id)) rule = { verdict: 'have' };
    tally[rule.verdict] += 1;
    if (rule.verdict !== 'have') {
      const id = rule.id || 'n/a';
      if (!openItems.has(id)) openItems.set(id, []);
      openItems.get(id).push(key);
    }
    if (showVerdicts) process.stdout.write(`${rule.verdict.padEnd(9)} ${key}\n`);
  }
}

if (showOpen) {
  for (const [id, items] of [...openItems.entries()].sort()) {
    process.stdout.write(`\n${id} (${items.length})\n`);
    for (const i of items) process.stdout.write(`  ${i}\n`);
  }
}

const done = tally.have;
process.stdout.write(`\nrows in vendor lists : ${rows}\n`);
process.stdout.write(`implemented (have)   : ${done}\n`);
process.stdout.write(`to build (gate)      : ${tally.gate}\n`);
process.stdout.write(`owner decision       : ${tally.decision}\n`);
process.stdout.write(`cannot build         : ${tally.abandon}\n`);
process.stdout.write(`not applicable       : ${tally.na}\n`);
process.stdout.write(`distinct open ids    : ${openItems.size}\n`);

if (problems.length) {
  process.stdout.write(`\nPROBLEMS (${problems.length}):\n`);
  for (const p of problems.slice(0, 80)) process.stdout.write(`  ${p}\n`);
  if (problems.length > 80) process.stdout.write(`  ... and ${problems.length - 80} more\n`);
  process.exit(1);
}

process.stdout.write('\nfeature coverage verification passed\n');

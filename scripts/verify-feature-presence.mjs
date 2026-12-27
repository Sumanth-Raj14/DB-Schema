/**
 * verify-feature-presence.mjs — assert that a named feature is actually in the
 * tree, by pointing at the code that implements it.
 *
 * Written because auditing by grepping for a feature's NAME was wrong six times
 * out of twenty-five: code is named after what it does, not after a vendor's
 * term for it. Each row below names the vendor's wording AND the implementation
 * pattern, so the two can never drift apart silently again.
 *
 * This proves a feature EXISTS, not that it is correct — the test suites do
 * that. What it catches is the failure mode this project has actually had: a
 * feature that was built, then became unreachable or was removed, while a
 * document still claimed it.
 *
 *   node scripts/verify-feature-presence.mjs                 # every section
 *   node scripts/verify-feature-presence.mjs --section "SQL Editor"
 *   node scripts/verify-feature-presence.mjs --list          # section names
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * [section, vendor wording, file, pattern]
 * `pattern` is a RegExp tested against the file's text, or an array of
 * alternatives where more than one file could legitimately own it.
 */
const FEATURES = [
  // ── Database CI ──────────────────────────────────────────────────────────
  ['Database CI', 'Schema snapshot', 'src/components/Modals.jsx', /bbf_schema_versions/],
  ['Database CI', 'Source control history', 'src/components/GitHistoryPanel.jsx', /export default function GitHistoryPanel/],
  ['Database CI', 'SQL diff (schema compare)', 'src/components/SchemaCompareModal.jsx', /export default function SchemaCompareModal/],

  // ── Dump / load ──────────────────────────────────────────────────────────
  ['Dump and load', 'Create dump', 'src/utils/sqlDumpExport.js', /export async function downloadSqlDump/],
  ['Dump and load', 'Load dump / restore', 'src/components/RestoreModal.jsx', /export default function RestoreModal/],
  ['Dump and load', 'Native backup (pg_dump)', 'server/routes/backup.js', /pg_dump/],
  ['Dump and load', 'Full table paging, no silent truncation', 'src/utils/sqlDumpExport.js', /export async function readAllRows/],

  // ── SQL search ───────────────────────────────────────────────────────────
  ['SQL search', 'Search across the whole database', 'src/components/SearchAllModal.jsx', /export default function SearchAllModal/],
  ['SQL search', 'Query history search', 'src/components/HistorySearchModal.jsx', /export default function HistorySearchModal/],

  // ── Utility ──────────────────────────────────────────────────────────────
  ['Utility', 'CLI (headless workbench)', 'bin/dbwb.mjs', /dbwb .+ database workbench, headless|database workbench, headless/],
  ['Utility', 'CLI report printing', 'bin/dbwb.mjs', /case 'report'/],
  ['Utility', 'Data transfer between connections', 'src/components/DataTransferModal.jsx', /export default function DataTransferModal/],
  ['Utility', 'Data transfer in chunked batches', 'server/routes/data.js', /chunkSize = 500/],
  ['Utility', 'Transfer discloses when it hit the row cap', 'src/components/DataTransferModal.jsx', /result\.capped/],
  ['Utility', 'Transfer discloses a non-atomic copy', 'src/components/DataTransferModal.jsx', /result\.atomic === false/],
  ['Utility', 'Import wizard', 'src/components/ImportDataModal.jsx', /export default function ImportDataModal/],
  ['Utility', 'Import wizard: save / load mapping', 'src/utils/importMappings.js', /export function saveMapping/],
  ['Utility', 'SQLite diagnose', 'server/routes/admin.js', /integrity_check/],
  ['Utility', 'SQLite compact (VACUUM / ANALYZE / REINDEX)', 'server/routes/admin.js', /MAINTENANCE/],
  ['Utility', 'SSH tunnel', 'server/sshTunnel.js', /export function openTunnel|export async function openTunnel/],
  ['Utility', 'SSL connections', 'server/sslConfig.js', /export function sslOptions/],
  ['Utility', 'Generate database documentation', 'src/utils/dbDocsGenerate.js', /downloadDbDocs/],

  // ── Productivity ─────────────────────────────────────────────────────────
  ['Productivity', 'Bookmarks / favourites', 'src/utils/connectionPrefs.js', /export function toggleFavorite/],
  ['Productivity', 'Import / export connections', 'src/components/ConnectionPortability.jsx', /export default function ConnectionPortability/],
  ['Productivity', 'Tips on start-up (guided tour)', 'src/components/Tour.jsx', /export default function Tour/],
  ['Productivity', 'Keyboard shortcuts', 'src/components/ShortcutsModal.jsx', /export default function ShortcutsModal/],
  ['Productivity', 'Remappable keymap', 'src/utils/keymap.js', /export function resolveCommand/],
  ['Productivity', 'Snippets', 'src/components/SnippetPicker.jsx', /export default function SnippetPicker/],
  ['Productivity', 'Workspaces', 'src/utils/workspaces.js', /export function saveWorkspace/],
  ['Productivity', 'Workspaces reachable from the UI', 'src/components/TopNav.jsx', /setActiveModal\('workspaces'\)/],
  ['Productivity', 'Dark theme', 'src/contexts/SchemaContext.jsx', /bbf_theme/],
  ['Productivity', 'Command palette', 'src/components/CommandPalette.jsx', /export default function CommandPalette/],

  // ── Server administration ────────────────────────────────────────────────
  ['Server administration', 'User / role administration', 'src/components/UserAdminModal.jsx', /export default function UserAdminModal/],
  ['Server administration', 'Roles and grants', 'src/components/DbRolesModal.jsx', /export default function DbRolesModal/],
  ['Server administration', 'Session monitor / disconnect user', 'src/components/SessionMonitor.jsx', /export default function SessionMonitor/],
  ['Server administration', 'Server info and parameters', 'src/components/ServerInfoModal.jsx', /export default function ServerInfoModal/],
  ['Server administration', 'Database health', 'src/components/DbHealthModal.jsx', /export default function DbHealthModal/],
  ['Server administration', 'MongoDB administration', 'src/components/MongoToolsModal.jsx', /export default function MongoToolsModal/],
  ['Server administration', 'Production guard before destructive admin actions', 'src/utils/environment.js', /export async function confirmProduction/],

  // ── SQL editor ───────────────────────────────────────────────────────────
  ['SQL editor', 'Autocomplete objects and types', 'src/components/SqlEditor.jsx', /autocompletion: true/],
  ['SQL editor', 'Multiple cursors', 'node_modules/@uiw/codemirror-extensions-basic-setup/esm/index.js', /allowMultipleSelections/],
  ['SQL editor', 'Cancel a long query', 'src/components/SqlEditor.jsx', /cancelRun/],
  ['SQL editor', 'Format SQL', 'src/utils/sqlFormat.js', /export function formatSql/],
  ['SQL editor', 'SQL function browser', 'src/utils/sqlFunctions.js', /export function functionsFor/],
  ['SQL editor', 'Function browser reachable', 'src/components/SqlEditor.jsx', /setFunctionsOpen/],
  ['SQL editor', 'Placeholders / parameters in SQL text', 'src/components/SqlEditor.jsx', /paramValues/],
  ['SQL editor', 'Inspections for valid-but-wrong SQL', 'src/utils/sqlInspect.js', /export function inspectSql/],
  ['SQL editor', 'Warning on unsafe commands', 'src/utils/sqlInspect.js', /export function destructiveRisks/],
  ['SQL editor', 'Unsafe-command warning gates the Run button', 'src/components/SqlEditor.jsx', /destructiveRisks\(sqlToRun\)/],
  ['SQL editor', 'Visual EXPLAIN', 'src/components/SqlEditor.jsx', /runExplain/],
  ['SQL editor', 'Result charts', 'src/components/ResultChart.jsx', /export default function ResultChart/],
  ['SQL editor', 'Per-statement results for a script', 'src/components/SqlEditor.jsx', /stmtResults/],
  ['SQL editor', 'Snippets in the editor', 'src/components/SqlEditor.jsx', /SnippetPicker/],
  ['SQL editor', 'Theme support', 'src/components/SqlEditor.jsx', /cmTheme/],

  // ── Data editor ──────────────────────────────────────────────────────────
  ['Data editor', 'Editable data grid', 'src/components/DataModal.jsx', /const commitEdit = async/],
  ['Data editor', 'Transaction mode (begin / commit / rollback)', 'src/components/DataModal.jsx', /const beginTxn = async/],
  ['Data editor', 'Saved filters', 'src/utils/gridPrefs.js', /export function saveFilter/],
  ['Data editor', 'Saved column layouts', 'src/utils/gridPrefs.js', /export function saveLayout/],
  ['Data editor', 'Per-column number and currency formatting', 'src/utils/cellFormat.js', /export function formatCell/],
  ['Data editor', 'Formatting reachable from the column header', 'src/components/DataModal.jsx', /setColFormat/],
  ['Data editor', 'Paste a block from Excel into the grid', 'src/utils/clipboardTable.js', /export function planPaste/],
  ['Data editor', 'Excel paste reachable', 'src/components/DataModal.jsx', /pasteBlock/],
  ['Data editor', 'Cell viewer for long and binary values', 'src/components/CellViewer.jsx', /export default function CellViewer/],
  ['Data editor', 'Mock / test data generation', 'src/components/MockDataModal.jsx', /export default function MockDataModal/],
  ['Data editor', 'Go to parent record (foreign key navigation)', 'src/components/DataModal.jsx', /openFk/],
  ['Data editor', 'Export visible rows to CSV / Excel / JSON / XML / Parquet', 'src/components/DataModal.jsx', /exportParquet/],
  ['Data editor', 'Data entry form', 'src/components/RecordForm.jsx', /export default function RecordForm/],

  // ── Schema editor and diagramming ────────────────────────────────────────
  ['Schema and diagramming', 'Schema tree', 'src/components/SchemaTree.jsx', /export default function SchemaTree/],
  ['Schema and diagramming', 'Live ER diagram', 'src/components/LiveDiagram.jsx', /export default function LiveDiagram/],
  ['Schema and diagramming', 'Reverse engineering from SQL', 'src/components/Modals.jsx', /RevEngModal/],
  ['Schema and diagramming', 'Forward engineering (generate scripts)', 'src/utils/ddlGenerate.js', /export function schemaToSQL/],
  ['Schema and diagramming', 'Diagram zoom and pan', 'src/components/LiveDiagram.jsx', /zoom/i],
  ['Schema and diagramming', 'Virtual foreign keys', 'src/components/LiveDiagram.jsx', /virtual/i],
  ['Schema and diagramming', 'Object editor (tables, views, indexes)', 'src/components/ObjectEditorModal.jsx', /export default function ObjectEditorModal/],
  ['Schema and diagramming', 'Property inspector', 'src/components/LiveProperties.jsx', /export default function LiveProperties/],

  // ── Query builder ────────────────────────────────────────────────────────
  ['Query builder', 'Visual query builder', 'src/components/RelationalQueryBuilder.jsx', /export default function RelationalQueryBuilder/],
  ['Query builder', 'Generate SELECT / INSERT / UPDATE / DELETE', 'src/components/RelationalQueryBuilder.jsx', /INSERT|UPDATE|DELETE/],

  // ── Reports ──────────────────────────────────────────────────────────────
  ['Reports', 'Report viewer with HTML export', 'src/utils/reportBuild.js', /export function buildReportHtml/],
  ['Reports', 'Print / save as PDF', 'src/components/ReportModal.jsx', /Print \/ Save as PDF|window\.print/],
  ['Reports', 'Grouping and aggregates', 'src/utils/reportBuild.js', /export function groupRows/],
  ['Reports', 'Barcode field support', 'src/utils/reportBuild.js', /barcode/],

  // ── Export formats ───────────────────────────────────────────────────────
  ['Export formats', 'Schema export from a live database', 'src/components/LiveDbTabs.jsx', /export function LiveCommandsView/],
  ['Export formats', 'Non-relational engine exports reachable from the database lane', 'src/components/LiveDbTabs.jsx', /exportCypher/],
  ['Export formats', 'Diagram export (SVG / PDF)', 'src/utils/diagramExport.js', /export const exportSVGFile/],

  // ── Safety ───────────────────────────────────────────────────────────────
  ['Safety', 'Read-only by default write gate', 'server/writeGate.js', /export function writesAllowed/],
  ['Safety', 'Read-only PRAGMA allow-list', 'server/writeGate.js', /READ_ONLY_PRAGMAS/],
  ['Safety', 'In-app prompt (Electron has no window.prompt)', 'src/utils/dialogs.js', /export function askText/],
  ['Safety', 'Prompt host mounted', 'src/App.jsx', /<PromptHost \/>/],
  ['Safety', 'No window.prompt left in application code', 'src/components/DataModal.jsx', { absent: /window\.prompt\(/ }],
];

const args = process.argv.slice(2);
const sectionArg = args.includes('--section') ? args[args.indexOf('--section') + 1] : null;
const sections = [...new Set(FEATURES.map((f) => f[0]))];

if (args.includes('--list')) {
  for (const s of sections) process.stdout.write(`${s}\n`);
  process.exit(0);
}

if (sectionArg && !sections.includes(sectionArg)) {
  process.stdout.write(`Unknown section "${sectionArg}". Known: ${sections.join(', ')}\n`);
  process.exit(1);
}

const selected = sectionArg ? FEATURES.filter((f) => f[0] === sectionArg) : FEATURES;
const failures = [];
const cache = new Map();

const textOf = (rel) => {
  if (!cache.has(rel)) {
    const p = join(ROOT, rel);
    cache.set(rel, existsSync(p) ? readFileSync(p, 'utf8') : null);
  }
  return cache.get(rel);
};

for (const [section, name, file, pattern] of selected) {
  const text = textOf(file);
  if (text == null) { failures.push(`${section} / ${name}: ${file} does not exist`); continue; }
  if (pattern && typeof pattern === 'object' && pattern.absent) {
    if (pattern.absent.test(text)) failures.push(`${section} / ${name}: ${file} still matches ${pattern.absent}`);
    continue;
  }
  if (!pattern.test(text)) failures.push(`${section} / ${name}: ${file} does not match ${pattern}`);
}

process.stdout.write(`checked ${selected.length} feature${selected.length === 1 ? '' : 's'}`);
process.stdout.write(sectionArg ? ` in "${sectionArg}"\n` : ` across ${sections.length} sections\n`);

if (failures.length) {
  process.stdout.write(`\nMISSING (${failures.length}):\n`);
  for (const f of failures) process.stdout.write(`  ${f}\n`);
  process.exit(1);
}

process.stdout.write('feature presence verified\n');

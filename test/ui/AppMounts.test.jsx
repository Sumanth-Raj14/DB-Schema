import React from 'react'
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react'

// Every top-level view and every dialog of the REAL app mounts without throwing.
//
// "Cannot access 'activeConn' before initialization" took the Databases tab out
// on every render behind a green gate, because nothing mounted it. This sweep
// mounts the real <App/> inside the real <SchemaProvider/>, switches to every
// tab and opens every dialog, one it() each so a failure names the culprit.
// Only the HTTP client and the browser APIs jsdom lacks are faked. A view
// "mounted" when its identifying text appeared that was not on the page
// before, no error boundary fired, and nothing reached console.error.

const { CONN, CONN2, ENGINES, ROWS } = vi.hoisted(() => ({
  ROWS: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Linus' }],
  CONN: { id: 7, name: 'shop', type: 'sqlite', filepath: '/tmp/shop.db', database: 'main' },
  CONN2: { id: 8, name: 'archive', type: 'sqlite', filepath: '/tmp/archive.db', database: 'main' },
  ENGINES: {
    postgresql: { id: 9, name: 'pgapp', type: 'postgresql', host: 'db.invalid', port: 5432, database: 'app' },
    mysql: { id: 10, name: 'myapp', type: 'mysql', host: 'db.invalid', port: 3306, database: 'app' },
    mongodb: { id: 11, name: 'mongoapp', type: 'mongodb', host: 'db.invalid', port: 27017, database: 'app' },
    redis: { id: 12, name: 'cache', type: 'redis', host: 'db.invalid', port: 6379, database: '0' },
  },
}))

// Every api method resolves; the ones a mounted view reads get real shapes.
vi.mock('../../src/utils/api', () => {
  const col = (name, type, extra = {}) => ({ name, type, nullable: true, isPk: false, ...extra })
  const tables = (schema) => [
    {
      name: 'customers', schema, type: 'table', primaryKey: ['id'], foreignKeys: [], indexes: [],
      columns: [col('id', 'INTEGER', { nullable: false, isPk: true, ordinal: 0 }), col('name', 'TEXT', { ordinal: 1 })],
    },
    {
      name: 'orders', schema, type: 'table', primaryKey: ['id'], indexes: [],
      foreignKeys: [{ name: 'fk_cust', columns: ['customer_id'], refTable: 'customers', refSchema: schema, refColumns: ['id'] }],
      columns: [col('id', 'INTEGER', { nullable: false, isPk: true, ordinal: 0 }), col('customer_id', 'INTEGER', { isFk: true, ordinal: 1 })],
    },
  ]
  const all = [CONN, CONN2, ...Object.values(ENGINES)]
  const known = {
    getConnections: async () => ({ success: true, connections: all }),
    listDatabases: async () => ({ success: true, databases: ['app', 'postgres'] }),
    listVirtualFks: async () => ({ success: true, vfks: [] }),
    // The shapes server/drivers.js really returns: every full read is
    // marked complete, whichever engine it came from.
    introspectSchema: async (id) => {
      const conn = all.find((c) => c.id === id) || CONN
      if (conn.type === 'postgresql') {
        return {
          success: true, engine: 'postgresql', database: 'app', schemas: ['public'], defaultSchema: 'public',
          tables: tables('public'), sequences: [], enums: [], extensions: [], routines: [],
          level: 'full', loadedSchemas: ['public'], partial: false,
        }
      }
      const schema = conn.type === 'sqlite' ? 'main' : String(conn.database)
      return { success: true, engine: conn.type, schemas: [schema], defaultSchema: schema, routines: [], database: conn.database, tables: tables(schema), level: 'full', loadedSchemas: [schema], partial: false }
    },
    // Row reads: fields are names, as server/drivers.js maps them.
    executeQuery: async () => ({ success: true, rows: ROWS, fields: ['id', 'name'], rowCount: ROWS.length, ms: 1 }),
    fetchRows: async () => ({ success: true, rows: ROWS, fields: ['id', 'name'], page: 0, pageSize: 200, total: ROWS.length, ms: 1 }),
    // server/debugSession.js publicView()
    debugStart: async () => ({
      success: true, id: '1', state: 'ready', cursor: 0, total: 1, next: 0, watches: [], history: [],
      statements: [{ index: 0, line: 1, preview: 'SELECT * FROM customers', breakpoint: false }],
    }),
    // server/routes/history.js
    listHistory: async () => ({ success: true, history: [] }),
    searchHistory: async () => ({ success: true, history: [], total: 0, limit: 100, offset: 0 }),
  }
  const api = new Proxy(known, {
    get: (t, k) => {
      const fn = k in t ? t[k] : (t[k] = async () => ({ success: true }))
      // Set by the untranslated-text sweep (vitest.pseudo.config.js) to see what is sent.
      return globalThis.onApiCall ? (...a) => { globalThis.onApiCall(k, a); return fn(...a) } : fn
    },
  })
  return { api, default: api, auth: { getToken: () => '', setToken() {} } }
})

import App from '../../src/App.jsx'
import { SchemaProvider, useSchema } from '../../src/contexts/SchemaContext.jsx'
import { askText } from '../../src/utils/dialogs'
import { handoff } from '../../src/components/handoff.js'

// Mirrors the boundary in src/main.jsx, which is not exported.
class Boundary extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  render() {
    return this.state.error
      ? <h1>Something went wrong: {String(this.state.error?.stack || this.state.error)}</h1>
      : this.props.children
  }
}

// The live context, so a test can open a dialog the way its trigger would.
let ctx
function Probe() {
  const value = useSchema()
  React.useEffect(() => { ctx = value })
  return null
}

// Three places a crash can surface: React's report of a caught render/effect
// error (console.error), an exception thrown from an event handler (a window
// 'error' event), and anything jsdom itself reports (its virtual console).
let errors
const onWindowError = (e) => errors.push(`window error: ${e.error?.stack || e.message}`)
const onJsdomError = (e) => errors.push(`jsdom: ${e?.stack || e?.message || e}`)
// The tabs are React.lazy, and the first import of each transforms hundreds of
// files: a matter of machine speed, not of whether the tab mounts. Done here, it
// does not use up the time limit of whichever test happens to come first. A tab
// that cannot be loaded still fails in its own tests, by name.
beforeAll(() => Promise.allSettled([
  import('../../src/components/TableEditor'), import('../../src/components/DiagramTabs'), import('../../src/components/SqlEditor'),
  import('../../src/components/QueryBuilder'), import('../../src/components/DatabaseBrowser'), import('../../src/components/LearnPanel'),
]), 180000)
beforeEach(() => {
  window.addEventListener('error', onWindowError)
  globalThis.jsdom?.virtualConsole?.on('jsdomError', onJsdomError)
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  // jsdom has no dialogs. DatabaseBrowser asks before loading the rest of a
  // schema; answer yes, as a user who wants the tool would.
  vi.spyOn(window, 'confirm').mockImplementation(() => true)
  localStorage.clear()
  localStorage.setItem('bbf_tour_seen', '1')
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.map((x) => (x?.stack || String(x))).join(' ')))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.removeEventListener('error', onWindowError)
  globalThis.jsdom?.virtualConsole?.off('jsdomError', onJsdomError)
})

const opts = { timeout: 30000 }
const tick = (ms = 150) => act(() => new Promise((r) => setTimeout(r, ms)))
const page = () => document.body.textContent.replaceAll('\uFEFF', '') // the mark of vitest.pseudo.config.js
const mainText = () => document.querySelector('main')?.textContent ?? ''

async function mount({ tab = 'learn', conn = null, lane = null } = {}) {
  localStorage.setItem('bbf_active_tab', tab)
  // The tree src/main.jsx renders, StrictMode included (AuthGate aside).
  render(<React.StrictMode><Boundary><SchemaProvider><App /><Probe /></SchemaProvider></Boundary></React.StrictMode>)
  if (conn) await act(async () => ctx.setActiveConnection(conn))
  if (lane) await act(async () => ctx.setEditorLane(lane))
  // A React.lazy tab shows this for a moment even when it is already loaded.
  await vi.waitFor(() => expect(mainText()).not.toMatch(/^\s*Loading\.\.\./), { timeout: 20000 })
  await tick()
  // Fail here, with the error, rather than later on a missing heading.
  expect(page()).not.toMatch(/Something went wrong/)
}

// Nothing threw: no boundary output, nothing logged through console.error.
function healthy() {
  expect(page()).not.toMatch(/Something went wrong/)
  expect(errors).toEqual([])
}

// `text` was not on the page, the steps ran (each its own render), and now it
// is — and nothing threw.
async function opens(text, ...steps) {
  expect(page()).not.toMatch(text)
  for (const step of steps) await act(async () => { await step() })
  await tick(300)
  expect(page()).toMatch(text)
  healthy()
}

async function mountDatabases(conn = CONN) {
  await mount({ tab: 'database', conn })
  await vi.waitFor(() => expect(screen.getByTitle('More actions')).toBeInTheDocument(), { timeout: 10000 })
}

describe('every tab mounts (no connection)', () => {
  const TABS = {
    learn: /Learn SQL/,
    table: /Editing database tables/,
    diagram: /Database ERD/,
    sql: /Schema Explorer/,
    qb: /Query Designer/,
    database: /Database Connections/,
  }
  for (const [tab, text] of Object.entries(TABS)) {
    it(tab, opts, async () => {
      await mount({ tab })
      expect(mainText()).toMatch(text)
      healthy()
    })
  }
})

describe('every tab mounts (connected to a database)', () => {
  const TABS = { learn: /Learn SQL/, table: /customers/, diagram: /customers/, sql: /customers/, qb: /customers/, database: /customers/ }
  for (const [tab, text] of Object.entries(TABS)) {
    it(tab, opts, async () => {
      await mount({ tab, conn: CONN })
      await vi.waitFor(() => expect(mainText()).toMatch(text), { timeout: 10000 })
      healthy()
    })
  }
})

describe('the engine-specific branches mount', () => {
  for (const [engine, conn] of Object.entries(ENGINES)) {
    for (const tab of ['database', 'sql', 'table', 'diagram']) {
      it(`${engine}: ${tab}`, opts, async () => {
        await mount({ tab, conn })
        await vi.waitFor(() => expect(mainText()).toMatch(/customers/), { timeout: 10000 })
        healthy()
      })
    }
  }
  it('mongodb: MongoDB tools', opts, async () => {
    await mountDatabases(ENGINES.mongodb)
    await opens(/MongoDB tools — mongoapp/,
      () => fireEvent.click(screen.getByTitle('More actions')),
      () => fireEvent.click(screen.getByText(/MongoDB tools \(aggregate/)))
  })
  it('redis: Redis keys & slow log', opts, async () => {
    await mountDatabases(ENGINES.redis)
    await opens(/Redis — cache/,
      () => fireEvent.click(screen.getByTitle('More actions')),
      () => fireEvent.click(screen.getByText(/Redis keys & slow log/)))
  })
})

describe('the PLC lane mounts (sidebar + properties panel)', () => {
  for (const tab of ['table', 'diagram']) {
    it(tab, opts, async () => {
      await mount({ tab })
      await opens(/PLC Heartbeat/, () => ctx.setEditorLane('plc'))
    })
  }
})

describe('every dialog in the activeModal registry mounts', () => {
  const MODALS = {
    validator: /Schema Validation & Health/,
    testdata: /Generate Test Data/,
    diff: /Schema Diff & Migration/,
    reveng: /A saved connection/,
    lp: /InfluxDB Line Protocol Preview/,
    newMeasurement: /New Measurement/,
    editMeasurement: /Edit Measurement/,
    config: /InfluxDB Configuration/,
    importCSV: /Import CSV/,
    importJSON: /Import JSON/,
    confirm: /ConfirmAre you sure\?/,
    shortcuts: /Fixed shortcuts|Shortcut set|Keyboard shortcuts/i,
    importSchema: /Import Schema/,
    aiAssistant: /AI Schema Assistant/,
    sqlImport: /A saved connection/,
    collaboration: /Team Collaboration/,
    beginnerWizard: /Quick Start Wizard/,
    features: /Search features|Feature map/i,
    workspaces: /Workspaces/,
    serverLogs: /Server log/,
    feedback: /Report a problem/,
    pgObjects: /PostgreSQL objects/,
    scriptEditor: /What a script can do|Script editor/i,
    projects: /Projects/,
  }
  for (const [name, text] of Object.entries(MODALS)) {
    it(name, opts, async () => {
      await mount({ tab: 'learn' })
      handoff.editMeasurementId = 'plc_heartbeat'
      await opens(text, () => ctx.setActiveModal(name))
      expect(ctx.activeModal).toBe(name)
    })
  }
  for (const name of ['serverLogs', 'pgObjects']) {
    it(`${name} (connected)`, opts, async () => {
      await mount({ tab: 'learn', conn: ENGINES.postgresql })
      await opens(name === 'serverLogs' ? /Server log — pgapp/ : /PostgreSQL objects — pgapp/, () => ctx.setActiveModal(name))
    })
  }
})

describe('the global overlays mount', () => {
  it('command palette (Ctrl+K)', opts, async () => {
    await mount({ tab: 'learn' })
    await opens(/Go to Table Editor/, () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true }))
  })
  it('guided tour', opts, async () => {
    await mount({ tab: 'learn' })
    await opens(/30-second tour/, () => window.dispatchEvent(new Event('bbf:start-tour')))
  })
  it('prompt host (askText)', opts, async () => {
    await mount({ tab: 'learn' })
    await opens(/Name the thing/, () => { askText({ title: 'Name the thing', defaultValue: 'x' }) })
  })
  it('toast', opts, async () => {
    await mount({ tab: 'learn' })
    await opens(/Saved to the moon/, () => ctx.toast('Saved to the moon', 'success'))
  })
  it('pending changes: Apply / Discard', opts, async () => {
    await mount({ tab: 'table', lane: 'plc' })
    await opens(/Apply changes/, () => ctx.setPendingChanges(2))
    await opens(/Discard all pending changes/, () => fireEvent.click(screen.getByText('Discard changes')))
  })
  it('tools menu (connected)', opts, async () => {
    await mount({ tab: 'learn', conn: CONN })
    await opens(/User administration/, () => fireEvent.click(screen.getByTitle('Schema tools')))
  })
})

describe('every live-database tool the toolbar launches mounts', () => {
  const ACTIONS = {
    compare: /Schema compare/,
    logical: /Logical model/,
    search: /Search all tables/,
    dictionary: /Data dictionary — shop/,
    exportSql: /Schema SQL — /,
    serverInfo: /Server info/,
    sessions: /Active sessions/,
    users: /Users & roles/,
    connections: /Database Connections/,
  }
  for (const [name, text] of Object.entries(ACTIONS)) {
    it(name, opts, async () => {
      await mountDatabases()
      await opens(text, () => ctx.requestBrowserAction(name))
    })
  }
  it('list', opts, async () => {
    await mountDatabases()
    await act(async () => ctx.requestBrowserAction('list'))
    await tick(300)
    expect(document.querySelectorAll('[class*="tableCard"]')).toHaveLength(2)
    healthy()
  })
})

describe("every dialog and pane in the Databases tab's More menu mounts", () => {
  const ITEMS = {
    'Ask AI to write SQL': /Ask AI/,
    'Schema advisor': /Schema Advisor/,
    'Detect drift vs model': /Drift: live DB vs model/,
    'Export schema SQL': /Schema SQL — /,
    'Copy tables to another connection': /Copy tables to another connection/,
    'Generate test data (whole schema)': /Generate test data for the whole schema/,
    'Data dictionary': /Data dictionary — shop/,
    'Stored dumps and restore': /Stored dumps and restore/,
    'Database encryption': /Database encryption/,
    'Session monitor': /Active sessions/,
    'Blocking & performance': /Blocking & performance/,
    'User administration': /Users & roles/,
    'Database users & privileges': /Database users & privileges/,
    'Server info': /Server info/,
    'Views, routines & sequences': /Views, routines & sequences/,
    'Search in tables': /Search all tables/,
    'Compare schemas': /Schema compare/,
  }
  for (const [label, text] of Object.entries(ITEMS)) {
    it(label, opts, async () => {
      await mountDatabases()
      await opens(text,
        () => fireEvent.click(screen.getByTitle('More actions')),
        () => fireEvent.click(within(document.querySelector('[class*="moreMenu"]')).getByText(label)))
    })
  }
  it('Dashboard view', opts, async () => {
    await mountDatabases()
    await opens(/Server health/, () => fireEvent.click(screen.getByTitle('Live server health + pinned query panels')))
  })
})

describe("every dialog in the schema tree's context menu mounts", () => {
  const ITEMS = {
    'View data': /Linus/,
    'Truncate…': /Truncate/,
    'Duplicate…': /Duplicate/,
    'Rename…': /Rename/,
    'Drop…': /Drop/,
  }
  for (const [label, text] of Object.entries(ITEMS)) {
    it(label, opts, async () => {
      await mountDatabases()
      const tree = document.querySelector('[class*="treePane"]')
      await opens(text,
        () => fireEvent.contextMenu(within(tree).getByText('customers')),
        () => fireEvent.click(screen.getByText(label)))
    })
  }
})

// ── Second level: the dialogs and panes that live inside the views ──────────

async function openDataGrid() {
  await mountDatabases()
  const tree = document.querySelector('[class*="treePane"]')
  await act(async () => { fireEvent.contextMenu(within(tree).getByText('customers')) })
  await act(async () => { fireEvent.click(screen.getByText('View data')) })
  await vi.waitFor(() => expect(page()).toMatch(/Linus/), { timeout: 10000 })
  healthy()
}

describe('the data grid and every dialog it opens mount', () => {
  it('grid rows', opts, openDataGrid)
  const TOOLS = {
    'Import rows from CSV/JSON into this table': /CSV|JSON/,
    "Copy this table's rows to another database": /archive/,
    'Generate mock/test data into this table': /mock|Mock|Generate/,
    'Compare & sync this table against another': /Compare|compare/,
    'One record at a time, in a form': /1 of 2|1 \/ 2|Record/,
  }
  for (const [title, text] of Object.entries(TOOLS)) {
    it(title, opts, async () => {
      await openDataGrid()
      await act(async () => { fireEvent.click(screen.getByTitle(title)) })
      await tick(300)
      expect(page()).toMatch(text)
      healthy()
    })
  }
})

describe('the SQL editor and every dialog it opens mount', () => {
  async function editor({ run = false } = {}) {
    localStorage.setItem('bbf_sql_tabs_7', JSON.stringify(['SELECT * FROM customers']))
    await mount({ tab: 'sql', conn: CONN })
    await vi.waitFor(() => expect(mainText()).toMatch(/customers/), { timeout: 10000 })
    if (run) {
      await act(async () => { fireEvent.click(screen.getByTitle(/^Run the whole editor/)) })
      await vi.waitFor(() => expect(mainText()).toMatch(/Linus/), { timeout: 10000 })
    }
    healthy()
  }
  it('runs a query and shows its rows', opts, () => editor({ run: true }))
  it('chart', opts, async () => {
    await editor({ run: true })
    const chip = [...document.querySelectorAll('[class*="tabChip"]')].find((b) => /Chart/i.test(b.textContent))
    expect(chip).toBeTruthy()
    await act(async () => { fireEvent.click(chip) })
    await tick(300)
    healthy()
  })
  it('printable report', opts, async () => {
    await editor({ run: true })
    await opens(/Report generator/, () => fireEvent.click(screen.getByTitle('Printable report')))
  })
  const TOOLS = {
    'See this script at any commit, compare it with the editor, or restore it': /commit|Git/i,
    'Explain this SQL in plain English (AI)': /Explain/,
    'Insert a snippet': /snippet/i,
    'Search history across all connections': /history/i,
    'Show the query execution plan': /plan|Plan/,
    'Actual plan: RUNS the query and reports measured rows and timings, not estimates': /plan|Plan/,
    'Run every statement in the editor as a script': /Linus/,
    'Every statement error this session': /error/i,
    'Function reference for this engine': /function/i,
    'Step through this script inside a transaction that rolls back unless you commit': /Debug/,
    'Find and replace — inside the selection when there is one. Also moves lines and statements.': /Find/,
    'Saved scripts': /Scripts/,
    'New query tab': /Query 2/,
  }
  for (const [title, text] of Object.entries(TOOLS)) {
    it(title, opts, async () => {
      await editor()
      await act(async () => { fireEvent.click(screen.getByTitle(title)) })
      await tick(300)
      expect(page()).toMatch(text)
      healthy()
    })
  }
})

describe('the Table Editor (database lane) sub-views mount', () => {
  async function editor() {
    await mount({ tab: 'table', conn: CONN })
    await vi.waitFor(() => expect(mainText()).toMatch(/customers/), { timeout: 10000 })
  }
  for (const label of ['Info', 'Commands', 'Guide']) {
    it(label, opts, async () => {
      await editor()
      const before = mainText()
      await act(async () => { fireEvent.click(within(document.querySelector('main')).getByRole('button', { name: label })) })
      await tick(300)
      expect(mainText()).not.toBe(before)
      healthy()
    })
  }
  it('All columns', opts, async () => {
    await editor()
    await opens(/Shown: 4 of 4 columns/, () => fireEvent.click(screen.getByRole('button', { name: 'All columns' })))
  })
  it('browse rows', opts, async () => {
    await editor()
    await opens(/Linus/, () => fireEvent.click(screen.getByTitle(/^Browse customers rows/)))
  })
})

describe('the live ERD dialogs mount', () => {
  async function erd() {
    await mount({ tab: 'diagram', conn: CONN })
    await vi.waitFor(() => expect(screen.getByTitle('Create a new table (CREATE TABLE)')).toBeInTheDocument(), { timeout: 10000 })
  }
  it('New table', opts, async () => {
    await erd()
    await opens(/new_table/, () => fireEvent.click(screen.getByTitle('Create a new table (CREATE TABLE)')))
  })
  it('Relationship', opts, async () => {
    await erd()
    await act(async () => { fireEvent.click(screen.getByTitle(/Add a virtual \(logical\) relationship/)) })
    await tick(300)
    healthy()
  })
})

describe('the connection manager dialogs mount', () => {
  async function manager() {
    await mount({ tab: 'database' })
    await vi.waitFor(() => expect(mainText()).toMatch(/\d+ connections/), { timeout: 10000 })
  }
  it('Find servers…', opts, async () => {
    await manager()
    await opens(/Find database servers/, () => fireEvent.click(screen.getByTitle('Find database servers on your network or this computer')))
  })
  it('Sync…', opts, async () => {
    await manager()
    await opens(/Sync between computers/, () => fireEvent.click(screen.getByTitle(/^Sync snippets, bookmarks/)))
  })
  it('Cloud…', opts, async () => {
    await manager()
    await opens(/AWS|Azure/, () => fireEvent.click(screen.getByTitle('List managed databases in AWS, Google Cloud or Azure')))
  })
  it('Export…', opts, async () => {
    await manager()
    await act(async () => { fireEvent.click(screen.getByTitle('Save the connection list to a file')) })
    await tick(300)
    healthy()
  })
  it('Import…', opts, async () => {
    await manager()
    await act(async () => { fireEvent.click(screen.getByTitle('Add connections from an exported file')) })
    await tick(300)
    healthy()
  })
  // The form re-renders per engine (file path vs host, JDBC driver, ODBC DSN,
  // cloud auth…). Walk every engine the select offers.
  it('the new-connection form, for every engine', { timeout: 120000 }, async () => {
    await manager()
    await act(async () => { fireEvent.click(screen.getByText('New connection', { selector: 'button' })) })
    const select = [...document.querySelectorAll('select')].find((s) => s.querySelector('optgroup'))
    expect(select).toBeTruthy()
    const types = [...select.options].map((o) => o.value)
    expect(types.length).toBeGreaterThan(100)
    for (const t of types) {
      await act(async () => { fireEvent.change(select, { target: { value: t } }) })
      expect(page(), `engine ${t}`).not.toMatch(/Something went wrong/)
    }
    healthy()
  })
  it('JDBC driver manager', opts, async () => {
    await manager()
    await act(async () => { fireEvent.click(screen.getByText('New connection', { selector: 'button' })) })
    const select = [...document.querySelectorAll('select')].find((s) => s.querySelector('optgroup'))
    await act(async () => { fireEvent.change(select, { target: { value: 'jdbc' } }) })
    await opens(/JDBC drivers/, () => fireEvent.click(screen.getByText(/Browse & install drivers/)))
  })
})

describe('every Learn pane mounts', () => {
  for (const label of ['Practice on your data', 'Cheat sheet', 'User guide', 'Review', 'Achievements']) {
    it(label, opts, async () => {
      await mount({ tab: 'learn' })
      const before = mainText()
      const item = [...document.querySelectorAll('[class*="railItemText"]')].find((n) => n.textContent.startsWith(label))
      expect(item, label).toBeTruthy()
      await act(async () => { fireEvent.click(item) })
      await tick(300)
      expect(mainText()).not.toBe(before)
      healthy()
    })
  }
  it('Explain (AI) on a lesson', opts, async () => {
    await mount({ tab: 'learn' })
    await act(async () => { fireEvent.click(screen.getByText('Explain (AI)')) })
    await tick(300)
    healthy()
  })
  // Lessons, quizzes, concepts and walkthroughs each render their own content.
  it('every lesson, quiz, concept and walkthrough', { timeout: 120000 }, async () => {
    await mount({ tab: 'learn' })
    const items = [...document.querySelectorAll('[class*="railItemText"]')]
    expect(items.length).toBeGreaterThan(80)
    for (const [i, item] of items.entries()) {
      const label = `${i}: ${item.textContent}`
      await act(async () => { fireEvent.click(item) })
      expect(page(), label).not.toMatch(/Something went wrong/)
      expect(errors, label).toEqual([])
    }
  })
})

describe('the query builder modes mount', () => {
  it('SQL: add a table, then every statement type', opts, async () => {
    await mount({ tab: 'qb', conn: CONN })
    await vi.waitFor(() => expect(screen.getByTitle('Add main.customers to the query')).toBeInTheDocument(), { timeout: 10000 })
    await act(async () => { fireEvent.click(screen.getByTitle('Add main.customers to the query')) })
    expect(screen.getByLabelText(/^Remove customers/)).toBeInTheDocument()
    for (const m of ['INSERT', 'UPDATE', 'DELETE', 'SELECT']) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: m })) })
      expect(page(), m).not.toMatch(/Something went wrong/)
    }
    healthy()
  })
  it('PLC model', opts, async () => {
    await mount({ tab: 'qb', conn: CONN })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'PLC model (InfluxDB)' })) })
    await tick(300)
    expect(mainText()).toMatch(/PLC Heartbeat/)
    healthy()
  })
})

describe('"Open PLC model" from each tab that offers it mounts', () => {
  for (const tab of ['table', 'diagram']) {
    it(tab, opts, async () => {
      await mount({ tab })
      await opens(/Bit-packed I\/O/, () => fireEvent.click(screen.getByRole('button', { name: /Open PLC model/ })))
      expect(ctx.editorLane).toBe('plc')
    })
  }
})

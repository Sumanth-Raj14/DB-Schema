import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

// The Databases tab MOUNTED, with and without an open connection. Both views
// once shipped dead behind a green gate: a hook's dependency array named a
// const declared further down ("Cannot access 'activeConn' before
// initialization", and the same for `form` in ConnectionManager), which throws
// on every render. Nothing here asserts much beyond "it rendered and fetched"
// — that is the point: a view that throws cannot get that far.

const ctx = {
  activeConnection: null,
  toast: vi.fn(),
  setActiveModal: vi.fn(),
  setActiveConnection: vi.fn(),
  setActiveTab: vi.fn(),
  measurements: [],
  rows: [],
}
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))

// Every api method resolves; the ones these views read get real shapes.
vi.mock('../../src/utils/api', () => {
  const known = {
    getConnections: vi.fn(async () => ({ connections: [{ id: 7, name: 'shop', type: 'sqlite', filepath: '/tmp/shop.db' }] })),
    listDatabases: vi.fn(async () => ({ success: true, databases: [] })),
    listVirtualFks: vi.fn(async () => ({ success: true, vfks: [] })),
    introspectSchema: vi.fn(async () => ({
      success: true,
      database: 'main',
      level: 'full', // as the server marks a whole read
      tables: [{
        name: 'orders', schema: 'main', type: 'table', primaryKey: ['id'], foreignKeys: [],
        columns: [{ name: 'id', type: 'INTEGER', nullable: false, isPk: true, ordinal: 0 }],
      }],
    })),
  }
  const api = new Proxy(known, {
    get: (t, k) => (k in t ? t[k] : (t[k] = vi.fn(async () => ({ success: true })))),
  })
  return { api, default: api }
})
import { api } from '../../src/utils/api'
import DatabaseBrowser from '../../src/components/DatabaseBrowser.jsx'

// React Flow and CodeMirror measure the page; jsdom has neither API.
beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  localStorage.clear()
  ctx.activeConnection = null
})
afterEach(cleanup)

describe('the Databases tab mounts', () => {
  it('with no connection open: the connection list (ConnectionManager) renders and loads', async () => {
    render(<DatabaseBrowser />)
    expect(await screen.findByText('shop')).toBeInTheDocument()
    expect(api.getConnections).toHaveBeenCalled()
  })

  it('with a connection open: introspects it and reads its virtual links', async () => {
    ctx.activeConnection = { id: 7, name: 'shop', type: 'sqlite', filepath: '/tmp/shop.db' }
    render(<DatabaseBrowser />)
    expect(await screen.findAllByText('shop')).not.toHaveLength(0)
    await vi.waitFor(() => expect(api.introspectSchema).toHaveBeenCalled())
    await vi.waitFor(() => expect(api.listVirtualFks).toHaveBeenCalledWith(7, ''))
  })

  it('opens on the list, and a table whose columns are not read yet does not break it', async () => {
    // A big database answers with names only: the schema is left to be read.
    api.introspectSchema.mockResolvedValueOnce({
      success: true, database: 'main', level: 'names', schemaStatus: [{ name: 'main', loaded: false, tableCount: 1 }],
      tables: [{ name: 'later', schema: 'main', type: 'table', primaryKey: [], foreignKeys: [], columns: null }],
    })
    ctx.activeConnection = { id: 8, name: 'shop', type: 'sqlite', filepath: '/tmp/big.db' }
    render(<DatabaseBrowser />)
    expect((await screen.findAllByText('later')).length).toBeGreaterThan(0)
    expect(screen.queryByText(/encountered an unexpected error/)).toBeNull()
    expect(document.querySelector('.react-flow')).toBeNull()
    fireEvent.click(screen.getAllByText('later').at(-1))
    await vi.waitFor(() => expect(api.introspectSchema).toHaveBeenCalledWith(8, undefined, { schemas: ['main'] }))
  })

  it.each([['compare', 'Schema compare'], ['exportSql', null]])('a %s asked for from another tab opens once the schema is there', async (name, dialog) => {
    ctx.activeConnection = { id: 7, name: 'shop', type: 'sqlite', filepath: '/tmp/shop.db' }
    ctx.browserAction = { name, at: 1 }
    ctx.setBrowserAction = vi.fn(() => { ctx.browserAction = null })
    render(<DatabaseBrowser />)
    // The compare window is a dialog; the SQL preview is known by its title.
    expect(dialog ? await screen.findByRole('dialog', { name: dialog }) : await screen.findByText(/Schema SQL —/)).toBeInTheDocument()
    delete ctx.browserAction
    delete ctx.setBrowserAction
  })
})

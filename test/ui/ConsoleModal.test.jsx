import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

const ctx = { toast: vi.fn(), setActiveModal: vi.fn(), setActiveConnection: vi.fn(), setActiveTab: vi.fn(), measurements: [], rows: [] }
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))
vi.mock('../../src/utils/api', () => {
  const known = {
    getConnections: vi.fn(async () => ({ connections: [] })),
    listDatabases: vi.fn(async () => ({ success: true, databases: [] })),
    listVirtualFks: vi.fn(async () => ({ success: true, vfks: [] })),
    introspectSchema: vi.fn(async () => ({ success: true, database: 'shop', level: 'full', tables: [] })),
  }
  const api = new Proxy(known, { get: (t, k) => (k in t ? t[k] : (t[k] = vi.fn(async () => ({ success: true })))) })
  return { api, default: api }
})
import { api } from '../../src/utils/api'
import DatabaseBrowser from '../../src/components/DatabaseBrowser.jsx'
import ConsoleModal from '../../src/components/ConsoleModal.jsx'

const connection = { id: 4, name: 'shop', type: 'postgresql', host: '127.0.0.1', database: 'shop' }
beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  localStorage.clear()
  ctx.activeConnection = connection
  api.openConsole.mockReset()
  api.consoleInput.mockClear()
})
afterEach(cleanup)

describe('the command-line console window', () => {
  it('is reached from the More menu of a connection the server offers it for', async () => {
    api.connectionTools.mockResolvedValue({ success: true, console: { program: 'psql', allowed: false, writes: true } })
    render(<DatabaseBrowser />)
    await vi.waitFor(() => expect(api.connectionTools).toHaveBeenCalledWith(4))
    fireEvent.click(await screen.findByTitle('More actions'))
    fireEvent.click(await screen.findByRole('button', { name: /Command-line console \(psql\)/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Command-line console' })
    expect(dialog.textContent).toMatch(/does not obey the read-only protections/)
    expect(api.openConsole).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Allow the console for this connection' }))
    await vi.waitFor(() => expect(api.openConsole).toHaveBeenCalled())
    expect(api.consoleAllow).toHaveBeenCalledWith(4, true)
  })

  it('is not in the menu where the server offers none', async () => {
    api.connectionTools.mockResolvedValue({ success: true, console: null })
    render(<DatabaseBrowser />)
    // This database has no tables, so the console is the only thing that would open a menu.
    await screen.findByText(/No tables in the visible schemas/)
    expect(screen.queryByTitle('More actions')).toBeNull()
  })

  it('sends what is typed, shows what comes back, and ends the program when closed', async () => {
    let signal
    api.openConsole.mockImplementation((id, opts) => {
      signal = opts.signal
      opts.onEvents([{ type: 'ready', id: 's1' }, { type: 'output', text: 'hello from psql\n' }])
      return new Promise(() => {})
    })
    const view = render(<ConsoleModal connection={connection} info={{ program: 'psql', allowed: true, writes: true }} onClose={() => {}} />)
    const command = await screen.findByLabelText('Command')
    fireEvent.change(command, { target: { value: '\\dt' } })
    fireEvent.keyDown(command, { key: 'Enter' })
    await vi.waitFor(() => expect(api.consoleInput).toHaveBeenCalledWith(4, 's1', '\\dt'))
    expect(screen.getByLabelText('Program output').textContent).toBe('hello from psql\n> \\dt\n')
    view.unmount()
    expect(signal.aborted).toBe(true)
  })

  it('starts nothing while the app is read-only, and says how to change that', () => {
    render(<ConsoleModal connection={connection} info={{ program: 'mysql', allowed: true, writes: false }} onClose={() => {}} />)
    expect(screen.getByRole('alert').textContent).toMatch(/ALLOW_DB_WRITES=1/)
    expect(api.openConsole).not.toHaveBeenCalled()
  })
})

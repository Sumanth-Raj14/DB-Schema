import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: {
    tableOp: vi.fn(),
    listDumps: vi.fn(), readDump: vi.fn(), restoreDump: vi.fn(),
    listDbRoles: vi.fn(), listDbGrants: vi.fn(), previewRoleSql: vi.fn(), createDbRole: vi.fn(),
    executeQuery: vi.fn(), objectDependencies: vi.fn(), bulkInsert: vi.fn(), applyMigration: vi.fn(),
    getConnections: vi.fn(() => Promise.resolve({ connections: [] })),
  },
}))
import { api } from '../../src/utils/api'
import { registerPromptHost } from '../../src/utils/dialogs'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'
import TableOpsModal from '../../src/components/TableOpsModal.jsx'
import RestoreModal from '../../src/components/RestoreModal.jsx'
import DbRolesModal from '../../src/components/DbRolesModal.jsx'
import ObjectEditorModal from '../../src/components/ObjectEditorModal.jsx'
import SnippetPicker from '../../src/components/SnippetPicker.jsx'
import EditTableModal from '../../src/components/EditTableModal.jsx'
import SchemaSeedPanel from '../../src/components/SchemaSeedPanel.jsx'

let asked
let answer
let unregister
beforeEach(() => {
  vi.resetAllMocks()
  asked = []
  answer = null
  unregister = registerPromptHost((r) => { asked.push(r); r.resolve(answer) })
})
afterEach(() => { cleanup(); unregister() })

/** A call that stays in flight until the test ends it. */
function held(mock) {
  let end
  let fail
  mock.mockImplementation(() => new Promise((resolve, reject) => { end = resolve; fail = reject }))
  return { end: (v) => act(async () => end(v)), fail: (e) => act(async () => fail(e)) }
}
const backdropOf = (view) => view.container.firstChild
const button = (name) => screen.getByRole('button', { name })
/** Text selected inside a window and let go outside it: the click lands on the backdrop. */
function dragOut(view, from) {
  fireEvent.mouseDown(from)
  fireEvent.click(backdropOf(view))
}
/** Backdrop, X and Cancel, while something runs: none of them closes the window. */
function tryToClose(view, onClose) {
  fireEvent.mouseDown(backdropOf(view))
  fireEvent.click(backdropOf(view))
  fireEvent.click(button('Close'))
  const cancel = screen.queryByRole('button', { name: 'Cancel' })
  if (cancel) fireEvent.click(cancel)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
}

const prod = { id: 3, name: 'shop', type: 'postgresql', environment: 'production' }
const dev = { id: 3, name: 'shop', type: 'postgresql' }

describe('drop / truncate', () => {
  const open = (connection = dev) => {
    const onClose = vi.fn()
    const view = render(<TableOpsModal request={{ schema: 'public', table: 'orders', op: 'drop' }} connection={connection} onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('Confirm table name'), { target: { value: 'orders' } })
    return { view, onClose }
  }

  it('cannot be closed while it runs, and can afterwards', async () => {
    const call = held(api.tableOp)
    const { view, onClose } = open()
    fireEvent.click(button('Drop'))
    await waitFor(() => expect(api.tableOp).toHaveBeenCalled())
    tryToClose(view, onClose)
    await call.end({ success: false, error: 'table is in use' })
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('on production asks first; cancelled or unknown connection, nothing is sent', async () => {
    open(prod)
    fireEvent.click(button('Drop'))
    await waitFor(() => expect(asked).toHaveLength(1))
    await waitFor(() => expect(button('Drop')).toBeEnabled())
    expect(api.tableOp).not.toHaveBeenCalled()
    cleanup()
    open(null)
    fireEvent.click(button('Drop'))
    await act(async () => {})
    expect(api.tableOp).not.toHaveBeenCalled()
  })

  it('on production runs once the connection name is typed', async () => {
    api.tableOp.mockResolvedValue({ success: true, statements: [] })
    answer = 'shop'
    open(prod)
    fireEvent.click(button('Drop'))
    await waitFor(() => expect(api.tableOp).toHaveBeenCalledTimes(1))
    expect(asked[0].confirmWord).toBe('shop')
  })
})

describe('restore', () => {
  const open = async (connection = dev) => {
    api.listDumps.mockResolvedValue({ success: true, dumps: [{ id: 9, name: 'nightly.sql', created_at: '2026-12-01 10:00:00', bytes: 10 }] })
    api.readDump.mockResolvedValue({ success: true, sql: 'CREATE TABLE a (x); CREATE TABLE b (y);' })
    const onClose = vi.fn()
    const view = render(<RestoreModal open connection={connection} onClose={onClose} />)
    fireEvent.click(await screen.findByRole('button', { name: /^nightly\.sql/ }))
    await screen.findByText(/statements/)
    fireEvent.change(screen.getByLabelText('Confirm connection name'), { target: { value: 'shop' } })
    return { view, onClose }
  }

  it('cannot be closed while it runs, and forgets the typed name afterwards', async () => {
    const call = held(api.restoreDump)
    const { view, onClose } = await open()
    fireEvent.click(button('Restore'))
    await waitFor(() => expect(api.restoreDump).toHaveBeenCalled())
    tryToClose(view, onClose)
    await call.end({ success: true, ran: 2, statements: 2, ms: 1 })
    expect(screen.getByLabelText('Confirm connection name')).toHaveValue('')
    expect(button('Restore')).toBeDisabled()
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('forgets the typed name after a failed run too', async () => {
    api.restoreDump.mockRejectedValue(new Error('gone'))
    await open()
    fireEvent.click(button('Restore'))
    await waitFor(() => expect(screen.getByLabelText('Confirm connection name')).toHaveValue(''))
  })

  it('on production asks before it restores', async () => {
    await open(prod)
    fireEvent.click(button('Restore'))
    await waitFor(() => expect(asked).toHaveLength(1))
    await act(async () => {})
    expect(api.restoreDump).not.toHaveBeenCalled()
  })
})

describe('database users', () => {
  it('cannot be closed while a statement runs', async () => {
    api.listDbRoles.mockResolvedValue({ success: true, kind: 'postgres', roles: [], privileges: {} })
    api.previewRoleSql.mockResolvedValue({ success: true, sql: 'CREATE ROLE "bo"' })
    const call = held(api.createDbRole)
    const onClose = vi.fn()
    const view = render(<DbRolesModal open connection={dev} onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('New account name'), { target: { value: 'bo' } })
    fireEvent.click(button('Review statement'))
    fireEvent.click(await screen.findByRole('button', { name: 'Run it' }))
    fireEvent.mouseDown(backdropOf(view))
    fireEvent.click(backdropOf(view))
    fireEvent.click(button('Close'))
    expect(onClose).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(api.createDbRole).toHaveBeenCalled())
    await call.end({ success: false, error: 'no' })
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('object editor', () => {
  it('cannot be closed while the statements run', async () => {
    const call = held(api.executeQuery)
    const onClose = vi.fn()
    const view = render(<ObjectEditorModal open connection={dev} schema={{ tables: [] }} onClose={onClose} />)
    fireEvent.click(button('view'))
    fireEvent.change(screen.getByLabelText('Object name'), { target: { value: 'v' } })
    fireEvent.click(button('Review changes'))
    fireEvent.click(button(/^Run \d+ statement/))
    fireEvent.mouseDown(backdropOf(view))
    fireEvent.click(backdropOf(view))
    fireEvent.click(button('Close'))
    expect(onClose).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(api.executeQuery).toHaveBeenCalled())
    await call.end({ success: false, error: 'no' })
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('a request that never answers', () => {
  it('in the object editor is reported, with what had already run', async () => {
    api.executeQuery.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('connection lost'))
    const toast = vi.fn()
    render(<ObjectEditorModal open connection={{ id: 3, name: 'file', type: 'sqlite' }} schema={{ tables: [] }} onClose={() => {}} toast={toast} />)
    fireEvent.click(button('view'))
    fireEvent.change(screen.getByLabelText('Object name'), { target: { value: 'v' } })
    fireEvent.click(button('Review changes'))
    await act(async () => { fireEvent.click(button('Run 2 statements')) })
    expect(toast).toHaveBeenCalledWith('connection lost', 'error')
    expect(document.body.textContent).toMatch(/ok — DROP VIEW/)
    expect(document.body.textContent).toMatch(/failed — CREATE VIEW[\s\S]*connection lost/)
  })
})

describe('text selected inside and released outside', () => {
  it('does not close the snippet picker', () => {
    const onClose = vi.fn()
    const view = render(<SnippetPicker onClose={onClose} onInsert={() => {}} />)
    dragOut(view, screen.getByLabelText('Search snippets'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(backdropOf(view))
    fireEvent.click(backdropOf(view))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  const table = { name: 'parts', columns: [{ name: 'id', type: 'integer' }] }

  it('does not close the table editor, and nor does anything while it applies', async () => {
    const call = held(api.applyMigration)
    const onClose = vi.fn()
    const toast = vi.fn()
    const view = render(<EditTableModal create table={table} dialect="postgresql" connectionId={3} onClose={onClose} toast={toast} />)
    dragOut(view, screen.getByDisplayValue('parts'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(button('Apply'))
    fireEvent.click(button('Confirm apply'))
    await act(async () => {})   // the connection is looked up before anything is sent
    tryToClose(view, onClose)
    // A request that throws must not leave the window stuck, or the failure unsaid.
    await call.fail(new Error('connection reset'))
    expect(toast).toHaveBeenCalledWith('connection reset', 'error')
    fireEvent.click(button('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('whole-schema test data on production', () => {
  const model = buildRelationalSchema({
    tables: [{
      schema: 'public', name: 'customers', type: 'TABLE', columns: [{ name: 'email', type: 'text', nullable: false }],
      primaryKey: [], foreignKeys: [], indices: [],
    }],
  }, { engine: 'postgres' })

  it('asks before it inserts', async () => {
    api.bulkInsert.mockResolvedValue({ success: true, inserted: 10 })
    render(<SchemaSeedPanel connection={prod} model={model} onClose={() => {}} />)
    fireEvent.click(button('Generate and insert'))
    await waitFor(() => expect(asked).toHaveLength(1))
    await waitFor(() => expect(button('Generate and insert')).toBeEnabled())
    expect(api.bulkInsert).not.toHaveBeenCalled()
    answer = 'shop'
    fireEvent.click(button('Generate and insert'))
    await waitFor(() => expect(api.bulkInsert).toHaveBeenCalledTimes(1))
  })
})

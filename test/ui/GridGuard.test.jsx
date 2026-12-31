import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn(), updateRow: vi.fn(), deleteRow: vi.fn(), txnBegin: vi.fn(), txnEnd: vi.fn(), bulkInsert: vi.fn(), transferData: vi.fn(), listDatabases: vi.fn(), introspectSchema: vi.fn() } }))
vi.mock('../../src/utils/relationalModel', async (orig) => ({ ...await orig(), buildRelationalSchema: () => ({}), allTables: () => [{ kind: 'table', schema: 'main', name: 'copy', columns: [{ name: 'id' }] }] }))
import { api } from '../../src/utils/api'
import { registerPromptHost } from '../../src/utils/dialogs.js'
import { FormSession } from '../../src/utils/formSession.js'
import PromptHost from '../../src/components/PromptHost.jsx'
import DataModal from '../../src/components/DataModal.jsx'
import DataTransferModal from '../../src/components/DataTransferModal.jsx'

const columns = ['id', 'customer'].map((name, i) => ({ name, type: i ? 'text' : 'integer', nullable: !!i, isPk: !i, ordinal: i }))
const table = { name: 'orders', schema: 'public', columns, primaryKey: ['id'], foreignKeys: [] }
const live = [{ id: 1, name: 'live', type: 'postgres', environment: 'production' }]

beforeEach(() => {
  localStorage.clear()
  Object.values(api).forEach((f) => f.mockReset().mockResolvedValue({ success: true }))
  api.fetchRows.mockResolvedValue({ success: true, rows: [{ id: 1, customer: 'Ada' }, { id: 2, customer: 'Lin' }], fields: ['id', 'customer'], total: 2 })
  api.txnBegin.mockResolvedValue({ success: true, sessionId: 's1' })
})
afterEach(cleanup)

async function open(extra = {}) {
  const onClose = vi.fn()
  render(<><PromptHost /><DataModal table={table} engine="postgres" connectionId={1} onClose={onClose} toast={vi.fn()} {...extra} /></>)
  await screen.findByText('Ada')
  expect(api.fetchRows.mock.calls[0][1]).toMatchObject({ orderBy: 'id', orderDir: 'ASC', tieBreak: ['id'] })
  return onClose
}
const escape = () => fireEvent.keyDown(document.body, { key: 'Escape' })
const prompt = (name) => screen.queryByRole('dialog', { name })
function edit(from, to) {
  fireEvent.doubleClick(screen.getByText(from, { selector: 'span' }).closest('td'))
  const input = screen.getByDisplayValue(from)
  fireEvent.change(input, { target: { value: to } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
const answer = (name) => {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value: 'live' } })
  fireEvent.click(screen.getByRole('button', { name: /proceed/i }))
}
const cancel = () => fireEvent.click(within(document.querySelector('[aria-modal="true"]')).getByRole('button', { name: 'Cancel' }))

describe('Closing the data grid', () => {
  it('Escape in a window opened from it closes that window only', async () => {
    const onClose = await open()
    fireEvent.click(screen.getByTitle(/^Import rows from/))
    expect(screen.getByText('Import data')).toBeTruthy()
    escape()
    await waitFor(() => expect(screen.queryByText('Import data')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    escape()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('asks before throwing away uncommitted changes, by any way out', async () => {
    const onClose = await open()
    fireEvent.click(screen.getByTitle(/^Manual-commit mode/))
    await screen.findByText(/TXN · 0 pending/)
    edit('Ada', 'Eve')
    await screen.findByText(/TXN · 1 pending/)
    const ways = [() => fireEvent.click(screen.getByTitle('Close (Esc)')), escape, () => {
      const outside = screen.getByRole('dialog', { name: /^Data —/ }).parentElement
      fireEvent.mouseDown(outside); fireEvent.click(outside)
    }]
    for (const way of ways) {
      way()
      await waitFor(() => expect(prompt('Discard uncommitted changes?')).toBeTruthy())
      escape()                                   // closes the question, and only the question
      await waitFor(() => expect(prompt('Discard uncommitted changes?')).toBeNull())
      expect(onClose).not.toHaveBeenCalled()
    }
    ways[0]()
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('Escape drops a row being added before it closes the grid', async () => {
    Element.prototype.scrollTo ||= () => {}   // jsdom has none; adding a row scrolls to the top
    const onClose = await open()
    fireEvent.click(screen.getByTitle(/^Insert a new r/))
    expect(screen.getByTitle('Save new row')).toBeTruthy()
    escape()
    await waitFor(() => expect(screen.queryByTitle('Save new row')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    escape()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('does not ask when nothing is pending', async () => {
    const onClose = await open()
    fireEvent.click(screen.getByTitle('Close (Esc)'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

describe('A production connection', () => {
  const title = '"live" is marked PRODUCTION'

  it('asks for its name once for cell edits, and again for each delete', async () => {
    await open({ connections: live })
    edit('Ada', 'Eve')
    await waitFor(() => expect(prompt(title)).toBeTruthy())
    cancel()
    await waitFor(() => expect(prompt(title)).toBeNull())
    expect(api.updateRow).not.toHaveBeenCalled()
    expect(screen.getByText('Ada', { selector: 'span' })).toBeTruthy()
    edit('Ada', 'Eve'); await waitFor(() => expect(prompt(title)).toBeTruthy()); answer(title)
    await waitFor(() => expect(api.updateRow).toHaveBeenCalledTimes(1))
    edit('Lin', 'Lu')
    await waitFor(() => expect(api.updateRow).toHaveBeenCalledTimes(2))
    expect(prompt(title)).toBeNull()
    fireEvent.click(screen.getAllByTitle('Delete row')[0])
    fireEvent.click(screen.getByTitle('Confirm delete'))
    await waitFor(() => expect(prompt(title)).toBeTruthy())
    cancel()
    await waitFor(() => expect(prompt(title)).toBeNull())
    expect(api.deleteRow).not.toHaveBeenCalled()
  })

  it('asks before an import', async () => {
    await open({ connections: live })
    fireEvent.click(screen.getByTitle(/^Import rows from/))
    fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['id,customer\n3,Zed\n'], 'a.csv')] } })
    fireEvent.click(await screen.findByRole('button', { name: /^Import 1 rows/ }))
    await waitFor(() => expect(prompt(title)).toBeTruthy())
    cancel()
    await waitFor(() => expect(prompt(title)).toBeNull())
    expect(api.bulkInsert).not.toHaveBeenCalled()
  })

  it('asks before copying rows into it', async () => {
    api.listDatabases.mockResolvedValue({ success: true, databases: ['d'], current: 'd' })
    render(<><PromptHost /><DataTransferModal connections={live} sourceConnectionId={1} sourceTable={table} sourceColumns={columns} onClose={() => {}} toast={vi.fn()} /></>)
    const pick = await screen.findByRole('option', { name: /copy/ })
    fireEvent.change(pick.closest('select'), { target: { value: pick.value } })
    fireEvent.click(screen.getByRole('button', { name: /transfer|copy rows/i }))
    await waitFor(() => expect(prompt(title)).toBeTruthy())
    cancel()
    await waitFor(() => expect(prompt(title)).toBeNull())
    expect(api.transferData).not.toHaveBeenCalled()
  })

  const transfer = () => render(<DataTransferModal connections={live} sourceConnectionId={1} sourceTable={table} sourceColumns={columns} onClose={() => {}} toast={vi.fn()} />)

  it('reads the target tables once the database is known, so a picked table stays picked', async () => {
    let arrive
    api.listDatabases.mockReturnValue(new Promise((r) => { arrive = r }))
    transfer()
    await act(async () => {})
    expect(api.introspectSchema).not.toHaveBeenCalled()
    await act(async () => arrive({ success: true, databases: ['d'], current: 'd' }))
    await screen.findByRole('option', { name: /copy/ })
    expect(api.introspectSchema.mock.calls).toEqual([['1', 'd']])
  })

  it('ignores the tables of a database that was left before they arrived', async () => {
    let late
    api.listDatabases.mockResolvedValue({ success: true, databases: [], current: 'a' })
    api.introspectSchema.mockReturnValueOnce(new Promise((r) => { late = r }))
    transfer()
    await waitFor(() => expect(api.introspectSchema).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByDisplayValue('a'), { target: { value: 'b' } })
    await screen.findByRole('option', { name: /copy/ })
    await act(async () => late({ success: false, error: 'from the database left behind' }))
    expect(screen.queryByText('from the database left behind')).toBeNull()
  })

  it('asks before a form saves or deletes', async () => {
    const asked = []
    const off = registerPromptHost((r) => { asked.push(r.title); r.resolve(null) })
    const form = Object.assign(Object.create(FormSession.prototype), {
      api, connections: live, draft: { customer: 'Eve' }, adding: true, source: { kind: 'table', keyColumns: ['id'] }, changed() {}, async fire() {},
    })
    Object.defineProperties(form, { dirty: { value: true }, editable: { value: true }, connection: { value: live[0] }, position: { value: 0 }, record: { value: { id: 1 } } })
    form.target = () => ({}); form.load = async () => false; form.go = async () => {}
    expect(await form.save()).toBe(false)
    form.adding = false
    expect(await form.remove()).toBe(false)
    off()
    expect(asked).toEqual([title, title])
  })
})

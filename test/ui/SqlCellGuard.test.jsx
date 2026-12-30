import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react'
import { EditorView } from '@codemirror/view'

vi.mock('../../src/utils/api', () => ({ api: { listDatabases: vi.fn(), introspectSchema: vi.fn(), listHistory: vi.fn(), listVirtualFks: vi.fn(), listScripts: vi.fn(), executeQuery: vi.fn(), updateRow: vi.fn() } }))
vi.mock('../../src/contexts/SchemaContext', () => {
  const ctx = { activeConnection: { id: 1, name: 'live', type: 'postgresql', database: 'shop', environment: 'production' }, toast: () => {}, theme: 'light', setActiveTab: () => {}, setQueryResults: () => {} }
  return { useSchema: () => ctx }
})

import { api } from '../../src/utils/api'
import PromptHost from '../../src/components/PromptHost.jsx'
import SqlEditor from '../../src/components/SqlEditor.jsx'

const title = '"live" is marked PRODUCTION'
beforeEach(() => {
  localStorage.clear()
  for (const f of Object.values(api)) f.mockReset().mockResolvedValue({ success: true })
  api.introspectSchema.mockResolvedValue({ success: true, tables: [{ schema: 'public', name: 't', type: 'table', primaryKey: ['id'], columns: [{ name: 'id' }, { name: 'name' }] }] })
  api.executeQuery.mockResolvedValue({ success: true, rows: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Lin' }], fields: ['id', 'name'] })
})
afterEach(cleanup)

async function change(from, to) {
  fireEvent.doubleClick(await screen.findByText(from, { selector: 'td' }))
  const input = screen.getByDisplayValue(from)
  fireEvent.change(input, { target: { value: to } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
}

describe('Editing a query result on a production connection', () => {
  it('asks for the name before the row is written, once for that table', async () => {
    render(<><PromptHost /><SqlEditor /></>)
    await waitFor(() => expect(api.introspectSchema).toHaveBeenCalled())
    await act(async () => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT id, name FROM t' } }) })
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Run/ })[0]) })

    await change('Ada', 'Eve')
    const asked = screen.getByRole('dialog', { name: title })
    await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' })) })
    expect(api.updateRow).not.toHaveBeenCalled()

    await change('Ada', 'Eve')
    fireEvent.change(screen.getByRole('textbox', { name: title }), { target: { value: 'live' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /proceed/i })) })
    expect(api.updateRow).toHaveBeenCalledTimes(1)
    await change('Lin', 'Lu')
    expect(api.updateRow).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
  })
})

describe('Editing a sorted query result', () => {
  it('writes to the row that was edited, not the one that was there before sorting', async () => {
    render(<><PromptHost /><SqlEditor /></>)
    await waitFor(() => expect(api.introspectSchema).toHaveBeenCalled())
    await act(async () => { const view = EditorView.findFromDOM(document.querySelector('.cm-editor')); view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT id, name FROM t' } }) })
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Run/ })[0]) })
    const header = screen.getByRole('columnheader', { name: /^name/ })
    fireEvent.click(header); fireEvent.click(header)
    expect([...document.querySelectorAll('tbody tr')].map((r) => r.cells[2].textContent)).toEqual(['Lin', 'Ada'])

    await change('Lin', 'Lu')
    fireEvent.change(screen.getByRole('textbox', { name: title }), { target: { value: 'live' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /proceed/i })) })
    expect(api.updateRow.mock.calls[0][1].pk).toEqual({ id: 2 })
    expect([...document.querySelectorAll('tbody tr')].map((r) => r.cells[2].textContent)).toEqual(['Lu', 'Ada'])
  })
})

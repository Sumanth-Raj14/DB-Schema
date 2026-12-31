// Copying a block of cells from the data grid. The table has no primary key on
// purpose: its rows cannot be ticked or edited, and must still be copyable.
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn() } }))
import { api } from '../../src/utils/api'
import DataModal from '../../src/components/DataModal.jsx'

const columns = ['customer', 'total', 'status'].map((name, i) => ({ name, type: 'text', nullable: true, isPk: false, ordinal: i }))
const table = { name: 'log', schema: 'public', columns, primaryKey: [], foreignKeys: [] }
const rows = [
  { customer: 'Ada', total: 10, status: 'paid' },
  { customer: 'Lin', total: 20, status: null },
]
const writeText = vi.fn()

beforeEach(() => {
  localStorage.clear()
  writeText.mockReset().mockResolvedValue()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  api.fetchRows.mockReset()
  api.fetchRows.mockResolvedValue({ success: true, rows, fields: columns.map((c) => c.name), total: rows.length })
})
afterEach(cleanup)

async function open() {
  render(<DataModal table={table} engine="postgres" connectionId={1} onClose={() => {}} toast={vi.fn()} />)
  await screen.findByText('Ada')
}
const cell = (text) => screen.getByText(text, { selector: 'span' }).closest('td')
const picked = () => [...document.querySelectorAll('td[data-picked]')].map((td) => td.textContent)

describe('copying cells from the grid', () => {
  it('Shift+click marks a block and Ctrl+C copies just those cells', async () => {
    await open()
    expect(screen.queryByRole('checkbox', { name: 'Select row' })).toBeNull()
    fireEvent.mouseDown(cell('10'))
    fireEvent.mouseDown(cell('Lin'), { shiftKey: true })          // backwards: up-right to down-left
    expect(picked()).toEqual(['Ada', '10', 'Lin', '20'])
    fireEvent.keyDown(cell('Lin'), { key: 'c', ctrlKey: true })
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Ada\t10\nLin\t20'))
    fireEvent.doubleClick(cell('10'))
    expect(document.querySelector('tbody input')).toBeNull()      // still not editable
  })

  it('dragging marks a block, copyable with its headers from the footer', async () => {
    await open()
    fireEvent.mouseDown(cell('10'))
    fireEvent.mouseEnter(cell('paid'), { buttons: 1 })
    fireEvent.mouseUp(window)
    fireEvent.mouseEnter(cell('Lin'), { buttons: 1 })             // released: no longer extends
    fireEvent.click(screen.getByRole('button', { name: 'Copy with headers' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('total\tstatus\n10\tpaid'))
  })

  it('says on screen that a cell is edited by double-click, when one can be', async () => {
    await open()
    expect(screen.queryByText('Double-click a cell to edit')).toBeNull()   // no primary key
    cleanup()
    const keyed = { ...table, primaryKey: ['customer'], columns: columns.map((c) => ({ ...c, isPk: c.name === 'customer' })) }
    render(<DataModal table={keyed} engine="postgres" connectionId={1} onClose={() => {}} toast={vi.fn()} />)
    expect(await screen.findByText('Double-click a cell to edit')).toBeTruthy()
    fireEvent.doubleClick(cell('10'))
    expect(document.querySelector('tbody input')).toBeTruthy()
  })

  it('a row number marks the whole row', async () => {
    await open()
    fireEvent.mouseDown(screen.getAllByTitle('Select the whole row for copying')[1])
    fireEvent.click(screen.getByRole('button', { name: 'Copy cells' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Lin\t20\t'))
  })
})

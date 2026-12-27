import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn() } }))
import { api } from '../../src/utils/api'
import DataModal from '../../src/components/DataModal.jsx'

const columns = ['id', 'customer', 'total', 'status', 'note'].map((name, i) => ({
  name, type: name === 'id' ? 'integer' : 'text', nullable: name !== 'id', isPk: name === 'id', ordinal: i,
}))
const table = { name: 'orders', schema: 'public', columns, primaryKey: ['id'], foreignKeys: [] }
const rows = [
  { id: 1, customer: 'Ada', total: 10, status: 'paid', note: null },
  { id: 2, customer: 'Lin', total: 20, status: 'open', note: 'x' },
]

beforeEach(() => {
  localStorage.clear()
  api.fetchRows.mockReset()
  api.fetchRows.mockResolvedValue({ success: true, rows, fields: columns.map((c) => c.name), total: rows.length })
})
afterEach(cleanup)

async function open(toast = vi.fn()) {
  const utils = render(<DataModal table={table} engine="postgres" connectionId={1} onClose={() => {}} toast={toast} />)
  await screen.findByText('Ada')
  return { toast, ...utils }
}
const headerCell = (name) => screen.getAllByRole('columnheader').find((th) => th.title?.startsWith(`${name} —`))
const bodyCell = (text) => screen.getByText(text, { selector: 'span' }).closest('td')

describe('frozen columns', () => {
  it('freezing through a column makes it and every column before it sticky at the right offsets', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Freeze through customer' }))
    // Lead columns: checkbox (30px) then row number (60px) — so data starts at 90px.
    expect(headerCell('id').style.left).toBe('90px')
    expect(headerCell('customer').style.left).toBe('270px')      // 90 + one 180px column
    expect(headerCell('total').style.left).toBe('')              // not frozen
    expect(bodyCell('Lin').style.left).toBe('270px')             // body cells follow the header
    expect(bodyCell('Lin').className).toMatch(/frozenEdge/)      // the edge is drawn on the LAST frozen column
    expect(bodyCell('1').closest('tr').querySelector('td').style.left).toBe('0px')   // the checkbox cell sticks too
  })

  it('the freeze is remembered for that table', async () => {
    const first = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Freeze through id' }))
    first.unmount()
    await open()
    expect(headerCell('id').style.left).toBe('90px')
    expect(screen.getByRole('button', { name: 'Unfreeze from id' })).toBeInTheDocument()
  })

  it('unfreezing from a column releases it and everything after it', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Freeze through total' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unfreeze from customer' }))
    expect(headerCell('id').style.left).toBe('90px')          // still frozen
    expect(headerCell('customer').style.left).toBe('')        // released
    expect(headerCell('total').style.left).toBe('')
  })

  it('a freeze that would leave nothing to scroll is refused, with a reason', async () => {
    // jsdom's window is 1024px wide; 90 + 4 × 180 = 810 > 3/4 of 1024.
    const { toast } = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Freeze through status' }))
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/no room to scroll/), 'error')
    expect(headerCell('id').style.left).toBe('')
  })

  it('pinning does not also sort the column', async () => {
    await open()
    const calls = api.fetchRows.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Freeze through customer' }))
    expect(api.fetchRows.mock.calls.length).toBe(calls)   // a header click re-fetches sorted rows; the pin must not
  })
})

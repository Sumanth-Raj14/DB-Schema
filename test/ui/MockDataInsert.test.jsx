import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { bulkInsert: vi.fn(), getConnections: vi.fn() } }))
import { api } from '../../src/utils/api'
import { registerPromptHost } from '../../src/utils/dialogs'
import MockDataModal from '../../src/components/MockDataModal.jsx'

let asked
let answer
let unregister
beforeEach(() => {
  api.bulkInsert.mockReset()
  api.getConnections.mockReset()
  api.bulkInsert.mockImplementation(async (_id, p) => ({ success: true, inserted: p.rows.length }))
  api.getConnections.mockResolvedValue({ success: true, connections: [{ id: 4, name: 'Shop', environment: '' }] })
  asked = []
  answer = null
  unregister = registerPromptHost((r) => { asked.push(r); r.resolve(answer) })
})
afterEach(() => { cleanup(); unregister() })

const columns = [{ name: 'code', type: 'text' }]
function open() {
  const toast = vi.fn()
  render(<MockDataModal table={{ name: 'parts', schema: 'public' }} columns={columns} connectionId={4} onClose={() => {}} toast={toast} />)
  return { toast }
}
const pickGen = (id) => fireEvent.change(screen.getByRole('combobox'), { target: { value: id } })
const typePattern = (v) => fireEvent.change(screen.getByPlaceholderText('e.g. [A-Z]{3}-[0-9]{4}'), { target: { value: v } })
const insert = () => screen.getByRole('button', { name: /Generate & insert|Inserting/ })
const setRows = (n) => fireEvent.change(screen.getByLabelText('Rows'), { target: { value: String(n) } })
const previewCells = () => [...document.querySelectorAll('table')[1].querySelectorAll('tbody td')].map((td) => td.textContent)
const sent = () => api.bulkInsert.mock.calls.map((c) => c[1])
const settled = () => waitFor(() => expect(insert()).toBeEnabled())

describe('the Pattern generator', () => {
  it('uses the text that was typed, not the pattern compiled before it', () => {
    open()
    pickGen('pattern')
    typePattern('[A-Z]{3}-[0-9]{4}')
    for (const v of previewCells()) expect(v).toMatch(/^[A-Z]{3}-[0-9]{4}$/)
    typePattern('x{2}')
    expect(previewCells()).toEqual(['xx', 'xx', 'xx', 'xx', 'xx'])
  })

  it('shows why a pattern cannot be used, and blocks Insert', () => {
    open()
    pickGen('pattern')
    typePattern('[A-Z')
    expect(screen.getByRole('alert').textContent).toMatch(/code: Unclosed character class/)
    expect(insert()).toBeDisabled()
    typePattern('[A-Z]')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(insert()).toBeEnabled()
  })

  it('does the same when the pattern parses but cannot generate', () => {
    open()
    pickGen('pattern')
    typePattern('a^b')
    expect(screen.getByRole('alert').textContent).toMatch(/does not match/)
    expect(insert()).toBeDisabled()
  })
})

describe('Escape', () => {
  it('that a question in front already took does not close this window too', () => {
    const onClose = vi.fn()
    render(<MockDataModal table={{ name: 'parts' }} columns={columns} connectionId={4} onClose={onClose} />)
    const taken = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    taken.preventDefault()
    window.dispatchEvent(taken)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('a large batch', () => {
  it('is sent in several requests, and a sequence carries on across them', async () => {
    open()
    pickGen('sequence')
    setRows(2500)
    fireEvent.click(insert())
    await screen.findByText(/Inserted 2500 rows/)
    expect(sent().map((p) => p.rows.length)).toEqual([1000, 1000, 500])
    expect(sent().flatMap((p) => p.rows.map((r) => r[0]))).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1))
  })

  it('keeps every request under the server limit of 10 MB, however wide the rows are', async () => {
    open()
    pickGen('constant')
    fireEvent.change(screen.getByPlaceholderText('value'), { target: { value: 'é'.repeat(10000) } })
    setRows(1200)
    fireEvent.click(insert())
    await screen.findByText(/Inserted 1200 rows/)
    for (const p of sent()) expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThan(10 * 1024 * 1024)
  })

  it('says how many rows were already in when a later batch fails, and sends no more', async () => {
    api.bulkInsert
      .mockResolvedValueOnce({ success: true, inserted: 1000 })
      .mockResolvedValueOnce({ success: false, error: 'duplicate key', inserted: 200 })
    const { toast } = open()
    setRows(5000)
    fireEvent.click(insert())
    await screen.findByText(/duplicate key/)
    expect(document.body.textContent).toMatch(/1200 of 5000 rows had already been inserted/)
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/1200 of 5000/), 'error')
    expect(api.bulkInsert).toHaveBeenCalledTimes(2)
  })

  it('says it too when the request itself fails', async () => {
    api.bulkInsert.mockResolvedValueOnce({ success: true, inserted: 1000 }).mockRejectedValueOnce(new Error('network down'))
    open()
    setRows(3000)
    fireEvent.click(insert())
    await screen.findByText(/network down/)
    expect(document.body.textContent).toMatch(/1000 of 3000 rows had already been inserted/)
  })
})

describe('the production guard', () => {
  const production = () => api.getConnections.mockResolvedValue({ success: true, connections: [{ id: 4, name: 'Shop', environment: 'production' }] })

  it('asks first, and inserts nothing when the question is cancelled', async () => {
    production()
    open()
    fireEvent.click(insert())
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0].confirmWord).toBe('Shop')
    await settled()
    expect(api.bulkInsert).not.toHaveBeenCalled()
  })

  it('inserts once the connection name is typed', async () => {
    production()
    answer = 'Shop'
    open()
    fireEvent.click(insert())
    await screen.findByText(/Inserted 100 rows/)
    expect(asked).toHaveLength(1)
  })

  it('inserts nothing when the connection cannot be found or read', async () => {
    api.getConnections.mockResolvedValueOnce({ success: true, connections: [] }).mockRejectedValueOnce(new Error('offline'))
    const { toast } = open()
    fireEvent.click(insert())
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
    await settled()
    fireEvent.click(insert())
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2))
    expect(api.bulkInsert).not.toHaveBeenCalled()
  })

  it('a double click does not insert twice', async () => {
    open()
    fireEvent.click(insert())
    fireEvent.click(insert())
    await screen.findByText(/Inserted 100 rows/)
    expect(api.bulkInsert).toHaveBeenCalledTimes(1)
  })
})

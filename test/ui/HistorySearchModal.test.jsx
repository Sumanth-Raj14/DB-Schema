import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { searchHistory: vi.fn(), getConnections: vi.fn() } }))
import { api } from '../../src/utils/api'
import HistorySearchModal from '../../src/components/HistorySearchModal.jsx'

const entry = (id, extra = {}) => ({
  id, connection_id: 1, connection_name: 'pg-prod', connection_type: 'postgresql',
  sql: `SELECT * FROM orders WHERE id = ${id}`, database: 'shop', ms: 12, row_count: 1, success: 1, ran_at: '2024-03-10 09:00:00', ...extra,
})

beforeEach(() => {
  api.searchHistory.mockReset()
  api.getConnections.mockReset()
  api.getConnections.mockResolvedValue({ success: true, connections: [{ id: 1, name: 'pg-prod' }, { id: 2, name: 'mysql-dev' }] })
  api.searchHistory.mockResolvedValue({ success: true, history: [entry(1), entry(2, { connection_id: 2, connection_name: 'mysql-dev', success: 0 })], total: 2 })
})
afterEach(cleanup)

const lastQuery = () => api.searchHistory.mock.calls.at(-1)[0]

describe('HistorySearchModal', () => {
  it('searches every connection by default and names the connection on each row', async () => {
    render(<HistorySearchModal onOpen={() => {}} onClose={() => {}} />)
    const table = await screen.findByLabelText('History results')
    await within(table).findByText('mysql-dev · shop')
    expect(api.searchHistory).toHaveBeenCalledWith({ q: '', connectionId: '', success: '', since: '', until: '', limit: 100, offset: 0 })
    expect(within(table).getByText('pg-prod · shop')).toBeInTheDocument()
    expect(within(table).getAllByLabelText('failed')).toHaveLength(1)
  })

  it('typing searches, and filters are sent to the server', async () => {
    render(<HistorySearchModal onOpen={() => {}} onClose={() => {}} />)
    await screen.findByText('2 matches')
    fireEvent.change(screen.getByLabelText('Search text'), { target: { value: '100%' } })
    await vi.waitFor(() => expect(lastQuery().q).toBe('100%'))
    await screen.findByRole('option', { name: 'mysql-dev' })
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: '0' } })
    await vi.waitFor(() => expect(lastQuery()).toMatchObject({ q: '100%', connectionId: '2', success: '0' }))
  })

  it('an end date includes the whole of that day', async () => {
    render(<HistorySearchModal onOpen={() => {}} onClose={() => {}} />)
    await screen.findByText('2 matches')
    fireEvent.change(screen.getByLabelText('Until date'), { target: { value: '2024-03-10' } })
    // Compared as text against 'YYYY-MM-DD HH:MM:SS': a bare date would drop
    // every query run during the 10th.
    await vi.waitFor(() => expect(lastQuery().until).toBe('2024-03-10 23:59:59'))
  })

  it('opening a result hands its SQL to the editor', async () => {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    render(<HistorySearchModal onOpen={onOpen} onClose={onClose} />)
    const table = await screen.findByLabelText('History results')
    fireEvent.click((await within(table).findAllByRole('button', { name: 'Open' }))[0])
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ sql: 'SELECT * FROM orders WHERE id = 1' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('loads the next page with an offset when there are more', async () => {
    api.searchHistory.mockResolvedValue({ success: true, history: [entry(1)], total: 150 })
    render(<HistorySearchModal onOpen={() => {}} onClose={() => {}} />)
    await screen.findByText(/150 matches — showing 1/)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await vi.waitFor(() => expect(lastQuery().offset).toBe(1))
  })

  it('a slower, older response never overwrites a newer one', async () => {
    let releaseOld
    api.searchHistory
      .mockImplementationOnce(() => new Promise((r) => { releaseOld = () => r({ success: true, history: [entry(9, { sql: 'OLD RESULT' })], total: 1 }) }))
      .mockResolvedValue({ success: true, history: [entry(3, { sql: 'NEW RESULT' })], total: 1 })
    render(<HistorySearchModal onOpen={() => {}} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Search text'), { target: { value: 'new' } })
    await screen.findByText('NEW RESULT')
    releaseOld()
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('OLD RESULT')).toBeNull()
  })
})

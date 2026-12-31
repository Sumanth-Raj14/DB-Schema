import { it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { blockingChain: vi.fn(), listSessions: vi.fn(), listPerfReports: vi.fn() } }))
import { api } from '../../src/utils/api'
import DbHealthModal from '../../src/components/DbHealthModal.jsx'
import SessionMonitor from '../../src/components/SessionMonitor.jsx'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it.each([['sqlite', /no session can block another/], ['duckdb', /no session can block another/], ['mongodb', /not which one holds it/]])(
  'blocking on %s says why there is no chain, without asking the server', async (type, why) => {
    render(<DbHealthModal open connection={{ id: 1, name: 'db', type }} onClose={() => {}} />)
    expect(await screen.findByText(why)).toBeTruthy()
    expect(api.blockingChain).not.toHaveBeenCalled()
  })

it('a session with no id to end offers a greyed-out button, not a confirmation', async () => {
  api.listSessions.mockResolvedValue({ success: true, sessions: [{ pid: null, state: 'idle in transaction' }] })
  render(<SessionMonitor connectionId={1} engine="mongodb" onClose={() => {}} />)
  expect((await screen.findByTitle('No pid to terminate')).disabled).toBe(true)
  expect(screen.queryByTitle('Confirm terminate')).toBeNull()
})

it.each(['sqlite', 'duckdb', 'libsql'])('the session monitor says a %s file has no sessions', async (engine) => {
  render(<SessionMonitor connectionId={1} engine={engine} onClose={() => {}} />)
  expect(await screen.findByText('This database has no sessions.')).toBeTruthy()
  expect(api.listSessions).not.toHaveBeenCalled()
})

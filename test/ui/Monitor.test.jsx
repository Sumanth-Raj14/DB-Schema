import { it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { blockingChain: vi.fn(), listSessions: vi.fn(), listPerfReports: vi.fn(), serverMetrics: vi.fn(), executeQuery: vi.fn() } }))
import { api } from '../../src/utils/api'
import DbHealthModal from '../../src/components/DbHealthModal.jsx'
import SessionMonitor from '../../src/components/SessionMonitor.jsx'
import DashboardView from '../../src/components/DashboardView.jsx'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it.each([['sqlite', /no session can block another/], ['duckdb', /no session can block another/], ['mongodb', /not which one holds it/], ['redis', /has no locks/], ['valkey', /has no locks/]])(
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

it('the session monitor says what Redis keeps of a command', async () => {
  api.listSessions.mockResolvedValue({ success: true, sessions: [] })
  render(<SessionMonitor connectionId={1} engine="redis" onClose={() => {}} />)
  expect(await screen.findByText(/not its arguments/)).toBeTruthy()
})

it('the dashboard names Redis’s numbers for what they are', async () => {
  api.serverMetrics.mockResolvedValue({ success: true, metrics: { version: 'Redis 8', dbSizeBytes: 2048, cacheHitPct: 75, locks: null, xact: { commits: 10, rollbacks: null } } })
  render(<DashboardView connection={{ id: 1, name: 'kv', type: 'redis' }} toast={() => {}} />)
  expect(await screen.findByText('Memory used')).toBeTruthy()
  for (const text of ['Commands/s', 'Key hit ratio', 'Redis has none']) expect(screen.getByText(text)).toBeTruthy()
  expect(screen.getByText(/has no locks and counts no transactions/)).toBeTruthy()
})

it.each(['sqlite', 'duckdb', 'libsql'])('the session monitor says a %s file has no sessions', async (engine) => {
  render(<SessionMonitor connectionId={1} engine={engine} onClose={() => {}} />)
  expect(await screen.findByText('This database has no sessions.')).toBeTruthy()
  expect(api.listSessions).not.toHaveBeenCalled()
})

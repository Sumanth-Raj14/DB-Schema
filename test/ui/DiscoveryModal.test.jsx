import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { discoverServers: vi.fn(), createConnection: vi.fn() } }))
import { api } from '../../src/utils/api'
import DiscoveryModal from '../../src/components/DiscoveryModal.jsx'

afterEach(cleanup)
const server = { source: 'announced', type: 'postgresql', name: 'Shop DB', host: '10.0.0.7', port: 6543 }

it('X3 — a found server can be used or bookmarked', async () => {
  api.discoverServers.mockResolvedValue({ success: true, servers: [server] })
  api.createConnection.mockResolvedValue({ success: true, id: 1 })
  const onUse = vi.fn(); const onSaved = vi.fn()
  render(<DiscoveryModal onUse={onUse} onSaved={onSaved} onClose={() => {}} />)
  expect((await screen.findByText('10.0.0.7:6543')).closest('tr').textContent).toMatch(/PostgreSQL/)
  fireEvent.click(screen.getByRole('button', { name: 'Bookmark' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalled())
  expect(api.createConnection).toHaveBeenCalledWith({ name: 'Shop DB', type: 'postgresql', host: '10.0.0.7', port: 6543 })
  expect(screen.getByRole('button', { name: 'Bookmarked' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Use' }))
  expect(onUse).toHaveBeenCalledWith(server)
})

it('X3 — an empty network says what to do next', async () => {
  api.discoverServers.mockResolvedValue({ success: true, servers: [] })
  render(<DiscoveryModal onUse={() => {}} onClose={() => {}} />)
  expect(await screen.findByText(/Nothing found/)).toBeInTheDocument()
})

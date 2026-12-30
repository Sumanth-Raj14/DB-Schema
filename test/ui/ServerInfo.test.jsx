import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { serverCatalog: vi.fn() } }))
import { api } from '../../src/utils/api'
import ServerInfoModal from '../../src/components/ServerInfoModal.jsx'

const VIEWS = ['overview', 'users', 'locks']
const reply = (kind, rows) => ({ success: true, kind, views: VIEWS, rows, fields: Object.keys(rows[0]) })
beforeEach(() => { api.serverCatalog.mockReset() })
afterEach(cleanup)
const open = () => render(<ServerInfoModal connectionId="c1" database="shop" onClose={() => {}} />)

describe('Server info', () => {
  it('shows the tabs the engine has, and opens the first one', async () => {
    api.serverCatalog.mockResolvedValue(reply('overview', [{ name: 'version', value: '3.49' }]))
    open()
    expect(await screen.findByText('3.49')).toBeTruthy()
    expect(api.serverCatalog).toHaveBeenCalledWith('c1', undefined, 'shop')
    expect(screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['Overview'])
    expect(screen.queryByText('Tablespaces')).toBeNull()
  })

  it('a tab that is refused says why, and the others stay', async () => {
    api.serverCatalog.mockImplementation(async (_id, kind) => (kind === 'users'
      ? { success: false, error: 'permission denied', kind, views: VIEWS } : reply(kind ?? 'overview', [{ a: `rows of ${kind ?? 'overview'}` }])))
    open()
    fireEvent.click(await screen.findByText('Users'))
    expect(await screen.findByText('permission denied')).toBeTruthy()
    fireEvent.click(screen.getByText('Locks'))
    expect(await screen.findByText('rows of locks')).toBeTruthy()
  })

  it('an answer that comes late does not replace the tab chosen since', async () => {
    let late
    api.serverCatalog.mockImplementation((_id, kind) => (kind === 'users' ? new Promise((r) => { late = r }) : Promise.resolve(reply(kind ?? 'overview', [{ a: `rows of ${kind ?? 'overview'}` }]))))
    open()
    fireEvent.click(await screen.findByText('Users'))
    fireEvent.click(screen.getByText('Locks'))
    await screen.findByText('rows of locks')
    late(reply('users', [{ a: 'late' }]))
    await waitFor(() => expect(screen.getByText('rows of locks')).toBeTruthy())
    expect(screen.queryByText('late')).toBeNull()
  })
})

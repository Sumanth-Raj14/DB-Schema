// The grid opened from the Table Editor follows keys the way the one on the Databases tab does.
import { it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import LiveTableEditor from '../../src/components/LiveTableEditor.jsx'

const shop = { id: 7, name: 'shop', type: 'sqlite' }
let grid = null
vi.mock('../../src/components/DataModal', () => ({ default: (props) => { grid = props; return null } }))
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ({ activeConnection: shop, toast: () => {}, setActiveTab: () => {} }) }))
vi.mock('../../src/utils/api', () => {
  const col = (name, isPk) => ({ name, type: 'INTEGER', nullable: false, isPk, ordinal: 0 })
  const table = (name, columns, foreignKeys = []) => ({ name, schema: 'main', type: 'table', primaryKey: ['id'], columns, foreignKeys })
  const known = {
    getConnections: async () => ({ connections: [{ id: 7, name: 'shop', type: 'sqlite' }] }),
    listDatabases: async () => ({ success: true, databases: [] }),
    objectDependencies: async () => ({ success: true, referencedBy: [{ table: 'orders', columns: ['user_id'], refColumns: ['id'] }] }),
    introspectSchema: async () => ({ success: true, database: 'main', level: 'full', tables: [
      table('users', [col('id', true)]),
      table('orders', [col('id', true), col('user_id', false)], [{ column: 'user_id', refTable: 'users', refColumn: 'id' }]),
    ] }),
  }
  return { api: new Proxy(known, { get: (t, k) => t[k] ?? (async () => ({ success: true })) }) }
})
afterEach(cleanup)

it('following a key opens the matching row, with the way back to what refers to it', async () => {
  render(<LiveTableEditor />)
  fireEvent.click(await screen.findByTitle(/Browse orders rows/))
  expect(grid.table.name).toBe('orders')
  expect(grid.connections.map((c) => c.name)).toEqual(['shop'])   // copying rows and data compare list them
  act(() => grid.onOpenTable('users', { col: 'id', value: 3, schema: 'main' }))
  expect(grid.table.name).toBe('users')
  expect(grid.initialFilter).toEqual({ col: 'id', value: 3, schema: 'main' })
  expect(grid.references.map((r) => r.table)).toEqual(['orders'])
  act(() => grid.onClose())
  fireEvent.click(screen.getByTitle(/Browse users rows/))
  expect(grid.initialFilter).toBeNull()
})

it('dropping a column other tables point at says which before it runs', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  render(<LiveTableEditor />)
  fireEvent.click(await screen.findByTitle('main.users'))
  fireEvent.click(screen.getByTitle('Mark column dropped'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Apply to database/ })) })
  expect(confirm.mock.calls[0][0]).toContain('Foreign keys point at a column being dropped: orders (user_id)')
  confirm.mockRestore()
})

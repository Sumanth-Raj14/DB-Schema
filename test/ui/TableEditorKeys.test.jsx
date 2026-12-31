// The default and primary key of an existing column, changed from the Table Editor.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import LiveTableEditor from '../../src/components/LiveTableEditor.jsx'

const shop = { id: 7, name: 'shop', type: 'postgresql' }
const calls = { rebuild: [] }
vi.mock('../../src/components/DataModal', () => ({ default: () => null }))
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ({ activeConnection: shop, toast: () => {}, setActiveTab: () => {} }) }))
vi.mock('../../src/utils/api', () => {
  const col = (name, more) => ({ name, type: 'INTEGER', nullable: true, ordinal: 0, ...more })
  const known = {
    getConnections: async () => ({ connections: [{ ...shop }] }),
    listDatabases: async () => ({ success: true, databases: [] }),
    introspectSchema: async () => ({ success: true, database: 'main', level: 'full', tables: [{
      name: 'users', schema: 'main', type: 'table', primaryKey: ['id'],
      indices: [{ name: 'users_pkey', columns: ['id'], primary: true, unique: true }],
      columns: [col('id', { isPk: true, nullable: false }), col('name', { default: "'x'" })],
    }] }),
    objectDependencies: async () => ({ success: true, referencedBy: [{ table: 'orders', columns: ['user_id'], refColumns: ['id'] }] }),
    sqliteRebuild: async (body) => { calls.rebuild.push(body); return { success: true, statements: ['PRAGMA foreign_keys = OFF', 'CREATE TABLE "users__rebuild" (id)', 'COMMIT'] } },
  }
  return { api: new Proxy(known, { get: (t, k) => t[k] ?? (async () => ({ success: true })) }) }
})
beforeEach(() => { calls.rebuild.length = 0 })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const open = async (type) => {
  shop.type = type
  render(<LiveTableEditor />)
  fireEvent.click(await screen.findByTitle('main.users'))
}
const preview = () => document.querySelector('pre').textContent
const apply = () => screen.getByRole('button', { name: /Apply to database/ })
const setDefault = (value) => fireEvent.change(screen.getByLabelText('DEFAULT of name'), { target: { value } })

describe('default and primary key of an existing column', () => {
  it('writes the ALTERs, swapping the key in one statement, and warns about keys pointing here', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await open('postgresql')
    setDefault("'y'")
    fireEvent.click(screen.getByLabelText('Primary key id'))
    fireEvent.click(screen.getByLabelText('Primary key name'))
    expect(preview()).toContain(`ALTER COLUMN "name" SET DEFAULT 'y'`)
    expect(preview()).toContain('DROP CONSTRAINT "users_pkey", ADD PRIMARY KEY ("name")')
    expect(preview()).toContain('ALTER COLUMN "name" SET NOT NULL')
    await act(async () => { fireEvent.click(apply()) })
    expect(confirm.mock.calls[0][0]).toContain('Foreign keys point at this table: orders (user_id)')
    expect(calls.rebuild).toEqual([])
  })

  it('on SQLite shows the rebuild from the server and runs exactly that', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await open('sqlite')
    setDefault("'y'")
    await waitFor(() => expect(preview()).toContain('CREATE TABLE "users__rebuild"'))
    expect(calls.rebuild.at(-1)).toEqual({ connectionId: 7, table: 'users', defaults: { name: "'y'" }, primaryKey: null, notNull: {} })
    await act(async () => { fireEvent.click(apply()) })
    expect(calls.rebuild.find((c) => c.apply)).toMatchObject({ apply: true, expected: ['PRAGMA foreign_keys = OFF', 'CREATE TABLE "users__rebuild" (id)', 'COMMIT'] })
  })

  it('on SQLite will not mix the rebuild with other changes', async () => {
    await open('sqlite')
    setDefault("'y'")
    fireEvent.change(screen.getByDisplayValue('users'), { target: { value: 'people' } })
    expect(preview()).toContain('Apply the other changes first')
    expect(apply().disabled).toBe(true)
  })
})

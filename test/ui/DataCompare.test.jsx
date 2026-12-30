import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn(), applyMigration: vi.fn() } }))
vi.mock('../../src/utils/environment', () => ({ confirmProduction: vi.fn() }))
import { api } from '../../src/utils/api'
import { confirmProduction } from '../../src/utils/environment'
import DataCompareModal from '../../src/components/DataCompareModal.jsx'

const table = { name: 't', columns: [{ name: 'id', isPk: true }, { name: 'v' }], primaryKey: ['id'] }
const rows = (n, without = [], id = (i) => i) =>
  Array.from({ length: n }, (_, i) => i + 1).filter((i) => !without.includes(i)).map((i) => ({ id: id(i), v: `v${i}` }))

/** Pages as the server does: never more than 1000 rows in one answer. */
const serve = (source, target) => api.fetchRows.mockImplementation(async (conn, { page, pageSize }) => {
  const all = conn === 'src' ? source : target
  const size = Math.min(1000, pageSize)
  return { success: true, rows: all.slice(page * size, (page + 1) * size), total: all.length }
})

beforeEach(() => { api.fetchRows.mockReset(); api.applyMigration.mockReset(); confirmProduction.mockReset() })
afterEach(cleanup)

async function compare(source, target) {
  serve(source, target)
  const onClose = vi.fn()
  render(<DataCompareModal sourceConnectionId="src" sourceTable={table} connections={[{ id: 'tgt', name: 'live', type: 'sqlite', environment: 'production' }]} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: /^Compare$/ }))
  await screen.findByText(/added$/)
  return { onClose }
}
const counts = () => ['added', 'changed', 'removed'].map((k) => Number(screen.getByText(new RegExp(`^\\s*\\d+ ${k}$`)).textContent.trim().split(' ')[0]))

describe('Data compare', () => {
  it('reads past the first 1000 rows of both sides', async () => {
    await compare(rows(2500), rows(2500))
    expect(counts()).toEqual([0, 0, 0])
  })

  it('finds the one row only the target has, far down the table', async () => {
    await compare(rows(2500, [2400]), rows(2500))
    expect(counts()).toEqual([0, 0, 1])
    expect(screen.getByText(/DELETE FROM "t" WHERE "id" = 2400;/)).toBeTruthy()
  })

  it('takes a key that one engine sends as text for the same key', async () => {
    await compare(rows(3), rows(3, [], String))
    expect(counts()).toEqual([0, 0, 0])
  })

  it('reports nothing as missing when a table is too large to read whole', async () => {
    await compare(rows(50_002, [5]), rows(50_002, [7]))
    expect(counts()).toEqual([0, 0, 0])
    expect(screen.getByText(/only its first rows were read/)).toBeTruthy()
  }, 30_000)

  it('refuses when the target cannot be matched row by row', async () => {
    for (const [target, why] of [[[{ ID: 1, v: 'a' }], /has no column id/], [[{ id: 1, v: 'a' }, { id: 1, v: 'b' }], /same key/]]) {
      serve(rows(2), target)
      render(<DataCompareModal sourceConnectionId="src" sourceTable={table} connections={[{ id: 'tgt', name: 'x', type: 'sqlite' }]} onClose={() => {}} />)
      fireEvent.click(screen.getByRole('button', { name: /^Compare$/ }))
      expect(await screen.findByText(why)).toBeTruthy()
      expect(screen.queryByRole('button', { name: /Apply to target/ })).toBeNull()
      cleanup()
    }
  })

  it('asks for the name of a production target before applying', async () => {
    await compare(rows(2), rows(3))
    confirmProduction.mockResolvedValue(false)
    fireEvent.click(screen.getByRole('button', { name: /Apply to target/ }))
    fireEvent.click(screen.getByRole('button', { name: /Confirm/ }))
    await screen.findByRole('button', { name: /Apply to target/ })
    expect(confirmProduction).toHaveBeenCalledWith(expect.objectContaining({ name: 'live' }), expect.stringContaining('1 statement'))
    expect(api.applyMigration).not.toHaveBeenCalled()
  })
})

describe('Data compare and binary columns', () => {
  it('writes the bytes into the SQL, not a description of them', async () => {
    const blob = (n) => ({ type: 'Buffer', data: [0, n] })
    await compare([{ id: 1, v: blob(255) }], [{ id: 1, v: blob(1) }])
    const sql = document.querySelector('pre').textContent
    expect(sql).toContain("X'00ff'")
    expect(sql).not.toContain('Buffer')
  })
})

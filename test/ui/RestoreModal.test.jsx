import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: { listDumps: vi.fn(), readDump: vi.fn(), saveDump: vi.fn(), deleteDump: vi.fn(), restoreDump: vi.fn(), fetchRows: vi.fn(), nativeBackup: vi.fn() },
}))
import { api } from '../../src/utils/api'
import RestoreModal from '../../src/components/RestoreModal.jsx'

const conn = { id: 4, name: 'Shop', type: 'sqlite' }
const model = { schemas: [{ name: 'main', tables: [{ schema: 'main', name: 'parts', kind: 'table', columns: [{ name: 'id', type: 'INTEGER' }] }] }] }
const dump = { id: 9, name: 'nightly.sql', created_at: '2026-12-01 10:00:00', database: 'main', bytes: 2048, incomplete: 'main.big', created_by: 'sam' }
afterEach(cleanup)

describe('X5 — stored dumps in the restore dialog', () => {
  it('lists and filters them, saves a new one, and restores the chosen one by its id', async () => {
    api.listDumps.mockResolvedValue({ success: true, dumps: [dump] })
    api.readDump.mockResolvedValue({ success: true, sql: 'CREATE TABLE a (x); CREATE TABLE b (y);' })
    api.fetchRows.mockResolvedValue({ success: true, rows: [{ id: 1 }] })
    api.saveDump.mockResolvedValue({ success: true, dump })
    api.restoreDump.mockResolvedValue({ success: true, ran: 2, statements: 2, ms: 3 })
    const toast = vi.fn()
    render(<RestoreModal open connection={conn} database="main" getModel={async () => model} toast={toast} onClose={() => {}} />)

    const row = await screen.findByRole('button', { name: /^nightly\.sql/ })
    expect(row.textContent).toMatch(/Not complete: main\.big/)
    fireEvent.change(screen.getByLabelText('Filter dumps'), { target: { value: 'night' } })
    await waitFor(() => expect(api.listDumps).toHaveBeenLastCalledWith(4, 'night'))

    fireEvent.click(screen.getByRole('button', { name: /Save a dump on the server/ }))
    await waitFor(() => expect(api.saveDump).toHaveBeenCalledTimes(1))
    expect(api.saveDump.mock.calls[0][0].sql).toMatch(/INSERT INTO/)

    fireEvent.click(row)
    expect((await screen.findByText(/statements/)).textContent).toMatch(/^2 statements/)
    fireEvent.change(screen.getByLabelText('Confirm connection name'), { target: { value: 'Shop' } })
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(api.restoreDump).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 4, dumpId: 9, confirm: 'Shop' })))
  })
})

describe('the database\'s own dump program', () => {
  it('downloads the dump from the backup window, and says when the tool is older or missing', async () => {
    api.listDumps.mockResolvedValue({ success: true, dumps: [] })
    api.nativeBackup.mockResolvedValue({ success: true, blob: new Blob(['-- dump']), older: '8.0/8.4' })
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const saved = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { saved.push(this.download) })
    render(<RestoreModal open connection={{ id: 4, name: 'Shop', type: 'mysql' }} database="shopdb" toast={() => {}} onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Download a mysqldump backup' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/version 8\.0, older than the server \(8\.4\)/)
    expect(api.nativeBackup).toHaveBeenCalledWith(4, 'shopdb')
    expect(saved).toEqual([expect.stringMatching(/^shopdb_\d{4}-\d\d-\d\d\.sql$/)])

    api.nativeBackup.mockResolvedValue({ success: false, error: 'The mysqldump program was not found.' })
    fireEvent.click(screen.getByRole('button', { name: 'Download a mysqldump backup' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The mysqldump program was not found.'))
    expect(saved).toHaveLength(1)
    click.mockRestore()
  })

  it('is not offered for an engine without one', () => {
    api.listDumps.mockResolvedValue({ success: true, dumps: [] })
    render(<RestoreModal open connection={conn} database="main" toast={() => {}} onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: /pg_dump|mysqldump/ })).toBeNull()
  })
})

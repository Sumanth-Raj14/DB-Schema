import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: Object.fromEntries(['getConnections', 'listDbRoles', 'listDbGrants', 'previewRoleSql', 'createDbRole',
    'executeQuery', 'objectDependencies', 'setComment', 'listSessions', 'killSession', 'blockingChain',
    'listPerfReports', 'mongoOp', 'redisOp', 'connectionTools', 'transferSchema'].map((n) => [n, vi.fn()])),
}))
vi.mock('../../src/utils/dialogs.js', () => ({ askText: vi.fn(), askConfirm: vi.fn() }))

import { api } from '../../src/utils/api'
import { askText } from '../../src/utils/dialogs.js'
import DbRolesModal from '../../src/components/DbRolesModal.jsx'
import ObjectEditorModal from '../../src/components/ObjectEditorModal.jsx'
import DataDictionaryModal from '../../src/components/DataDictionaryModal.jsx'
import SessionMonitor from '../../src/components/SessionMonitor.jsx'
import DbHealthModal from '../../src/components/DbHealthModal.jsx'
import MongoToolsModal from '../../src/components/MongoToolsModal.jsx'
import RedisKeyModal from '../../src/components/RedisKeyModal.jsx'
import SchemaTransferModal from '../../src/components/SchemaTransferModal.jsx'

const conn = (type) => ({ id: 1, name: 'live', type, environment: 'production' })
const click = (name) => fireEvent.click(screen.getByRole('button', { name }))
const type = (el, value) => fireEvent.change(el, { target: { value } })

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  window.confirm = () => true
  api.getConnections.mockResolvedValue({ connections: [conn('postgresql'), { ...conn('postgresql'), id: 2 }] })
  api.connectionTools.mockResolvedValue({})
})
afterEach(cleanup)

/** Declined: nothing is sent. Name typed: it is. `act` does the thing once from the window. */
async function asksFirst(act, send) {
  askText.mockResolvedValue(null)
  await act()
  await waitFor(() => expect(askText).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 0))
  expect(send).not.toHaveBeenCalled()

  askText.mockResolvedValue('live')
  await act()
  await waitFor(() => expect(send).toHaveBeenCalled())
}

describe('every window that writes asks for a production connection’s name first', () => {
  it('database users', async () => {
    api.listDbRoles.mockResolvedValue({ success: true, kind: 'postgres', roles: [], privileges: {} })
    api.previewRoleSql.mockResolvedValue({ success: true, sql: 'CREATE ROLE ann' })
    api.createDbRole.mockResolvedValue({ success: true, sql: 'CREATE ROLE ann' })
    render(<DbRolesModal open connection={conn('postgresql')} onClose={() => {}} />)
    type(await screen.findByLabelText('New account name'), 'ann')
    type(screen.getByLabelText('New account password'), 'x')
    fireEvent.click(screen.getByRole('button', { name: /Review/ }))
    await screen.findByRole('button', { name: 'Run it' })
    await asksFirst(() => click('Run it'), api.createDbRole)
  })

  it('database objects', async () => {
    api.executeQuery.mockResolvedValue({ success: true, rows: [] })
    render(<ObjectEditorModal open connection={conn('postgresql')} schema={{ tables: [] }} onClose={() => {}} />)
    click('sequence')
    type(screen.getByLabelText('Object name'), 'ticket')
    click('Review CREATE SEQUENCE')
    await asksFirst(() => click(/^Run|^Execute|^Apply/), api.executeQuery)
  })

  it('data dictionary', async () => {
    api.setComment.mockResolvedValue({ success: true })
    render(<DataDictionaryModal open connection={conn('postgresql')} tables={[{ name: 'orders', kind: 'table', columns: [] }]} onClose={() => {}} />)
    type(screen.getByPlaceholderText(/What this table stores/), 'Orders')
    await asksFirst(() => click(/^Save/), api.setComment)
  })

  it('session monitor', async () => {
    api.listSessions.mockResolvedValue({ success: true, sessions: [{ pid: 7, state: 'active' }] })
    api.killSession.mockResolvedValue({ success: true })
    render(<SessionMonitor connectionId={1} engine="postgresql" onClose={() => {}} />)
    await screen.findByTitle('Terminate session 7')
    await asksFirst(() => {
      fireEvent.click(screen.getByTitle('Terminate session 7'))
      fireEvent.click(screen.getByTitle('Confirm terminate'))
    }, api.killSession)
  })

  it('database health (blocking)', async () => {
    api.blockingChain.mockResolvedValue({ success: true, anyBlocking: true, summary: '', roots: [{ pid: 7, waitingBehind: 1 }], sessions: [{ pid: 7, blocking: [] }] })
    api.listPerfReports.mockResolvedValue({ success: true, reports: [] })
    api.killSession.mockResolvedValue({ success: true })
    render(<DbHealthModal open connection={conn('postgresql')} onClose={() => {}} />)
    await screen.findByRole('button', { name: 'Terminate' })
    await asksFirst(() => click('Terminate'), api.killSession)
  })

  it('MongoDB tools', async () => {
    api.mongoOp.mockResolvedValue({ success: true, matched: 1, modified: 1 })
    render(<MongoToolsModal connection={conn('mongodb')} database="app" collections={['c']} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Edit fields' }))
    type(screen.getByLabelText('Filter'), '{"a":1}')
    type(screen.getByLabelText('Edit 1 path'), 'b')
    await asksFirst(() => click('Update'), api.mongoOp)
  })

  it('Redis keys', async () => {
    api.redisOp.mockResolvedValue({ success: true, type: 'string', value: 'v' })
    render(<RedisKeyModal connection={conn('redis')} onClose={() => {}} />)
    const create = async () => {
      type(screen.getByLabelText('New key name'), 'k')
      await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled())
      click('Create')
    }
    askText.mockResolvedValue(null)
    await create()
    await waitFor(() => expect(askText).toHaveBeenCalledTimes(1))
    expect(api.redisOp.mock.calls.filter(([b]) => b.op === 'edit')).toHaveLength(0)
    askText.mockResolvedValue('live')
    await create()
    await waitFor(() => expect(api.redisOp.mock.calls.filter(([b]) => b.op === 'edit')).toHaveLength(1))
  })

  it('copying tables to another connection', async () => {
    api.transferSchema.mockImplementation(async (b) => ({ success: true, preview: b.preview, steps: [{ table: 't', action: 'create' }], losses: [], warnings: [], results: [] }))
    const source = { id: 9, name: 'src', type: 'postgresql' }
    render(<SchemaTransferModal source={source} connections={[source, conn('postgresql')]} model={{ schemas: [{ name: 'public', tables: [{ name: 't' }] }] }} onClose={() => {}} />)
    click('Preview')
    await screen.findByLabelText('Transfer plan')
    askText.mockResolvedValue(null)
    click('Transfer')
    await waitFor(() => expect(askText).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(api.transferSchema.mock.calls.filter(([b]) => !b.preview)).toHaveLength(0)
    askText.mockResolvedValue('live')
    click('Transfer')
    await waitFor(() => expect(api.transferSchema.mock.calls.filter(([b]) => !b.preview)).toHaveLength(1))
  })
})

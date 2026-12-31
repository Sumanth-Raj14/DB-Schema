import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: {
    listDatabases: vi.fn(), introspectSchema: vi.fn(), listHistory: vi.fn(), listVirtualFks: vi.fn(),
    listScripts: vi.fn(), gitFiles: vi.fn(), health: vi.fn(), debugStart: vi.fn(), debugEnd: vi.fn(),
  },
  auth: { getToken: () => null },
}))
vi.mock('../../src/utils/dialogs.js', () => ({ askText: vi.fn(), askConfirm: vi.fn() }))
vi.mock('../../src/contexts/SchemaContext', () => {
  const ctx = { activeConnection: { id: 1, name: 'live', type: 'postgresql', environment: 'production' }, toast: () => {}, theme: 'light', setActiveTab: () => {} }
  return { useSchema: () => ctx }
})

import { api } from '../../src/utils/api'
import { askText } from '../../src/utils/dialogs.js'
import SqlEditor from '../../src/components/SqlEditor.jsx'

afterEach(cleanup)

describe('the script debugger on a production connection', () => {
  it('commits only after the connection name is typed', async () => {
    api.listDatabases.mockResolvedValue({ success: true, databases: [] })
    api.introspectSchema.mockResolvedValue({ success: true, tables: [] })
    api.listHistory.mockResolvedValue({ success: true, history: [] })
    api.listVirtualFks.mockResolvedValue({ success: true, vfks: [] })
    api.listScripts.mockResolvedValue({ success: true, scripts: [] })
    api.gitFiles.mockResolvedValue({ success: true, files: [] })
    api.health.mockResolvedValue({})
    api.debugStart.mockResolvedValue({ success: true, id: 'd1', statements: [], watches: [], history: [], state: 'paused', cursor: 0, total: 0 })
    api.debugEnd.mockResolvedValue({ action: 'commit', statementsRun: 0 })
    localStorage.setItem('bbf_sql_tabs_1', JSON.stringify([{ sql: 'delete from t', name: 'a' }]))
    render(<SqlEditor />)
    fireEvent.click(await screen.findByTitle(/Step through this script/))
    // The toolbar has a git Commit button too; this is the one beside Discard.
    const commit = (await screen.findByRole('button', { name: 'Discard' })).previousElementSibling

    askText.mockResolvedValueOnce(null)
    fireEvent.click(commit)
    await waitFor(() => expect(askText).toHaveBeenCalledTimes(1))
    expect(api.debugEnd).not.toHaveBeenCalled()

    askText.mockResolvedValueOnce('live')
    fireEvent.click(commit)
    await waitFor(() => expect(api.debugEnd).toHaveBeenCalledWith('d1', 'commit'))
  })
})

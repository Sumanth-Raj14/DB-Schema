import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: { exportConnections: vi.fn(), previewConnectionImport: vi.fn(), importConnections: vi.fn() },
}))
vi.mock('../../src/utils/exportUtils', () => ({ downloadBlob: vi.fn() }))
import { api } from '../../src/utils/api'
import { downloadBlob } from '../../src/utils/exportUtils'
import ConnectionPortability from '../../src/components/ConnectionPortability.jsx'

const exportDoc = { format: 'bbf-workbench-connections', version: 1, connections: [{ name: 'shop', type: 'postgresql' }] }
const plan = {
  success: true,
  summary: '2 to add, 1 renamed to avoid a clash',
  plan: [
    { action: 'create', name: 'reporting', type: 'mysql' },
    { action: 'create', name: 'shop (2)', type: 'postgresql', renamedFrom: 'shop' },
  ],
  containsSecrets: false,
  missingFiles: [{ connection: 'reporting', field: 'ssl_ca', path: 'C:/certs/ca.pem' }],
}

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  downloadBlob.mockReset()
  api.exportConnections.mockResolvedValue(JSON.stringify(exportDoc))
  api.previewConnectionImport.mockResolvedValue(plan)
  api.importConnections.mockResolvedValue({ success: true, created: 2, overwritten: 0, skipped: [], summary: '2 to add' })
})
afterEach(cleanup)

function setup() {
  const onImported = vi.fn()
  render(<ConnectionPortability onImported={onImported} toast={() => {}} />)
  return { onImported }
}
async function chooseFile(text) {
  fireEvent.click(screen.getByRole('button', { name: 'Import…' }))
  const file = new File([text], 'connections.json', { type: 'application/json' })
  fireEvent.change(screen.getByLabelText('Connection export file'), { target: { files: [file] } })
}

describe('connection export', () => {
  it('exports WITHOUT secrets by default and downloads the file', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }))
    expect(screen.getByText(/Passwords and keys are left out/)).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Export' }))
    await vi.waitFor(() => expect(downloadBlob).toHaveBeenCalled())
    expect(api.exportConnections).toHaveBeenCalledWith({ secrets: false })
    expect(downloadBlob.mock.calls[0][1]).toBe('connections.json')
  })

  it('including secrets is an explicit choice, and the warning says what that means', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }))
    fireEvent.click(screen.getByLabelText('Include passwords and keys'))
    expect(screen.getByText(/in plain text/)).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Export' }))
    await vi.waitFor(() => expect(downloadBlob).toHaveBeenCalled())
    expect(api.exportConnections).toHaveBeenCalledWith({ secrets: true })
    expect(downloadBlob.mock.calls[0][1]).toBe('connections-with-secrets.json')
  })
})

describe('connection import', () => {
  it('previews first — nothing is imported until Import is pressed', async () => {
    const { onImported } = setup()
    await chooseFile('{"format":"bbf-workbench-connections"}')
    await screen.findByLabelText('Import plan')
    expect(api.previewConnectionImport).toHaveBeenCalledWith('{"format":"bbf-workbench-connections"}', 'rename')
    expect(api.importConnections).not.toHaveBeenCalled()
    expect(screen.getByText('added as a copy of "shop"')).toBeInTheDocument()
    // A path from someone else's machine is flagged before it bites at connect time.
    expect(screen.getByLabelText('Missing files').textContent).toMatch(/C:\/certs\/ca\.pem/)

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' }))
    await screen.findByText(/Added 2, overwrote 0/)
    expect(api.importConnections).toHaveBeenCalledWith('{"format":"bbf-workbench-connections"}', 'rename')
    expect(onImported).toHaveBeenCalled()
  })

  it('changing the name-clash policy re-plans with it', async () => {
    setup()
    await chooseFile('{}')
    await screen.findByLabelText('Import plan')
    fireEvent.change(screen.getByLabelText('When a name already exists'), { target: { value: 'skip' } })
    await vi.waitFor(() => expect(api.previewConnectionImport).toHaveBeenLastCalledWith('{}', 'skip'))
  })

  it('a file that is not an export is refused with the server\'s reason, and cannot be imported', async () => {
    api.previewConnectionImport.mockResolvedValue({ success: false, error: 'That file is not a connection export from this app.' })
    setup()
    await chooseFile('{"hello":1}')
    expect((await screen.findByRole('alert')).textContent).toMatch(/not a connection export/)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' })).toBeDisabled()
  })

  it('a plan that would change nothing cannot be applied', async () => {
    api.previewConnectionImport.mockResolvedValue({ ...plan, summary: '1 skipped', plan: [{ action: 'skip', name: 'shop', reason: 'a connection with this name already exists' }], missingFiles: [] })
    setup()
    await chooseFile('{}')
    await screen.findByText(/skipped — a connection with this name already exists/)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Import' })).toBeDisabled()
  })
})

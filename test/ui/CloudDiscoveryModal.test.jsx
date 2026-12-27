import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { cloudProviders: vi.fn(), cloudInstances: vi.fn(), cloudConnection: vi.fn() } }))
import { api } from '../../src/utils/api'
import CloudDiscoveryModal from '../../src/components/CloudDiscoveryModal.jsx'

const instances = [
  { provider: 'aws', id: 'db-1', name: 'orders-prod', engine: 'postgres', engineVersion: '16.2', host: 'orders.abc.rds.amazonaws.com', port: 5432, status: 'available', connectionType: 'postgresql', connectable: true },
  { provider: 'aws', id: 'db-2', name: 'old-reports', engine: 'mysql', host: '', port: 3306, status: 'stopped', connectionType: 'mysql', connectable: false },
]

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  api.cloudProviders.mockResolvedValue({ success: true, providers: { aws: { available: true }, gcp: { available: false, install: '@google-cloud/sql' }, azure: { available: false, install: '@azure/arm-postgresql' } } })
  api.cloudInstances.mockResolvedValue({ success: true, provider: 'aws', instances })
  api.cloudConnection.mockResolvedValue({ success: true, connection: { name: 'orders-prod (aws)', type: 'postgresql', host: 'orders.abc.rds.amazonaws.com', port: 5432, ssl: true, group: 'AWS' } })
})
afterEach(cleanup)

function open() {
  const onUse = vi.fn()
  const onClose = vi.fn()
  render(<CloudDiscoveryModal onUse={onUse} onClose={onClose} />)
  return { onUse, onClose }
}

describe('CloudDiscoveryModal', () => {
  it('a provider whose SDK is missing gets setup guidance, not an error page', async () => {
    open()
    await screen.findAllByText('(SDK not installed)')
    fireEvent.click(screen.getByLabelText(/Google Cloud/))
    const note = screen.getByRole('note', { name: 'Setup needed' })
    expect(note.textContent).toMatch(/npm install @google-cloud\/sql/)
  })

  it('lists instances for the region asked for', async () => {
    open()
    await screen.findAllByText('(SDK not installed)')
    fireEvent.change(screen.getByLabelText('Amazon Web Services region'), { target: { value: 'eu-west-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'List databases' }))
    const table = await screen.findByLabelText('Cloud instances')
    expect(api.cloudInstances).toHaveBeenCalledWith('aws', { region: 'eu-west-1' })
    expect(within(table).getByText('orders.abc.rds.amazonaws.com:5432')).toBeInTheDocument()
  })

  it('each provider sends its own scope: a GCP project, an Azure subscription', async () => {
    open()
    await screen.findAllByText('(SDK not installed)')
    fireEvent.click(screen.getByLabelText(/Google Cloud/))
    fireEvent.change(screen.getByLabelText('Google Cloud project'), { target: { value: 'acme-prod' } })
    fireEvent.click(screen.getByRole('button', { name: 'List databases' }))
    await vi.waitFor(() => expect(api.cloudInstances).toHaveBeenCalledWith('gcp', { project: 'acme-prod' }))
  })

  it('a stopped instance cannot be used; an available one pre-fills a connection', async () => {
    const { onUse, onClose } = open()
    await screen.findAllByText('(SDK not installed)')
    fireEvent.click(screen.getByRole('button', { name: 'List databases' }))
    const table = await screen.findByLabelText('Cloud instances')
    const [useProd, useOld] = within(table).getAllByRole('button', { name: 'Use' })
    expect(useOld).toBeDisabled()
    expect(useOld.title).toMatch(/stopped or still starting/)
    fireEvent.click(useProd)
    await vi.waitFor(() => expect(onUse).toHaveBeenCalled())
    expect(api.cloudConnection).toHaveBeenCalledWith(instances[0], {})
    expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ type: 'postgresql', host: 'orders.abc.rds.amazonaws.com', ssl: true }))
    expect(onClose).toHaveBeenCalled()
  })

  it('a listing failure (no credentials, SDK missing) is shown with the server\'s reason', async () => {
    api.cloudInstances.mockResolvedValue({ success: false, provider: 'aws', error: 'Could not load credentials from any providers', code: 'CredentialsProviderError' })
    open()
    await screen.findAllByText('(SDK not installed)')
    fireEvent.click(screen.getByRole('button', { name: 'List databases' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load credentials/)
  })
})

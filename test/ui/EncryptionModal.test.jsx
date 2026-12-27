import { it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { sqliteEncryption: vi.fn(), setSqliteEncryption: vi.fn() } }))
import { api } from '../../src/utils/api'
import EncryptionModal from '../../src/components/EncryptionModal.jsx'

const conn = { id: 4, name: 'Shop', type: 'sqlite' }
afterEach(cleanup)
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('X2 — encrypts only with matching keys and the typed name', async () => {
  api.sqliteEncryption.mockResolvedValue({ success: true, encrypted: false })
  api.setSqliteEncryption.mockResolvedValue({ success: true })
  const onClose = vi.fn()
  render(<EncryptionModal connection={conn} onClose={onClose} />)
  await screen.findByText(/is not encrypted/)
  const go = screen.getByRole('button', { name: 'Encrypt' })
  type('New key', 'a'); type('Repeat it', 'b'); type(/to confirm/, 'Shop')
  expect(go).toBeDisabled()
  type('Repeat it', 'a')
  fireEvent.click(go)
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(api.setSqliteEncryption).toHaveBeenCalledWith(4, { newKey: 'a', confirm: 'Shop' })
})

it('X2 — decrypts, and shows the reason when the server refuses', async () => {
  api.sqliteEncryption.mockResolvedValue({ success: true, encrypted: true })
  api.setSqliteEncryption.mockResolvedValue({ success: false, error: 'Something else has this database open.' })
  render(<EncryptionModal connection={conn} onClose={() => {}} />)
  fireEvent.click(await screen.findByLabelText('Remove the encryption'))
  type(/to confirm/, 'Shop')
  fireEvent.click(screen.getByRole('button', { name: 'Decrypt' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/has this database open/)
  expect(api.setSqliteEncryption).toHaveBeenLastCalledWith(4, { newKey: '', confirm: 'Shop' })
})

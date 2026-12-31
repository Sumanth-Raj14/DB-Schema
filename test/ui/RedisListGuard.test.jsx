import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { getConnections: vi.fn(async () => ({ connections: [] })), redisOp: vi.fn() } }))
import { api } from '../../src/utils/api'
import RedisKeyModal from '../../src/components/RedisKeyModal.jsx'

let answer
beforeEach(() => {
  api.redisOp.mockReset()
  api.redisOp.mockImplementation(async (b) => {
    if (b.op === 'keys') return { success: true, keys: [{ key: 'queue', type: 'list', ttl: -1 }] }
    if (b.op === 'read') return { success: true, key: 'queue', type: 'list', ttl: -1, value: ['a', 'b', 'c'] }
    return answer
  })
  answer = { success: false, code: 'CHANGED', error: 'x', type: 'list', value: ['new', 'a', 'b', 'c'] }
})
afterEach(cleanup)

async function openQueue() {
  render(<RedisKeyModal connection={{ id: 1, name: 'cache' }} onClose={() => {}} toast={() => {}} />)
  fireEvent.click(await within(await screen.findByLabelText('Keys')).findByText('queue'))
  await screen.findByLabelText('Value of 1')
}
const lastCall = () => api.redisOp.mock.calls.at(-1)[0]

describe('a list item is changed only if it is still the one that was read', () => {
  it('sends the old value with a delete, and shows the list as it is now when refused', async () => {
    await openQueue()
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/list changed since it was read/)
    expect(lastCall()).toEqual({ connectionId: 1, op: 'edit', key: 'queue', edit: { index: 1, remove: true }, old: 'b' })
    expect(screen.getByLabelText('Value of 0')).toHaveValue('new')
    expect(screen.getByLabelText('Value of 3')).toHaveValue('c')
  })

  it('sends the old value with an edit', async () => {
    answer = { success: true, key: 'queue', type: 'list', value: ['a', 'B', 'c'] }
    await openQueue()
    const input = screen.getByLabelText('Value of 1')
    fireEvent.change(input, { target: { value: 'B' } })
    fireEvent.click(within(input.closest('td')).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(lastCall()).toEqual({ connectionId: 1, op: 'edit', key: 'queue', edit: { index: 1, value: 'B' }, old: 'b' }))
  })
})

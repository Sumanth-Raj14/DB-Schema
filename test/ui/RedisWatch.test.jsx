import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { redisOp: vi.fn(), connectionTools: vi.fn(), redisWatch: vi.fn() } }))
import { api } from '../../src/utils/api'
import RedisKeyModal from '../../src/components/RedisKeyModal.jsx'

afterEach(() => { cleanup(); vi.resetAllMocks() })
const open = (redisWatch) => {
  api.redisOp.mockResolvedValue({ success: true, keys: [] })
  api.connectionTools.mockResolvedValue({ success: true, redisWatch })
  return render(<RedisKeyModal connection={{ id: 3, name: 'cache' }} onClose={() => {}} />)
}

describe('watching Redis from the key window', () => {
  it('is not offered to someone who may not change the connection', async () => {
    open(false)
    await screen.findByText('No keys match.')
    expect(screen.queryByRole('tab', { name: /Watch/ })).toBeNull()
  })

  it('shows what arrives on the channels, and closing the window ends the watch', async () => {
    let signal
    api.redisWatch.mockImplementation((id, body, opts) => {
      signal = opts.signal
      opts.onEvents([{ type: 'ready' }, { type: 'line', channel: 'news', text: 'hello' }])
      return new Promise(() => {})
    })
    const view = open(true)
    fireEvent.click(await screen.findByRole('tab', { name: /Watch channels/ }))
    fireEvent.change(screen.getByLabelText('Channel pattern'), { target: { value: 'news*' } })
    fireEvent.click(screen.getByRole('button', { name: /Start watching/ }))
    expect((await screen.findByLabelText('Watched lines')).textContent).toBe('news  hello')
    expect(api.redisWatch.mock.calls[0].slice(0, 2)).toEqual([3, { mode: 'channels', pattern: 'news*' }])
    expect(signal.aborted).toBe(false)
    view.unmount()
    expect(signal.aborted).toBe(true)
  })
})

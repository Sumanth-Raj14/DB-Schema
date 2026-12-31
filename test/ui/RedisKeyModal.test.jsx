import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { getConnections: vi.fn(async () => ({ connections: [] })), redisOp: vi.fn() } }))
import { api } from '../../src/utils/api'
import RedisKeyModal from '../../src/components/RedisKeyModal.jsx'

// A tiny stand-in for the server's per-type ops, so the UI is exercised against
// the SHAPES the real route returns (hash entries, list positions, zset scores).
let store
function fakeServer(body) {
  const { op, key, edit, type, seconds } = body
  const e = store.get(key)
  switch (op) {
    case 'keys': return { success: true, keys: [...store].map(([k, v]) => ({ key: k, type: v.type, ttl: v.ttl ?? -1 })) }
    case 'read': return e ? { success: true, key, type: e.type, ttl: e.ttl ?? -1, value: e.value } : { success: false, error: 'no such key' }
    case 'ttl': e.ttl = seconds == null ? -1 : Number(seconds); return { success: true, key, ttl: e.ttl }
    case 'slowlog': return { success: true, entries: [{ id: 1, ms: 15, command: 'HGETALL user', client: '10.0.0.1:5000', at: '2024-01-01T00:00:00.000Z' }] }
    case 'edit': {
      const t = e ? e.type : type
      const v = e ? e.value : (t === 'string' ? '' : [])
      let next = v
      if (t === 'hash') next = edit.remove ? v.filter((x) => x.field !== edit.field)
        : [...v.filter((x) => x.field !== edit.field), { field: edit.field, value: edit.value }]
      if (t === 'list') next = edit.remove ? v.filter((_, i) => i !== edit.index)
        : edit.push ? [...v, edit.value] : v.map((x, i) => (i === edit.index ? edit.value : x))
      if (t === 'set') next = edit.remove ? v.filter((m) => m !== edit.member) : [...v, edit.member]
      if (t === 'zset') next = edit.remove ? v.filter((x) => x.member !== edit.member)
        : [...v.filter((x) => x.member !== edit.member), { member: edit.member, score: Number(edit.score) }]
      if (t === 'string') next = edit.value
      store.set(key, { ...(e || {}), type: t, value: next })
      return { success: true, key, type: t, value: next }
    }
    default: return { success: false, error: 'bad op' }
  }
}

beforeEach(() => {
  store = new Map([
    ['user:1', { type: 'hash', value: [{ field: 'name', value: 'Ada' }, { field: 'city', value: 'London' }] }],
    ['queue', { type: 'list', value: ['a', 'b', 'c'] }],
    ['scores', { type: 'zset', value: [{ member: 'ada', score: 10 }] }],
    ['tags', { type: 'set', value: ['red'] }],
    ['greeting', { type: 'string', value: 'hello', ttl: 30 }],
  ])
  api.redisOp.mockReset()
  api.redisOp.mockImplementation(async (b) => fakeServer(b))
})
afterEach(cleanup)

const conn = { id: 11, name: 'cache' }
async function openKey(key) {
  render(<RedisKeyModal connection={conn} onClose={() => {}} toast={() => {}} />)
  const list = await screen.findByLabelText('Keys')
  fireEvent.click(await within(list).findByText(key))
  return list
}
const lastCall = () => api.redisOp.mock.calls.at(-1)[0]

describe('RedisKeyModal', () => {
  it('scans keys with the pattern on open and shows each type', async () => {
    render(<RedisKeyModal connection={conn} onClose={() => {}} toast={() => {}} />)
    await screen.findByText('user:1')
    expect(api.redisOp).toHaveBeenCalledWith({ connectionId: 11, op: 'keys', pattern: '*' })
    expect(screen.getByText('greeting').closest('button').textContent).toMatch(/string · 30s/)
  })

  it('a hash is edited one FIELD at a time with HSET semantics, and removal is HDEL', async () => {
    await openKey('user:1')
    const input = await screen.findByLabelText('Value of city')
    fireEvent.change(input, { target: { value: 'Leeds' } })
    fireEvent.click(within(input.closest('td')).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(lastCall()).toEqual({ connectionId: 11, op: 'edit', key: 'user:1', edit: { field: 'city', value: 'Leeds' } }))
    // Controls are disabled while a command is in flight (no double-submits);
    // wait for it to settle before the next one.
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Remove name' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Remove name' }))
    await vi.waitFor(() => expect(lastCall().edit).toEqual({ field: 'name', remove: true }))
    await vi.waitFor(() => expect(screen.queryByLabelText('Value of name')).toBeNull())
  })

  it('deleting a list element does not hand its neighbour\'s input to the wrong value', async () => {
    await openKey('queue')
    await screen.findByLabelText('Value of 1')
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1' }))
    await vi.waitFor(() => expect(lastCall().edit).toEqual({ index: 1, remove: true }))
    // After removing "b", position 1 now holds "c" — and its input must say so.
    await vi.waitFor(() => expect(screen.getByLabelText('Value of 1')).toHaveValue('c'))
  })

  it('a sorted-set score is changed with the member, not by position', async () => {
    await openKey('scores')
    const input = await screen.findByLabelText('Value of ada')
    fireEvent.change(input, { target: { value: '42' } })
    fireEvent.click(within(input.closest('td')).getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(lastCall().edit).toEqual({ member: 'ada', score: '42' }))
  })

  it('a set member is added (SADD shape)', async () => {
    await openKey('tags')
    fireEvent.change(await screen.findByLabelText('New member'), { target: { value: 'blue' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await vi.waitFor(() => expect(lastCall().edit).toEqual({ member: 'blue' }))
    await screen.findByText('blue')
  })

  it('a string is saved whole, and TTL can be set and cleared', async () => {
    await openKey('greeting')
    fireEvent.change(await screen.findByLabelText('String value'), { target: { value: 'hi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(lastCall().edit).toEqual({ value: 'hi' }))

    expect(screen.getByLabelText('TTL').textContent).toBe('expires in 30s')
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Persist' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Persist' }))
    await vi.waitFor(() => expect(lastCall()).toMatchObject({ op: 'ttl', key: 'greeting', seconds: null }))
    await vi.waitFor(() => expect(screen.getByLabelText('TTL').textContent).toBe('no expiry'))

    fireEvent.change(screen.getByLabelText('TTL seconds'), { target: { value: '60' } })
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Expire' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Expire' }))
    await vi.waitFor(() => expect(lastCall()).toMatchObject({ op: 'ttl', seconds: '60' }))
  })

  it('a new key is created with its type and first element', async () => {
    render(<RedisKeyModal connection={conn} onClose={() => {}} toast={() => {}} />)
    await screen.findByText('user:1')
    fireEvent.change(screen.getByLabelText('New key name'), { target: { value: 'user:2' } })
    fireEvent.change(screen.getByLabelText('New key type'), { target: { value: 'hash' } })
    fireEvent.change(screen.getByLabelText('New key first value'), { target: { value: 'name' } })
    fireEvent.change(screen.getByLabelText('New key second value'), { target: { value: 'Grace' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await vi.waitFor(() => expect(api.redisOp).toHaveBeenCalledWith({
      connectionId: 11, op: 'edit', key: 'user:2', type: 'hash', edit: { field: 'name', value: 'Grace' },
    }))
    await screen.findByLabelText('Value of name')
  })

  it('the slow log tab lists the slowest commands', async () => {
    render(<RedisKeyModal connection={conn} onClose={() => {}} toast={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: /Slow log/ }))
    const table = await screen.findByLabelText('Slow log')
    expect(within(table).getByText('HGETALL user')).toBeInTheDocument()
  })

  it('a read-only server is explained, not shown as a generic failure', async () => {
    await openKey('greeting')
    api.redisOp.mockResolvedValueOnce({ success: false, code: 'READ_ONLY', error: 'x' })
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/ALLOW_DB_WRITES=1/)
  })
})

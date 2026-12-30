// The SQL editor's "who else has this script open" (the socket's server side is test/collabGate.test.mjs).
import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook, act, waitFor, cleanup } from '@testing-library/react'

const health = vi.fn(async () => ({ collab: true }))
vi.mock('../../src/utils/api', () => ({ api: { health: () => health() }, auth: { getToken: () => 'ab12' } }))
import { useScriptPresence } from '../../src/hooks/useScriptPresence.js'

const sockets = []
class FakeSocket {
  constructor(url, protocols) { this.url = url; this.protocols = protocols; this.sent = []; sockets.push(this) }
  send(data) { this.sent.push(JSON.parse(data)) }
  close() { this.closed = true }
  receive(msg) { this.onmessage({ data: JSON.stringify(msg) }) }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sockets.length = 0; health.mockResolvedValue({ collab: true }) })

const peer = (id, name, where) => ({ id, name, where })

describe('who else has this script open', () => {
  it('joins with the token off the address, and names others on the same script once, never myself', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    const { result, rerender, unmount } = renderHook(({ id }) => useScriptPresence(id), { initialProps: { id: 7 } })
    await waitFor(() => expect(sockets).toHaveLength(1))
    const ws = sockets[0]
    expect(ws.protocols).toEqual(['collab', 'bearer.ab12'])
    expect(ws.url).not.toContain('ab12')
    act(() => { ws.onopen() })
    act(() => {
      ws.receive({ type: 'welcome', id: 'me', peers: [peer('me', 'ann', null)] })
      ws.receive({ type: 'peers', peers: [peer('me', 'ann', 'script:7'), peer('tab2', 'ann', 'script:7'), peer('b', 'bo', 'script:7'), peer('b2', 'bo', 'script:7'), peer('c', 'cy', 'script:8')] })
    })
    expect(result.current).toEqual(['bo'])
    expect(ws.sent).toEqual([{ type: 'hello', room: 'scripts' }, { type: 'where', where: 'script:7' }])
    rerender({ id: 8 })
    expect(ws.sent.at(-1)).toEqual({ type: 'where', where: 'script:8' })
    expect(result.current).toEqual(['cy'])
    rerender({ id: null })
    expect(result.current).toEqual([])
    unmount()
    expect(ws.closed).toBe(true)
  })

  it('opens no socket when the server has collaboration off', async () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    health.mockResolvedValue({ status: 'ok' })
    renderHook(() => useScriptPresence(7))
    await waitFor(() => expect(health).toHaveBeenCalled())
    await act(async () => {})
    expect(sockets).toHaveLength(0)
  })
})

describe('the health call it depends on', () => {
  it('returns the reply, which has no success field', async () => {
    const { api } = await vi.importActual('../../src/utils/api.js')
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status: 'ok', collab: true })))
    await expect(api.health()).resolves.toMatchObject({ collab: true })
  })
})

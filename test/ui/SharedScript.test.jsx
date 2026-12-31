// Typing together as the SQL editor shows it. The socket is a stand-in that answers as
// server/collabSocket.js does, holding the same shared text (server/collab.js); the real
// server and two real clients are in test/sharedScript.test.mjs.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { createDoc } from '../../server/collab.js'

const mocks = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../../src/utils/api', () => ({
  api: {
    listDatabases: vi.fn(), introspectSchema: vi.fn(), listHistory: vi.fn(), listVirtualFks: vi.fn(),
    listScripts: vi.fn(), saveScript: vi.fn(), updateScript: vi.fn(), gitFiles: vi.fn(), health: vi.fn(),
  },
  auth: { getToken: () => 'ab12' },
}))
vi.mock('../../src/contexts/SchemaContext', () => {
  const ctx = { activeConnection: { id: 1, name: 'shop', type: 'postgresql', database: 'shop' }, toast: mocks.toast, theme: 'light', setActiveTab: () => {} }
  return { useSchema: () => ctx }
})

import { api } from '../../src/utils/api'
import SqlEditor from '../../src/components/SqlEditor.jsx'

let sockets
/** One connection to the session; `peer` is somebody else's copy of the text. */
class FakeSocket {
  constructor(url, protocols) { this.url = url; this.protocols = protocols; this.sent = []; this.closed = false; sockets.push(this) }
  send(data) {
    const msg = JSON.parse(data)
    this.sent.push(msg)
    for (const op of msg.ops || []) this.doc.apply(op)
  }
  close() { this.closed = true }
  receive(msg) { return act(async () => { this.onmessage({ data: JSON.stringify(msg) }) }) }
  /** Answer the hello with a session holding `text`. */
  async welcome(text, more = {}) {
    this.doc = createDoc('s-1', text)
    this.peer = createDoc('c-peer')
    for (const op of this.doc.ops()) this.peer.apply(op)
    await act(async () => { this.onopen() })
    await this.receive({ type: 'welcome', id: 'me', peers: [{}, {}], snapshot: { ops: this.doc.ops() }, epoch: 's-1', saved: text, fresh: false, canType: true, ...more })
  }
  /** Somebody else types. */
  async peerTypes(at, str) {
    const ops = this.peer.insertText(at, str)
    for (const op of ops) this.doc.apply(op)
    await this.receive({ type: 'ops', doc: 'script:1', ops })
  }
}

beforeEach(() => {
  localStorage.clear()
  mocks.toast.mockReset()
  sockets = []
  vi.stubGlobal('WebSocket', FakeSocket)
  for (const f of Object.values(api)) f.mockReset()
  api.health.mockResolvedValue({ collab: true })
  api.listDatabases.mockResolvedValue({ success: true, databases: ['shop'] })
  api.introspectSchema.mockResolvedValue({ success: true, tables: [] })
  api.listHistory.mockResolvedValue({ success: true, history: [] })
  api.listVirtualFks.mockResolvedValue({ success: true, vfks: [] })
  api.gitFiles.mockResolvedValue({ success: true, files: [] })
  // One saved script, restored as this connection's tab.
  api.listScripts.mockResolvedValue({ success: true, scripts: [{ id: 1, name: 'totals', sql: 'select 1' }] })
  api.updateScript.mockResolvedValue({ success: true })
  localStorage.setItem('bbf_sql_tabs_1', JSON.stringify([{ sql: 'select 1', scriptId: 1, name: 'totals' }]))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor'))
const text = () => view().state.doc.toString()
const insert = (at, str) => act(async () => { view().dispatch({ changes: { from: at, insert: str }, userEvent: 'input.type' }) })
async function join(saved = 'select 1', more) {
  render(<SqlEditor />)
  fireEvent.click(await screen.findByRole('button', { name: 'Type together' }))
  // The presence line opens a socket of its own; the typing one is opened by the click.
  const ws = sockets.at(-1)
  await ws.welcome(saved, more)
  return ws
}

describe('typing together in the editor', () => {
  it('shows what others type, sends what is typed here, and ends on Stop', async () => {
    const ws = await join()
    expect(ws.protocols).toEqual(['collab', 'bearer.ab12'])
    expect(ws.url).not.toContain('ab12')
    expect(ws.sent[0]).toEqual({ type: 'hello', script: 1, epoch: null })
    expect(screen.getByRole('status').textContent).toBe('Typing together (2 here)')

    await ws.peerTypes(8, ' from t')
    expect(text()).toBe('select 1 from t')
    await insert(8, ', 2')
    expect(ws.doc.text()).toBe('select 1, 2 from t')
    // Past the wait in which the CodeMirror wrapper holds back a newer `value`: nothing is undone.
    await ws.peerTypes(0, '-- x\n')
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(text()).toBe('-- x\nselect 1, 2 from t')

    fireEvent.click(screen.getByRole('button', { name: 'Stop typing together' }))
    await waitFor(() => expect(ws.closed).toBe(true))
    expect(text()).toBe('-- x\nselect 1, 2 from t')
    await insert(0, 'z')
    expect(ws.doc.text()).not.toContain('z')
  })

  it('never sends the text of another tab, and keeps the shared one up to date meanwhile', async () => {
    const ws = await join()
    fireEvent.click(screen.getByTitle('New query tab'))
    await insert(0, 'private')
    await ws.peerTypes(8, '!')
    expect(text()).toBe('private')
    expect(ws.sent.filter((m) => m.type === 'op')).toEqual([])
    fireEvent.click(screen.getByTitle('select 1!'))
    await waitFor(() => expect(text()).toBe('select 1!'))
    await insert(0, '/**/')
    expect(ws.doc.text()).toBe('/**/select 1!')
  })

  it('shares Format too, and saving stores the text on screen', async () => {
    const ws = await join()
    await act(async () => { fireEvent.click(screen.getByTitle('Format SQL')) })
    expect(text()).toContain('SELECT')
    expect(ws.doc.text()).toBe(text())
    fireEvent.click(screen.getByTitle('Saved scripts'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Save changes to/ })) })
    expect(api.updateScript).toHaveBeenCalledWith(1, { sql: text() })
  })

  it('gives a viewer the text to look at and takes nothing from them', async () => {
    const ws = await join('select 1', { canType: false })
    expect(screen.getByRole('status').textContent).toBe('Typing together: view only')
    await insert(0, 'drop ')
    await act(async () => { fireEvent.click(screen.getByTitle('Format SQL')) })
    expect(text()).toBe('select 1')
    expect(view().state.readOnly).toBe(true)
    expect(ws.sent.filter((m) => m.type === 'op')).toEqual([])
    await ws.peerTypes(8, '0')
    expect(text()).toBe('select 10')
  })

  it('keeps a different own text in a new tab, and stops when the script is replaced in the tab', async () => {
    localStorage.setItem('bbf_sql_tabs_1', JSON.stringify([{ sql: 'select mine', scriptId: 1, name: 'totals' }]))
    const ws = await join('select 1')
    expect(text()).toBe('select 1')
    expect(document.querySelector('[title="select mine"]')).not.toBe(null)
    fireEvent.click(screen.getByTitle('Clear editor and results'))
    await waitFor(() => expect(ws.closed).toBe(true))
    expect(screen.queryByRole('status')).toBe(null)
  })

  it('offers nothing where the server has collaboration off', async () => {
    api.health.mockResolvedValue({ status: 'ok', collab: false })
    render(<SqlEditor />)
    await waitFor(() => expect(api.health).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Type together' })).toBe(null)
  })
})

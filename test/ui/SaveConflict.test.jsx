import React from 'react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'

// Two people on a shared server must not silently overwrite each other's PLC model.
// The real SchemaProvider against a stand-in for the schema routes, which refuses a
// save the way server/routes/schemas.js does.
const server = vi.hoisted(() => ({}))
const api = vi.hoisted(() => ({
  getWorkingSchema: vi.fn(), saveWorkingSchema: vi.fn(), saveSchemaVersion: vi.fn(), getLatestSchema: vi.fn(),
}))
vi.mock('../../src/utils/api', () => ({ api }))

const { SchemaProvider, useSchema } = await import('../../src/contexts/SchemaContext.jsx')
const SaveConflictBar = (await import('../../src/components/SaveConflictBar.jsx')).default

const copy = (v) => JSON.parse(JSON.stringify(v))
const model = (...ids) => ({ measurements: ids.map((id) => ({ id, label: id })), rows: [], config: {} })
const ids = (doc) => doc.measurements.map((m) => m.id).join()
const someoneElseSaves = (...names) => { server.doc = model(...names); server.rev += 1; server.writer = 'them' }

const serve = () => {
  api.getWorkingSchema.mockImplementation(async () => (server.doc
    ? { success: true, doc: copy(server.doc), rev: server.rev, writer: server.writer }
    : { success: false, rev: 0 }))
  api.saveWorkingSchema.mockImplementation(async (_name, doc, base, writer) => {
    if (server.doc && base !== server.rev && writer !== server.writer) return { success: false, code: 'CONFLICT', rev: server.rev, doc: copy(server.doc) }
    server.doc = copy(doc)
    server.rev += 1
    server.writer = writer
    return { success: true, rev: server.rev }
  })
  api.saveSchemaVersion.mockImplementation(async (_name, doc) => { server.versions.push(ids(doc)); return { success: true } })
  api.getLatestSchema.mockRejectedValue(new Error('No versions yet'))
}
const goOffline = () => Object.values(api).forEach((f) => f.mockRejectedValue(new Error('offline')))

function Tab({ name }) {
  const { measurements, addMeasurement } = useSchema()
  return (
    <section aria-label={name}>
      <output>{measurements.map((m) => m.id).join()}</output>
      <button onClick={() => addMeasurement({ id: name, label: name })}>edit {name}</button>
      <SaveConflictBar />
    </section>
  )
}
const wait = (ms = 1100) => act(() => vi.advanceTimersByTimeAsync(ms))
const open = async (name = 'mine') => {
  const view = render(<SchemaProvider><Tab name={name} /></SchemaProvider>)
  await wait(0) // the first load; React then starts the autosave's delay
  await wait()
  return view
}
const shown = (name = 'mine') => screen.getByRole('region', { name }).querySelector('output').textContent
const press = async (label) => { await act(async () => { fireEvent.click(screen.getByText(label)) }); await wait() }
const edit = (name = 'mine') => press(`edit ${name}`)

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  Object.assign(server, { doc: model('start'), rev: 1, writer: null, versions: [] })
  serve()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('saving the PLC model on a shared server', () => {
  it('saves one person\'s edits without a word', async () => {
    await open()
    await edit()
    expect(ids(server.doc)).toBe('start,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refuses to write over someone else, says so, and keeps both', async () => {
    await open()
    someoneElseSaves('theirs')
    await edit()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(ids(server.doc)).toBe('theirs')
    expect(shown()).toBe('start,mine')
  })

  it('loads the saved version only after filing mine', async () => {
    await open()
    someoneElseSaves('theirs')
    await edit()

    api.saveSchemaVersion.mockRejectedValueOnce(new Error('offline'))
    await press('Load the saved version')
    expect(shown()).toBe('start,mine')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    await press('Load the saved version')
    expect(server.versions).toEqual(['start,mine'])
    expect(shown()).toBe('theirs')
    expect(ids(server.doc)).toBe('theirs')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps my version only after filing theirs', async () => {
    await open()
    someoneElseSaves('theirs')
    await edit()
    await press('Keep my version')
    expect(server.versions).toEqual(['theirs'])
    expect(ids(server.doc)).toBe('start,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not refuse itself when a save is slow or its reply is lost', async () => {
    await open()
    const real = api.saveWorkingSchema.getMockImplementation()
    api.saveWorkingSchema.mockImplementationOnce((...a) => new Promise((done) => setTimeout(() => done(real(...a)), 5000)))
    await edit()
    await edit() // while the first is still on its way
    await wait(6000)
    expect(ids(server.doc)).toBe('start,mine,mine')

    api.saveWorkingSchema.mockImplementationOnce(async (...a) => { await real(...a); throw new Error('reply lost') })
    await edit()
    await edit()
    expect(ids(server.doc)).toBe('start,mine,mine,mine,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('still asks when someone saves exactly what a failed save of mine held', async () => {
    await open()
    api.saveWorkingSchema.mockRejectedValueOnce(new Error('offline'))
    await edit() // never arrived
    await edit()
    someoneElseSaves('start', 'mine') // the same as the save that never arrived
    await edit()
    expect(ids(server.doc)).toBe('start,mine')
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('does not ask after a lost reply followed by a failed save', async () => {
    await open()
    const real = api.saveWorkingSchema.getMockImplementation()
    api.saveWorkingSchema
      .mockImplementationOnce(async (...a) => { await real(...a); throw new Error('reply lost') })
      .mockRejectedValueOnce(new Error('offline'))
    await edit()
    await edit()
    await edit()
    expect(ids(server.doc)).toBe('start,mine,mine,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not ask after a reload that came before the reply to a save', async () => {
    const first = await open()
    const real = api.saveWorkingSchema.getMockImplementation()
    api.saveWorkingSchema.mockImplementationOnce(async (...a) => { await real(...a); return new Promise(() => {}) })
    await edit() // arrives, never answers
    await edit()
    first.unmount()
    await open()
    expect(ids(server.doc)).toBe('start,mine,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('files what is typed while the saved version is being fetched', async () => {
    await open()
    someoneElseSaves('theirs')
    await edit()
    const real = api.getWorkingSchema.getMockImplementation()
    api.getWorkingSchema.mockImplementationOnce(() => new Promise((done) => setTimeout(() => done(real()), 3000)))
    await press('Load the saved version')
    await edit()
    await wait(3000)
    expect(shown()).toBe('theirs')
    expect(server.versions).toEqual(['start,mine,mine'])
  })

  it('brings edits made offline through a reload, and then saves them', async () => {
    const first = await open()
    goOffline()
    await edit()
    first.unmount()

    const second = await open()
    expect(shown()).toBe('start,mine')
    second.unmount()

    serve()
    await open()
    expect(shown()).toBe('start,mine')
    expect(ids(server.doc)).toBe('start,mine')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks after a reload too, when someone saved while the work was unsaved', async () => {
    const first = await open()
    goOffline()
    await edit()
    first.unmount()

    serve()
    someoneElseSaves('theirs')
    await open()
    expect(shown()).toBe('start,mine')
    expect(ids(server.doc)).toBe('theirs')
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('keeps a refused tab\'s work when another tab of the same browser saves', async () => {
    const one = await open('one')
    const two = await open('two')
    await edit('one')
    await edit('two') // refused: tab one saved first
    await edit('one') // tab one saves again, which must not forget tab two's work
    expect(ids(server.doc)).toBe('start,one,one')
    one.unmount()
    two.unmount()

    await open('two')
    expect(shown('two')).toBe('start,two')
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('does not take an open tab\'s older copy while that tab goes on saving', async () => {
    await open('one')
    await act(async () => { fireEvent.click(screen.getByText('edit one')) }) // not saved yet
    const real = api.getWorkingSchema.getMockImplementation()
    api.getWorkingSchema.mockImplementationOnce(() => new Promise((done) => setTimeout(() => done(real()), 3000)))
    render(<SchemaProvider><Tab name="two" /></SchemaProvider>)
    await edit('one')
    await wait(3000)
    await wait()
    expect(ids(server.doc)).toBe('start,one,one')
    expect(shown('two')).toBe('start,one,one')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('holds nothing for an account that cannot save', async () => {
    api.saveWorkingSchema.mockResolvedValue({ success: false, code: 'READ_ONLY' })
    const first = await open()
    await edit()
    first.unmount()
    await open()
    expect(shown()).toBe('start')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

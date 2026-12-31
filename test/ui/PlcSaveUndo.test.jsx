import React from 'react'
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort, startApp } from '../helpers/gateServer.mjs'
import { SchemaProvider } from '../../src/contexts/SchemaContext'
import App from '../../src/App'

// Saving and undo from end to end: the real app, a real server with its own
// database file, and no stand-in between them. Only the browser is jsdom.

const dir = mkdtempSync(join(tmpdir(), 'plc-save-undo-'))
const realFetch = globalThis.fetch
let server; let origin

beforeAll(async () => {
  const port = await freePort()
  origin = `http://127.0.0.1:${port}`
  server = await startApp({ PORT: port, DB_PATH: join(dir, 'app.db'), ALLOW_DB_WRITES: undefined, REQUIRE_AUTH: undefined })
  // The app asks for '/api/…' on its own origin; here the server is elsewhere.
  vi.stubGlobal('fetch', (url, init) => realFetch(String(url).startsWith('/') ? origin + url : url, init))
}, 60000)
afterEach(cleanup)
afterAll(() => {
  vi.unstubAllGlobals()
  server?.kill()
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* released a moment later on Windows */ }
})

const patient = { timeout: 20000, interval: 100 }
const click = (el) => act(async () => { fireEvent.click(el) })
const total = () => Number(document.body.textContent.match(/of\s+(\d+)\s+total/)?.[1] ?? NaN)
const undo = () => document.querySelector('button[title^="Undo"]')
const redo = () => document.querySelector('button[title^="Redo"]')
const addRow = () => screen.getAllByRole('button', { name: /Add Row/ })[0]
const saved = async () => (await (await realFetch(`${origin}/api/schemas/default/working`)).json()).doc

/** Open the app as after closing the browser: nothing cached, on the PLC model. */
async function openPlcModel() {
  localStorage.clear()
  localStorage.setItem('bbf_tour_seen', '1')
  localStorage.setItem('bbf_active_tab', 'table')
  render(<SchemaProvider><App /></SchemaProvider>)
  await click(await screen.findByRole('button', { name: /Open PLC model/i }, patient))
  await vi.waitFor(() => expect(total()).toBeGreaterThan(0), patient)
}

describe('the PLC model is saved on the server, and so is its undo history', () => {
  it('two edits survive a reload with an empty cache, and can still be undone', async () => {
    await openPlcModel()
    const start = total()
    await click(addRow())
    expect(undo()).toBeEnabled() // the very first edit can be undone
    await click(addRow())
    expect(total()).toBe(start + 2)
    await vi.waitFor(async () => expect((await saved())?.rows).toHaveLength(start + 2), patient)

    cleanup()
    await openPlcModel()
    await vi.waitFor(() => expect(total()).toBe(start + 2), patient)
    await vi.waitFor(() => expect(undo()).toBeEnabled(), patient)

    // One undo takes back one edit, down to where it started, and redo returns them.
    await click(undo())
    expect(total()).toBe(start + 1)
    await vi.waitFor(async () => expect((await saved())?.rows).toHaveLength(start + 1), patient)
    await click(undo())
    expect(total()).toBe(start)
    expect(undo()).toBeDisabled()
    await click(redo())
    expect(total()).toBe(start + 1)
    await click(redo())
    expect(total()).toBe(start + 2)

    // An edit made after an undo is one step too.
    await click(undo())
    await click(addRow())
    expect(total()).toBe(start + 2)
    await click(undo())
    expect(total()).toBe(start + 1)
    await click(undo())
    expect(total()).toBe(start)

    // Deleting asks first, in a window of its own; yes deletes, and undo brings it back.
    await click(screen.getAllByTitle('Delete row')[0])
    expect(await screen.findByText('Delete this row?', {}, patient)).toBeInTheDocument()
    expect(total()).toBe(start)
    await click(screen.getByRole('button', { name: 'Yes' }))
    expect(total()).toBe(start - 1)
    await click(undo())
    expect(total()).toBe(start)
  }, 90000)
})

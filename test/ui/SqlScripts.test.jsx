import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import { EditorView } from '@codemirror/view'

const mocks = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../../src/utils/api', () => ({
  api: {
    listDatabases: vi.fn(), introspectSchema: vi.fn(), listHistory: vi.fn(), listVirtualFks: vi.fn(),
    listScripts: vi.fn(), saveScript: vi.fn(), updateScript: vi.fn(), deleteScript: vi.fn(),
    scriptHistory: vi.fn(), scriptVersion: vi.fn(), gitFiles: vi.fn(), gitFile: vi.fn(),
  },
}))
// One object for every render: the editor re-derives its loaders from activeConnection's identity.
vi.mock('../../src/contexts/SchemaContext', () => {
  const ctx = {
    activeConnection: { id: 1, name: 'shop', type: 'postgresql', database: 'shop' },
    toast: mocks.toast,
    theme: 'light',
    setActiveTab: () => {},
  }
  return { useSchema: () => ctx }
})

import { api } from '../../src/utils/api'
import { registerPromptHost } from '../../src/utils/dialogs'
import SqlEditor from '../../src/components/SqlEditor.jsx'

let scripts
let unregister
let askedName
beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  mocks.toast.mockReset()
  scripts = []
  askedName = 'Monthly revenue'
  for (const f of Object.values(api)) f.mockReset()
  api.listDatabases.mockResolvedValue({ success: true, databases: ['shop'] })
  api.introspectSchema.mockResolvedValue({ success: true, tables: [] })
  api.listHistory.mockResolvedValue({ success: true, history: [{ id: 1, sql: 'SELECT 99' }] })
  api.listVirtualFks.mockResolvedValue({ success: true, vfks: [] })
  api.listScripts.mockImplementation(async () => ({ success: true, scripts: [...scripts] }))
  api.saveScript.mockImplementation(async ({ name, sql }) => {
    const id = scripts.length + 1
    scripts.push({ id, name, sql })
    return { success: true, id }
  })
  api.updateScript.mockImplementation(async (id, { sql }) => {
    const s = scripts.find((x) => x.id === id)
    if (!s) return { success: false, error: 'Script not found' }
    s.sql = sql
    return { success: true }
  })
  unregister = registerPromptHost((r) => r.resolve(askedName))
})
afterEach(() => { cleanup(); unregister() })

const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor'))
const text = () => view().state.doc.toString()
const type = (sql) => act(async () => { view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: sql } }) })
const openMenu = () => fireEvent.click(screen.getByTitle('Saved scripts'))
async function mount() {
  render(<SqlEditor />)
  await waitFor(() => expect(api.listScripts).toHaveBeenCalled())
}
async function save(label = /^(Save to the app database|Save changes to)/) {
  openMenu()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })) })
}

describe('saving a script again', () => {
  it('updates the script it came from instead of adding another', async () => {
    await mount()
    await type('SELECT 1')
    await save()
    await type('SELECT 2')
    await save()
    expect(api.saveScript).toHaveBeenCalledTimes(1)
    expect(api.updateScript).toHaveBeenCalledWith(1, { sql: 'SELECT 2' })
    expect(scripts).toEqual([{ id: 1, name: 'Monthly revenue', sql: 'SELECT 2' }])
  })

  it('does so for a script opened from the list', async () => {
    scripts = [{ id: 7, name: 'Old', sql: 'SELECT 1' }]
    await mount()
    openMenu()
    fireEvent.click(await screen.findByText('Old'))
    await type('SELECT 1, 2')
    await save()
    expect(api.saveScript).not.toHaveBeenCalled()
    expect(api.updateScript).toHaveBeenCalledWith(7, { sql: 'SELECT 1, 2' })
  })

  it('still knows which script the tab is after the editor is closed and opened again', async () => {
    await mount()
    await type('SELECT 1')
    await save()
    cleanup()
    await mount()
    expect(text()).toBe('SELECT 1')
    await type('SELECT 2')
    await save()
    expect(api.saveScript).toHaveBeenCalledTimes(1)
    expect(api.updateScript).toHaveBeenCalledWith(1, { sql: 'SELECT 2' })
  })

  it('can still save a copy under another name', async () => {
    await mount()
    await type('SELECT 1')
    await save()
    await type('SELECT 2')
    askedName = 'Copy'
    await save(/Save as a new script/)
    expect(scripts).toEqual([{ id: 1, name: 'Monthly revenue', sql: 'SELECT 1' }, { id: 2, name: 'Copy', sql: 'SELECT 2' }])
    await type('SELECT 3')
    await save()
    expect(api.updateScript).toHaveBeenLastCalledWith(2, { sql: 'SELECT 3' })
  })

  it('asks for a name again when the script was deleted meanwhile', async () => {
    await mount()
    await type('SELECT 1')
    await save()
    scripts = []
    await type('SELECT 2')
    await save()
    expect(api.saveScript).toHaveBeenCalledTimes(2)
  })

  // Each of these puts another document in the tab: Save must not write it over script 7.
  it.each([
    ['a .sql file', async () => {
      openMenu()
      const input = document.querySelector('input[type="file"]')
      fireEvent.change(input, { target: { files: [new File(['DELETE FROM t'], 'other.sql')] } })
      await waitFor(() => expect(text()).toBe('DELETE FROM t'))
    }],
    ['a cleared editor', async () => {
      fireEvent.click(screen.getByTitle('Clear editor and results'))
      await type('SELECT 5')
    }],
  ])('leaves the saved script alone after loading %s into its tab', async (_, load) => {
    scripts = [{ id: 7, name: 'Old', sql: 'SELECT 1' }]
    await mount()
    openMenu()
    fireEvent.click(await screen.findByText('Old'))
    await load()
    askedName = 'New one'
    await save()
    expect(api.updateScript).not.toHaveBeenCalled()
    expect(scripts[0].sql).toBe('SELECT 1')
  })

  it('offers the versions of one script only in the tab that holds it', async () => {
    api.scriptHistory.mockResolvedValue({ success: true, versions: [{ id: 3, saved_at: 'today', size: 8 }] })
    await mount()
    await type('SELECT 1')
    await save()
    await act(async () => { fireEvent.click(screen.getByTitle('Every earlier version of this saved script')) })
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('New query tab'))
    // Restored here and saved, this script's old text would replace whatever this tab is.
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
  })

  it('never writes over a script that only shares the number', async () => {
    localStorage.setItem('bbf_sql_tabs_1', JSON.stringify([{ sql: 'SELECT 1', scriptId: 7, name: 'Old' }]))
    scripts = [{ id: 7, name: 'Somebody else\'s', sql: 'SELECT 42' }]
    await mount()
    await save()
    expect(api.updateScript).not.toHaveBeenCalled()
    expect(scripts[0].sql).toBe('SELECT 42')
  })
})

describe('browser storage full', () => {
  it('is said once, not silently swallowed', async () => {
    const real = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(k, v) {
      if (k.startsWith('bbf_sql_tabs_')) throw new DOMException('full', 'QuotaExceededError')
      return real.call(this, k, v)
    })
    await mount()
    await type('SELECT 1')
    await type('SELECT 2')
    const told = mocks.toast.mock.calls.filter(([m]) => /tabs are not being saved/.test(m))
    expect(told).toHaveLength(1)
    expect(told[0][1]).toBe('error')
  })
})

describe('a script that is only in the git folder', () => {
  it('is listed in the Scripts menu and opens under its file name', async () => {
    api.gitFiles.mockResolvedValue({ success: true, files: ['team/pulled'] })
    api.gitFile.mockResolvedValue({ success: true, content: 'SELECT 42' })
    await mount()
    openMenu()
    const item = await screen.findByRole('button', { name: 'team/pulled' })
    await act(async () => { fireEvent.click(item) })
    expect(api.gitFile).toHaveBeenCalledWith('team/pulled')
    expect(text()).toBe('SELECT 42')
    // The name stays on the tab after the editor is closed, so Commit still means that file.
    await waitFor(() => expect(localStorage.getItem(Object.keys(localStorage).find((k) => /tabs/i.test(k)))).toContain('team/pulled'))
  })
})


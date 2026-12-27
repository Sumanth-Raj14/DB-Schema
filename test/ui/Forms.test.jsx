import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'

// B53's start-up scripts and window behaviour; the full journey runs in Chrome
// (scripts/verify-forms.mjs).
const toast = vi.fn()
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ({ toast, activeConnection: null }) }))
vi.mock('../../src/utils/api.js', () => ({ api: {
  getConnections: async () => ({ connections: [{ id: 1, name: 'shop', type: 'sqlite' }] }),
  listProjects: async () => ({ success: true, projects: [{ id: '4', name: 'Shared', items: [] }] }),
  fetchRows: async () => ({ success: true, rows: [{ id: 1, note: 'one' }, { id: 2, note: 'two' }], fields: ['id', 'note'], total: 2 }),
} }))
const scripts = vi.fn()
vi.mock('../../src/utils/formScript.js', () => ({ ScriptSession: class {
  constructor(o) { this.o = o }
  async start() { return true }
  async fire(key) { const s = this.o.scripts.find((x) => x.key === key && x.code); if (s) scripts(s.code); return { ok: true } }
  stop() {}
  push() {}
} }))
import { FormWindows } from '../../src/components/FormWindow.jsx'
import { cleanRichText, openForm, runStartup } from '../../src/utils/formHost.js'
import ProjectManager from '../../src/components/ProjectManager.jsx'
import PromptHost from '../../src/components/PromptHost.jsx'

const source = { connection: 'shop', kind: 'table', table: 't', keyColumns: ['id'] }
const def = (title) => ({ title, source, controls: [{ type: 'lineedit', name: 'note', field: 'note' }] })
beforeEach(() => { localStorage.clear(); toast.mockClear(); scripts.mockClear() })
afterEach(cleanup)

describe('B53 form windows', () => {
  it('several are open at once, none modal, and closing one with changes asks', async () => {
    render(<><FormWindows /><PromptHost /></>)
    openForm({ def: def('A') }); openForm({ def: def('B') })
    const a = await screen.findByRole('dialog', { name: 'A' })
    expect(screen.getByRole('dialog', { name: 'B' })).not.toHaveAttribute('aria-modal')
    const note = await within(a).findByRole('textbox', { name: 'note' })
    await waitFor(() => expect(note).toHaveValue('one'))
    fireEvent.change(note, { target: { value: 'changed' } })
    fireEvent.click(within(a).getByRole('button', { name: 'Close A' }))
    const asked = async () => within(await screen.findByRole('dialog', { name: 'Close without saving?' }))
    fireEvent.click((await asked()).getByText('Cancel'))
    expect(note).toHaveValue('changed')
    fireEvent.click(within(a).getByRole('button', { name: 'Close A' }))
    fireEvent.click((await asked()).getByText('Close'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'A' })).toBeNull())
    expect(screen.getByRole('dialog', { name: 'B' })).toBeInTheDocument()
  })

  it('opening a project runs its start-up scripts, and only those', async () => {
    render(<FormWindows />)
    const item = (name, startup) => ({ id: name, kind: 'script', name, payload: { language: 'js', code: name, startup } })
    expect(runStartup({ name: 'P', items: [item('yes', true), item('no', false)] })).toBe(1)
    await waitFor(() => expect(scripts.mock.calls).toEqual([['yes']]))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('projects on the server are listed beside the local ones', async () => {
    render(<ProjectManager close={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /^(On the server )?Shared$/ }))
    expect(screen.getByText('This project is empty.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Form' })).toBeEnabled()
  })

  it('rich text from the database cannot carry anything but formatting', () => {
    expect(cleanRichText('<p onclick="x()">a<script>b</script><a href="javascript:c">d</a><b style="e">f</b></p><!--g-->')).toBe('<p>ad<b>f</b></p>')
    expect(cleanRichText('<svg><style><img src=x onerror=y></style></svg><math><mi>z</mi></math><iframe srcdoc="q"></iframe>')).not.toMatch(/<(svg|img|math|iframe|style)|onerror/)
  })
})

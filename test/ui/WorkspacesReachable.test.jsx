import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import WorkspacesModal from '../../src/components/WorkspacesModal.jsx'
import PromptHost from '../../src/components/PromptHost.jsx'
import { loadWorkspaces } from '../../src/utils/workspaces.js'

// A feature is only done when it is reachable. The unit tests cover the store;
// these cover the part that was missing last time — that a user can get to it
// and that the buttons are wired to the store rather than to nothing.

const toast = vi.fn()
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({ toast, activeConnection: { id: 7, name: 'shop' } }),
}))

beforeEach(() => { localStorage.clear(); toast.mockClear() })
afterEach(cleanup)

describe('Workspaces', () => {
  it('starts empty and says so', () => {
    render(<WorkspacesModal close={() => {}} />)
    expect(screen.getByText(/No workspaces saved yet/i)).toBeInTheDocument()
  })

  it('saves the current session under a typed name', async () => {
    localStorage.setItem('bbf_active_tab', 'sql')
    localStorage.setItem('bbf_sql_tabs_7', '[{"sql":"SELECT 1"}]')
    render(<><WorkspacesModal close={() => {}} /><PromptHost /></>)

    fireEvent.click(screen.getByRole('button', { name: /Save current workspace/i }))
    const input = await screen.findByRole('textbox')
    fireEvent.change(input, { target: { value: 'Billing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByText('Billing')).toBeInTheDocument())
    const saved = loadWorkspaces(localStorage)
    expect(saved).toHaveLength(1)
    expect(saved[0].keys.bbf_sql_tabs_7).toBe('[{"sql":"SELECT 1"}]')
    expect(saved[0].connectionId).toBe(7)
  })

  it('cancelling the name prompt saves nothing', async () => {
    render(<><WorkspacesModal close={() => {}} /><PromptHost /></>)
    fireEvent.click(screen.getByRole('button', { name: /Save current workspace/i }))
    await screen.findByRole('textbox')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(loadWorkspaces(localStorage)).toHaveLength(0))
  })

  it('lists what each workspace holds, and deletes one', async () => {
    localStorage.setItem('bbf_workspaces', JSON.stringify([
      { name: 'Billing', savedAt: '5 Jan', keys: { 'bbf_sql_tabs_7': 'x', 'bbf_dash_7': 'y' } },
      { name: 'Migration', keys: {} },
    ]))
    render(<WorkspacesModal close={() => {}} />)

    expect(screen.getByText(/1 connection with SQL tabs/)).toBeInTheDocument()
    expect(screen.getByText(/no open editors/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete Billing' }))
    await waitFor(() => expect(screen.queryByText('Billing')).toBeNull())
    expect(loadWorkspaces(localStorage).map((w) => w.name)).toEqual(['Migration'])
  })
})

describe('the Tools menu can actually open it', () => {
  it('TopNav has a Workspaces entry wired to the modal', async () => {
    // Guards the failure mode from the last audit: a built feature with no way
    // in. Reads the source rather than rendering TopNav's whole dependency tree.
    // Vite's ?raw import: no node:fs, and no file-URL resolution to get wrong.
    const src = (await import('../../src/components/TopNav.jsx?raw')).default
    expect(src).toMatch(/setActiveModal\('workspaces'\)/)
    const app = (await import('../../src/App.jsx?raw')).default
    expect(app).toMatch(/activeModal === 'workspaces'/)
    expect(app).toMatch(/<WorkspacesModal/)
  })
})

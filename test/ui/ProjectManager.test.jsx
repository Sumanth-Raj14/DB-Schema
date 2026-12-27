import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import ProjectManager from '../../src/components/ProjectManager.jsx'
import PromptHost from '../../src/components/PromptHost.jsx'
import { loadProjects, PROJECT_FORMAT } from '../../src/utils/projects.js'

// The store is covered by test/projects.test.mjs. These mount the component,
// because the failure this guards is the one from the last audit: a panel that
// throws on render, or buttons wired to nothing, with a green build either way.

const toast = vi.fn()
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({ toast, activeConnection: { id: 7, name: 'shop' } }),
}))

beforeEach(() => { localStorage.clear(); toast.mockClear() })
afterEach(cleanup)

const mount = () => render(<><ProjectManager close={() => {}} /><PromptHost /></>)

describe('ProjectManager', () => {
  it('mounts empty and says so', () => {
    mount()
    expect(screen.getByText(/No projects yet/i)).toBeInTheDocument()
  })

  it('creates a project from a typed name and selects it', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New project/i }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'New project' }), {
      target: { value: 'Billing migration' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(screen.getByText(/This project is empty/i)).toBeInTheDocument())
    expect(loadProjects(localStorage).map((p) => p.name)).toEqual(['Billing migration'])
  })

  it('cancelling the name prompt creates nothing', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New project/i }))
    await screen.findByRole('textbox', { name: 'New project' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(loadProjects(localStorage)).toHaveLength(0))
  })

  it('adds the open connection as a reference, grouped by kind', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New project/i }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'New project' }), { target: { value: 'Billing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    fireEvent.click(await screen.findByRole('button', { name: /Add current connection/i }))
    await waitFor(() => expect(screen.getByText('connection (1)')).toBeInTheDocument())
    expect(loadProjects(localStorage)[0].items[0].payload).toEqual({ connectionId: 7 })

    fireEvent.click(screen.getByRole('button', { name: 'Remove shop' }))
    await waitFor(() => expect(loadProjects(localStorage)[0].items).toHaveLength(0))
  })

  it('renames and deletes a project through the prompts', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New project/i }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'New project' }), { target: { value: 'Old' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Rename Old' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Rename project' }), { target: { value: 'New' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(loadProjects(localStorage)[0].name).toBe('New'))

    fireEvent.click(screen.getByRole('button', { name: 'Delete New' }))
    // askConfirm renders no text field: the question alone, then the button.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(loadProjects(localStorage)).toHaveLength(0))
  })

  it('exports the selected project and imports it back', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New project/i }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'New project' }), { target: { value: 'Billing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    fireEvent.click(await screen.findByRole('button', { name: /Add current connection/i }))

    fireEvent.click(screen.getByRole('button', { name: /Export selected/i }))
    const area = await screen.findByRole('textbox', { name: 'Project file' })
    await waitFor(() => expect(area.value).toContain(PROJECT_FORMAT))

    // Same file, same app: the id collides, so it must arrive as a second
    // project and say so rather than replacing the first.
    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }))
    await waitFor(() => expect(loadProjects(localStorage)).toHaveLength(2))
    const [first, second] = loadProjects(localStorage)
    expect(second.id).not.toBe(first.id)
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/already uses that id/), 'warning')
  })

  it('refuses a pasted file that is not a project, and stores nothing', async () => {
    mount()
    fireEvent.change(screen.getByRole('textbox', { name: 'Project file' }), {
      target: { value: '{"format":"evil","project":{"name":"x"}}' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }))

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Not a bbf-project file/), 'error'))
    expect(loadProjects(localStorage)).toHaveLength(0)
  })

  it('imports a project file and drops the credentials in it', async () => {
    mount()
    fireEvent.change(screen.getByRole('textbox', { name: 'Project file' }), {
      target: {
        value: JSON.stringify({
          format: PROJECT_FORMAT,
          version: 1,
          project: {
            id: 'from-a-colleague',
            name: 'Shared work',
            items: [{ kind: 'connection', name: 'prod', payload: { connectionId: 3, password: 'hunter2' } }],
          },
        }),
      },
    })
    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }))

    // The name appears twice once imported (in the list and as the heading), so
    // assert on the row's own control rather than the text.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Shared work' })).toBeInTheDocument())
    expect(screen.getByText('connection (1)')).toBeInTheDocument()
    expect(localStorage.getItem('bbf_projects')).not.toContain('hunter2')
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Credentials are never imported/), 'warning')
  })
})

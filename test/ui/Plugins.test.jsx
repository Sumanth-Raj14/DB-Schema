import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

// Plug-ins on screen: the window that says where they come from, and their engines in the picker.
const ctx = { activeConnection: null, toast: vi.fn(), setActiveConnection: vi.fn() }
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))
vi.mock('../../src/utils/api', () => ({
  api: {
    getConnections: vi.fn(async () => ({ connections: [] })),
    getPlugins: vi.fn(async () => ({
      folder: '/srv/app/plugins',
      engines: [{ id: 'json-folder', type: 'plugin:json-folder', label: 'JSON folder (example)', fileBased: true, port: 0 }],
      panels: [{ id: 'hello-panel', label: 'IN list builder', path: 'plugins/panel/key/hello-panel' }],
      errors: [{ plugin: 'broken-one', error: 'boom on load' }],
    })),
    pluginPanelUrl: (path) => `/api/${path}`,
  },
}))
import PluginsModal from '../../src/components/PluginsModal.jsx'
import ConnectionManager from '../../src/components/ConnectionManager.jsx'

afterEach(cleanup)

describe('plug-ins', () => {
  it('shows the folder, what loaded and what did not, and frames a panel with scripts only', async () => {
    render(<PluginsModal close={() => {}} />)
    expect(await screen.findByText('/srv/app/plugins')).toBeTruthy()
    expect(screen.getByText('JSON folder (example)')).toBeTruthy()
    expect(screen.getByText('broken-one')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'IN list builder' }))
    const frame = screen.getByTitle('IN list builder')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('src')).toBe('/api/plugins/panel/key/hello-panel')
  })

  it('lists a plug-in engine with the others and asks for what it needs', async () => {
    render(<ConnectionManager />)
    fireEvent.click((await screen.findAllByRole('button', { name: /New connection/ }))[0])
    const option = await screen.findByRole('option', { name: 'JSON folder (example)' })
    expect(option.parentElement.label).toBe('Plug-ins')
    fireEvent.change(screen.getByLabelText(/^Engine/), { target: { value: 'plugin:json-folder' } })
    expect(screen.getByLabelText('File Path')).toBeTruthy()
  })
})

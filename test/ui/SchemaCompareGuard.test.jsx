import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { introspectSchema: vi.fn(), executeQuery: vi.fn() } }))
import { api } from '../../src/utils/api'
import SchemaCompareModal from '../../src/components/SchemaCompareModal.jsx'
import PromptHost from '../../src/components/PromptHost.jsx'

const connections = [
  { id: 1, name: 'Dev', type: 'postgres' },
  { id: 2, name: 'Prod', type: 'postgres', environment: 'production' },
]
const catalog = (columns) => ({
  success: true, engine: 'postgresql', schemas: ['app'], defaultSchema: 'app',
  tables: [{ name: 't', schema: 'app', type: 'BASE TABLE', columns: columns.map((name) => ({ name, type: 'int' })) }],
})

beforeEach(() => {
  api.introspectSchema.mockImplementation(async (id) => catalog(id === 1 ? ['a', 'b'] : ['a']))
  api.executeQuery.mockReset().mockResolvedValue({ success: true })
  window.confirm = vi.fn(() => true)
})
afterEach(cleanup)

const open = async () => {
  const props = { open: true, onClose: vi.fn(), toast: vi.fn(), activeConnection: connections[0] }
  const view = (list) => <><SchemaCompareModal {...props} connections={list} /><PromptHost /></>
  const { rerender } = render(view(connections))
  fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
  const apply = await screen.findByRole('button', { name: /Apply to target/ })
  return { ...props, apply, setConnections: (list) => rerender(view(list)) }
}
const prompt = () => screen.findByRole('textbox', { name: /marked PRODUCTION/ })

it('a production target is not written to until its name is typed', async () => {
  const { apply } = await open()
  fireEvent.click(apply)
  const input = await prompt()
  expect(api.executeQuery).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: 'Prod' } })
  fireEvent.click(screen.getByRole('button', { name: /proceed/ }))
  await waitFor(() => expect(api.executeQuery).toHaveBeenCalled())
  expect(api.executeQuery.mock.calls[0].slice(0, 2)).toEqual([2, 'ALTER TABLE "app"."t" ADD COLUMN "b" int;'])
})

it('refusing the production question applies nothing, and Esc leaves the comparison open', async () => {
  const { apply, onClose } = await open()
  fireEvent.click(apply)
  const input = await prompt()
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('textbox', { name: /marked PRODUCTION/ })).not.toBeInTheDocument())
  expect(api.executeQuery).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

it('nothing is applied when the target connection is gone', async () => {
  const { apply, toast, setConnections } = await open()
  setConnections([])
  fireEvent.click(apply)
  await waitFor(() => expect(toast).toHaveBeenCalledWith('The target connection is no longer available', 'error'))
  expect(window.confirm).not.toHaveBeenCalled()
  expect(api.executeQuery).not.toHaveBeenCalled()
})

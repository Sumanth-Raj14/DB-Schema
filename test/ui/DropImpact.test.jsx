import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { tableOp: vi.fn(), executeQuery: vi.fn(), objectDependencies: vi.fn() } }))
import { api } from '../../src/utils/api'
import TableOpsModal from '../../src/components/TableOpsModal.jsx'
import ObjectEditorModal from '../../src/components/ObjectEditorModal.jsx'

afterEach(cleanup)

const shop = { id: 4, name: 'shop', type: 'sqlite' }
const answer = { success: true, partial: true, summary: '', referencedBy: [{ table: 'orders', columns: ['customer_id'] }], mentionedBy: ['names'] }

describe('what a drop reaches is shown before it runs', () => {
  it('in the drop table dialog', async () => {
    api.objectDependencies.mockResolvedValue(answer)
    render(<TableOpsModal request={{ schema: 'main', table: 'customer', op: 'drop' }} connection={shop} onClose={() => {}} />)
    await screen.findByText('orders (customer_id)')
    expect(document.body.textContent).toContain('mention it by name: names')
    expect(document.body.textContent).toContain('has not been checked')
    expect(api.objectDependencies).toHaveBeenCalledWith(4, { database: undefined, schema: 'main', name: 'customer' })
  })

  it('says so when it could not be checked, rather than showing nothing', async () => {
    api.objectDependencies.mockRejectedValue(new Error('down'))
    render(<TableOpsModal request={{ table: 'customer', op: 'drop' }} connection={shop} onClose={() => {}} />)
    await screen.findByText('What depends on this could not be checked.')
  })

  it('in the object editor, for a view on an engine with no catalogue', async () => {
    api.objectDependencies.mockResolvedValue({ ...answer, referencedBy: [], mentionedBy: ['report'] })
    api.executeQuery.mockResolvedValue({ success: true, rows: [] })
    render(<ObjectEditorModal open connection={shop} schema={{ tables: [{ name: 'names', type: 'VIEW', definition: 'CREATE VIEW names AS SELECT 1' }] }} onClose={() => {}} />)
    fireEvent.click(screen.getByText('names'))
    fireEvent.click(await screen.findByRole('button', { name: 'Drop' }))
    await screen.findByText('report')
  })
})

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import EditTableModal from '../../src/components/EditTableModal.jsx'
import RelationshipModal from '../../src/components/RelationshipModal.jsx'

const column = (name) => ({ name, type: 'int', nullable: true })
const users = { schema: 'sales', name: 'users', columns: [column('id')], foreignKeys: [{ name: 'fk_old', columns: ['id'], refTable: 'x', refColumns: ['id'] }] }
afterEach(cleanup)

describe('The diagram editors act on the table of the right schema', () => {
  it('writes the schema into every ALTER and index', () => {
    render(<EditTableModal table={users} dialect="postgresql" connectionId={1} onClose={() => {}} toast={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Add column/ }))
    fireEvent.click(screen.getByRole('button', { name: /Add index/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /^id$/ }))
    const sql = document.querySelector('pre').textContent
    expect(sql).toContain('ALTER TABLE "sales"."users" ADD COLUMN')
    expect(sql).toMatch(/CREATE INDEX .* ON "sales"\."users"/)
  })

  it('writes both schemas into a new foreign key', () => {
    render(<RelationshipModal fromTable={users} toTable={{ schema: 'ref', name: 'region', columns: [column('id')] }} dialect="postgresql" connectionId={1} onClose={() => {}} toast={() => {}} />)
    expect(document.querySelector('pre').textContent).toContain('ALTER TABLE "sales"."users" ADD CONSTRAINT')
    expect(document.querySelector('pre').textContent).toContain('REFERENCES "ref"."region"')
  })
})

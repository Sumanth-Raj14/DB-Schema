import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { executeQuery: vi.fn(), objectDependencies: vi.fn() } }))
import ObjectEditorModal from '../../src/components/ObjectEditorModal.jsx'

afterEach(cleanup)

const pg = { id: 1, name: 'db', type: 'postgresql' }
const schema = { tables: [], sequences: [{ schema: 'public', name: 'ticket' }] }
const button = (name) => screen.getByRole('button', { name })
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const sql = () => [...document.querySelectorAll('pre')].map((p) => p.textContent)

describe('sequences in the object editor', () => {
  it('creates one with the start and step typed', () => {
    render(<ObjectEditorModal open connection={pg} schema={schema} onClose={() => {}} />)
    fireEvent.click(button('sequence'))
    type('Object name', 'invoice_no')
    type('Start with', '1000')
    type('Increment by', '10')
    fireEvent.click(button('Review CREATE SEQUENCE'))
    expect(sql()).toEqual(['CREATE SEQUENCE "invoice_no" START WITH 1000 INCREMENT BY 10 NO CYCLE'])
  })

  it('restarts an existing one, or changes only its step', () => {
    render(<ObjectEditorModal open connection={pg} schema={schema} onClose={() => {}} />)
    fireEvent.click(screen.getByText('ticket'))
    expect(button('Review changes').disabled).toBe(true)
    type('Increment by', '5')
    fireEvent.click(button('Review changes'))
    expect(sql()).toEqual(['ALTER SEQUENCE "public"."ticket" INCREMENT BY 5'])
    type('Restart with', '500')
    fireEvent.click(button('Review changes'))
    expect(sql()).toEqual(['ALTER SEQUENCE "public"."ticket" RESTART WITH 500 INCREMENT BY 5'])
    expect(document.body.textContent).toContain('already in use')
  })
})

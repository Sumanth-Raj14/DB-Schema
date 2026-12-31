import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: {} }))
import MockDataModal from '../../src/components/MockDataModal.jsx'
import { LOCALES } from '../../src/utils/mockLocales.js'

afterEach(cleanup)
const previewCells = () => [...document.querySelectorAll('table')[1].querySelectorAll('tbody td')].map((td) => td.textContent)

describe('names and cities in another language', () => {
  it('is offered once a column uses them, and changes what is generated', () => {
    render(<MockDataModal table={{ name: 'people' }} columns={[{ name: 'town', type: 'text' }]} connectionId={4} onClose={() => {}} toast={() => {}} />)
    expect(screen.queryByText('Names and cities')).toBeNull()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'city' } })
    fireEvent.change(screen.getByLabelText('Names and cities'), { target: { value: 'ko' } })
    const cells = previewCells()
    expect(cells).toHaveLength(5)
    for (const city of cells) expect(LOCALES.ko.city).toContain(city)
  })
})

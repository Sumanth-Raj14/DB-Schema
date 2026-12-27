import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ResultChart from '../../src/components/ResultChart.jsx'

afterEach(cleanup)

const fields = ['region', 'sales', 'note']
const rows = [
  { region: 'North', sales: 120, note: 'a' },
  { region: 'South', sales: '1,340', note: 'b' },
  { region: 'North', sales: 80, note: 'c' },
]

// The control bar renders exactly two selects, X then Y (no <label for>, so
// query by position rather than inventing an accessible name the app lacks).
const xPicker = () => screen.getAllByRole('combobox')[0]
const yPicker = () => screen.getAllByRole('combobox')[1]

describe('ResultChart', () => {
  it('renders a bar chart by default with a sane X/Y default', () => {
    render(<ResultChart rows={rows} fields={fields} />)

    // 'sales' parses as numeric (thousands separator included); 'region' does not.
    expect(screen.getByText('sales by region')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'bar chart' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Bar/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('offers only numeric columns as Y and non-numeric as the default X', () => {
    render(<ResultChart rows={rows} fields={fields} />)

    const yOptions = [...yPicker().options].map((o) => o.value)
    expect(yOptions).toEqual(['sales'])
    expect(yPicker()).toHaveValue('sales')

    const xOptions = [...xPicker().options].map((o) => o.value)
    expect(xOptions).toEqual(fields)
    expect(xPicker()).toHaveValue('region')
  })

  it('re-renders when the chart type changes', () => {
    render(<ResultChart rows={rows} fields={fields} />)

    fireEvent.click(screen.getByRole('button', { name: /Line/ }))
    expect(screen.getByRole('img', { name: 'line chart' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Area/ }))
    expect(screen.getByRole('img', { name: 'area chart' })).toBeInTheDocument()

    // pie swaps the axis labels for Category/Value and renders a legend
    fireEvent.click(screen.getByRole('button', { name: /Pie/ }))
    expect(screen.getByRole('img', { name: 'pie chart' })).toBeInTheDocument()
    expect(screen.getByText('Category')).toBeInTheDocument()
    expect(screen.getByText('Value')).toBeInTheDocument()
    // duplicate X categories are summed for pie/bar: North = 120 + 80
    expect(screen.getByText(/^200 ·/)).toBeInTheDocument()
  })

  it('follows an explicit X selection', () => {
    render(<ResultChart rows={rows} fields={fields} />)
    fireEvent.change(xPicker(), { target: { value: 'note' } })
    expect(screen.getByText('sales by note')).toBeInTheDocument()
  })

  it('degrades gracefully with no rows', () => {
    expect(() => render(<ResultChart rows={[]} fields={fields} />)).not.toThrow()
    expect(screen.getByText('No data to visualize.')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /chart/ })).not.toBeInTheDocument()
  })

  it('degrades gracefully with no props at all', () => {
    expect(() => render(<ResultChart />)).not.toThrow()
    expect(screen.getByText('No data to visualize.')).toBeInTheDocument()
  })

  it('explains a result set with no numeric column instead of charting nothing', () => {
    render(<ResultChart rows={[{ a: 'x' }, { a: 'y' }]} fields={['a']} />)
    expect(screen.getByText('No numeric column to chart.')).toBeInTheDocument()
    expect(yPicker()).toBeDisabled()
  })
})

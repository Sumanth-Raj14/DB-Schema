import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

// Time-series databases on screen: what a table says about itself, that a
// database whose columns come from the data offers no way to change them, and
// that the form asks for a bucket and a token where the server wants those.

const ctx = { activeConnection: null, toast: vi.fn(), setActiveModal: vi.fn(), setActiveConnection: vi.fn(), setActiveTab: vi.fn(), measurements: [], rows: [] }
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))

const db = vi.hoisted(() => ({ connections: [], introspection: null }))
vi.mock('../../src/utils/api', () => {
  const known = {
    getConnections: vi.fn(async () => ({ connections: db.connections })),
    listDatabases: vi.fn(async () => ({ success: true, databases: [] })),
    introspectSchema: vi.fn(async () => db.introspection),
  }
  const api = new Proxy(known, { get: (t, k) => (k in t ? t[k] : (t[k] = vi.fn(async () => ({ success: true })))) })
  return { api, default: api }
})
import LiveTableEditor from '../../src/components/LiveTableEditor.jsx'
import ConnectionManager from '../../src/components/ConnectionManager.jsx'

beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  localStorage.clear()
})
afterEach(cleanup)

const open = async (type, table) => {
  db.connections = [{ id: 3, name: 'plant', type, host: 'h', port: 1, database: 'd' }]
  db.introspection = { success: true, database: 'd', schemas: [table.schema], defaultSchema: table.schema, tables: [{ kind: 'table', primaryKey: [], foreignKeys: [], ...table }] }
  ctx.activeConnection = db.connections[0]
  render(<LiveTableEditor />)
  fireEvent.click(await screen.findByTitle(`${table.schema}.${table.name}`))
}

describe('a time-series table', () => {
  it('T7 shows its time column, partitions and retention, and stays editable in QuestDB', async () => {
    await open('questdb', {
      schema: 'public', name: 'trades',
      timeSeries: { timeColumn: 'ts', partition: 'DAY', retention: '30 DAY', dedupKeys: ['ts', 'sym'] },
      columns: [{ name: 'ts', type: 'TIMESTAMP', nullable: false }, { name: 'sym', type: 'SYMBOL', nullable: true }],
    })
    for (const [label, value] of [['Time column', 'ts'], ['One partition per', 'DAY'], ['Kept for', '30 DAY'], ['Duplicates replaced by', 'ts, sym']]) {
      expect(within(screen.getByText(label).parentElement).getByText(value)).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: /New table/ })).toBeInTheDocument()
    expect(screen.getByDisplayValue('sym')).toBeEnabled()
  })

  it('T7 of InfluxDB cannot be changed here, and says why', async () => {
    await open('influxdb', {
      schema: 'autogen', name: 'cpu', timeSeries: { kind: 'measurement', timeColumn: 'time', tags: ['host'] },
      columns: [{ name: 'time', type: 'timestamp', nullable: false }, { name: 'host', type: 'text', nullable: true }],
    })
    expect(screen.getByText(/The columns come from the data/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /New table/ })).toBeNull()
    expect(screen.getByDisplayValue('host')).toBeDisabled()
  })
})

describe('the connection form', () => {
  it('T7 asks for what the server wants', async () => {
    db.connections = [
      { id: 1, name: 'flux', type: 'influxdb', host: 'h', port: 8086 },
      { id: 2, name: 'tsdb', type: 'opentsdb', host: 'h', port: 4242 },
      { id: 3, name: 'pg', type: 'postgresql', host: 'h', port: 5433 },
    ]
    ctx.activeConnection = null
    render(<ConnectionManager />)
    const edit = async (name) => {
      let card = await screen.findByText(name)
      while (!within(card).queryByTitle('Edit')) card = card.parentElement
      fireEvent.click(within(card).getByTitle('Edit'))
    }
    await edit('flux')
    for (const label of ['Database or bucket', 'User or organisation', 'Password or token']) expect(await screen.findByText(label)).toBeInTheDocument()
    expect(screen.getByText(/InfluxDB 2: the organisation and an API token/)).toBeInTheDocument()
    await edit('tsdb')
    expect(await screen.findByText('Username')).toBeInTheDocument()
    expect(screen.queryByText('Database')).toBeNull()
    await edit('pg')
    expect(await screen.findByText('Database')).toBeInTheDocument()
    const group = document.querySelector('optgroup[label="Time series"]')
    for (const name of ['TimescaleDB', 'QuestDB', 'InfluxDB', 'Prometheus', 'VictoriaMetrics', 'OpenTSDB', 'Graphite']) expect(within(group).getByText(name)).toBeInTheDocument()
  })
})

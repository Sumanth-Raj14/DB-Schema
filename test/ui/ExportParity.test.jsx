import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { LiveCommandsView } from '../../src/components/LiveDbTabs.jsx'

// The database lane exported 32 formats while the PLC lane exported 42, for no
// reason other than that the non-relational engines and the diagram renderers
// were written on the PLC side first — relationalToModel() feeds them a live
// schema just as well. This pins the ones that were missing.
vi.mock('../../src/utils/sqlDumpExport', () => ({ downloadSqlDump: async () => ({ success: true }) }))

const model = {
  database: 'shop',
  schemas: [{
    name: 'public',
    tables: [{
      name: 'orders', kind: 'table',
      columns: [{ name: 'id', type: 'integer', primaryKey: true }],
      foreignKeys: [], indexes: [],
    }],
    views: [],
  }],
}

afterEach(cleanup)

// PLC-only by nature: Line Protocol and MQTT describe the register model, and
// "JSON Archive" is the app's own save file — none of them describe a database.
const SHARED = [
  'ClickHouse', 'MongoDB', 'Neo4j Cypher', 'Cassandra CQL', 'Redis', 'Vector DB',
  'SVG diagram', 'PDF diagram',
]

describe('the database lane exports every format the PLC lane does', () => {
  it.each(SHARED)('offers %s', (label) => {
    render(<LiveCommandsView model={model} connection={{ id: 1, type: 'postgresql', database: 'shop' }} toast={() => {}} />)
    expect(screen.getByRole('button', { name: new RegExp(label, 'i') })).toBeInTheDocument()
  })

  it('still offers the relational formats it already had', () => {
    render(<LiveCommandsView model={model} connection={{ id: 1, type: 'postgresql', database: 'shop' }} toast={() => {}} />)
    for (const label of ['Prisma', 'DBML', 'Avro', 'Protobuf', 'SQL dump']) {
      expect(screen.getByRole('button', { name: new RegExp(label, 'i') })).toBeInTheDocument()
    }
  })
})

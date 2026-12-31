import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { getConnections: vi.fn(async () => ({ connections: [] })), mongoOp: vi.fn() } }))
import { api } from '../../src/utils/api'
import MongoToolsModal from '../../src/components/MongoToolsModal.jsx'

beforeEach(() => {
  api.mongoOp.mockReset()
  api.mongoOp.mockImplementation(async (b) => {
    if (b.op === 'aggregate') return { success: true, rows: [{ _id: 'London', n: 2 }], pipeline: [...b.stages.map((s) => ({ [s.op]: s.spec })), { $limit: 1000 }] }
    if (b.op === 'applyValidator') return { success: true, validator: { $jsonSchema: { bsonType: 'object', required: ['email'] } } }
    if (b.op === 'update') return { success: true, matched: 1, modified: 1, update: { $set: { 'address.city': 'Leeds' } } }
    return { success: false, error: 'bad op' }
  })
})
afterEach(cleanup)

const conn = { id: 5, name: 'docs', type: 'mongodb' }
const open = () => render(<MongoToolsModal connection={conn} database="app" collections={['customers', 'orders']} onClose={() => {}} toast={() => {}} />)
const btn = (name) => screen.getByRole('button', { name })

describe('MongoToolsModal — aggregation', () => {
  it('builds the pipeline from stages, with each spec parsed as JSON', async () => {
    open()
    fireEvent.change(screen.getByLabelText('Stage 1 spec'), { target: { value: '{"active":true}' } })
    fireEvent.click(btn('Add stage'))
    fireEvent.change(screen.getByLabelText('Stage 2 spec'), { target: { value: '{"_id":"$city","n":{"$sum":1}}' } })
    fireEvent.click(btn('Run pipeline'))
    await screen.findByLabelText('Aggregation result')
    expect(api.mongoOp).toHaveBeenCalledWith({
      connectionId: 5, database: 'app', collection: 'customers', op: 'aggregate',
      stages: [{ op: '$match', spec: { active: true } }, { op: '$group', spec: { _id: '$city', n: { $sum: 1 } } }],
    })
    // The server's safety cap is shown, not hidden.
    expect(screen.getByText(/"\$limit":1000/)).toBeInTheDocument()
  })

  it('a bad stage shows its error in place and blocks the run', () => {
    open()
    fireEvent.change(screen.getByLabelText('Stage 1 spec'), { target: { value: '{"active":' } })
    expect(screen.getByText(/Not valid JSON/)).toBeInTheDocument()
    expect(btn('Run pipeline')).toBeDisabled()
  })

  it('$limit takes a number and $count a bare field name', async () => {
    open()
    fireEvent.change(screen.getByLabelText('Stage 1 operator'), { target: { value: '$limit' } })
    fireEvent.change(screen.getByLabelText('Stage 1 spec'), { target: { value: 'ten' } })
    expect(screen.getByText(/needs a whole number/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Stage 1 spec'), { target: { value: '10' } })
    fireEvent.click(btn('Add stage'))
    fireEvent.change(screen.getByLabelText('Stage 2 operator'), { target: { value: '$count' } })
    fireEvent.change(screen.getByLabelText('Stage 2 spec'), { target: { value: 'total' } })
    fireEvent.click(btn('Run pipeline'))
    await vi.waitFor(() => expect(api.mongoOp).toHaveBeenCalled())
    expect(api.mongoOp.mock.calls[0][0].stages).toEqual([{ op: '$limit', spec: 10 }, { op: '$count', spec: 'total' }])
  })

  it('stages can be reordered', () => {
    open()
    fireEvent.click(btn('Add stage'))
    fireEvent.change(screen.getByLabelText('Stage 2 operator'), { target: { value: '$sort' } })
    fireEvent.click(btn('Move stage 2 up'))
    expect(screen.getByLabelText('Stage 1 operator')).toHaveValue('$sort')
  })
})

describe('MongoToolsModal — validator', () => {
  it('sends a field spec the server turns into $jsonSchema', async () => {
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Validator' }))
    fireEvent.change(screen.getByLabelText('Field 1 name'), { target: { value: 'email' } })
    fireEvent.change(screen.getByLabelText('Field 1 type'), { target: { value: 'string' } })
    fireEvent.click(screen.getByLabelText('Field 1 required'))
    fireEvent.change(screen.getByLabelText('Field 1 pattern'), { target: { value: '@' } })
    fireEvent.click(btn('Add field'))
    fireEvent.change(screen.getByLabelText('Field 2 name'), { target: { value: 'tier' } })
    fireEvent.change(screen.getByLabelText('Field 2 allowed values'), { target: { value: 'free, pro' } })
    fireEvent.click(screen.getByLabelText('Allow fields not listed'))
    fireEvent.click(btn('Apply validator'))
    await screen.findByLabelText('Applied validator')
    const body = api.mongoOp.mock.calls[0][0]
    expect(body).toMatchObject({ op: 'applyValidator', collection: 'customers', additionalProperties: false, level: 'strict' })
    expect(body.fields[0]).toMatchObject({ name: 'email', type: 'string', required: true, pattern: '@' })
    expect(body.fields[1]).toMatchObject({ name: 'tier', enum: ['free', 'pro'] })
  })
})

describe('MongoToolsModal — nested edits', () => {
  it('sends dotted paths, typed values, and removal as an unset', async () => {
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Edit fields' }))
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: '{"_id":{"$oid":"65f0a1b2c3d4e5f6a7b8c9d0"}}' } })
    fireEvent.change(screen.getByLabelText('Edit 1 path'), { target: { value: 'address.city' } })
    fireEvent.change(screen.getByLabelText('Edit 1 value'), { target: { value: 'Leeds' } })   // bare text → a string
    fireEvent.click(btn('Add edit'))
    fireEvent.change(screen.getByLabelText('Edit 2 path'), { target: { value: 'items.0.qty' } })
    fireEvent.change(screen.getByLabelText('Edit 2 value'), { target: { value: '3' } })        // JSON → a number
    fireEvent.click(btn('Add edit'))
    fireEvent.change(screen.getByLabelText('Edit 3 path'), { target: { value: 'legacy' } })
    fireEvent.click(screen.getByLabelText('Edit 3 remove'))
    fireEvent.click(btn('Update'))
    await screen.findByLabelText('Update result')
    expect(api.mongoOp).toHaveBeenCalledWith({
      connectionId: 5, database: 'app', collection: 'customers', op: 'update',
      // The ObjectId travels as Extended JSON; the server turns it into a real ObjectId.
      filter: { _id: { $oid: '65f0a1b2c3d4e5f6a7b8c9d0' } },
      edits: [{ path: 'address.city', value: 'Leeds' }, { path: 'items.0.qty', value: 3 }, { path: 'legacy', remove: true }],
    })
    expect(screen.getByText(/Matched 1, modified 1/)).toBeInTheDocument()
  })

  it('an invalid filter blocks the update', () => {
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Edit fields' }))
    fireEvent.change(screen.getByLabelText('Filter'), { target: { value: '{bad' } })
    fireEvent.change(screen.getByLabelText('Edit 1 path'), { target: { value: 'a' } })
    expect(btn('Update')).toBeDisabled()
  })

  it('a read-only server is explained', async () => {
    api.mongoOp.mockResolvedValueOnce({ success: false, code: 'READ_ONLY', error: 'x' })
    open()
    fireEvent.click(screen.getByRole('tab', { name: 'Edit fields' }))
    fireEvent.change(screen.getByLabelText('Edit 1 path'), { target: { value: 'a' } })
    fireEvent.click(btn('Update'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/ALLOW_DB_WRITES=1/)
  })
})

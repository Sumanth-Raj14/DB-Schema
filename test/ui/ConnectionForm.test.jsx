import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

// The connection form shows what each engine uses, and saves what it shows.
const ctx = { activeConnection: null, toast: vi.fn(), setActiveConnection: vi.fn() }
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))
vi.mock('../../src/utils/api', () => ({
  api: { getConnections: vi.fn(), createConnection: vi.fn(), updateConnection: vi.fn() },
}))
import { api } from '../../src/utils/api'
import ConnectionManager from '../../src/components/ConnectionManager.jsx'

let saved = []
beforeEach(() => {
  localStorage.clear()
  saved = []
  api.getConnections.mockImplementation(async () => ({ connections: saved }))
  api.createConnection.mockReset().mockResolvedValue({ success: true })
  api.updateConnection.mockReset().mockResolvedValue({ success: true })
})
afterEach(cleanup)

const field = (name) => screen.queryByLabelText(name)
const type = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const engine = (value) => type(/^Engine/, value)
const newConnection = async () => {
  render(<ConnectionManager />)
  fireEvent.click((await screen.findAllByRole('button', { name: /New connection/ }))[0])
  type('Name', 'mine')
}
const edit = async (conn) => {
  saved = [{ id: 5, name: 'old', ...conn }]
  render(<ConnectionManager />)
  fireEvent.click((await screen.findAllByTitle('Edit'))[0])
}
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: /(Save|Update) Connection/ }))
  const call = () => api.createConnection.mock.calls[0]?.[0] ?? api.updateConnection.mock.calls[0]?.[1]
  await vi.waitFor(() => expect(call()).toBeTruthy())
  return call()
}
const authChoices = () => [...document.querySelectorAll('select option')].map((o) => o.value).filter((v) => v === 'aws-iam' || v === 'entra')
const gone = (names) => names.filter((name) => field(name) || screen.queryByText(name))

describe('warehouse connections', () => {
  const notTheirs = ['Port', 'Group / Folder', 'SSH tunnel', 'Proxy', 'Connection pooling', 'Authentication', 'Driver properties (JSON)', 'Keep-alive']

  it('Snowflake: its own fields, and nothing that would break it', async () => {
    await newConnection()
    engine('snowflake')
    expect(gone(notTheirs)).toEqual([])
    expect(screen.queryByText(/^TLS/)).toBeNull()
    expect(field('Account identifier').value).toBe('')
    type('Account identifier', 'myorg-acct')
    type('Database', 'SHOP')
    type('Warehouse', 'COMPUTE_WH')
    type('Role', 'ANALYST')
    type('Schema', 'SALES')
    type(/^Init SQL/, 'USE SECONDARY ROLES ALL')
    const body = await save()
    expect(body).toMatchObject({ type: 'snowflake', host: 'myorg-acct', database: 'SHOP', subsystem: 'COMPUTE_WH', sshEnabled: false, proxyType: '' })
    expect(JSON.parse(body.driverProps)).toEqual({ role: 'ANALYST', schema: 'SALES' })
  })

  it('Databricks: server, catalog, HTTP path, schema and a token', async () => {
    await newConnection()
    engine('databricks')
    expect(gone([...notTheirs.filter((n) => n !== 'Port'), 'Username', /^Init SQL/, 'Role'])).toEqual([])
    type('Server hostname', 'dbc-1.cloud.databricks.com')
    type('Catalog', 'main')
    type('HTTP path', '/sql/1.0/warehouses/abc123')
    type('Schema', 'sales')
    type('Access token', 'dapi')
    const body = await save()
    expect(body).toMatchObject({ subsystem: '/sql/1.0/warehouses/abc123', database: 'main', password: 'dapi' })
    expect(JSON.parse(body.driverProps)).toEqual({ schema: 'sales' })
  })

  it('BigQuery: project, location and key only, keeping a project saved as the host', async () => {
    await edit({ type: 'bigquery', host: 'my-project', database: '', subsystem: 'EU' })
    expect(gone([...notTheirs, 'Host', 'Username', /^Init SQL/])).toEqual([])
    expect(field('Project ID').value).toBe('my-project')
    expect(field('Location').value).toBe('EU')
    expect(field('Service-account key')).not.toBeNull()
    expect(await save()).toMatchObject({ database: 'my-project', host: '', subsystem: 'EU' })
  })

  it('a saved connection keeps its value under its real name, and loses the tunnel', async () => {
    await edit({ type: 'snowflake', host: 'acct', subsystem: 'Production', ssh_enabled: 1, proxy_type: 'http', proxy_host: 'p' })
    expect(field('Warehouse').value).toBe('Production')
    expect(screen.queryByText('SSH Host')).toBeNull()
    expect(screen.queryByText('Proxy host')).toBeNull()
    expect(await save()).toMatchObject({ subsystem: 'Production', sshEnabled: false, proxyType: '' })
  })

  it('an old group does not turn into a warehouse setting when the engine changes', async () => {
    await edit({ type: 'postgresql', host: 'db', subsystem: 'Production' })
    engine('snowflake')
    expect(field('Warehouse').value).toBe('')
    type('Warehouse', 'WH')
    engine('postgresql')   // each engine keeps its own
    expect((await save()).subsystem).toBe('Production')
  })

  it('trying another engine and going back loses nothing that was saved', async () => {
    await edit({ type: 'postgresql', host: 'db', subsystem: 'QA', ssh_enabled: 1, ssh_host: 'b', ssl_mode: 'require', auth_mode: 'aws-iam' })
    engine('snowflake')
    expect(screen.queryByText('SSH Host')).toBeNull()
    engine('postgresql')
    expect(await save()).toMatchObject({ subsystem: 'QA', sshEnabled: true, sslMode: 'require', authMode: 'aws-iam' })
  })

  it('a saved Databricks Init SQL is said not to run, and kept', async () => {
    await edit({ type: 'databricks', host: 'h', subsystem: 'abc', init_sql: 'SET x = 1' })
    expect(screen.getByText(/is not run on this database/)).toBeInTheDocument()
    expect((await save()).initSql).toBe('SET x = 1')
  })
})

describe('what is offered where it works', () => {
  it('PostgreSQL has no box that groups nothing, and has AWS but not Entra', async () => {
    await newConnection()
    expect(field('Group / Folder')).toBeNull()
    expect(authChoices()).toEqual(['aws-iam'])
  })

  it('SQL Server offers Entra ID, not AWS, and says how to sign in', async () => {
    await newConnection()
    engine('mssql')
    expect(authChoices()).toEqual(['entra'])
    expect(screen.getByText(/For a Windows account/)).toBeInTheDocument()
  })

  it('AWS is not offered to an engine that ignores it, nor saved for one', async () => {
    await newConnection()
    fireEvent.change(screen.getByDisplayValue('Password / SSH'), { target: { value: 'aws-iam' } })
    engine('mongodb')
    expect(authChoices()).toEqual([])
    expect((await save()).authMode).toBe('')
  })

  it('AWS IAM offers only the TLS modes that encrypt, and saves one', async () => {
    await newConnection()
    fireEvent.change(screen.getByDisplayValue('Password / SSH'), { target: { value: 'aws-iam' } })
    const tls = screen.getByText(/^TLS/).querySelector('select')
    expect([...tls.options].map((o) => o.value)).toEqual(['require', 'verify-ca', 'verify-full'])
    expect(await save()).toMatchObject({ authMode: 'aws-iam', sslMode: 'require', ssl: true })
  })

  it('pooling is hidden where it does nothing', async () => {
    await newConnection()
    for (const name of ['mongodb', 'oracle', 'sqlite', 'redis']) {
      engine(name)
      expect(screen.queryByText('Connection pooling'), name).toBeNull()
    }
    for (const name of ['mysql', 'mssql', 'questdb', 'postgresql']) {
      engine(name)
      expect(screen.queryByText('Connection pooling'), name).not.toBeNull()
    }
  })

  it('through a tunnel or proxy it says pooling is not used', async () => {
    await newConnection()
    expect(screen.queryByText(/pooling is not used/i)).toBeNull()
    fireEvent.click(screen.getByLabelText('SSH tunnel'))
    expect(screen.getByLabelText('Connection pooling').disabled).toBe(true)
    expect(screen.getByText(/pooling is not used/i)).toBeInTheDocument()
    expect(field('SSH password or key passphrase')).not.toBeNull()
  })
})

describe('Windows sign-in', () => {
  it('SQL Server: the same server as an ODBC connection, with no user or password', async () => {
    await newConnection()
    engine('mssql')
    type('Host', 'db1')
    type('Database', 'shop')
    type('Username', 'sa')
    fireEvent.click(screen.getByRole('button', { name: 'Use Windows sign-in (ODBC)' }))
    expect(await save()).toMatchObject({ type: 'odbc', username: '', password: '', connectionString: 'Driver={SQL Server};Server=db1,1433;Database=shop;Trusted_Connection=yes' })
  })

  it('PostgreSQL: says it cannot, and offers the ODBC driver', async () => {
    await newConnection()
    engine('postgresql')
    expect(screen.getByText(/not possible with this connection type. The PostgreSQL ODBC driver can do them/)).toBeTruthy()
    type('Database', 'shop')
    fireEvent.click(screen.getByRole('button', { name: 'Use Windows sign-in (ODBC)' }))
    expect((await save()).connectionString).toBe('Driver={PostgreSQL ODBC Driver(UNICODE)};Server=localhost;Port=5432;Database=shop')
  })

  it('MySQL: says it cannot', async () => {
    await newConnection()
    engine('mysql')
    expect(screen.getByText('Windows and Kerberos sign-in are not possible with this connection type.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use Windows sign-in (ODBC)' })).toBeNull()
  })
})

import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { StrictMode } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({
  api: { me: vi.fn(), authProviders: vi.fn(), login: vi.fn(), register: vi.fn(), loginLdap: vi.fn(), ssoFinish: vi.fn() },
  auth: { setToken: vi.fn(), getToken: vi.fn(() => '') },
}))
import { api, auth } from '../../src/utils/api'
import AuthGate from '../../src/components/AuthGate.jsx'

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  auth.setToken.mockReset()
  api.me.mockResolvedValue({ success: true, authRequired: true, user: null })
  api.authProviders.mockResolvedValue({ success: true, providers: { local: true, ldap: { ok: true, problems: [] }, oidc: false } })
})
afterEach(cleanup)

const open = () => render(<AuthGate><div>the app</div></AuthGate>)
const fill = () => {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: '  ada ' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 's3cret' } })
}

describe('directory sign-in', () => {
  it('is offered when the server has LDAP configured, and signs in through the directory', async () => {
    api.loginLdap.mockResolvedValue({ success: true, token: 'tok-ldap', user: { id: 3, username: 'ada', role: 'editor' }, via: 'ldap' })
    open()
    fireEvent.click(await screen.findByLabelText('Use directory account'))
    expect(screen.getByText(/directory \(LDAP \/ Active Directory\) account/)).toBeInTheDocument()
    // Directory accounts are made by the directory, not registered here.
    expect(screen.queryByRole('button', { name: /Register/ })).toBeNull()
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('the app')
    expect(api.loginLdap).toHaveBeenCalledWith('ada', 's3cret')
    expect(api.login).not.toHaveBeenCalled()
    expect(auth.setToken).toHaveBeenCalledWith('tok-ldap')
  })

  it('a rejected directory login shows the server\'s neutral message and does not sign in', async () => {
    api.loginLdap.mockResolvedValue({ success: false, error: 'Invalid credentials', code: 'BAD_PASSWORD' })
    open()
    fireEvent.click(await screen.findByLabelText('Use directory account'))
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('Invalid credentials')
    expect(auth.setToken).not.toHaveBeenCalled()
    expect(screen.queryByText('the app')).toBeNull()
  })

  it('without LDAP configured there is no directory option, and local sign-in is unchanged', async () => {
    api.authProviders.mockResolvedValue({ success: true, providers: { local: true, ldap: false, oidc: false } })
    api.login.mockResolvedValue({ success: true, token: 'tok-local' })
    open()
    await screen.findByLabelText('Username')
    expect(screen.queryByLabelText('Use directory account')).toBeNull()
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('the app')
    expect(api.login).toHaveBeenCalledWith('ada', 's3cret')
    expect(api.loginLdap).not.toHaveBeenCalled()
  })

  it('a broken LDAP configuration is flagged and not offered', async () => {
    api.authProviders.mockResolvedValue({ success: true, providers: { local: true, ldap: { ok: false, problems: ['LDAP_BASE_DN is required.'] } } })
    open()
    const toggle = await screen.findByLabelText('Use directory account')
    expect(toggle).toBeDisabled()
    expect(screen.getByRole('note').textContent).toMatch(/LDAP_BASE_DN is required/)
  })

  it('a server without auth goes straight to the app', async () => {
    api.me.mockResolvedValue({ success: true, authRequired: false, user: null })
    open()
    await screen.findByText('the app')
    expect(api.authProviders).not.toHaveBeenCalled()
  })
})

describe('single sign-on', () => {
  const offered = () => api.authProviders.mockResolvedValue({ success: true, providers: { local: true, ldap: false, oidc: { ok: true, problems: [], start: 'https://app.example.com/api/auth/oidc/start' } } })
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('is offered when the server has a provider configured', async () => {
    offered()
    open()
    expect(await screen.findByRole('link', { name: 'Sign in with single sign-on' })).toHaveAttribute('href', 'https://app.example.com/api/auth/oidc/start')
    expect(api.ssoFinish).not.toHaveBeenCalled()
  })

  it('collects the session once on the way back, and cleans the address', async () => {
    window.history.replaceState(null, '', '/?sso=done')
    api.ssoFinish.mockResolvedValue({ success: true, token: 'tok-sso' })
    api.me.mockResolvedValue({ success: true, authRequired: true, user: { id: 9, username: 'ada', role: 'viewer' } })
    render(<StrictMode><AuthGate><div>the app</div></AuthGate></StrictMode>)
    await screen.findByText('the app')
    expect(api.ssoFinish).toHaveBeenCalledTimes(1)
    expect(auth.setToken).toHaveBeenCalledWith('tok-sso')
    expect(window.location.search).toBe('')
  })

  it('says so when it did not go through', async () => {
    window.history.replaceState(null, '', '/?sso=failed')
    offered()
    open()
    expect(await screen.findByText(/Single sign-on did not complete/)).toBeInTheDocument()
  })
})

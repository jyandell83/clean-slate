import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCOPES } from '../config'

const TOKENS = 'cs.tokens'
let store: Map<string, string>
let fetchMock: ReturnType<typeof vi.fn>
const replaceState = vi.fn()

const stored = () => JSON.parse(store.get(TOKENS) ?? 'null')
const session = (over: object = {}) =>
  store.set(
    TOKENS,
    JSON.stringify({ accessToken: 'old', refreshToken: 'r1', expiresAt: Date.now() + 3_600_000, scope: SCOPES.join(' '), ...over }),
  )
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status })
// auth.ts memoises the callback at module level, so load a fresh copy per test.
const auth = () => import('../auth')

beforeEach(() => {
  vi.resetModules()
  store = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('window', { location: { search: '', origin: 'http://127.0.0.1:5173' }, history: { replaceState } })
})
afterEach(() => vi.unstubAllGlobals())

describe('access tokens', () => {
  it('reuses a valid token without a request', async () => {
    session()
    expect(await (await auth()).getAccessToken()).toBe('old')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refreshes an expired token once for concurrent callers and stores a rotated refresh token', async () => {
    session({ expiresAt: Date.now() - 1 })
    fetchMock.mockResolvedValue(reply(200, { access_token: 'new', refresh_token: 'r2', expires_in: 3600 }))
    const { getAccessToken } = await auth()
    expect(await Promise.all([getAccessToken(), getAccessToken()])).toEqual(['new', 'new'])
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(stored()).toMatchObject({ accessToken: 'new', refreshToken: 'r2', scope: SCOPES.join(' ') })
  })

  it('keeps the old refresh token when Spotify does not rotate it', async () => {
    session({ expiresAt: 0 })
    fetchMock.mockResolvedValue(reply(200, { access_token: 'new', expires_in: 3600 }))
    await (await auth()).getAccessToken()
    expect(stored().refreshToken).toBe('r1')
  })

  it('ends the session on invalid_grant but keeps it on a server error', async () => {
    const { getAccessToken } = await auth()
    session({ expiresAt: 0 })
    fetchMock.mockResolvedValueOnce(reply(503, {}))
    await expect(getAccessToken()).rejects.toMatchObject({ name: 'Error' })
    expect(stored()).not.toBeNull()

    fetchMock.mockResolvedValueOnce(reply(400, { error: 'invalid_grant' }))
    await expect(getAccessToken()).rejects.toMatchObject({ name: 'AuthError', code: 'invalid_grant' })
    expect(stored()).toBeNull()
  })

  it('detects a session that lacks a required scope', async () => {
    const { missingScopes } = await auth()
    session()
    expect(missingScopes()).toBe(false)
    session({ scope: SCOPES.slice(1).join(' ') })
    expect(missingScopes()).toBe(true)
  })
})

describe('login callback', () => {
  const arrive = (search: string) => {
    store.set('cs.pkce.verifier', 'v')
    store.set('cs.pkce.state', 's')
    window.location.search = search
  }

  it('exchanges the code once even when called twice', async () => {
    arrive('?code=c&state=s')
    fetchMock.mockResolvedValue(reply(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'x' }))
    const { handleCallback } = await auth()
    await Promise.all([handleCallback(), handleCallback()])
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('code_verifier=v')
    expect(stored()).toMatchObject({ accessToken: 'a', refreshToken: 'r' })
  })

  it('rejects a mismatched state without contacting Spotify', async () => {
    arrive('?code=c&state=forged')
    await expect((await auth()).handleCallback()).rejects.toMatchObject({ name: 'AuthError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

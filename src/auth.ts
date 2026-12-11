import { CLIENT_ID, SCOPES, redirectUri } from './config'
import { createChallenge, createVerifier } from './pkce'

const VERIFIER_KEY = 'cs.pkce.verifier'
const STATE_KEY = 'cs.pkce.state'
const TOKENS_KEY = 'cs.tokens'

interface Tokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  /** Space-separated scopes the user granted. */
  scope: string
}

/** The user must log in (again). Carries Spotify's OAuth error code when there is one. */
export class AuthError extends Error {
  readonly code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
  }
}

// Tokens live in sessionStorage only: closing the tab logs out.
function loadTokens(): Tokens | null {
  try {
    const raw = sessionStorage.getItem(TOKENS_KEY)
    return raw ? (JSON.parse(raw) as Tokens) : null
  } catch {
    return null
  }
}

function saveTokens(tokens: Tokens): void {
  sessionStorage.setItem(TOKENS_KEY, JSON.stringify(tokens))
}

export function hasSession(): boolean {
  return loadTokens() !== null
}

/** True when the session lacks a scope the app now needs (e.g. after SCOPES changed). */
export function missingScopes(): boolean {
  const granted = new Set((loadTokens()?.scope ?? '').split(' '))
  return SCOPES.some((s) => !granted.has(s))
}

export function logout(): void {
  sessionStorage.removeItem(TOKENS_KEY)
}

export async function login(): Promise<void> {
  if (!CLIENT_ID) throw new AuthError('VITE_SPOTIFY_CLIENT_ID is not set. See README.')
  const verifier = createVerifier()
  const state = createVerifier()
  sessionStorage.setItem(VERIFIER_KEY, verifier)
  sessionStorage.setItem(STATE_KEY, state)
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    scope: SCOPES.join(' '),
    code_challenge_method: 'S256',
    code_challenge: await createChallenge(verifier),
    redirect_uri: redirectUri(),
    state,
  })
  window.location.assign(`https://accounts.spotify.com/authorize?${params}`)
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
  scope?: string
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  })
  const json = (await res.json().catch(() => ({}))) as Partial<TokenResponse> & {
    error?: string
    error_description?: string
  }
  if (!res.ok || !json.access_token) {
    const message = json.error_description || json.error || `Token request failed (${res.status})`
    // invalid_grant / invalid_client: the stored refresh token or app config is unusable.
    if (json.error === 'invalid_grant' || json.error === 'invalid_client') {
      throw new AuthError(message, json.error)
    }
    // 429 / 5xx from the token endpoint: tokens are still valid, try again later.
    throw new Error(message)
  }
  return json as TokenResponse
}

function toTokens(res: TokenResponse, previous?: Tokens): Tokens {
  const refreshToken = res.refresh_token ?? previous?.refreshToken
  if (!refreshToken) throw new AuthError('Spotify did not return a refresh token.')
  return {
    accessToken: res.access_token,
    // Spotify may rotate the refresh token; the old one stops working when it does.
    refreshToken,
    expiresAt: Date.now() + res.expires_in * 1000,
    scope: res.scope ?? previous?.scope ?? '',
  }
}

let callbackPromise: Promise<void> | null = null

/** Completes the redirect from Spotify. Memoised so StrictMode's double effect can't reuse the code. */
export function handleCallback(): Promise<void> {
  callbackPromise ??= (async () => {
    const params = new URLSearchParams(window.location.search)
    const error = params.get('error')
    const code = params.get('code')
    const state = params.get('state')
    const verifier = sessionStorage.getItem(VERIFIER_KEY)
    const expectedState = sessionStorage.getItem(STATE_KEY)
    sessionStorage.removeItem(VERIFIER_KEY)
    sessionStorage.removeItem(STATE_KEY)
    window.history.replaceState(null, '', '/')

    if (error) throw new AuthError(`Spotify authorization failed: ${error}`, error)
    if (!code || !verifier || !state || state !== expectedState) {
      throw new AuthError('Login response was invalid or expired. Please log in again.')
    }
    const res = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      client_id: CLIENT_ID,
      code_verifier: verifier,
    })
    saveTokens(toTokens(res))
  })()
  return callbackPromise
}

let refreshPromise: Promise<string> | null = null

/** Refreshes the access token. Concurrent callers share one request. */
export function refreshAccessToken(): Promise<string> {
  refreshPromise ??= doRefresh().finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function doRefresh(): Promise<string> {
  const current = loadTokens()
  if (!current) throw new AuthError('Not logged in.')
  let res: TokenResponse
  try {
    res = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: current.refreshToken,
      client_id: CLIENT_ID,
    })
  } catch (e) {
    if (e instanceof AuthError) logout()
    throw e
  }
  const tokens = toTokens(res, current)
  saveTokens(tokens)
  return tokens.accessToken
}

export async function getAccessToken(): Promise<string> {
  const tokens = loadTokens()
  if (!tokens) throw new AuthError('Not logged in.')
  if (tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken
  return refreshAccessToken()
}

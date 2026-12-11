import { describe, expect, it, vi } from 'vitest'
import { QuotaExceededError, SpotifyApiError, createClient } from '../api'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? '' : JSON.stringify(body), { status, headers })

function setup(responses: (Response | Error)[]) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift()
    if (!next) throw new Error('unexpected fetch')
    if (next instanceof Error) throw next
    return next
  })
  const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {})
  const refreshAccessToken = vi.fn(async () => 'fresh')
  const request = createClient({
    getAccessToken: async () => 'tok',
    refreshAccessToken,
    fetch: fetch as unknown as typeof globalThis.fetch,
    sleep,
  })
  return { request, fetch, sleep, refreshAccessToken }
}

describe('createClient', () => {
  it('returns JSON, and null for an empty body', async () => {
    const { request } = setup([json(200, { a: 1 }), new Response('', { status: 200 })])
    expect(await request('/me')).toEqual({ a: 1 })
    expect(await request('/me/library', { method: 'DELETE' })).toBeNull()
  })

  it('waits Retry-After and retries on a plain 429', async () => {
    const onWait = vi.fn()
    const { request, sleep } = setup([json(429, { error: { status: 429 } }, { 'Retry-After': '7' }), json(200, {})])
    await request('/me', { onWait })
    expect(sleep).toHaveBeenCalledWith(7000, undefined)
    expect(onWait).toHaveBeenCalledWith(7, 'rate-limit')
  })

  it('gives up after the retry limit', async () => {
    const limited = () => json(429, {}, { 'Retry-After': '1' })
    const { request, fetch } = setup(Array.from({ length: 6 }, limited))
    await expect(request('/me')).rejects.toBeInstanceOf(SpotifyApiError)
    expect(fetch).toHaveBeenCalledTimes(6)
  })

  it('does not retry QUOTA_EXCEEDED', async () => {
    const { request, sleep } = setup([
      json(429, { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } }, { 'Retry-After': '3600' }),
    ])
    const err = (await request('/me').catch((e: unknown) => e)) as QuotaExceededError
    expect(err).toBeInstanceOf(QuotaExceededError)
    expect(err.retryAfterSeconds).toBe(3600)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('refreshes once on 401', async () => {
    const { request, fetch, refreshAccessToken } = setup([json(401, {}), json(200, { ok: true })])
    expect(await request('/me')).toEqual({ ok: true })
    expect(refreshAccessToken).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[1]).toMatchObject([expect.any(String), { headers: { Authorization: 'Bearer fresh' } }])
  })

  it('backs off on 5xx and network errors', async () => {
    const { request, sleep } = setup([json(503, {}), new TypeError('offline'), json(200, {})])
    await request('/me')
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000])
  })

  it('surfaces 4xx errors with the API message', async () => {
    const { request } = setup([json(403, { error: { status: 403, message: 'Insufficient client scope' } })])
    await expect(request('/me')).rejects.toMatchObject({ status: 403, message: 'Insufficient client scope' })
  })
})

describe('createClient POST', () => {
  it('sends a JSON body', async () => {
    const { request, fetch } = setup([json(201, { id: 'p' })])
    await request('/me/playlists', { method: 'POST', body: { name: 'x' } })
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"name":"x"}',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
    })
  })

  it('does not retry a POST after a 5xx (it may have been applied)', async () => {
    const { request, fetch } = setup([json(502, {})])
    await expect(request('/me/playlists', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 502 })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('still retries a POST on 429 (not processed)', async () => {
    const { request, fetch } = setup([json(429, {}, { 'Retry-After': '1' }), json(201, {})])
    await request('/me/playlists', { method: 'POST', body: {} })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

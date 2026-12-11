import { API_BASE } from './config'

export class SpotifyApiError extends Error {
  readonly status: number
  readonly reason?: string
  constructor(status: number, message: string, reason?: string) {
    super(message)
    this.name = 'SpotifyApiError'
    this.status = status
    this.reason = reason
  }
}

/** 429 with reason QUOTA_EXCEEDED. Spotify says not to retry automatically. */
export class QuotaExceededError extends SpotifyApiError {
  readonly retryAfterSeconds: number
  constructor(retryAfterSeconds: number) {
    super(429, `Spotify API quota exceeded. Try again in about ${formatSeconds(retryAfterSeconds)}.`, 'QUOTA_EXCEEDED')
    this.name = 'QuotaExceededError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export function formatSeconds(s: number): string {
  if (s < 90) return `${s}s`
  if (s < 5400) return `${Math.round(s / 60)} min`
  return `${Math.round(s / 3600)} h`
}

export type WaitReason = 'rate-limit' | 'server-error'

export interface RequestOptions {
  method?: 'GET' | 'PUT' | 'DELETE' | 'POST'
  /** Sent as JSON. */
  body?: unknown
  signal?: AbortSignal
  /** Called before the client sleeps and retries. */
  onWait?: (seconds: number, reason: WaitReason) => void
}

export type Request = <T>(pathOrUrl: string, options?: RequestOptions) => Promise<T>

export interface ClientDeps {
  getAccessToken: () => Promise<string>
  refreshAccessToken: () => Promise<string>
  fetch: typeof fetch
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  maxRateLimitRetries?: number
  maxServerRetries?: number
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function parseRetryAfter(header: string | null): number {
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : 5
}

async function readError(res: Response): Promise<{ message: string; reason?: string }> {
  try {
    const body = (await res.json()) as { error?: { message?: string; reason?: string } | string }
    if (typeof body.error === 'object') {
      return { message: body.error.message || res.statusText, reason: body.error.reason }
    }
    if (typeof body.error === 'string') return { message: body.error }
  } catch {
    // non-JSON body
  }
  return { message: res.statusText || `HTTP ${res.status}` }
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

/**
 * Builds the single request function every Spotify call goes through:
 * - 401: refresh the token once and retry
 * - 429 rate limit: wait Retry-After and retry (bounded)
 * - 429 QUOTA_EXCEEDED: throw QuotaExceededError immediately
 * - 5xx / network errors: exponential backoff (bounded), but never for POST: the server
 *   may already have created the playlist / appended the items, so a blind retry could
 *   duplicate them. Callers of POST must reconcile state themselves.
 * Returns parsed JSON, or null for an empty 2xx body.
 */
export function createClient(deps: ClientDeps): Request {
  const maxRate = deps.maxRateLimitRetries ?? 5
  const maxServer = deps.maxServerRetries ?? 3

  return async function request<T>(pathOrUrl: string, options: RequestOptions = {}): Promise<T> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API_BASE}${pathOrUrl}`
    const { method = 'GET', body, signal, onWait } = options
    const retryUnclear = method !== 'POST'
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    let rateRetries = 0
    let serverRetries = 0
    let refreshed = false
    let token = await deps.getAccessToken()

    for (;;) {
      signal?.throwIfAborted()
      let res: Response
      try {
        res = await deps.fetch(url, {
          method,
          headers: { ...headers, Authorization: `Bearer ${token}` },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        })
      } catch (e) {
        if (isAbort(e) || signal?.aborted) throw e
        if (retryUnclear && serverRetries < maxServer) {
          const wait = 2 ** serverRetries++
          onWait?.(wait, 'server-error')
          await deps.sleep(wait * 1000, signal)
          continue
        }
        throw new SpotifyApiError(0, `Network error: ${e instanceof Error ? e.message : String(e)}`)
      }

      if (res.ok) {
        const text = await res.text()
        return (text ? JSON.parse(text) : null) as T
      }

      if (res.status === 401 && !refreshed) {
        refreshed = true
        token = await deps.refreshAccessToken()
        continue
      }

      const { message, reason } = await readError(res)

      if (res.status === 429) {
        const retryAfter = parseRetryAfter(res.headers.get('Retry-After'))
        if (reason === 'QUOTA_EXCEEDED') throw new QuotaExceededError(retryAfter)
        if (rateRetries < maxRate) {
          rateRetries++
          onWait?.(retryAfter, 'rate-limit')
          await deps.sleep(retryAfter * 1000, signal)
          token = await deps.getAccessToken() // may have expired while waiting
          continue
        }
      }

      if (res.status >= 500 && retryUnclear && serverRetries < maxServer) {
        const wait = 2 ** serverRetries++
        onWait?.(wait, 'server-error')
        await deps.sleep(wait * 1000, signal)
        continue
      }

      throw new SpotifyApiError(res.status, message, reason)
    }
  }
}

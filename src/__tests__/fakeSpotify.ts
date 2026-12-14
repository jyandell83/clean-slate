import { createClient, type ClientDeps, type Request } from '../api'

export interface FakePlaylist {
  id: string
  name: string
  description: string | null
  public: boolean
  collaborative: boolean
  ownerId: string
  /** null is an unavailable row. */
  items: (string | null)[]
  snapshot: number
}

export interface FakeTrack {
  name: string
  artists?: { name: string }[]
  album?: { name: string; album_type?: string; release_date?: string }
  is_playable?: boolean
  duration_ms?: number
  explicit?: boolean
  external_ids?: { isrc?: string }
}

interface Fault {
  method: string
  path: RegExp
  status: number
  reason?: string
  retryAfter?: number
  /** Skip this many matching requests first. */
  after?: number
  /** Apply the request before failing, like a gateway timeout after the write. */
  applied?: boolean
}

const VALID_ID = /^[A-Za-z0-9]+$/

/**
 * In-memory Spotify at the HTTP level, so tests run the real client and real modules
 * end to end. Enforces the documented limits (40 library URIs, 100 playlist items, ...).
 */
export class FakeSpotify {
  readonly meId = 'me'
  /** Saved/followed URIs, newest first, with the date they were saved. */
  saved: { uri: string; addedAt: string }[] = []
  playlists = new Map<string, FakePlaylist>()
  names = new Map<string, string>()
  /** Tracks GET /tracks knows about, by URI. */
  catalog = new Map<string, FakeTrack>()
  /** Reject a whole GET /tracks batch over one unknown ID, instead of returning null for it. */
  rejectUnknownIds = false
  log: { method: string; path: string; query: URLSearchParams; body: unknown }[] = []
  faults: Fault[] = []
  token = 'token-1'
  waits: number[] = []
  private clock = Date.parse('2026-01-01T00:00:00Z')
  private nextId = 1

  save(uri: string, addedAt = new Date((this.clock += 1000)).toISOString()): void {
    if (!this.has(uri)) this.saved.unshift({ uri, addedAt })
  }

  has(uri: string): boolean {
    return this.saved.some((s) => s.uri === uri)
  }

  urisOf(type: string): string[] {
    return this.saved.map((s) => s.uri).filter((u) => u.split(':')[1] === type)
  }

  addPlaylist(p: Partial<FakePlaylist> & { id: string }): FakePlaylist {
    const playlist: FakePlaylist = {
      name: p.id,
      description: null,
      public: false,
      collaborative: false,
      ownerId: this.meId,
      items: [],
      snapshot: 1,
      ...p,
    }
    this.playlists.set(p.id, playlist)
    this.save(`spotify:playlist:${p.id}`)
    return playlist
  }

  calls(method: string, path: RegExp) {
    return this.log.filter((l) => l.method === method && path.test(l.path))
  }

  client(overrides: Partial<ClientDeps> = {}): Request {
    return createClient({
      getAccessToken: async () => this.token,
      refreshAccessToken: async () => this.token,
      fetch: this.fetch,
      sleep: async (ms) => void this.waits.push(ms),
      ...overrides,
    })
  }

  fetch = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const path = url.pathname.replace(/^\/v1/, '')
    const method = init.method ?? 'GET'
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    this.log.push({ method, path, query: url.searchParams, body })

    const auth = (init.headers as Record<string, string>)?.Authorization
    if (auth !== `Bearer ${this.token}`) return this.error(401, 'The access token expired')

    const i = this.faults.findIndex((f) => f.method === method && f.path.test(path) && !(f.after && f.after-- > 0))
    if (i >= 0) {
      const [fault] = this.faults.splice(i, 1)
      if (fault.applied) this.handle(method, path, url, body)
      return this.error(fault.status, `Fault ${fault.status}`, fault.reason, fault.retryAfter)
    }
    return this.handle(method, path, url, body)
  }) as typeof fetch

  private json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status })
  }

  private error(status: number, message: string, reason?: string, retryAfter?: number): Response {
    return new Response(JSON.stringify({ error: { status, message, reason } }), {
      status,
      headers: retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) },
    })
  }

  private page<T>(url: URL, all: T[]): Response {
    const limit = Number(url.searchParams.get('limit') ?? 20)
    const offset = Number(url.searchParams.get('offset') ?? 0)
    if (limit > 50) return this.error(400, 'Invalid limit')
    const next = new URL(url)
    next.searchParams.set('offset', String(offset + limit))
    return this.json({
      items: all.slice(offset, offset + limit),
      total: all.length,
      next: offset + limit < all.length ? next.toString() : null,
    })
  }

  /** Field filters need every word; a plain query tolerates some misses, roughly like Spotify. */
  private matches(q: string, t: FakeTrack): boolean {
    const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const artists = words((t.artists ?? []).map((a) => a.name).join(' '))
    const isrc = /^isrc:(\S+)$/.exec(q)
    if (isrc) return t.external_ids?.isrc === isrc[1]
    const fields = /^track:(.*?)(?: artist:(.*))?$/.exec(q)
    if (fields) {
      return words(fields[1]).every((w) => words(t.name).includes(w)) && words(fields[2] ?? '').every((w) => artists.includes(w))
    }
    const wanted = words(q)
    const have = [...words(t.name), ...artists]
    return wanted.filter((w) => have.includes(w)).length >= wanted.length * 0.4
  }

  protected object(uri: string) {
    const [, type, id] = uri.split(':')
    return { uri, type, id, name: this.names.get(uri) ?? `name of ${id}` }
  }

  protected handle(method: string, path: string, url: URL, body: unknown): Response {
    const list = { '/me/tracks': 'track', '/me/albums': 'album', '/me/shows': 'show', '/me/episodes': 'episode' }[path]
    if (method === 'GET' && list) {
      const rows = this.saved.filter((s) => s.uri.split(':')[1] === list)
      return this.page(url, rows.map((s) => ({ added_at: s.addedAt, [list]: this.object(s.uri) })))
    }
    if (method === 'GET' && path === '/me/following') {
      return this.json({ artists: { items: this.urisOf('artist').map((u) => this.object(u)), next: null } })
    }
    if (method === 'GET' && path === '/me/playlists') {
      const rows = this.urisOf('playlist').map((u) => this.playlists.get(u.split(':')[2])!)
      return this.page(
        url,
        rows.map((p) => ({
          uri: `spotify:playlist:${p.id}`,
          name: p.name,
          owner: { id: p.ownerId },
          description: p.description,
          public: p.public,
          collaborative: p.collaborative,
          snapshot_id: String(p.snapshot),
          items: { total: p.items.length },
        })),
      )
    }
    if (method === 'GET' && path === '/tracks') {
      const uris = (url.searchParams.get('ids') ?? '').split(',').map((id) => `spotify:track:${id}`)
      if (uris.length > 100) return this.error(400, 'Too many ids')
      if (this.rejectUnknownIds && uris.some((u) => !this.catalog.has(u))) return this.error(400, 'Invalid id')
      return this.json({ tracks: uris.map((uri) => (this.catalog.has(uri) ? { uri, ...this.catalog.get(uri) } : null)) })
    }
    if (method === 'GET' && path === '/search') {
      const q = url.searchParams.get('q') ?? ''
      const limit = Number(url.searchParams.get('limit') ?? 5)
      if (!q || q.length > 250 || limit > 10) return this.error(400, 'Invalid search')
      const items = [...this.catalog].filter(([, t]) => this.matches(q, t)).map(([uri, t]) => ({ uri, ...t }))
      return this.json({ tracks: { items: items.slice(0, limit), total: items.length } })
    }
    if (path === '/me/library' || path === '/me/library/contains') {
      const uris = (url.searchParams.get('uris') ?? '').split(',')
      if (uris.length > 40) return this.error(400, 'Too many uris')
      if (uris.some((u) => !VALID_ID.test(u.split(':')[2] ?? ''))) return this.error(400, 'Invalid uri')
      if (path.endsWith('/contains')) return this.json(uris.map((u) => this.has(u)))
      if (method === 'PUT') uris.forEach((u) => this.save(u))
      if (method === 'DELETE') this.saved = this.saved.filter((s) => !uris.includes(s.uri))
      return new Response('', { status: 200 })
    }
    if (method === 'POST' && path === '/me/playlists') {
      const b = body as Partial<FakePlaylist>
      if (b.collaborative && b.public) return this.error(400, 'Collaborative playlists must be private')
      const p = this.addPlaylist({
        id: `new${this.nextId++}`,
        name: b.name,
        description: b.description ?? 'null', // what the real one appears to do
        public: b.public ?? true,
        collaborative: b.collaborative ?? false,
      })
      return this.json({ id: p.id, uri: `spotify:playlist:${p.id}` }, 201)
    }
    const m = /^\/playlists\/([^/]+)(\/items)?$/.exec(path)
    const playlist = m && this.playlists.get(m[1])
    if (playlist && !m[2]) return this.json({ snapshot_id: String(playlist.snapshot) })
    if (playlist && method === 'GET') {
      return this.page(
        url,
        playlist.items.map((uri) => ({ item: uri && this.object(uri), is_local: uri?.startsWith('spotify:local:') })),
      )
    }
    if (playlist && method === 'POST') {
      if (playlist.ownerId !== this.meId && !playlist.collaborative) return this.error(403, 'You cannot add to this playlist')
      const { uris } = body as { uris: string[] }
      if (uris.length > 100) return this.error(400, 'Too many items')
      playlist.items.push(...uris)
      playlist.snapshot++
      return this.json({ snapshot_id: String(playlist.snapshot) }, 201)
    }
    return this.error(404, `Not found: ${method} ${path}`)
  }
}

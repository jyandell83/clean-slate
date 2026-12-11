import { describe, expect, it, vi } from 'vitest'
import { SpotifyApiError, QuotaExceededError, type Request } from '../api'
import type { LibraryItem } from '../library'
import {
  BackupFormatError,
  decodeEntities,
  parseBackup,
  planRestore,
  restoreOrder,
  restorePlaylist,
  runRestore,
  type PlaylistRestore,
} from '../restore'

const backupJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: 'clean-slate-backup',
    version: 2,
    exportedAt: '2026-12-11T00:00:00.000Z',
    user: { id: 'me', displayName: 'Me' },
    library: {
      track: [
        { uri: 'spotify:track:new', name: 'New', subtitle: '', addedAt: '2024-01-01T00:00:00Z' },
        { uri: 'spotify:track:old', name: 'Old', subtitle: '', addedAt: '2015-01-01T00:00:00Z' },
        { uri: 'spotify:album:wrongtype', name: 'x' },
        { uri: 'spotify:track:bad id!', name: 'x' },
      ],
      artist: [{ uri: 'spotify:artist:a1', name: 'A', subtitle: '', addedAt: null }],
      playlist: [
        { uri: 'spotify:playlist:mine', name: 'Mine', subtitle: '', addedAt: null, playlist: { ownedByMe: true, description: 'Tom &amp; Jerry&#x27;s', public: true, collaborative: false } },
        { uri: 'spotify:playlist:theirs', name: 'Theirs', subtitle: '', addedAt: null, playlist: { ownedByMe: false } },
        { uri: 'spotify:playlist:nocontents', name: 'Gone', subtitle: '', addedAt: null, playlist: { ownedByMe: true } },
      ],
    },
    playlists: [
      {
        uri: 'spotify:playlist:mine',
        name: 'Mine',
        complete: true,
        expectedTotal: 5,
        // deliberately out of order in the file
        entries: [
          { position: 2, uri: 'spotify:track:t1', isLocal: false },
          { position: 0, uri: 'spotify:track:t1', isLocal: false },
          { position: 1, uri: 'spotify:episode:e1', isLocal: false },
          { position: 3, uri: null, isLocal: false },
          { position: 4, uri: 'spotify:local:a:b:c:1', isLocal: true },
        ],
      },
    ],
    ...overrides,
  })

describe('parseBackup', () => {
  it('rejects files that are not backups', () => {
    expect(() => parseBackup('nope')).toThrow(BackupFormatError)
    expect(() => parseBackup('{"format":"other"}')).toThrow(/not a Clean Slate backup/)
    expect(() => parseBackup(backupJson({ version: 9 }))).toThrow(/Unsupported backup version/)
  })

  it('keeps valid rows, drops invalid URIs, and sorts playlist entries by position', () => {
    const b = parseBackup(backupJson())
    expect(b.library.track.map((t) => t.uri)).toEqual(['spotify:track:new', 'spotify:track:old'])
    expect(b.invalidRows).toBe(2)
    expect(b.library.album).toEqual([])
    expect(b.library.playlist[0].playlist).toMatchObject({ ownedByMe: true, public: true })
    expect(b.playlists.get('spotify:playlist:mine')!.entries.map((e) => e.position)).toEqual([0, 1, 2, 3, 4])
  })

  it('accepts v1 backups without playlist details', () => {
    const b = parseBackup(backupJson({ version: 1 }))
    expect(b.version).toBe(1)
    expect(b.library.playlist[2].playlist).toMatchObject({ description: null, public: null, collaborative: false })
  })
})

describe('restoreOrder', () => {
  it('saves oldest first when every item has a date', () => {
    const b = parseBackup(backupJson())
    expect(restoreOrder(b.library.track).map((t) => t.name)).toEqual(['Old', 'New'])
  })

  it('reverses listing order when some dates are missing', () => {
    const items = [
      { uri: 'a', addedAt: null },
      { uri: 'b', addedAt: '2020-01-01T00:00:00Z' },
      { uri: 'c', addedAt: null },
    ] as LibraryItem[]
    expect(restoreOrder(items).map((i) => i.uri)).toEqual(['c', 'b', 'a'])
  })
})

describe('planRestore', () => {
  it('recreates owned playlists and re-saves everything else', () => {
    const b = parseBackup(backupJson())
    const all = [...b.library.track, ...b.library.artist, ...b.library.playlist]
    const plan = planRestore(all, b)
    expect(plan.save.map((i) => i.uri)).toEqual([
      'spotify:track:old',
      'spotify:track:new',
      'spotify:artist:a1',
      'spotify:playlist:theirs',
    ])
    expect(plan.recreate.map((p) => [p.source.name, p.total, p.skipped.length, p.contents !== null])).toEqual([
      ['Mine', 3, 2, true],
      ['Gone', 0, 0, false],
    ])
  })
})

describe('decodeEntities', () => {
  it('decodes named and numeric entities', () => {
    expect(decodeEntities('Tom &amp; Jerry&#x27;s &#39;hits&#39; &lt;3 &unknown;')).toBe("Tom & Jerry's 'hits' <3 &unknown;")
  })
})

function playlistFake(opts: { failAddAt?: number; total?: number } = {}) {
  const calls: { url: string; method?: string; body?: unknown }[] = []
  let adds = 0
  const request = vi.fn(async (url: string, o: { method?: string; body?: unknown } = {}) => {
    calls.push({ url, method: o.method, body: o.body })
    if (url === '/me/playlists') return { id: 'NEW', uri: 'spotify:playlist:NEW' }
    if (url.endsWith('?limit=1')) return { total: opts.total ?? 0 }
    if (url === '/playlists/NEW/items') {
      if (++adds === opts.failAddAt) throw new SpotifyApiError(502, 'Bad gateway')
      return { snapshot_id: 's' }
    }
    throw new Error(`unexpected ${url}`)
  })
  return { request: request as unknown as Request, calls }
}

const recreateOf = (n: number): PlaylistRestore => {
  const b = parseBackup(
    backupJson({
      playlists: [
        {
          uri: 'spotify:playlist:mine',
          name: 'Mine',
          complete: true,
          entries: Array.from({ length: n }, (_, i) => ({ position: i, uri: `spotify:track:t${i}` })),
        },
      ],
    }),
  )
  return planRestore([b.library.playlist[0]], b).recreate[0]
}

describe('restorePlaylist', () => {
  it('creates the playlist with decoded details and appends items in order, 100 per request', async () => {
    const { request, calls } = playlistFake()
    const { state } = await restorePlaylist(request, recreateOf(250), () => {})
    expect(calls[0]).toEqual({
      url: '/me/playlists',
      method: 'POST',
      body: { name: 'Mine', description: "Tom & Jerry's", public: true, collaborative: false },
    })
    const adds = calls.filter((c) => c.url === '/playlists/NEW/items')
    expect(adds.map((c) => (c.body as { uris: string[] }).uris.length)).toEqual([100, 100, 50])
    const sent = adds.flatMap((c) => (c.body as { uris: string[] }).uris)
    expect(sent).toEqual(Array.from({ length: 250 }, (_, i) => `spotify:track:t${i}`))
    expect(state).toMatchObject({ done: true, added: 250, newPlaylistId: 'NEW', error: null })
  })

  it('skips local and unavailable rows but keeps duplicates in order', async () => {
    const b = parseBackup(backupJson())
    const plan = planRestore([b.library.playlist[0]], b)
    const { request, calls } = playlistFake()
    await restorePlaylist(request, plan.recreate[0], () => {})
    const sent = calls.filter((c) => c.url === '/playlists/NEW/items').flatMap((c) => (c.body as { uris: string[] }).uris)
    expect(sent).toEqual(['spotify:track:t1', 'spotify:episode:e1', 'spotify:track:t1'])
  })

  it('on failure keeps the new playlist id, and a retry resumes from the actual item count', async () => {
    const first = playlistFake({ failAddAt: 2 })
    const { state, fatal } = await restorePlaylist(first.request, recreateOf(250), () => {})
    expect(state).toMatchObject({ done: false, added: 100, newPlaylistId: 'NEW', error: 'Bad gateway' })
    expect(fatal).toBe(false)

    // Suppose the failed POST was actually applied server-side: the playlist holds 200.
    const second = playlistFake({ total: 200 })
    const resumed = await restorePlaylist(second.request, state, () => {})
    expect(second.calls.some((c) => c.url === '/me/playlists')).toBe(false)
    const sent = second.calls.filter((c) => c.url === '/playlists/NEW/items').flatMap((c) => (c.body as { uris: string[] }).uris)
    expect(sent).toEqual(Array.from({ length: 50 }, (_, i) => `spotify:track:t${200 + i}`))
    expect(resumed.state).toMatchObject({ done: true, added: 250 })
  })

  it('fails cleanly when the backup has no contents', async () => {
    const b = parseBackup(backupJson())
    const plan = planRestore([b.library.playlist[2]], b)
    const { request, calls } = playlistFake()
    const { state } = await restorePlaylist(request, plan.recreate[0], () => {})
    expect(state.error).toMatch(/no contents/)
    expect(calls).toEqual([])
  })
})

describe('runRestore', () => {
  it('saves with PUT then recreates playlists, stopping on quota exhaustion', async () => {
    const b = parseBackup(backupJson())
    const plan = planRestore([...b.library.track, b.library.playlist[0], b.library.playlist[2]], b)
    const methods: string[] = []
    const request = (async (url: string, o: { method?: string } = {}) => {
      methods.push(`${o.method ?? 'GET'} ${url.split('?')[0]}`)
      if (url === '/me/playlists') throw new QuotaExceededError(60)
      return null
    }) as Request
    const res = await runRestore(request, plan, () => {})
    expect(methods).toEqual(['PUT /me/library', 'POST /me/playlists'])
    expect(res.save.done).toEqual(['spotify:track:old', 'spotify:track:new'])
    expect(res.stoppedReason).toMatch(/quota/i)
    expect(res.playlists.every((p) => !p.done)).toBe(true)
  })
})

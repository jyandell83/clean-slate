import { describe, expect, it, vi } from 'vitest'
import { QuotaExceededError, SpotifyApiError, type Request } from '../api'
import { loadLibrary, readAddedAt, modifyLibrary, libraryBatches, toLibraryItem, type LibraryItem } from '../library'

const item = (type: LibraryItem['type'], n: number): LibraryItem => ({
  uri: `spotify:${type}:${n}`,
  type,
  name: `${type} ${n}`,
  subtitle: '',
  addedAt: null,
})

describe('readAddedAt', () => {
  it('only accepts valid date strings', () => {
    expect(readAddedAt({ added_at: '2020-01-02T03:04:05Z' })).toBe('2020-01-02T03:04:05Z')
    expect(readAddedAt({})).toBeNull()
    expect(readAddedAt({ added_at: null })).toBeNull()
    expect(readAddedAt({ added_at: '' })).toBeNull()
    expect(readAddedAt({ added_at: 'not a date' })).toBeNull()
    expect(readAddedAt({ added_at: 12345 })).toBeNull()
    expect(readAddedAt(null)).toBeNull()
  })
})

describe('toLibraryItem', () => {
  it('reads added_at where present', () => {
    const t = toLibraryItem(
      'track',
      { added_at: '2019-05-01T00:00:00Z', track: { uri: 'spotify:track:1', name: 'Song', artists: [{ name: 'A' }], album: { name: 'B' } } },
      'me',
    )
    expect(t).toMatchObject({ uri: 'spotify:track:1', subtitle: 'A — B', addedAt: '2019-05-01T00:00:00Z' })
  })

  it('tolerates a missing added_at on any type', () => {
    expect(toLibraryItem('track', { track: { uri: 'spotify:track:1', name: 'x' } }, 'me')?.addedAt).toBeNull()
    expect(toLibraryItem('album', { album: { uri: 'spotify:album:1', name: 'x' } }, 'me')?.addedAt).toBeNull()
    expect(toLibraryItem('show', { show: { uri: 'spotify:show:1', name: 'x' } }, 'me')?.addedAt).toBeNull()
    expect(toLibraryItem('artist', { uri: 'spotify:artist:1', name: 'x' }, 'me')?.addedAt).toBeNull()
    expect(toLibraryItem('playlist', { uri: 'spotify:playlist:1', name: 'x' }, 'me')?.addedAt).toBeNull()
  })

  it('skips entries without an object', () => {
    expect(toLibraryItem('track', { added_at: '2020-01-01T00:00:00Z', track: null }, 'me')).toBeNull()
  })

  it('marks playlist ownership and reads items.total or the deprecated tracks.total', () => {
    const mine = toLibraryItem('playlist', { uri: 'spotify:playlist:1', name: 'p', owner: { id: 'me' }, items: { total: 3 } }, 'me')
    const theirs = toLibraryItem('playlist', { uri: 'spotify:playlist:2', name: 'q', owner: { id: 'x' }, tracks: { total: 9 } }, 'me')
    expect(mine?.playlist).toMatchObject({ ownedByMe: true, total: 3 })
    expect(theirs?.playlist).toMatchObject({ ownedByMe: false, total: 9 })
  })
})

describe('playlist details for restore', () => {
  it('records description, visibility and collaborative status', () => {
    const p = toLibraryItem(
      'playlist',
      { uri: 'spotify:playlist:1', name: 'p', owner: { id: 'me' }, description: 'Hi &amp; bye', public: false, collaborative: true },
      'me',
    )
    expect(p?.playlist).toMatchObject({ description: 'Hi &amp; bye', public: false, collaborative: true })
    const bare = toLibraryItem('playlist', { uri: 'spotify:playlist:2', name: 'q', description: '' }, 'me')
    expect(bare?.playlist).toMatchObject({ description: null, public: null, collaborative: false })
  })
})

describe('loadLibrary', () => {
  it('follows next links (incl. the followed-artists cursor shape) and dedupes by URI', async () => {
    const pages: Record<string, unknown> = {
      '/me/following?type=artist&limit=50': {
        artists: { items: [{ uri: 'spotify:artist:1', name: 'a' }], next: 'https://api/next', total: 2 },
      },
      'https://api/next': {
        artists: { items: [{ uri: 'spotify:artist:1', name: 'a' }, { uri: 'spotify:artist:2', name: 'b' }], next: null },
      },
    }
    const request = (async (url: string) => pages[url]) as Request
    const progress = vi.fn()
    const items = await loadLibrary(request, 'artist', 'me', progress)
    expect(items.map((i) => i.uri)).toEqual(['spotify:artist:1', 'spotify:artist:2'])
    expect(progress).toHaveBeenLastCalledWith({ loaded: 2, total: 2 })
  })
})

describe('libraryBatches', () => {
  it('splits into batches of at most 40 without mixing types', () => {
    const items = [...Array.from({ length: 85 }, (_, i) => item('track', i)), item('album', 1), item('track', 99)]
    const batches = libraryBatches(items)
    expect(batches.map((b) => b.length)).toEqual([40, 40, 6, 1])
    for (const b of batches) expect(new Set(b.map((i) => i.type)).size).toBe(1)
  })
})

describe('modifyLibrary', () => {
  const urisOf = (url: string) => new URL(url, 'https://x').searchParams.get('uris')!.split(',')

  it('records a failing batch and continues with the rest', async () => {
    const items = [...Array.from({ length: 45 }, (_, i) => item('track', i)), item('album', 1)]
    const request = vi.fn(async (url: string) => {
      if (urisOf(url).includes('spotify:track:44')) throw new SpotifyApiError(400, 'bad uri')
      return null
    }) as unknown as Request
    const result = await modifyLibrary(request, 'DELETE', items, () => {})
    expect(result.done).toHaveLength(41)
    expect(result.failed).toHaveLength(5)
    expect(result.failed[0]).toEqual({ uri: 'spotify:track:40', error: 'bad uri' })
    expect(result.notAttempted).toEqual([])
  })

  it('stops on quota exhaustion and leaves the rest not attempted', async () => {
    const items = Array.from({ length: 100 }, (_, i) => item('track', i))
    let calls = 0
    const request = (async () => {
      if (++calls === 2) throw new QuotaExceededError(60)
      return null
    }) as Request
    const result = await modifyLibrary(request, 'DELETE', items, () => {})
    expect(result.done).toHaveLength(40)
    expect(result.notAttempted).toHaveLength(60)
    expect(result.stoppedReason).toMatch(/quota/i)
  })

  it('finishes the in-flight batch when stopped, then stops', async () => {
    const items = Array.from({ length: 100 }, (_, i) => item('track', i))
    const ac = new AbortController()
    const request = (async () => {
      ac.abort()
      return null
    }) as Request
    const result = await modifyLibrary(request, 'DELETE', items, () => {}, { signal: ac.signal })
    expect(result.done).toHaveLength(40)
    expect(result.notAttempted).toHaveLength(60)
    expect(result.stoppedReason).toBe('Stopped by you.')
  })
})

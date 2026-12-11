import { describe, expect, it } from 'vitest'
import type { Request } from '../api'
import type { LibraryItem } from '../library'
import { fetchPlaylistContents, playlistId } from '../playlists'

const playlist: LibraryItem = {
  uri: 'spotify:playlist:abc',
  type: 'playlist',
  name: 'Road trip',
  subtitle: '',
  addedAt: null,
  playlist: { ownerId: 'me', ownedByMe: true, snapshotId: 'list-snap', total: 6 },
}

function fakeRequest(pages: Record<string, unknown>, snapshots: string[]): Request {
  return (async (url: string) => {
    if (url.includes('fields=snapshot_id')) return { snapshot_id: snapshots.shift() }
    if (!(url in pages)) throw new Error(`unexpected ${url}`)
    return pages[url]
  }) as Request
}

const first = '/playlists/abc/items?limit=50&additional_types=track,episode'
const pages = {
  [first]: {
    total: 6,
    next: 'page2',
    items: [
      { added_at: '2020-01-01T00:00:00Z', added_by: { id: 'me' }, item: { uri: 'spotify:track:B', type: 'track', name: 'B' } },
      { added_at: '2020-01-02T00:00:00Z', item: { uri: 'spotify:track:A', type: 'track', name: 'A' } },
      // legacy field name
      { track: { uri: 'spotify:track:B', type: 'track', name: 'B' } },
    ],
  },
  page2: {
    total: 6,
    next: null,
    items: [
      { item: null }, // unavailable row
      { is_local: true, item: { uri: 'spotify:local:x:y:z:1', type: 'track', name: 'local' } },
      { item: { uri: 'spotify:episode:E', type: 'episode', name: 'E' } },
    ],
  },
}

describe('fetchPlaylistContents', () => {
  it('keeps every row in original order, including duplicates, gaps and local files', async () => {
    const c = await fetchPlaylistContents(fakeRequest(pages, ['s1', 's1']), playlist)
    expect(c.entries.map((e) => [e.position, e.uri])).toEqual([
      [0, 'spotify:track:B'],
      [1, 'spotify:track:A'],
      [2, 'spotify:track:B'],
      [3, null],
      [4, 'spotify:local:x:y:z:1'],
      [5, 'spotify:episode:E'],
    ])
    expect(c.entries[4].isLocal).toBe(true)
    expect(c.entries[0]).toMatchObject({ addedAt: '2020-01-01T00:00:00Z', addedBy: 'me' })
    expect(c.entries[2].addedAt).toBeNull()
    expect(c).toMatchObject({ complete: true, expectedTotal: 6, snapshotId: 's1' })
  })

  it('retries once if the playlist changes during the read, then marks it incomplete', async () => {
    const retried = await fetchPlaylistContents(fakeRequest(pages, ['s1', 's2', 's2', 's2']), playlist)
    expect(retried).toMatchObject({ complete: true, snapshotId: 's2' })

    const unstable = await fetchPlaylistContents(fakeRequest(pages, ['s1', 's2', 's3', 's4']), playlist)
    expect(unstable.complete).toBe(false)
  })

  it('marks it incomplete when fewer rows arrive than total', async () => {
    const short = { ...pages, page2: { ...pages.page2, items: [] } }
    const c = await fetchPlaylistContents(fakeRequest(short, ['s1', 's1']), playlist)
    expect(c).toMatchObject({ complete: false, expectedTotal: 6 })
    expect(c.entries).toHaveLength(3)
  })

  it('rejects non-playlist URIs', () => {
    expect(playlistId('spotify:playlist:abc')).toBe('abc')
    expect(() => playlistId('spotify:track:abc')).toThrow()
  })
})

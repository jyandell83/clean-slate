import { describe, expect, it } from 'vitest'
import type { Request } from '../api'
import { buildBackup, checkCoverage, coverageOf, playlistsToSnapshot } from '../backup'
import type { ContentType, LibraryItem } from '../library'

const pl = (id: string, ownedByMe: boolean): LibraryItem => ({
  uri: `spotify:playlist:${id}`,
  type: 'playlist',
  name: id,
  subtitle: '',
  addedAt: null,
  playlist: { ownerId: ownedByMe ? 'me' : 'x', ownedByMe, snapshotId: null, total: 1 },
})
const track: LibraryItem = { uri: 'spotify:track:t', type: 'track', name: 't', subtitle: '', addedAt: null }

const library = (): Record<ContentType, LibraryItem[]> => ({
  track: [track],
  album: [],
  artist: [],
  playlist: [pl('mine', true), pl('theirs', false), pl('broken', true)],
  show: [],
  episode: [],
})

const request = (async (url: string) => {
  if (url.includes('/playlists/broken')) throw new Error('403 Forbidden')
  if (url.includes('fields=snapshot_id')) return { snapshot_id: 's' }
  return { total: 1, next: null, items: [{ item: { uri: 'spotify:track:t', type: 'track', name: 't' } }] }
}) as Request

describe('backup', () => {
  it('snapshots owned playlists plus selected ones', () => {
    const lib = library()
    expect(playlistsToSnapshot(lib.playlist, new Set()).map((p) => p.name)).toEqual(['mine', 'broken'])
    expect(playlistsToSnapshot(lib.playlist, new Set(['spotify:playlist:theirs'])).map((p) => p.name)).toEqual([
      'mine',
      'theirs',
      'broken',
    ])
  })

  it('records per-playlist errors and gates coverage on them', async () => {
    const lib = library()
    const backup = await buildBackup(request, { id: 'me', display_name: null }, lib, new Set(), () => {})
    expect(backup.library.track[0]).toEqual({ uri: 'spotify:track:t', name: 't', subtitle: '', addedAt: null })
    expect(backup.playlists.map((p) => p.name)).toEqual(['mine'])
    expect(backup.playlistErrors).toEqual([{ uri: 'spotify:playlist:broken', name: 'broken', error: '403 Forbidden' }])

    const cov = coverageOf(backup, 'f.json')
    expect(checkCoverage(cov, [track, lib.playlist[0]])).toEqual({ missing: [], playlistProblems: [] })
    // "theirs" is in the library list but its contents weren't fetched (not selected at backup time).
    expect(checkCoverage(cov, [lib.playlist[1], lib.playlist[2]]).playlistProblems.map((p) => p.uri)).toEqual([
      'spotify:playlist:theirs',
      'spotify:playlist:broken',
    ])
    const extra: LibraryItem = { ...track, uri: 'spotify:track:new' }
    expect(checkCoverage(cov, [extra]).missing).toEqual(['spotify:track:new'])
    expect(checkCoverage(null, [track]).missing).toEqual(['spotify:track:t'])
  })
})

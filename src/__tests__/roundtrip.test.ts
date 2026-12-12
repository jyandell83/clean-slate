import { beforeEach, describe, expect, it } from 'vitest'
import { AuthError } from '../auth'
import { buildBackup } from '../backup'
import { CONTENT_TYPES, findStillInLibrary, loadLibrary, modifyLibrary, type ContentType, type LibraryItem } from '../library'
import { parseBackup, planRestore, runRestore, type ParsedBackup } from '../restore'
import { FakeSpotify } from './fakeSpotify'

// Regression baseline: load → back up → remove → parse → restore, through the real client.

const track = (n: number) => `spotify:track:t${n}`
const ROAD = [...Array.from({ length: 230 }, (_, i) => track(i % 60)), null, 'spotify:local:a:b:c:1', 'spotify:episode:e1', track(0)]
const ROAD_ADDABLE = ROAD.filter((u): u is string => u !== null && !u.startsWith('spotify:local:'))

let sp: FakeSpotify

async function loadAll() {
  const out = {} as Record<ContentType, LibraryItem[]>
  for (const { type } of CONTENT_TYPES) out[type] = await loadLibrary(sp.client(), type, sp.meId, () => {})
  return out
}

/** Backs everything up as the app would, then removes it all. */
async function backUpAndRemoveAll(): Promise<{ backup: ParsedBackup; all: LibraryItem[] }> {
  const library = await loadAll()
  const everything = Object.values(library).flat()
  const raw = await buildBackup(
    sp.client(),
    { id: sp.meId, display_name: 'Me' },
    library,
    new Set(everything.map((i) => i.uri)),
    () => {},
  )
  const removal = await modifyLibrary(sp.client(), 'DELETE', everything, () => {})
  expect(removal.done).toHaveLength(everything.length)
  expect(sp.saved).toEqual([])
  sp.log = []
  const backup = parseBackup(JSON.stringify(raw))
  return { backup, all: Object.values(backup.library).flat() }
}

const rebuilt = (name: string) => [...sp.playlists.values()].filter((p) => p.name === name && p.id.startsWith('new'))

beforeEach(() => {
  sp = new FakeSpotify()
  for (let i = 0; i < 95; i++) sp.save(track(i))
  sp.save('spotify:album:al1')
  sp.save('spotify:artist:ar1')
  sp.save('spotify:show:s1')
  sp.save('spotify:episode:e1')
  sp.addPlaylist({ id: 'road', name: 'Road trip', description: 'Tom &amp; Jerry', public: true, items: ROAD })
  sp.addPlaylist({ id: 'collab', name: 'Shared', collaborative: true, items: [track(2), track(1)] })
  sp.addPlaylist({ id: 'theirs', name: 'Theirs', ownerId: 'x', items: [track(3)] })
})

describe('backup → remove → restore', () => {
  it('brings back the whole library and rebuilds playlists exactly', async () => {
    const before = sp.urisOf('track')
    const { backup, all } = await backUpAndRemoveAll()
    const res = await runRestore(sp.client(), planRestore(all, backup), () => {})

    expect(res.stoppedReason).toBeUndefined()
    expect(res.save.failed).toEqual([])
    expect(sp.urisOf('track')).toEqual(before)
    for (const uri of ['spotify:album:al1', 'spotify:artist:ar1', 'spotify:show:s1', 'spotify:episode:e1', 'spotify:playlist:theirs']) {
      expect(sp.has(uri)).toBe(true)
    }
    expect(rebuilt('Road trip')).toMatchObject([{ description: 'Tom & Jerry', public: true, collaborative: false, items: ROAD_ADDABLE }])
    expect(rebuilt('Shared')).toMatchObject([{ public: false, collaborative: true, items: [track(2), track(1)] }])
    expect(rebuilt('Theirs')).toEqual([])
    expect(res.playlists.map((p) => [p.source.name, p.done, p.added, p.skipped.length])).toEqual([
      ['Shared', true, 2, 0],
      ['Road trip', true, ROAD_ADDABLE.length, 2],
    ])
  })

  it('retries only unfinished playlists, without duplicating a write that had gone through', async () => {
    const { backup, all } = await backUpAndRemoveAll()
    const playlists = all.filter((i) => i.type === 'playlist')
    // "Shared" takes the first items POST; fail the second one for "Road trip" after it was applied.
    sp.faults.push({ method: 'POST', path: /items$/, status: 502, after: 2, applied: true })
    const first = await runRestore(sp.client(), planRestore(playlists, backup), () => {})
    expect(first.playlists.map((p) => p.done)).toEqual([true, false])
    expect(first.stoppedReason).toBeUndefined()

    sp.log = []
    const second = await runRestore(sp.client(), { save: [], recreate: first.playlists }, () => {})
    expect(second.playlists.every((p) => p.done)).toBe(true)
    expect(sp.calls('POST', /^\/me\/playlists$/)).toEqual([])
    // The finished playlist isn't touched at all.
    expect(sp.log.filter((l) => l.path.includes(first.playlists[0].newPlaylistId!))).toEqual([])
    expect(rebuilt('Road trip')[0].items).toEqual(ROAD_ADDABLE)
    expect(rebuilt('Shared')[0].items).toEqual([track(2), track(1)])
  })

  it('carries on with later playlists when one cannot be created', async () => {
    const { backup, all } = await backUpAndRemoveAll()
    sp.faults.push({ method: 'POST', path: /^\/me\/playlists$/, status: 500 })
    const res = await runRestore(sp.client(), planRestore(all.filter((i) => i.type === 'playlist'), backup), () => {})
    expect(res.playlists.map((p) => [p.done, p.newPlaylistId !== null])).toEqual([
      [false, false],
      [true, true],
    ])
  })

  it('stops between playlist batches and can be resumed', async () => {
    const { backup, all } = await backUpAndRemoveAll()
    const road = all.filter((i) => i.name === 'Road trip')
    const ac = new AbortController()
    const res = await runRestore(sp.client(), planRestore(road, backup), (p) => {
      if (p.playlist?.added === 100) ac.abort()
    }, { signal: ac.signal })
    expect(res.stoppedReason).toBe('Stopped by you.')
    expect(rebuilt('Road trip')[0].items).toEqual(ROAD_ADDABLE.slice(0, 100))

    await runRestore(sp.client(), { save: [], recreate: res.playlists }, () => {})
    expect(rebuilt('Road trip')).toHaveLength(1)
    expect(rebuilt('Road trip')[0].items).toEqual(ROAD_ADDABLE)
  })

  it('waits out a rate limit and refreshes an expired token mid-restore', async () => {
    const { backup, all } = await backUpAndRemoveAll()
    sp.faults.push({ method: 'PUT', path: /library$/, status: 429, retryAfter: 3 })
    let token = 'expired'
    const request = sp.client({ getAccessToken: async () => token, refreshAccessToken: async () => (token = sp.token) })
    const res = await runRestore(request, planRestore(all, backup), () => {})
    expect(sp.waits).toEqual([3000])
    expect(res.save.failed).toEqual([])
    expect(res.playlists.every((p) => p.done)).toBe(true)
  })

  it('stops everything when the session dies, keeping the rest as not attempted', async () => {
    const { backup, all } = await backUpAndRemoveAll()
    const request = sp.client({
      getAccessToken: async () => {
        throw new AuthError('Session expired')
      },
    })
    const res = await runRestore(request, planRestore(all, backup), () => {})
    expect(res.stoppedReason).toBe('Session expired')
    expect(res.save.notAttempted).toHaveLength(all.length - 2)
    expect(res.playlists.some((p) => p.done)).toBe(false)
  })
})

describe('findStillInLibrary', () => {
  it('reports only saved URIs, across batches of 40', async () => {
    const progress: number[] = []
    const uris = [track(0), ...Array.from({ length: 50 }, (_, i) => `spotify:track:gone${i}`), track(94)]
    expect(await findStillInLibrary(sp.client(), uris, {}, (done) => progress.push(done))).toEqual([track(0), track(94)])
    expect(progress).toEqual([40, 52])
  })
})

describe('parseBackup on untrusted rows', () => {
  it('drops repeated rows and foreign URI schemes', async () => {
    const row = { uri: track(1), name: 'x' }
    const b = parseBackup(
      JSON.stringify({ format: 'clean-slate-backup', version: 2, library: { track: [row, row, { uri: 'evil:track:t2' }] } }),
    )
    expect(b.library.track.map((t) => t.uri)).toEqual([track(1)])
    expect(b.invalidRows).toBe(2)
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { buildBackup } from '../backup'
import { parseImport } from '../import/parse'
import { pick, resolveRows, rowStatuses, toRows, type ImportRow } from '../import/resolve'
import { runImport, type Destination, type ImportItem, type ImportResult } from '../import/run'
import type { SpotifyTrack } from '../import/track'
import { CONTENT_TYPES, loadLibrary, modifyLibrary, type ContentType, type LibraryItem } from '../library'
import { parseBackup, planRestore, runRestore } from '../restore'
import type { Me } from '../spotify'
import { FakeSpotify } from './fakeSpotify'

const uri = (n: number) => `spotify:track:t${n}`
const items = (count: number): ImportItem[] => Array.from({ length: count }, (_, i) => ({ row: i + 1, uri: uri(i + 1) }))
const uris = (count: number) => items(count).map((i) => i.uri)
const NEW: Destination = { kind: 'new', name: 'Mix', public: false }
const MINE: Destination = { kind: 'existing', id: 'mine', name: 'Mine' }
const OLD = ['spotify:track:a', null, 'spotify:track:b']

let sp: FakeSpotify
beforeEach(() => {
  sp = new FakeSpotify()
  sp.addPlaylist({ id: 'mine', items: [...OLD] })
})

const run = (to: Destination, list: ImportItem[], signal?: AbortSignal) => runImport(sp.client(), to, list, () => {}, { signal })
const retry = (to: Destination, list: ImportItem[], first: ImportResult) => {
  const left = new Set(first.failed.map((f) => f.row))
  return runImport(sp.client(), to, list.filter((i) => left.has(i.row)), () => {}, {}, first.cursor)
}
const contents = (id = 'mine') => sp.playlists.get(id)!.items
const failAdd = (fault: object) => sp.faults.push({ method: 'POST', path: /items$/, status: 502, ...fault })
const adds = () => sp.calls('POST', /items$/)

describe('importing into a new playlist', () => {
  it('creates it as asked and keeps the file order across batches, repeats included', async () => {
    const list = [...items(230), { row: 231, uri: uri(1) }]
    const res = await run(NEW, list)
    expect([res.failed, res.stoppedReason, res.verifyError]).toEqual([[], undefined, undefined])
    expect(res.imported).toHaveLength(231)
    expect(sp.playlists.get('new1')).toMatchObject({ name: 'Mix', description: '', public: false, items: [...uris(230), uri(1)] })
    expect(adds().map((c) => (c.body as { uris: string[] }).uris.length)).toEqual([100, 100, 31])
  })

  it('fills the same playlist on a retry instead of creating another', async () => {
    failAdd({ status: 403, after: 1 })
    const first = await run(NEW, items(230))
    expect([first.imported.length, first.failed.length, first.stoppedReason]).toEqual([100, 130, 'Fault 403'])
    expect((await retry(NEW, items(230), first)).failed).toEqual([])
    expect(contents('new1')).toEqual(uris(230))
    expect(sp.calls('POST', /me\/playlists$/)).toHaveLength(1)
  })

  it('reports a playlist that could not be created', async () => {
    sp.faults.push({ method: 'POST', path: /me\/playlists$/, status: 502 })
    const res = await run(NEW, items(2))
    expect([res.imported, res.cursor]).toEqual([[], undefined])
    expect(res.failed).toHaveLength(2)
    expect(res.stoppedReason).toMatch(/Fault 502.*empty playlist/)
  })
})

describe('importing into an existing playlist', () => {
  it('appends after the current contents and touches nothing else', async () => {
    const res = await run(MINE, items(120))
    expect([res.failed, res.verifyError]).toEqual([[], undefined])
    expect(contents()).toEqual([...OLD, ...uris(120)])
    expect(sp.saved.map((s) => s.uri)).toEqual(['spotify:playlist:mine'])
    expect(sp.log.filter((l) => l.method === 'PUT' || l.method === 'DELETE')).toEqual([])
  })

  it('carries on when a batch that reported an error was added after all', async () => {
    failAdd({ applied: true })
    const res = await run(MINE, items(230))
    expect(res.failed).toEqual([])
    expect(contents()).toEqual([...OLD, ...uris(230)])
  })

  it('stops, rather than sending again, when a batch with a server error is not there', async () => {
    failAdd({ after: 1 })
    const first = await run(MINE, items(230))
    expect([first.imported.length, first.failed.length]).toEqual([100, 130])
    expect(adds()).toHaveLength(2)
    expect((await retry(MINE, items(230), first)).failed).toEqual([])
    expect(contents()).toEqual([...OLD, ...uris(230)])
  })

  it('does not add a batch twice if it only arrived after the failure was reported', async () => {
    failAdd({})
    const first = await run(MINE, items(150))
    expect(first.imported).toEqual([])
    contents().push(...uris(100))
    const second = await retry(MINE, items(150), first)
    expect([second.imported.length, second.failed.length]).toEqual([150, 0])
    expect(contents()).toEqual([...OLD, ...uris(150)])
  })

  it('refuses to guess if the playlist changed while a batch was unclear', async () => {
    failAdd({})
    const first = await run(MINE, items(2))
    for (const extra of [['spotify:track:x'], ['spotify:track:y']]) {
      // One more item, then two: the second is as many as were sent, but other songs.
      contents().push(...extra)
      const second = await retry(MINE, items(2), first)
      expect(second.stoppedReason).toMatch(/was changed/)
      expect(second.failed).toHaveLength(2)
    }
    expect(adds()).toHaveLength(1)
  })

  it('accepts other edits before a retry when nothing is unclear', async () => {
    failAdd({ status: 429, reason: 'QUOTA_EXCEEDED', retryAfter: 60 })
    const first = await run(MINE, items(2))
    expect(first.stoppedReason).toMatch(/quota/i)
    contents().push('spotify:track:x')
    expect((await retry(MINE, items(2), first)).failed).toEqual([])
    expect(contents()).toEqual([...OLD, 'spotify:track:x', ...uris(2)])
  })

  it('stops between batches when asked, and can continue', async () => {
    const ac = new AbortController()
    const first = await runImport(sp.client(), MINE, items(230), (p) => p.done === 100 && ac.abort(), { signal: ac.signal })
    expect([first.imported.length, first.stoppedReason]).toEqual([100, 'Stopped by you.'])
    expect((await retry(MINE, items(230), first)).failed).toEqual([])
    expect(contents()).toEqual([...OLD, ...uris(230)])
  })

  it('waits out rate limits and reports a playlist it may not change', async () => {
    failAdd({ status: 429, retryAfter: 3 })
    expect((await run(MINE, items(2))).failed).toEqual([])
    expect(sp.waits).toEqual([3000])
    sp.addPlaylist({ id: 'theirs', ownerId: 'someone' })
    const res = await run({ kind: 'existing', id: 'theirs', name: 'Theirs' }, items(2))
    expect(res.stoppedReason).toMatch(/cannot add/)
    expect(res.failed).toHaveLength(2)
  })
})

describe('the whole journey', () => {
  const song = (n: number, name: string) => sp.catalog.set(uri(n), { name, artists: [{ name: 'Band' }], album: { name: 'LP' } })

  it('refreshes a token that expires during lookup, and again while adding', async () => {
    song(1, 'One')
    song(2, 'Two')
    let token = sp.token
    const request = sp.client({ getAccessToken: async () => token, refreshAccessToken: async () => (token = sp.token) })
    const text = JSON.stringify({ tracks: [{ title: 'One', artist: 'Band' }, { title: 'Two', artist: 'Band' }] })
    sp.token = 'token-2'
    const { rows, stoppedReason } = await resolveRows(request, toRows(parseImport(text).entries), () => {})
    expect([stoppedReason, rows.map((r) => r.status)]).toEqual([undefined, ['ready', 'ready']])
    sp.token = 'token-3'
    const res = await runImport(request, NEW, rows.map((r) => ({ row: r.entry.row, uri: r.track!.uri })), () => {})
    expect(res.failed).toEqual([])
    expect(contents('new1')).toEqual(uris(2))
  })

  it('backs up, removes and restores what was imported', async () => {
    const list = [...items(120), { row: 121, uri: uri(3) }]
    await run(NEW, list)
    await run({ kind: 'liked' }, items(50))
    const load = async () => {
      const entries = await Promise.all(CONTENT_TYPES.map(async ({ type }) => [type, await loadLibrary(sp.client(), type, 'me', () => {}, {})] as const))
      return Object.fromEntries(entries) as Record<ContentType, LibraryItem[]>
    }
    const library = await load()
    const all = [...library.track, ...library.playlist.filter((p) => p.name === 'Mix')]
    const selected = new Set(all.map((i) => i.uri))
    const backup = parseBackup(JSON.stringify(await buildBackup(sp.client(), { id: 'me' } as Me, library, selected, () => {})))
    await modifyLibrary(sp.client(), 'DELETE', all, () => {})
    expect(sp.saved.map((s) => s.uri)).toEqual(['spotify:playlist:mine'])

    const chosen = [...backup.library.track, ...backup.library.playlist.filter((p) => p.name === 'Mix')]
    const res = await runRestore(sp.client(), planRestore(chosen, backup), () => {})
    expect(res.playlists.every((p) => p.done)).toBe(true)
    expect(contents('new2')).toEqual(list.map((i) => i.uri))
    expect(sp.urisOf('track')).toEqual(uris(50))
  })
})

describe('rowStatuses per destination', () => {
  const track = (n: number, over: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
    uri: uri(n), title: 'Song', artists: ['Band'], album: 'LP', albumType: 'album', year: 1990,
    durationMs: 200_000, explicit: false, playable: true, isrc: null, ...over,
  })
  const row = (n: number, t: SpotifyTrack, others: SpotifyTrack[] = []): ImportRow => ({
    entry: { row: n, uri: null, hadId: false, given: '', problem: null, title: 'Song', artist: 'Band', album: null, year: null, isrc: null },
    status: 'ready',
    track: t,
    candidates: [t, ...others].map((c) => ({ track: c, confident: true })),
    picked: false,
    note: null,
  })
  const show = (rows: ImportRow[], present: string[], allow = false) => rowStatuses(rows, new Set(present), allow).map((s) => s.status)

  it('marks what the destination has, and repeats, unless duplicates are allowed', () => {
    const rows = [row(1, track(1)), row(2, track(2)), row(3, track(1))]
    expect(show(rows, [])).toEqual(['ready', 'ready', 'repeat'])
    expect(show(rows, [uri(2)])).toEqual(['ready', 'saved', 'repeat'])
    expect(show(rows, [uri(2)], true)).toEqual(['ready', 'ready', 'ready'])
  })

  it('recognises another release of the same recording, but not a different one or a pick', () => {
    const other = row(1, track(1), [track(2)])
    expect(rowStatuses([other], new Set([uri(2)]))).toEqual([{ status: 'saved', note: 'From another release.' }])
    expect(show([row(1, track(1), [track(2, { durationMs: 300_000 })])], [uri(2)])).toEqual(['ready'])
    expect(show([pick(other, uri(1))], [uri(2)])).toEqual(['ready'])
  })
})

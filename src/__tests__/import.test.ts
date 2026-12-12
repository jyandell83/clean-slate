import { beforeEach, describe, expect, it } from 'vitest'
import problemsFixture from '../../fixtures/import-problems.json?raw'
import titlesFixture from '../../fixtures/import-titles.json?raw'
import validFixture from '../../fixtures/import-valid.json?raw'
import { AuthError } from '../auth'
import { agrees, normalize } from '../import/match'
import { ImportFormatError, parseImport, parseTrackRef } from '../import/parse'
import { pick, resolveRows, rowStatuses, toRows, type ImportRow, type Resolution } from '../import/resolve'
import { importToLikedSongs } from '../import/run'
import { FakeSpotify } from './fakeSpotify'

const id = (n: number) => String(n).padStart(22, '0')
const uri = (n: number) => `spotify:track:${id(n)}`
const file = (tracks: unknown) => JSON.stringify({ tracks })

let sp: FakeSpotify
beforeEach(() => {
  sp = new FakeSpotify()
})

const stock = (n: number) => {
  for (let i = 1; i <= n; i++) sp.catalog.set(uri(i), { name: `Song ${i}`, artists: [{ name: `Artist ${i}` }], album: { name: 'LP' } })
}
const resolve = (text: string, request = sp.client()) => resolveRows(request, toRows(parseImport(text).entries), () => {})
const statuses = ({ rows, saved }: Resolution) => rowStatuses(rows, saved).map((s) => s.status)
const tracksOf = (rows: ImportRow[]) => rows.flatMap((r) => (r.status === 'ready' ? [r.track!] : []))

describe('parseTrackRef', () => {
  it('accepts IDs, URIs and links', () => {
    for (const ref of [
      id(1),
      uri(1),
      ` ${uri(1)} `,
      `https://open.spotify.com/track/${id(1)}`,
      `https://open.spotify.com/track/${id(1)}?si=abc`,
      `https://open.spotify.com/intl-de/track/${id(1)}`,
    ]) {
      expect(parseTrackRef(ref)).toBe(uri(1))
    }
  })

  it('rejects everything else', () => {
    for (const ref of [
      '',
      'abc',
      `${id(1)}0`,
      `spotify:album:${id(1)}`,
      `https://open.spotify.com/album/${id(1)}`,
      `https://evil.example/track/${id(1)}`,
      `${id(1)},${id(2)}`,
    ]) {
      expect(parseTrackRef(ref)).toBeNull()
    }
  })
})

describe('parseImport', () => {
  it('rejects unusable files with a specific message', () => {
    expect(() => parseImport('{"tracks": [')).toThrow(ImportFormatError)
    expect(() => parseImport('{"format":"clean-slate-backup","version":2}')).toThrow(/Restore from backup/)
    expect(() => parseImport('{"format":"other","tracks":["x"]}')).toThrow(/Unknown format/)
    expect(() => parseImport('{"version":2,"tracks":["x"]}')).toThrow(/Unsupported import version/)
    expect(() => parseImport('{"songs":[]}')).toThrow(/"tracks" list/)
    expect(() => parseImport('null')).toThrow(/"tracks" list/)
    expect(() => parseImport(file([]))).toThrow(/empty/)
  })

  it('accepts a bare list and a byte-order mark', () => {
    expect(parseImport(`﻿["${id(1)}"]`)).toMatchObject({ name: null, entries: [{ row: 1, uri: uri(1), problem: null }] })
  })

  it('keeps every bad row, with a reason', () => {
    const { entries } = parseImport(
      file([null, 5, [], {}, { id: 12 }, { id: 'nope' }, { id: id(1), uri: uri(2) }, { id: id(1), uri: uri(1) }]),
    )
    expect(entries.map((e) => e.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(entries.map((e) => e.problem)).toEqual([
      'Needs a title or a Spotify track ID.',
      'Needs a title or a Spotify track ID.',
      'Needs a title or a Spotify track ID.',
      'Needs a title or a Spotify track ID.',
      'Not a valid Spotify track ID, URI or link.',
      'Not a valid Spotify track ID, URI or link.',
      'The ID, URI and link in this row point to different tracks.',
      null,
    ])
  })

  it('reads every row of the known-valid fixture', () => {
    const { name, entries } = parseImport(validFixture)
    expect(name).toBe('Import test: known-good tracks')
    expect(entries).toHaveLength(7)
    expect(entries.every((e) => e.uri && !e.problem)).toBe(true)
  })
})

describe('agrees', () => {
  it('ignores case, accents, punctuation and version suffixes', () => {
    expect(normalize('Beyoncé & JAY-Z')).toBe('beyonce and jay z')
    expect(agrees({ title: 'mr brightside', artist: 'Killers' }, { title: 'Mr. Brightside', artists: ['The Killers'] })).toBe(true)
    expect(agrees({ title: 'Billie Jean', artist: null }, { title: 'Billie Jean - Remastered', artists: ['X'] })).toBe(true)
  })

  it('catches a wrong title or artist, matching whole words only', () => {
    const track = { title: 'Billie Jean', artists: ['Michael Jackson'] }
    expect(agrees({ title: 'Purple Rain', artist: 'Michael Jackson' }, track)).toBe(false)
    expect(agrees({ title: 'Billie Jean', artist: 'Prince' }, track)).toBe(false)
    expect(agrees({ title: 'Jea', artist: null }, track)).toBe(false)
  })

  it('makes no claim about text it cannot compare', () => {
    expect(agrees({ title: '???', artist: null }, { title: 'Song', artists: [] })).toBe(true)
  })
})

describe('resolveRows', () => {
  it('sorts the problem fixture into the right outcomes', async () => {
    sp.catalog.set('spotify:track:4cOdK2wGLETKBW3PvgPWqT', { name: 'Never Gonna Give You Up', artists: [{ name: 'Rick Astley' }] })
    sp.catalog.set('spotify:track:5ChkMS8OtdzJeqyybCc9R5', { name: 'Billie Jean', artists: [{ name: 'Michael Jackson' }] })
    const res = await resolve(problemsFixture)
    expect(statuses(res)).toEqual(['ready', 'repeat', 'check', 'missing', 'invalid', 'invalid', 'missing'])
    expect(rowStatuses(res.rows, res.saved)[1].note).toBe('Same song as row 1.')
  })

  it('isolates unknown IDs even if Spotify rejects the whole batch', async () => {
    stock(120)
    sp.catalog.delete(uri(7))
    sp.catalog.delete(uri(110))
    sp.rejectUnknownIds = true
    const { rows } = await resolve(file(Array.from({ length: 120 }, (_, i) => id(i + 1))))
    expect(rows.filter((r) => r.status === 'missing').map((r) => r.entry.row)).toEqual([7, 110])
    expect(rows.filter((r) => r.status === 'ready')).toHaveLength(118)
  })

  it('marks songs already saved and songs that cannot be played', async () => {
    stock(3)
    sp.save(uri(1))
    sp.catalog.get(uri(2))!.is_playable = false
    expect(statuses(await resolve(file([id(1), id(2), id(3)])))).toEqual(['saved', 'check', 'ready'])
  })

  it('keeps going after a failed batch, and a second pass looks up only what failed', async () => {
    stock(150)
    sp.faults.push({ method: 'GET', path: /^\/tracks$/, status: 403 })
    const first = await resolve(file(Array.from({ length: 150 }, (_, i) => id(i + 1))))
    expect(first.stoppedReason).toBeUndefined()
    expect(first.rows.filter((r) => r.status === 'error')).toHaveLength(100)
    sp.log = []
    const second = await resolveRows(sp.client(), first.rows, () => {})
    expect(second.rows.every((r) => r.status === 'ready')).toBe(true)
    expect(sp.calls('GET', /^\/tracks$/)).toHaveLength(1)
  })

  it('stops on an exhausted quota without further lookups', async () => {
    stock(250)
    sp.faults.push({ method: 'GET', path: /^\/tracks$/, status: 429, reason: 'QUOTA_EXCEEDED', retryAfter: 60, after: 1 })
    const res = await resolve(file(Array.from({ length: 250 }, (_, i) => id(i + 1))))
    expect(res.stoppedReason).toMatch(/quota/i)
    expect(res.rows.filter((r) => r.status === 'ready')).toHaveLength(100)
    expect(res.rows.filter((r) => r.status === 'error')).toHaveLength(150)
    expect(sp.log).toHaveLength(2)
  })

  it('stops when asked to', async () => {
    stock(1)
    const ac = new AbortController()
    ac.abort()
    const res = await resolveRows(sp.client(), toRows(parseImport(file([id(1)])).entries), () => {}, { signal: ac.signal })
    expect(res).toMatchObject({ stoppedReason: 'Stopped by you.', rows: [{ status: 'error' }] })
    expect(sp.log).toEqual([])
  })

  it('still offers the songs when the already-saved check fails', async () => {
    stock(1)
    sp.faults.push({ method: 'GET', path: /contains$/, status: 403 })
    const res = await resolve(file([id(1)]))
    expect(res.savedCheckError).toBe('Fault 403')
    expect(statuses(res)).toEqual(['ready'])
  })
})

describe('resolving by title', () => {
  const add = (n: number, name: string, artist: string, over: object = {}) =>
    sp.catalog.set(uri(n), { name, artists: [{ name: artist }], album: { name: 'LP', album_type: 'album' }, ...over })
  const searches = () => sp.calls('GET', /^\/search$/)

  it('sorts the titles fixture into confident, ambiguous and unmatched', async () => {
    add(1, 'Electric Relaxation', 'A Tribe Called Quest')
    add(2, 'Bohemian Rhapsody - Remastered 2011', 'Queen', { album: { name: 'Greatest Hits' } })
    add(3, 'Bohemian Rhapsody - Remastered 2011', 'Queen', { album: { name: 'A Night at the Opera (Deluxe)' } })
    add(4, 'Mr. Brightside', 'The Killers')
    add(5, "Memory Lane (Sittin' in da Park)", 'Nas')
    add(6, 'Smells Like Teen Spirit', 'Nirvana')
    add(7, 'Hotel California - 2013 Remaster', 'Eagles')
    add(8, 'Hotel California - Live on MTV, 1994', 'Eagles')
    add(9, 'Blinding Lights', 'The Weeknd')
    add(10, 'Juicy - 2005 Remaster', 'The Notorious B.I.G.')
    add(11, 'Billie Jean', 'Michael Jackson')
    const res = await resolve(titlesFixture)
    expect(statuses(res)).toEqual([
      'ready', 'ready', 'ready', 'choose', 'choose', 'ready',
      'choose', 'ready', 'missing', 'missing', 'repeat', 'invalid',
    ])
    const uriOf = (row: number) => res.rows[row - 1].track?.uri
    expect([uriOf(2), uriOf(3), uriOf(6), uriOf(8)]).toEqual([uri(3), uri(4), uri(8), uri(10)])
    expect(res.rows[7].note).toMatch(/found by title/)
    expect(res.rows[8].note).toBe('Only found by other artists.')
    // Nothing undecided carries a track that could be imported.
    expect(res.rows.filter((r) => r.status === 'choose' || r.status === 'missing').every((r) => r.track === null)).toBe(true)
  })

  it('uses one search for a clear match and the same search for repeated rows', async () => {
    add(1, 'Song', 'Band')
    await resolve(file([{ title: 'Song', artist: 'Band' }, { title: 'Song', artist: 'band' }]))
    expect(searches().map((s) => s.query.get('q'))).toEqual(['track:Song artist:Band'])
  })

  it('lets the user pick a version, updating repeats', async () => {
    add(1, 'Song - Live', 'Band')
    const res = await resolve(file([{ title: 'Song', artist: 'Band' }, { title: 'Song (Live)', artist: 'Band' }]))
    expect(statuses(res)).toEqual(['choose', 'ready'])
    const picked = [pick(res.rows[0], uri(1)), res.rows[1]]
    expect(statuses({ rows: picked, saved: new Set() })).toEqual(['ready', 'repeat'])
    expect(pick(res.rows[0], uri(99))).toBe(res.rows[0])
  })

  it('keeps the good row when a questionable one leads to the same song', async () => {
    add(1, 'Song', 'Band')
    const res = await resolve(file([{ id: id(1), title: 'Wrong' }, { title: 'Song', artist: 'Band' }]))
    expect(statuses(res)).toEqual(['repeat', 'ready'])
  })

  it('recognises a song saved from another release instead of adding it twice', async () => {
    add(1, 'Song', 'Band', { album: { name: 'LP', album_type: 'album' } })
    add(2, 'Song', 'Band', { album: { name: 'Hits', album_type: 'compilation' } })
    sp.save(uri(2))
    const res = await resolve(file([{ title: 'Song', artist: 'Band' }]))
    expect(statuses(res)).toEqual(['saved'])
    expect(res.rows[0].track?.uri).toBe(uri(2))
  })

  it('never swaps a version the user picked, or a different recording, for a saved one', async () => {
    add(1, 'Song', 'Band', { duration_ms: 200_000 })
    add(2, 'Song', 'Band', { duration_ms: 201_000, album: { name: 'Hits', album_type: 'compilation' } })
    const first = await resolve(file([{ title: 'Song', artist: 'Band' }]))
    sp.save(uri(2))
    const again = await resolveRows(sp.client(), [pick(first.rows[0], uri(1))], () => {})
    expect(again.rows[0].track?.uri).toBe(uri(1))
    add(2, 'Song', 'Band', { duration_ms: 400_000, album: { name: 'Hits', album_type: 'compilation' } })
    const res = await resolve(file([{ title: 'Song', artist: 'Band', album: 'LP' }]))
    expect(res.rows[0].track?.uri).toBe(uri(1))
  })

  it('keeps finished matches when the quota runs out, and resumes from there', async () => {
    for (let i = 1; i <= 6; i++) add(i, `Tune${i}`, 'Band')
    const text = file(Array.from({ length: 6 }, (_, i) => ({ title: `Tune${i + 1}`, artist: 'Band' })))
    sp.faults.push({ method: 'GET', path: /^\/search$/, status: 429, reason: 'QUOTA_EXCEEDED', retryAfter: 60, after: 3 })
    const first = await resolve(text)
    expect(first.stoppedReason).toMatch(/quota/i)
    expect(statuses(first)).toEqual(['ready', 'ready', 'ready', 'error', 'error', 'error'])
    sp.log = []
    sp.save(uri(1))
    const second = await resolveRows(sp.client(), first.rows, () => {})
    // Row 1 was matched before the stop, and still gets its Liked Songs check.
    expect(statuses(second)).toEqual(['saved', ...Array(5).fill('ready')])
    expect(searches()).toHaveLength(3)
  })

  it('carries on after one failed search but gives up after several in a row', async () => {
    for (let i = 1; i <= 20; i++) add(i, `Tune${i}`, 'Band')
    const text = file(Array.from({ length: 20 }, (_, i) => ({ title: `Tune${i + 1}`, artist: 'Band' })))
    const fault = { method: 'GET', path: /^\/search$/, status: 403 }
    sp.faults.push({ ...fault })
    expect((await resolve(text)).rows.filter((r) => r.status === 'ready')).toHaveLength(19)
    sp.log = []
    sp.faults.push(...Array.from({ length: 20 }, () => ({ ...fault })))
    expect((await resolve(text)).stoppedReason).toMatch(/keeps failing/)
    expect(searches()).toHaveLength(5)
  })

  it('waits out rate limits while searching', async () => {
    add(1, 'Song', 'Band')
    sp.faults.push({ method: 'GET', path: /^\/search$/, status: 429, retryAfter: 2 })
    expect(statuses(await resolve(file([{ title: 'Song', artist: 'Band' }])))).toEqual(['ready'])
    expect(sp.waits).toEqual([2000])
  })
})

describe('importToLikedSongs', () => {
  it("puts the file's songs on top, in file order", async () => {
    stock(90)
    sp.save('spotify:track:older')
    const { rows } = await resolve(file(Array.from({ length: 90 }, (_, i) => id(i + 1))))
    const res = await importToLikedSongs(sp.client(), tracksOf(rows), () => {})
    expect(res.failed).toEqual([])
    expect(res.imported).toHaveLength(90)
    expect(sp.urisOf('track')).toEqual([...Array.from({ length: 90 }, (_, i) => uri(i + 1)), 'spotify:track:older'])
  })

  it('reports a failed batch, and retrying it finishes the import', async () => {
    stock(90)
    const { rows } = await resolve(file(Array.from({ length: 90 }, (_, i) => id(i + 1))))
    const tracks = tracksOf(rows)
    sp.faults.push({ method: 'PUT', path: /library$/, status: 403 })
    const first = await importToLikedSongs(sp.client(), tracks, () => {})
    expect([first.imported.length, first.failed.length]).toEqual([50, 40])
    // Saved last-to-first, reported in file order.
    expect(first.failed[0]).toEqual({ uri: uri(51), error: 'Fault 403' })

    const again = new Set(first.failed.map((f) => f.uri))
    const second = await importToLikedSongs(sp.client(), tracks.filter((t) => again.has(t.uri)), () => {})
    expect(second.failed).toEqual([])
    expect(sp.urisOf('track')).toHaveLength(90)
  })

  it('waits out rate limits and refreshes an expired token', async () => {
    stock(2)
    const { rows } = await resolve(file([id(1), id(2)]))
    sp.faults.push({ method: 'PUT', path: /library$/, status: 429, retryAfter: 4 })
    let token = 'expired'
    const request = sp.client({ getAccessToken: async () => token, refreshAccessToken: async () => (token = sp.token) })
    const res = await importToLikedSongs(request, tracksOf(rows), () => {})
    expect(res).toMatchObject({ failed: [], imported: [uri(1), uri(2)] })
    expect(sp.waits).toEqual([4000])
  })

  it('reports everything as not imported when the session has ended', async () => {
    stock(2)
    const { rows } = await resolve(file([id(1), id(2)]))
    const request = sp.client({
      getAccessToken: async () => {
        throw new AuthError('Session expired')
      },
    })
    const res = await importToLikedSongs(request, tracksOf(rows), () => {})
    expect(res.stoppedReason).toBe('Session expired')
    expect(res.failed).toHaveLength(2)
    expect(sp.urisOf('track')).toEqual([])
  })

  it('does not claim success for a song that never shows up', async () => {
    stock(2)
    const { rows } = await resolve(file([id(1), id(2)]))
    const client = sp.client()
    const request: typeof client = async (path, options) => {
      const res = await client(path, options)
      if (options?.method === 'PUT') sp.saved = sp.saved.filter((s) => s.uri !== uri(2))
      return res as never
    }
    const res = await importToLikedSongs(request, tracksOf(rows), () => {})
    expect(res.imported).toEqual([uri(1)])
    expect(res.failed.map((f) => f.uri)).toEqual([uri(2)])
  })
})

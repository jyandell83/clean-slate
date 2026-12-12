import { describe, expect, it } from 'vitest'
import { normalize, parseTitle, rank, type Wanted } from '../import/match'
import { searchQueries } from '../import/search'
import { describeTrack, readTrack, type SpotifyTrack } from '../import/track'

const want = (title: string | null, artist: string | null = 'Band', over: Partial<Wanted> = {}): Wanted => ({
  title,
  artist,
  album: null,
  year: null,
  isrc: null,
  ...over,
})
let n = 0
const track = (title: string, over: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
  uri: `spotify:track:${++n}`,
  title,
  artists: ['Band'],
  album: 'LP',
  albumType: 'album',
  year: 1990,
  durationMs: 200_000,
  explicit: false,
  playable: true,
  isrc: null,
  ...over,
})
const outcome = (w: Wanted, ...tracks: SpotifyTrack[]) => rank(w, tracks).outcome

describe('normalize', () => {
  it('evens out spelling that differs between sources', () => {
    expect(normalize('The Notorious B.I.G.')).toBe('the notorious big')
    expect(normalize('R.E.M.')).toBe('rem')
    expect(normalize('A$AP Rocky')).toBe('asap rocky')
    expect(normalize('P!nk')).toBe('pink')
    expect(normalize('Mr. Brightside')).toBe('mr brightside')
    expect(normalize('椎名林檎')).toBe('椎名林檎')
  })
})

describe('parseTitle', () => {
  it('separates labels from the title proper', () => {
    const cases: [string, string, string[]][] = [
      ['Song', 'song', []],
      ['Song (feat. Someone)', 'song', []],
      ['Song - Remastered 2011', 'song', []],
      ['Song - 2013 Remaster', 'song', []],
      ['Song - Album Version', 'song', []],
      ['Song (Original Mix)', 'song', []],
      ['Song - Live at Wembley / Remastered', 'song', ['live']],
      ['Song (Someone Remix) [feat. Other]', 'song', ['remix']],
      ['Song - Radio Edit', 'song', ['edit']],
      ["Song (Taylor's Version)", 'song', ['re-recording']],
      ['Song (Karaoke Version)', 'song', ['karaoke']],
      ["Memory Lane (Sittin' in da Park)", 'memory lane sittin in da park', []],
      ["(I Can't Get No) Satisfaction", 'i cant get no satisfaction', []],
    ]
    for (const [title, core, versions] of cases) {
      const p = parseTitle(title)
      expect([title, p.core, [...p.versions]]).toEqual([title, core, versions])
    }
  })

  it('does not mistake words in the title itself for labels', () => {
    for (const title of ['Live and Let Die', 'Remix', 'Cover Me', 'Acoustic', 'Live Forever']) {
      expect([...parseTitle(title).versions]).toEqual([])
    }
  })
})

describe('rank', () => {
  it('is confident about the same title, artist and kind of version', () => {
    expect(outcome(want('song'), track('Song'))).toBe('confident')
    expect(outcome(want('Song'), track('Song - 2011 Remaster'))).toBe('confident')
    expect(outcome(want('Song (Live)'), track('Song - Live at Wembley'))).toBe('confident')
    expect(outcome(want('Song', 'The Band'), track('Song'))).toBe('confident')
    expect(outcome(want("Don't You Forget About Me"), track("Don't You (Forget About Me)"))).toBe('confident')
  })

  it('never accepts an unrequested version by itself', () => {
    for (const label of ['Live', 'Remix', 'Acoustic', 'Instrumental', 'Karaoke Version', 'Demo', 'Radio Edit', 'Sped Up', 'Cover']) {
      expect([label, outcome(want('Song'), track(`Song - ${label}`))]).toEqual([label, 'ambiguous'])
    }
    // Asked for live, only the studio version exists.
    expect(outcome(want('Song (Live)'), track('Song'))).toBe('ambiguous')
    // The title says nothing, but the album does.
    expect(outcome(want('Song'), track('Song', { album: 'MTV Unplugged' }))).toBe('ambiguous')
    expect(outcome(want('Song'), track('Song', { album: 'Live at Leeds' }))).toBe('ambiguous')
    expect(outcome(want('Song'), track('Song', { album: 'Live Through This' }))).toBe('confident')
  })

  it('picks the plain version when both are found', () => {
    const studio = track('Song')
    expect(rank(want('Song'), [track('Song - Live'), track('Song (X Remix)'), studio]).candidates[0].track).toBe(studio)
  })

  it('leaves near misses to the user', () => {
    expect(outcome(want('Memory Lane', 'Nas'), track("Memory Lane (Sittin' in da Park)", { artists: ['Nas'] }))).toBe('ambiguous')
    expect(outcome(want('Smells Like Ten Spirit'), track('Smells Like Teen Spirit'))).toBe('ambiguous')
    expect(outcome(want('Song', null), track('Song'))).toBe('ambiguous')
    expect(outcome(want('Song', 'Hall & Oates'), track('Song', { artists: ['Daryl Hall & John Oates'] }))).not.toBe('confident')
    expect(outcome(want('Song'), track('Song', { playable: false }))).toBe('ambiguous')
  })

  it('treats covers by other artists as not found, but still shows them', () => {
    const r = rank(want('Song', 'Someone Else Entirely'), [track('Song')])
    expect(r.outcome).toBe('none')
    expect(r.candidates).toHaveLength(1)
    // Not worth showing once the right artist is there.
    expect(rank(want('Song'), [track('Song', { artists: ['Tribute Act'] }), track('Song')]).candidates).toHaveLength(1)
  })

  it('returns nothing for unrelated songs', () => {
    expect(rank(want('Song'), [track('Something Different')])).toEqual({ outcome: 'none', candidates: [] })
  })

  it('needs every named artist to be credited', () => {
    expect(outcome(want('Song', 'A-Trak & Beth'), track('Song', { artists: ['A-Trak', 'Beth'] }))).toBe('confident')
    expect(outcome(want('Song', 'A-Trak & Beth'), track('Song', { artists: ['A-Trak'] }))).toBe('ambiguous')
    expect(outcome(want('Song', 'Simon & Garfunkel'), track('Song', { artists: ['Simon & Garfunkel'] }))).toBe('confident')
  })

  it('orders equal releases: named album or year, explicit, album over compilation, earliest', () => {
    const hits = track('Song', { album: 'Hits', albumType: 'compilation', year: 1980 })
    const late = track('Song', { album: 'LP (Deluxe)', year: 2010 })
    const first = track('Song', { year: 1990 })
    const explicit = track('Song', { explicit: true, year: 2015 })
    const order = (w: Wanted, ...t: SpotifyTrack[]) => rank(w, t).candidates.map((c) => c.track)
    expect(order(want('Song'), hits, late, first)).toEqual([first, late, hits])
    expect(order(want('Song'), first, explicit)[0]).toBe(explicit)
    expect(order(want('Song', 'Band', { album: 'Hits' }), first, hits)[0]).toBe(hits)
    expect(order(want('Song', 'Band', { year: 2010 }), first, late)[0]).toBe(late)
  })

  it('asks when recordings of clearly different lengths match', () => {
    const short = track('Intro', { album: 'First', durationMs: 60_000, year: 1990 })
    const long = track('Intro', { album: 'Second', durationMs: 130_000, year: 1995 })
    expect(outcome(want('Intro'), short, long)).toBe('ambiguous')
    expect(outcome(want('Intro'), short, track('Intro', { durationMs: 66_000 }))).toBe('confident')
    expect(rank(want('Intro', 'Band', { album: 'Second' }), [short, long])).toMatchObject({
      outcome: 'confident',
      candidates: [{ track: long }, { track: short }],
    })
    const isrc = { isrc: 'US1' }
    expect(outcome(want('Intro'), { ...short, ...isrc }, { ...long, ...isrc })).toBe('confident')
  })

  it('trusts an ISRC only if the song agrees with the file', () => {
    const t = track('Song (Extra Words)', { isrc: 'US1' })
    expect(outcome(want('Song', 'Band', { isrc: 'US1' }), t)).toBe('confident')
    expect(outcome(want('Song', 'Band', { isrc: 'US2' }), t)).toBe('ambiguous')
    expect(outcome(want('Other', 'Band', { isrc: 'US1' }), t)).toBe('none')
  })
})

describe('searchQueries', () => {
  it('searches precisely first, without guests or remaster notes', () => {
    expect(searchQueries(want('Song - 2011 Remaster (feat. X)', 'Band'))).toEqual(['track:Song artist:Band', 'Song Band'])
    expect(searchQueries(want('Song (Live)', null))).toEqual(['track:Song live', 'Song live'])
    expect(searchQueries(want('Song', 'Band', { isrc: 'US1' }))[0]).toBe('isrc:US1')
  })

  it('neutralises query syntax and stays within the length limit', () => {
    expect(searchQueries(want('A "quoted" artist:Evil', 'B:C'))[0]).toBe('track:A quoted artist Evil artist:B C')
    for (const q of searchQueries(want('x'.repeat(900), 'y'.repeat(900)))) expect(q.length).toBeLessThanOrEqual(250)
  })
})

describe('readTrack', () => {
  it('survives missing and malformed fields', () => {
    expect(readTrack(null)).toBeNull()
    expect(readTrack({ name: 'x' })).toBeNull()
    expect(readTrack({ uri: 'u', artists: [null, {}, { name: 'A' }], album: 'bad' })).toMatchObject({
      title: 'u',
      artists: ['A'],
      album: null,
      year: null,
      playable: true,
    })
  })

  it('describes what tells versions apart', () => {
    expect(describeTrack(track('S', { durationMs: 245_400, explicit: true }))).toBe('Band · LP (1990) · 4:05 · explicit')
  })
})

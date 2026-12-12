import type { SpotifyTrack } from './track'

// Deciding whether a Spotify track is the song a file asked for. Pure functions, and
// deliberately strict: anything short of "same title, same artist, same kind of version"
// is left for the user to decide.

/** What the file says about a song. */
export interface Wanted {
  title: string | null
  artist: string | null
  album: string | null
  year: number | null
  isrc: string | null
}

/** Lower-cases and drops accents, punctuation and spacing differences for comparison. */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/(?<=\p{L})\$(?=\p{L})/gu, 's') // A$AP, Ke$ha
    .replace(/(?<=\p{L})!(?=\p{L})/gu, 'i') // P!nk
    .replace(/(?<=(?:^|[^\p{L}])\p{L})\.(?=\p{L}(?:[^\p{L}]|$))/gu, '') // B.I.G., R.E.M.
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// Kinds of version that are a different recording from the one a plain title means.
// Matched against normalized text inside brackets or after a dash, never the title proper,
// so "Live and Let Die" is not a live version.
const VERSIONS: [string, RegExp][] = [
  ['live', /\b(live|unplugged|in concert|sessions?)\b/],
  ['remix', /\b(remix(ed)?|mix|rework|bootleg|mashup|club|dub|vip)\b/],
  ['acoustic', /\bacoustic\b/],
  ['instrumental', /\binstrumental\b/],
  ['karaoke', /\b(karaoke|backing track|sing ?along)\b/],
  ['cover', /\b(cover|tribute|originally performed|made famous|in the style of)\b/],
  ['demo', /\b(demo|outtake|rehearsal|alternat(e|ive)|take \d+|mono)\b/],
  ['edit', /\b(edit|extended|short|clean|(single|radio) version)\b/],
  ['altered speed', /\b(sped up|slowed|nightcore|8d|reverb)\b/],
  ['re-recording', /\b(re ?recorded|new recording|\w+s version|\d{4} version)\b/],
  ['arrangement', /\b(orchestral|piano|string quartet|a ?cappella|lullaby)\b/],
]
// Qualifiers that don't change which recording it is.
const GUEST = /^(feat|ft|featuring)\b/
const HARMLESS = /^(original|album|lp|main|explicit|stereo)( (album|mix|version|recording))?$/
const NEUTRAL = /\bremaster(ed)?\b|^with\b|^from\b|^bonus track\b|^deluxe\b/
// Album names need stronger evidence than a bare word: "Live Through This" is a studio album.
const ALBUM_VERSIONS: [string, RegExp][] = [
  ['live', /\blive (at|in|from|on)\b|\blive$|\b(unplugged|in concert)\b/],
  ['karaoke', /\bkaraoke\b/],
  ['cover', /\b(tribute|made famous by|in the style of)\b/],
]

const tagsIn = (text: string, table: [string, RegExp][]) => table.flatMap(([tag, re]) => (re.test(text) ? [tag] : []))

export interface ParsedTitle {
  /** Normalized title without version labels, guests or remaster notes. */
  core: string
  /** The same words before normalizing, for use in a search. */
  plain: string
  versions: Set<string>
}

/** Separates the title proper from labels such as "(feat. X)", "- Live" and "- 2011 Remaster". */
export function parseTitle(title: string): ParsedTitle {
  const versions = new Set<string>()
  const keep = (qualifier: string): boolean => {
    const q = normalize(qualifier)
    if (q === '' || GUEST.test(q) || HARMLESS.test(q)) return false
    const tags = tagsIn(q, VERSIONS)
    tags.forEach((t) => versions.add(t))
    return tags.length === 0 && !NEUTRAL.test(q)
  }
  // A bracket at the very start is part of the title: "(I Can't Get No) Satisfaction".
  const unbracketed = title.replace(/(?!^)[([]([^()[\]]*)[)\]]/g, (_, inner: string) => (keep(inner) ? ` ${inner} ` : ' '))
  const [head, ...tail] = unbracketed.split(/\s+[-–—]\s+/)
  const plain = [head, ...tail.filter(keep)].join(' ').replace(/\s+/g, ' ').trim()
  const core = normalize(plain)
  if (core) return { core, plain, versions }
  // Only symbols or only a label ("Remix"): compare it as written.
  return { core: normalize(title) || title.trim().toLowerCase(), plain: title.trim(), versions: new Set() }
}

/** True if one normalized text contains the other, in whole words. */
function contains(a: string, b: string): boolean {
  return a !== '' && b !== '' && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `))
}

/** Share of letter pairs two texts have in common, 0–1. Tolerates typos. */
function similarity(a: string, b: string): number {
  const pairs = (s: string) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2))
  const left = pairs(a)
  const right = pairs(b)
  if (left.length + right.length === 0) return 0
  const total = left.length + right.length
  let shared = 0
  for (const p of left) {
    const i = right.indexOf(p)
    if (i >= 0) {
      shared++
      right.splice(i, 1)
    }
  }
  return (2 * shared) / total
}

/**
 * Whether a file's title/artist plausibly describe the track its ID points to. Lenient
 * ("Billie Jean" fits "Billie Jean - Remastered"): it exists to catch wrong IDs.
 */
export function agrees(
  given: { title: string | null; artist: string | null },
  track: { title: string; artists: string[] },
): boolean {
  const fits = (a: string, b: string) => {
    const [x, y] = [normalize(a), normalize(b)]
    // Nothing comparable (e.g. a title that is only symbols): don't claim a mismatch.
    return x === '' || y === '' || contains(x, y)
  }
  const { title, artist } = given
  if (title && !fits(title, track.title)) return false
  return !artist || track.artists.length === 0 || track.artists.some((a) => fits(artist, a))
}

const artistKey = (name: string) => normalize(name).replace(/^the /, '')

function compareArtist(wanted: string | null, artists: string[]): 'same' | 'similar' | 'different' | 'unknown' {
  if (!wanted) return 'unknown'
  const have = artists.map(artistKey)
  const whole = artistKey(wanted)
  if (have.includes(whole)) return 'same'
  // "Nas feat. Olu Dara", "Simon & Garfunkel": every name must be credited.
  const parts = wanted.split(/\s*(?:,|&|\+|\/|\b(?:and|feat|ft|featuring|with|x)\b\.?)\s*/i).map(artistKey).filter(Boolean)
  if (parts.length > 1 && parts.every((p) => have.includes(p))) return 'same'
  if (have.some((h) => contains(h, whole) || parts.includes(h) || similarity(h, whole) >= 0.7)) return 'similar'
  return 'different'
}

export interface Candidate {
  track: SpotifyTrack
  /** Same title, artist and kind of version as the file asks for. */
  confident: boolean
}

export interface Ranking {
  outcome: 'confident' | 'ambiguous' | 'none'
  /** Best first. With outcome "none" these are only the closest results. */
  candidates: Candidate[]
}

const MAX_CANDIDATES = 8
/** Releases of one recording differ by a few seconds of silence or fade; more is another recording. */
const SAME_LENGTH_MS = 10_000

export function sameRecording(a: SpotifyTrack, b: SpotifyTrack): boolean {
  if (a.isrc !== null && a.isrc === b.isrc) return true
  return a.durationMs === null || b.durationMs === null || Math.abs(a.durationMs - b.durationMs) <= SAME_LENGTH_MS
}

const ALBUM_TYPES = ['album', 'single', 'compilation']

/**
 * Ranks search results against what the file asked for. The same recording is often on
 * several releases; those all count as confident and the preferred one comes first: the
 * album or year the file names, then explicit over clean, then albums over singles and
 * compilations, then the earliest release. If they differ in length they are different
 * recordings (or different songs, like two called "Intro"), so the user has to choose,
 * unless the file's album, year or ISRC already points to the first one.
 */
export function rank(wanted: Wanted, tracks: SpotifyTrack[]): Ranking {
  if (!wanted.title) return { outcome: 'none', candidates: [] }
  const want = parseTitle(wanted.title)
  const album = wanted.album && normalize(wanted.album)
  if (album) tagsIn(album, ALBUM_VERSIONS).forEach((t) => want.versions.add(t))

  const scored = tracks.flatMap((track, order) => {
    const have = parseTitle(track.title)
    const trackAlbum = normalize(track.album ?? '')
    tagsIn(trackAlbum, ALBUM_VERSIONS).forEach((t) => have.versions.add(t))
    const sameTitle = have.core === want.core
    if (!sameTitle && !contains(have.core, want.core) && similarity(have.core, want.core) < 0.7) return []

    const artist = compareArtist(wanted.artist, track.artists)
    const sameVersion = have.versions.size === want.versions.size && [...want.versions].every((v) => have.versions.has(v))
    const sameIsrc = wanted.isrc !== null && track.isrc === wanted.isrc && agrees(wanted, track)
    const confident = track.playable && artist !== 'unknown' && (sameIsrc || (sameTitle && sameVersion && artist === 'same'))
    const albumType = ALBUM_TYPES.indexOf(track.albumType ?? '')
    const key = [
      confident ? 0 : 1,
      sameIsrc ? 0 : 1,
      ['same', 'similar', 'unknown', 'different'].indexOf(artist),
      sameTitle ? 0 : 1,
      sameVersion ? 0 : 1,
      track.playable ? 0 : 1,
      album && contains(trackAlbum, album) ? 0 : 1,
      wanted.year !== null && track.year === wanted.year ? 0 : 1,
      track.explicit ? 0 : 1,
      albumType < 0 ? ALBUM_TYPES.length : albumType,
      track.year ?? Infinity,
      order,
    ]
    const named = sameIsrc || (!!album && contains(trackAlbum, album)) || (wanted.year !== null && track.year === wanted.year)
    return [{ track, confident, named, plausible: artist !== 'different', key }]
  })
  scored.sort((a, b) => {
    const i = a.key.findIndex((k, n) => k !== b.key[n])
    return i < 0 ? 0 : a.key[i] - b.key[i]
  })

  const plausible = scored.filter((s) => s.plausible)
  const best = scored[0]
  const others = scored.filter((s) => s.confident && !sameRecording(s.track, best.track))
  const clear = best?.confident && (others.length === 0 || (best.named && !others.some((s) => s.named)))
  return {
    outcome: clear ? 'confident' : plausible.length > 0 ? 'ambiguous' : 'none',
    // Same title by someone else is only worth showing when there is nothing better.
    candidates: (plausible.length > 0 ? plausible : scored)
      .slice(0, MAX_CANDIDATES)
      .map(({ track, confident }) => ({ track, confident })),
  }
}

import type { Request, RequestOptions } from '../api'
import { SEARCH_LIMIT, SEARCH_MAX_QUERY } from '../config'
import { parseTitle, rank, type Ranking, type Wanted } from './match'
import { readTrack, type SpotifyTrack } from './track'

/** Characters with a meaning in Spotify's query syntax would change the search. */
const clean = (text: string) => text.replace(/["*:]/g, ' ').replace(/\s+/g, ' ').trim()

/** Searches to try in order, most precise first. */
export function searchQueries(wanted: Wanted): string[] {
  if (!wanted.title) return []
  const { plain, versions } = parseTitle(wanted.title)
  // Version labels help find that version; "feat. X" and "Remastered" only get in the way.
  const title = clean([plain, ...versions].join(' ')).slice(0, 120)
  const artist = clean(wanted.artist ?? '').slice(0, 100)
  const queries = [artist ? `track:${title} artist:${artist}` : `track:${title}`, `${title} ${artist}`]
  if (wanted.isrc) queries.unshift(`isrc:${clean(wanted.isrc)}`)
  return queries.map((q) => q.slice(0, SEARCH_MAX_QUERY).trim())
}

/** Searches for one song, trying a looser query only if the precise one isn't conclusive. */
export async function findSong(
  request: Request,
  wanted: Wanted,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<Ranking> {
  const found = new Map<string, SpotifyTrack>()
  let ranking: Ranking = { outcome: 'none', candidates: [] }
  for (const q of searchQueries(wanted)) {
    const params = new URLSearchParams({ q, type: 'track', limit: String(SEARCH_LIMIT) })
    const res = await request<{ tracks?: { items?: unknown[] } } | null>(`/search?${params}`, options)
    for (const item of res?.tracks?.items ?? []) {
      const track = readTrack(item)
      if (track && !found.has(track.uri)) found.set(track.uri, track)
    }
    ranking = rank(wanted, [...found.values()])
    if (ranking.outcome === 'confident') break
  }
  return ranking
}

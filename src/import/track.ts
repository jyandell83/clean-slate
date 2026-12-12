import { bool, isObj, num, str } from '../json'

/** The parts of a Spotify track that matter for matching and display. */
export interface SpotifyTrack {
  uri: string
  title: string
  artists: string[]
  album: string | null
  albumType: string | null
  year: number | null
  durationMs: number | null
  explicit: boolean
  /** False only if Spotify says so; it often says nothing. */
  playable: boolean
  isrc: string | null
}

/** Reads a track object from the API; null if it has no URI (and none is supplied). */
export function readTrack(value: unknown, uri?: string): SpotifyTrack | null {
  if (!isObj(value)) return null
  const trackUri = uri ?? str(value.uri)
  if (!trackUri) return null
  const album = isObj(value.album) ? value.album : {}
  const year = Number((str(album.release_date) ?? '').slice(0, 4))
  return {
    uri: trackUri,
    title: str(value.name) || trackUri,
    artists: (Array.isArray(value.artists) ? value.artists : []).flatMap((a) => (isObj(a) && str(a.name)) || []),
    album: str(album.name),
    albumType: str(album.album_type),
    year: year > 0 ? year : null,
    durationMs: num(value.duration_ms),
    explicit: bool(value.explicit) === true,
    playable: value.is_playable !== false,
    isrc: isObj(value.external_ids) ? str(value.external_ids.isrc) : null,
  }
}

/** Everything that helps tell versions apart, e.g. "Nas · Illmatic (1994) · 4:08 · explicit". */
export function describeTrack(track: SpotifyTrack): string {
  const seconds = track.durationMs === null ? null : Math.round(track.durationMs / 1000)
  return [
    track.artists.join(', '),
    track.album && `${track.album}${track.year ? ` (${track.year})` : ''}`,
    seconds !== null && `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    track.explicit && 'explicit',
    !track.playable && 'not playable in your country',
  ]
    .filter(Boolean)
    .join(' · ')
}

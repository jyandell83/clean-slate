import { SpotifyApiError, type Request, type RequestOptions } from '../api'
import { TRACK_LOOKUP_BATCH_SIZE } from '../config'
import { chunk, errorMessage, findStillInLibrary, isFatal, type LibraryItem } from '../library'
import { agrees } from './match'
import type { ImportEntry } from './parse'

export type RowStatus =
  | 'pending' // not looked up yet
  | 'ready'
  | 'check' // found, but needs a human decision
  | 'saved' // already in Liked Songs
  | 'repeat' // same track as an earlier row
  | 'missing' // Spotify has no such track
  | 'invalid' // unusable row in the file
  | 'error' // lookup failed; can be tried again

export interface ImportRow {
  entry: ImportEntry
  status: RowStatus
  /** What Spotify says this track is; null until found. */
  track: LibraryItem | null
  note: string | null
}

export interface Resolution {
  rows: ImportRow[]
  /** Set when lookups stopped early (quota, login, stopped by the user). */
  stoppedReason?: string
  /** Set when the Liked Songs check failed, so saved songs aren't marked. */
  savedCheckError?: string
}

interface ApiTrack {
  name?: string
  artists?: { name?: string }[]
  album?: { name?: string }
  is_playable?: boolean
}

type Options = Pick<RequestOptions, 'signal' | 'onWait'>

/** Rows the user may choose to import. */
export function isSelectable(row: ImportRow): boolean {
  return row.status === 'ready' || row.status === 'check'
}

/** First pass, without any request: marks unusable rows and repeats. */
export function toRows(entries: ImportEntry[]): ImportRow[] {
  const firstRow = new Map<string, number>()
  return entries.map((entry) => {
    const row: ImportRow = { entry, status: 'pending', track: null, note: null }
    if (!entry.uri) return { ...row, status: 'invalid', note: entry.problem }
    const first = firstRow.get(entry.uri)
    if (first !== undefined) return { ...row, status: 'repeat', note: `Same song as row ${first}.` }
    firstRow.set(entry.uri, entry.row)
    return row
  })
}

/**
 * Looks up tracks by URI; null means Spotify has no such track. The docs promise null for
 * unavailable IDs but also list a 400 without explaining it, so a rejected batch is split
 * until the offending ID is isolated instead of failing its neighbours.
 */
async function lookUp(request: Request, uris: string[], options: Options): Promise<(ApiTrack | null)[]> {
  const ids = uris.map((u) => u.split(':')[2]).join(',')
  try {
    const res = await request<{ tracks?: (ApiTrack | null)[] } | null>(
      `/tracks?${new URLSearchParams({ ids })}`,
      options,
    )
    if (res?.tracks?.length !== uris.length) throw new Error('Spotify returned an unexpected number of tracks.')
    return res.tracks
  } catch (e) {
    if (!(e instanceof SpotifyApiError) || (e.status !== 400 && e.status !== 404)) throw e
    if (uris.length === 1) return [null]
    const half = Math.ceil(uris.length / 2)
    const left = await lookUp(request, uris.slice(0, half), options)
    return [...left, ...(await lookUp(request, uris.slice(half), options))]
  }
}

function resolveRow(row: ImportRow, track: ApiTrack | null): ImportRow {
  if (!track) return { ...row, status: 'missing', note: 'Spotify has no track with this ID.' }
  const title = track.name ?? ''
  const artists = (track.artists ?? []).flatMap((a) => a.name ?? [])
  const found: ImportRow = {
    ...row,
    status: 'ready',
    note: null,
    track: {
      // Keep the URI from the file: Spotify may answer with a regional equivalent.
      uri: row.entry.uri!,
      type: 'track',
      name: title || row.entry.uri!,
      subtitle: [artists.join(', '), track.album?.name].filter(Boolean).join(' — '),
      addedAt: null,
    },
  }
  if (!agrees(row.entry, { title, artists })) {
    return { ...found, status: 'check', note: "This ID's song doesn't match the title or artist in your file." }
  }
  if (track.is_playable === false) return { ...found, status: 'check', note: 'Not playable in your country.' }
  return found
}

/**
 * Looks up every pending (or previously failed) row, then marks songs already in Liked
 * Songs. A failed batch doesn't stop the others; quota, login problems or a stop do.
 */
export async function resolveRows(
  request: Request,
  rows: ImportRow[],
  onProgress: (done: number, total: number) => void,
  options: Options = {},
): Promise<Resolution> {
  const out = [...rows]
  const todo = [...rows.keys()].filter((i) => rows[i].status === 'pending' || rows[i].status === 'error')
  let stoppedReason: string | undefined
  let done = 0
  onProgress(0, todo.length)
  for (const group of chunk(todo, TRACK_LOOKUP_BATCH_SIZE)) {
    const fail = (note: string) => {
      for (const i of group) out[i] = { ...out[i], status: 'error', note }
    }
    if (stoppedReason) {
      fail('Not looked up yet.')
      continue
    }
    try {
      const tracks = await lookUp(request, group.map((i) => out[i].entry.uri!), options)
      group.forEach((i, n) => {
        out[i] = resolveRow(out[i], tracks[n])
      })
    } catch (e) {
      const error = options.signal?.aborted ? 'Stopped by you.' : errorMessage(e)
      if (options.signal?.aborted || isFatal(e)) stoppedReason = error
      fail(error)
    }
    done += group.length
    onProgress(done, todo.length)
  }
  if (stoppedReason) return { rows: out, stoppedReason }

  try {
    const found = out.filter(isSelectable).map((r) => r.entry.uri!)
    const saved = new Set(await findStillInLibrary(request, found, options))
    return {
      rows: out.map((r) =>
        isSelectable(r) && saved.has(r.entry.uri!) ? { ...r, status: 'saved', note: null } : r,
      ),
    }
  } catch (e) {
    return { rows: out, savedCheckError: options.signal?.aborted ? 'Stopped by you.' : errorMessage(e) }
  }
}

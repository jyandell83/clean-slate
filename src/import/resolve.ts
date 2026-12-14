import { SpotifyApiError, type Request, type RequestOptions } from '../api'
import { TRACK_LOOKUP_BATCH_SIZE } from '../config'
import { chunk, errorMessage, findStillInLibrary, isFatal } from '../library'
import { agrees, sameRecording, type Candidate, type Ranking } from './match'
import type { ImportEntry } from './parse'
import { findSong } from './search'
import { readTrack, type SpotifyTrack } from './track'

export type MatchStatus =
  | 'pending' // not looked up yet
  | 'ready'
  | 'check' // found by ID, but something is off
  | 'choose' // found by title; the user has to pick
  | 'missing' // nothing on Spotify fits
  | 'invalid' // unusable row in the file
  | 'error' // lookup failed; can be tried again

export interface ImportRow {
  entry: ImportEntry
  status: MatchStatus
  /** The track that would be imported; null until one is matched or picked. */
  track: SpotifyTrack | null
  /** Search results to pick from, best first. Empty for rows matched by ID. */
  candidates: Candidate[]
  /** The user chose this track, so it must not be swapped for another release. */
  picked: boolean
  note: string | null
}

/** Match status, or why an otherwise good row needs no import. */
export type RowStatus = MatchStatus | 'saved' | 'repeat'

export const STATUS_LABEL: Record<RowStatus, string> = {
  ready: 'Ready',
  choose: 'Pick a version',
  check: 'Check this',
  missing: 'Not found',
  saved: 'Already saved',
  repeat: 'Repeat',
  invalid: 'Invalid',
  error: "Couldn't check",
  pending: 'Not checked',
}

/** Statuses the user may tick for import. */
export const isSelectable = (status: RowStatus) => status === 'ready' || status === 'check'

export interface Resolution {
  rows: ImportRow[]
  /** Which of these rows' tracks (including candidates) are already in Liked Songs. */
  saved: Set<string>
  /** Set when lookups stopped early (quota, login, stopped by the user). */
  stoppedReason?: string
  /** Set when the Liked Songs check failed, so saved songs aren't marked. */
  savedCheckError?: string
}

type Options = Pick<RequestOptions, 'signal' | 'onWait'>

/** Give up after this many failed searches in a row instead of failing hundreds slowly. */
const MAX_FAILURES_IN_A_ROW = 5

export function toRows(entries: ImportEntry[]): ImportRow[] {
  return entries.map((entry) => ({
    entry,
    status: entry.problem ? 'invalid' : 'pending',
    track: null,
    candidates: [],
    picked: false,
    note: entry.problem,
  }))
}

/** The user's pick from a row's search results. */
export function pick(row: ImportRow, uri: string): ImportRow {
  const chosen = row.candidates.find((c) => c.track.uri === uri)
  return chosen ? { ...row, status: 'ready', track: chosen.track, picked: true, note: null } : row
}

/** Whether the row's song is in `present`, counting other equally good releases of it unless the user picked this one. */
function isPresent(row: ImportRow, present: Set<string>): 'same' | 'release' | false {
  const { track } = row
  if (!track) return false
  if (present.has(track.uri)) return 'same'
  if (row.status !== 'ready' || row.picked) return false
  return row.candidates.some((c) => c.confident && present.has(c.track.uri) && sameRecording(c.track, track)) && 'release'
}

/**
 * Status to show per row: marks songs the destination already has (`present`), and rows
 * that lead to the same track as another row, unless duplicates are wanted. Derived,
 * because picking a version or another destination can change both.
 */
export function rowStatuses(
  rows: ImportRow[],
  present: Set<string>,
  allowDuplicates = false,
): { status: RowStatus; note: string | null }[] {
  if (allowDuplicates) return rows.map(({ status, note }) => ({ status, note }))
  // The row that represents each track: the first good match, else the first of any kind.
  const keeper = new Map<string, ImportRow>()
  for (const row of rows) {
    const current = row.track && keeper.get(row.track.uri)
    if (row.track && (!current || (current.status !== 'ready' && row.status === 'ready'))) keeper.set(row.track.uri, row)
  }
  return rows.map((row) => {
    if (!row.track) return { status: row.status, note: row.note }
    const kept = keeper.get(row.track.uri)!
    if (kept !== row) return { status: 'repeat', note: `Same song as row ${kept.entry.row}.` }
    const there = isPresent(row, present)
    if (there) return { status: 'saved', note: there === 'release' ? 'From another release.' : null }
    return { status: row.status, note: row.note }
  })
}

/**
 * Looks up tracks by URI; null means Spotify has no such track. The docs promise null for
 * unavailable IDs but also list a 400 without explaining it, so a rejected batch is split
 * until the offending ID is isolated instead of failing its neighbours.
 */
async function lookUp(request: Request, uris: string[], options: Options): Promise<(SpotifyTrack | null)[]> {
  const ids = uris.map((u) => u.split(':')[2]).join(',')
  try {
    const res = await request<{ tracks?: unknown[] } | null>(`/tracks?${new URLSearchParams({ ids })}`, options)
    if (res?.tracks?.length !== uris.length) throw new Error('Spotify returned an unexpected number of tracks.')
    // Keep the URI from the file: Spotify may answer with a regional equivalent.
    return res.tracks.map((t, i) => readTrack(t, uris[i]))
  } catch (e) {
    if (!(e instanceof SpotifyApiError) || (e.status !== 400 && e.status !== 404)) throw e
    if (uris.length === 1) return [null]
    const half = Math.ceil(uris.length / 2)
    const left = await lookUp(request, uris.slice(0, half), options)
    return [...left, ...(await lookUp(request, uris.slice(half), options))]
  }
}

function fromId(row: ImportRow, track: SpotifyTrack | null): ImportRow {
  if (!track) return { ...row, status: 'missing', note: 'Spotify has no track with this ID.' }
  const found: ImportRow = { ...row, status: 'ready', track, note: null }
  if (!agrees(row.entry, track)) {
    return { ...found, status: 'check', note: "This ID's song doesn't match the title or artist in your file." }
  }
  if (!track.playable) return { ...found, status: 'check', note: 'Not playable in your country.' }
  return found
}

function fromSearch(row: ImportRow, { outcome, candidates }: Ranking): ImportRow {
  const base = { ...row, candidates, track: null }
  const badId = row.entry.hadId ? "The file's Spotify ID doesn't work, so this was found by title." : null
  if (outcome === 'confident') return { ...base, status: 'ready', track: candidates[0].track, note: badId }
  if (outcome === 'ambiguous') {
    const why = !row.entry.artist
      ? 'The file names no artist.'
      : candidates.some((c) => c.confident)
        ? 'Several recordings of different lengths match.'
        : 'No exact match for this title, artist and version.'
    return { ...base, status: 'choose', note: why }
  }
  return { ...base, status: 'missing', note: candidates.length > 0 ? 'Only found by other artists.' : 'No similar song found.' }
}

/**
 * Looks up every pending (or previously failed) row: by ID in batches where the file has
 * one, otherwise, or if the ID doesn't exist, by searching for the title. Then checks
 * which songs are already in Liked Songs. A failed lookup doesn't stop the others; quota,
 * login problems or a stop do.
 */
export async function resolveRows(
  request: Request,
  rows: ImportRow[],
  onProgress: (done: number, total: number) => void,
  options: Options = {},
): Promise<Resolution> {
  const out = [...rows]
  const todo = [...rows.keys()].filter((i) => rows[i].status === 'pending' || rows[i].status === 'error')
  const unresolved = new Set(todo)
  const settle = (i: number, row: ImportRow) => {
    out[i] = row
    unresolved.delete(i)
    onProgress(todo.length - unresolved.size, todo.length)
  }
  let stoppedReason: string | undefined
  const fail = (indexes: number[], e: unknown) => {
    const error = options.signal?.aborted ? 'Stopped by you.' : errorMessage(e)
    if (options.signal?.aborted || isFatal(e)) stoppedReason = error
    for (const i of indexes) settle(i, { ...out[i], status: 'error', note: error })
  }
  onProgress(0, todo.length)

  for (const uris of chunk([...new Set(todo.flatMap((i) => out[i].entry.uri ?? []))], TRACK_LOOKUP_BATCH_SIZE)) {
    if (stoppedReason) break
    const group = todo.filter((i) => uris.includes(out[i].entry.uri ?? ''))
    try {
      const tracks = await lookUp(request, uris, options)
      for (const i of group) {
        const row = fromId(out[i], tracks[uris.indexOf(out[i].entry.uri!)])
        // An ID that doesn't exist is no reason to give up on a song whose title we know.
        if (row.status !== 'missing' || !row.entry.title) settle(i, row)
        else out[i] = { ...out[i], entry: { ...out[i].entry, uri: null, hadId: true } }
      }
    } catch (e) {
      fail(group, e)
    }
  }

  const searched = new Map<string, Ranking>()
  let failures = 0
  for (const i of todo) {
    if (stoppedReason) break
    if (!unresolved.has(i)) continue
    const { entry } = out[i]
    const key = JSON.stringify([entry.title?.toLowerCase(), entry.artist?.toLowerCase(), entry.album, entry.year, entry.isrc])
    try {
      const ranking = searched.get(key) ?? (await findSong(request, entry, options))
      searched.set(key, ranking)
      settle(i, fromSearch(out[i], ranking))
      failures = 0
    } catch (e) {
      fail([i], e)
      if (++failures >= MAX_FAILURES_IN_A_ROW) stoppedReason ??= `Search keeps failing: ${errorMessage(e)}`
    }
  }
  for (const i of unresolved) out[i] = { ...out[i], status: 'error', note: 'Not looked up yet.' }
  if (stoppedReason) return { rows: out, saved: new Set(), stoppedReason }

  try {
    // All rows, not just this run's: an earlier run may have stopped before this check.
    const uris = new Set(out.flatMap((r) => [...(r.track ? [r.track] : []), ...r.candidates.map((c) => c.track)].map((t) => t.uri)))
    const saved = new Set(await findStillInLibrary(request, [...uris], options))
    return { rows: out, saved }
  } catch (e) {
    const savedCheckError = options.signal?.aborted ? 'Stopped by you.' : errorMessage(e)
    return { rows: out, saved: new Set(), savedCheckError }
  }
}

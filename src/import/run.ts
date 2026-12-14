import type { Request, RequestOptions } from '../api'
import { errorMessage, findStillInLibrary, modifyLibrary, type BatchProgress } from '../library'
import { appendToPlaylist, createPlaylist, isUnclear, playlistLength, type PlaylistCursor } from '../playlistWriter'

export type Destination =
  | { kind: 'liked' }
  | { kind: 'new'; name: string; public: boolean }
  | { kind: 'existing'; id: string; name: string }

/** A song to import. Identified by its row: a playlist may get the same track twice. */
export interface ImportItem {
  row: number
  uri: string
}

/** Both lists are in file order. */
export interface ImportResult {
  imported: number[]
  /** Includes songs that were never attempted because the run stopped. */
  failed: { row: number; error: string }[]
  stoppedReason?: string
  verifyError?: string
  /** Playlists only: pass it back in to retry, so nothing is created or added twice. */
  cursor?: PlaylistCursor
}

type Options = Pick<RequestOptions, 'signal' | 'onWait'>
type OnProgress = (p: Pick<BatchProgress, 'done' | 'total'>) => void

const NOT_ADDED = 'Not added.'

/** Writes songs, given in file order, to the destination and checks that they arrived. */
export function runImport(
  request: Request,
  destination: Destination,
  items: ImportItem[],
  onProgress: OnProgress,
  options: Options = {},
  cursor?: PlaylistCursor,
): Promise<ImportResult> {
  return destination.kind === 'liked'
    ? saveToLikedSongs(request, items, onProgress, options)
    : addToPlaylist(request, destination, items, onProgress, options, cursor)
}

/**
 * Liked Songs lists the newest first, so the last song is saved first and the file's first
 * one ends up on top (best effort: Spotify doesn't document the order within one request).
 */
async function saveToLikedSongs(
  request: Request,
  items: ImportItem[],
  onProgress: OnProgress,
  options: Options,
): Promise<ImportResult> {
  const { done, failed, notAttempted, stoppedReason } = await modifyLibrary(
    request,
    'PUT',
    items.map(({ uri }) => ({ uri, type: 'track' as const })).reverse(),
    onProgress,
    options,
  )
  const errors = new Map(failed.map((f) => [f.uri, f.error]))
  for (const uri of notAttempted) errors.set(uri, 'Not attempted.')

  let verifyError: string | undefined
  try {
    const present = new Set(await findStillInLibrary(request, done, { onWait: options.onWait }))
    for (const uri of done) if (!present.has(uri)) errors.set(uri, "Accepted, but it isn't in your Liked Songs.")
  } catch (e) {
    verifyError = errorMessage(e)
  }
  return {
    imported: items.filter((i) => !errors.has(i.uri)).map((i) => i.row),
    failed: items.flatMap(({ row, uri }) => (errors.has(uri) ? [{ row, error: errors.get(uri)! }] : [])),
    stoppedReason,
    verifyError,
  }
}

/**
 * Creates the playlist if needed and appends in file order. Stops at the first failure,
 * because carrying on would put later songs before earlier ones.
 */
async function addToPlaylist(
  request: Request,
  destination: Exclude<Destination, { kind: 'liked' }>,
  items: ImportItem[],
  onProgress: OnProgress,
  options: Options,
  cursor?: PlaylistCursor,
): Promise<ImportResult> {
  const total = items.length
  const notAdded = (from: number) => items.slice(from).map(({ row }) => ({ row, error: NOT_ADDED }))
  onProgress({ done: 0, total })
  if (!cursor) {
    try {
      cursor =
        destination.kind === 'new'
          ? { id: await createPlaylist(request, destination, options), length: 0, unclear: [] }
          : { id: destination.id, length: await playlistLength(request, destination.id, options), unclear: [] }
    } catch (e) {
      const maybeCreated = destination.kind === 'new' && isUnclear(e)
      const hint = maybeCreated ? ' If an empty playlist appeared in Spotify anyway, you can delete it.' : ''
      return { imported: [], failed: notAdded(0), stoppedReason: errorMessage(e) + hint }
    }
  }
  const res = await appendToPlaylist(
    request,
    cursor,
    items.map((i) => i.uri),
    (done) => onProgress({ done, total }),
    options,
  )
  const result: ImportResult = {
    imported: items.slice(0, res.added).map((i) => i.row),
    failed: notAdded(res.added),
    stoppedReason: res.error,
    cursor: res.cursor,
  }
  if (res.added > 0 && !res.error) {
    try {
      const length = await playlistLength(request, cursor.id, { onWait: options.onWait })
      if (length !== res.cursor.length) {
        result.verifyError = `the playlist has ${length} items where ${res.cursor.length} were expected. Please check it in Spotify.`
      }
    } catch (e) {
      result.verifyError = errorMessage(e)
    }
  }
  return result
}

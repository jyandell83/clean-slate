import { SpotifyApiError, type Request, type RequestOptions } from './api'
import { PAGE_SIZE, PLAYLIST_ADD_BATCH_SIZE } from './config'
import { chunk, errorMessage, isFatal } from './library'
import { toEntry } from './playlists'

type Options = Pick<RequestOptions, 'signal' | 'onWait'>

export interface NewPlaylist {
  name: string
  description?: string
  public: boolean
  collaborative?: boolean
}

/** Creates an empty playlist and returns its id. */
export async function createPlaylist(request: Request, details: NewPlaylist, options: Options = {}): Promise<string> {
  const collaborative = details.collaborative === true
  const created = await request<{ id?: string } | null>('/me/playlists', {
    onWait: options.onWait,
    method: 'POST',
    body: {
      name: details.name,
      // Always sent: without one, the Spotify app shows "null" under the playlist's name.
      description: details.description ?? '',
      // Spotify requires collaborative playlists to be private.
      public: collaborative ? false : details.public,
      collaborative,
    },
  })
  if (!created?.id) throw new Error('Spotify did not return the new playlist id.')
  return created.id
}

/**
 * Appends `uris` in order, 100 at a time, to a playlist that holds nothing but a prefix
 * of them (a playlist this app just created). The actual item count is read first and
 * used as the resume point: a POST that failed with a server error may still have been
 * applied, and blindly re-sending it would duplicate items.
 *
 * Calls onAdded with the running count, and throws on a failed request. Returns false if
 * stopped by the signal, which is only checked between batches.
 */
export async function fillPlaylist(
  request: Request,
  id: string,
  uris: string[],
  knownAdded: number,
  onAdded: (added: number) => void,
  options: Options = {},
): Promise<boolean> {
  const opts = { onWait: options.onWait }
  const current = await request<{ total?: number } | null>(`/playlists/${id}/items?limit=1`, opts)
  let added = Math.min(current?.total ?? knownAdded, uris.length)
  onAdded(added)
  for (const group of chunk(uris.slice(added), PLAYLIST_ADD_BATCH_SIZE)) {
    if (options.signal?.aborted) return false
    await request(`/playlists/${id}/items`, { ...opts, method: 'POST', body: { uris: group } })
    added += group.length
    onAdded(added)
  }
  return true
}

/** Where an append to a playlist, which may already have other contents, has got to. */
export interface PlaylistCursor {
  id: string
  /** Items the playlist held after the last write known to have worked. */
  length: number
  /** A batch that was sent but got no clear answer: it may or may not have been added. */
  unclear: string[]
}

/** Whether a failed write may have been applied anyway (server or network error). */
export function isUnclear(e: unknown): boolean {
  return e instanceof SpotifyApiError ? e.status === 0 || e.status >= 500 : !isFatal(e)
}

export async function playlistLength(request: Request, id: string, options: Options = {}): Promise<number> {
  const res = await request<{ total?: number } | null>(`/playlists/${id}/items?limit=1`, options)
  if (typeof res?.total !== 'number') throw new Error('Spotify did not return the length of the playlist.')
  return res.total
}

/**
 * Finds out whether an unclear batch was added after all. Throws if the playlist has
 * changed in some other way: guessing could add songs twice or leave some out.
 */
async function settle(request: Request, cursor: PlaylistCursor, options: Options): Promise<PlaylistCursor> {
  const { id, length, unclear } = cursor
  const now = await playlistLength(request, id, options)
  if (unclear.length === 0) return { id, length: now, unclear }
  if (now === length) return cursor
  if (now === length + unclear.length) {
    const limit = Math.min(unclear.length, PAGE_SIZE)
    const page = await request<{ items?: object[] } | null>(`/playlists/${id}/items?limit=${limit}&offset=${length}`, options)
    const same = (page?.items ?? []).filter((row, i) => toEntry(row, i).uri === unclear[i]).length
    // Not all: Spotify may list a track under the URI of a regional equivalent.
    if (same >= limit / 2) return { id, length: now, unclear: [] }
  }
  throw new Error('The playlist was changed during the import. Check it in Spotify before adding the rest.')
}

/**
 * Appends `uris` in order to any playlist, 100 at a time, stopping at the first failure so
 * the order holds. To retry, pass the returned cursor and the URIs that weren't added: a
 * batch with an unclear outcome is looked up in the playlist first, never blindly re-sent.
 */
export async function appendToPlaylist(
  request: Request,
  start: PlaylistCursor,
  uris: string[],
  onAdded: (added: number) => void,
  options: Options = {},
): Promise<{ added: number; cursor: PlaylistCursor; error?: string }> {
  const opts = { onWait: options.onWait }
  let cursor = start
  let added = 0
  const advance = (count: number) => {
    added += count
    onAdded(added)
  }
  try {
    const sent = cursor.unclear.length
    cursor = await settle(request, cursor, opts)
    if (sent > 0 && cursor.unclear.length === 0) advance(sent)
  } catch (e) {
    return { added, cursor, error: errorMessage(e) }
  }

  for (const group of chunk(uris.slice(added), PLAYLIST_ADD_BATCH_SIZE)) {
    if (options.signal?.aborted) return { added, cursor, error: 'Stopped by you.' }
    try {
      await request(`/playlists/${cursor.id}/items`, { ...opts, method: 'POST', body: { uris: group } })
      cursor = { ...cursor, length: cursor.length + group.length, unclear: [] }
    } catch (e) {
      if (!isUnclear(e)) return { added, cursor: { ...cursor, unclear: [] }, error: errorMessage(e) }
      cursor = { ...cursor, unclear: group }
      try {
        cursor = await settle(request, cursor, opts)
      } catch {
        // Still unclear; a retry will look again.
      }
      // Even if it isn't there now it may still arrive, so leave the decision to a retry.
      if (cursor.unclear.length > 0) return { added, cursor, error: errorMessage(e) }
    }
    advance(group.length)
  }
  return { added, cursor }
}

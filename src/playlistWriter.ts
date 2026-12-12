import type { Request, RequestOptions } from './api'
import { PLAYLIST_ADD_BATCH_SIZE } from './config'
import { chunk } from './library'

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
      description: details.description,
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

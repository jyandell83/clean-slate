import type { Request, RequestOptions } from './api'
import { LIBRARY_BATCH_SIZE, PAGE_SIZE } from './config'

export type ContentType = 'track' | 'album' | 'artist' | 'playlist' | 'show' | 'episode'

export const CONTENT_TYPES: { type: ContentType; label: string }[] = [
  { type: 'track', label: 'Songs' },
  { type: 'album', label: 'Albums' },
  { type: 'artist', label: 'Artists' },
  { type: 'playlist', label: 'Playlists' },
  { type: 'show', label: 'Podcasts' },
  { type: 'episode', label: 'Episodes' },
]

export function labelFor(type: ContentType): string {
  return CONTENT_TYPES.find((c) => c.type === type)!.label
}

export interface LibraryItem {
  uri: string
  type: ContentType
  name: string
  subtitle: string
  /**
   * When the item was saved, if the API says. Never assumed: followed artists and
   * playlists have no added_at, and any entry may omit it.
   */
  addedAt: string | null
  /** Playlists only. */
  playlist?: PlaylistMeta
}

/** All that saving or removing needs to know about an item. */
export type LibraryRef = Pick<LibraryItem, 'uri' | 'type'>

export interface PlaylistMeta {
  ownerId: string | null
  ownedByMe: boolean
  snapshotId: string | null
  total: number | null
  // Saved so a deleted playlist can be recreated faithfully. Absent in v1 backups.
  description?: string | null
  public?: boolean | null
  collaborative?: boolean
}

// Minimal shapes of the API objects; every field is treated as optional.
interface Named {
  uri?: string
  name?: string
}
interface ApiTrack extends Named {
  artists?: Named[]
  album?: Named
}
interface ApiAlbum extends Named {
  artists?: Named[]
}
interface ApiShow extends Named {
  publisher?: string
}
interface ApiEpisode extends Named {
  show?: Named
}
interface ApiPlaylist extends Named {
  owner?: { id?: string; display_name?: string | null }
  description?: string | null
  public?: boolean | null
  collaborative?: boolean
  snapshot_id?: string
  items?: { total?: number }
  tracks?: { total?: number }
}
interface Page {
  items?: unknown[]
  next?: string | null
  total?: number
}

/** Returns a valid ISO timestamp from entry.added_at, or null if absent/invalid. */
export function readAddedAt(entry: unknown): string | null {
  if (typeof entry !== 'object' || entry === null) return null
  const value = (entry as { added_at?: unknown }).added_at
  if (typeof value !== 'string' || value === '' || Number.isNaN(Date.parse(value))) return null
  return value
}

const names = (list?: Named[]) => (list ?? []).map((a) => a.name).filter(Boolean).join(', ')

interface Loader {
  path: string
  page: (json: unknown) => Page
  /** Picks the API object out of a page entry (saved-item wrapper or the object itself). */
  object: (entry: unknown) => Named | null | undefined
  subtitle: (obj: never, meId: string) => string
}

const wrapped = (key: string) => (entry: unknown) =>
  (entry as Record<string, Named | null | undefined> | null)?.[key]
const direct = (entry: unknown) => entry as Named | null

const LOADERS: Record<ContentType, Loader> = {
  track: {
    path: `/me/tracks?limit=${PAGE_SIZE}`,
    page: (j) => j as Page,
    object: wrapped('track'),
    subtitle: (t: ApiTrack) => [names(t.artists), t.album?.name].filter(Boolean).join(' — '),
  },
  album: {
    path: `/me/albums?limit=${PAGE_SIZE}`,
    page: (j) => j as Page,
    object: wrapped('album'),
    subtitle: (a: ApiAlbum) => names(a.artists),
  },
  artist: {
    path: `/me/following?type=artist&limit=${PAGE_SIZE}`, // cursor-paginated; `next` carries the cursor
    page: (j) => (j as { artists?: Page }).artists ?? {},
    object: direct,
    subtitle: () => '',
  },
  playlist: {
    path: `/me/playlists?limit=${PAGE_SIZE}`,
    page: (j) => j as Page,
    object: direct,
    subtitle: (p: ApiPlaylist, meId) => {
      const owner = p.owner?.id === meId ? 'You' : (p.owner?.display_name ?? p.owner?.id ?? 'unknown')
      const total = p.items?.total ?? p.tracks?.total
      return `by ${owner}${total != null ? ` · ${total} items` : ''}`
    },
  },
  show: {
    path: `/me/shows?limit=${PAGE_SIZE}`,
    page: (j) => j as Page,
    object: wrapped('show'),
    subtitle: (s: ApiShow) => s.publisher ?? '',
  },
  episode: {
    path: `/me/episodes?limit=${PAGE_SIZE}`,
    page: (j) => j as Page,
    object: wrapped('episode'),
    subtitle: (e: ApiEpisode) => e.show?.name ?? '',
  },
}

export function toLibraryItem(type: ContentType, entry: unknown, meId: string): LibraryItem | null {
  const loader = LOADERS[type]
  const obj = loader.object(entry)
  if (!obj || typeof obj.uri !== 'string') return null // unavailable/removed content
  const item: LibraryItem = {
    uri: obj.uri,
    type,
    name: obj.name || obj.uri,
    subtitle: loader.subtitle(obj as never, meId),
    addedAt: readAddedAt(entry),
  }
  if (type === 'playlist') {
    const p = obj as ApiPlaylist
    item.playlist = {
      ownerId: p.owner?.id ?? null,
      ownedByMe: p.owner?.id === meId,
      snapshotId: p.snapshot_id ?? null,
      total: p.items?.total ?? p.tracks?.total ?? null,
      description: p.description || null,
      public: typeof p.public === 'boolean' ? p.public : null,
      collaborative: p.collaborative === true,
    }
  }
  return item
}

export interface LoadProgress {
  loaded: number
  total: number | null
}

export async function loadLibrary(
  request: Request,
  type: ContentType,
  meId: string,
  onProgress: (p: LoadProgress) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<LibraryItem[]> {
  const loader = LOADERS[type]
  // Keyed by URI: offset paging can repeat an entry if the library changes mid-load.
  const items = new Map<string, LibraryItem>()
  let url: string | null = loader.path
  let total: number | null = null
  while (url) {
    const page: Page = loader.page(await request<unknown>(url, options))
    const entries = page.items ?? []
    total = page.total ?? total
    for (const entry of entries) {
      const item = toLibraryItem(type, entry, meId)
      if (item) items.set(item.uri, item)
    }
    onProgress({ loaded: items.size, total })
    url = entries.length > 0 ? (page.next ?? null) : null
  }
  return [...items.values()]
}

export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/**
 * Batches of at most LIBRARY_BATCH_SIZE, never mixing types, so one bad type can't fail
 * others. Order within a type is preserved.
 */
export function libraryBatches(items: LibraryRef[]): LibraryRef[][] {
  return CONTENT_TYPES.flatMap(({ type }) =>
    chunk(
      items.filter((i) => i.type === type),
      LIBRARY_BATCH_SIZE,
    ),
  )
}

export interface BatchProgress {
  batch: number
  batches: number
  type: ContentType
  done: number
  total: number
}

export interface BatchResult {
  /** URIs the API accepted. */
  done: string[]
  failed: { uri: string; error: string }[]
  notAttempted: string[]
  stoppedReason?: string
}

/**
 * Saves (PUT) or removes (DELETE) items via /me/library, one batch at a time. A failing
 * batch is recorded and the rest continue; quota exhaustion, auth failure or abort stop
 * the run and leave the remaining items as not attempted. Both methods are idempotent.
 */
export async function modifyLibrary(
  request: Request,
  method: 'PUT' | 'DELETE',
  items: LibraryRef[],
  onProgress: (p: BatchProgress) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<BatchResult> {
  const batches = libraryBatches(items)
  const result: BatchResult = { done: [], failed: [], notAttempted: [] }
  let done = 0
  const stopAt = (i: number, reason: string) => {
    result.notAttempted.push(...batches.slice(i).flatMap((b) => b.map((x) => x.uri)))
    result.stoppedReason = reason
  }
  for (let i = 0; i < batches.length; i++) {
    // The signal is only checked between batches. Aborting an in-flight DELETE would leave
    // its outcome unknown, so a running batch always completes.
    if (options.signal?.aborted) {
      stopAt(i, 'Stopped by you.')
      break
    }
    const batch = batches[i]
    const uris = batch.map((b) => b.uri)
    onProgress({ batch: i + 1, batches: batches.length, type: batch[0].type, done, total: items.length })
    try {
      await request(`/me/library?${new URLSearchParams({ uris: uris.join(',') })}`, {
        method,
        onWait: options.onWait,
      })
      result.done.push(...uris)
    } catch (e) {
      if (isFatal(e)) {
        stopAt(i, errorMessage(e))
        break
      }
      const error = errorMessage(e)
      result.failed.push(...uris.map((uri) => ({ uri, error })))
    }
    done += batch.length
    onProgress({ batch: i + 1, batches: batches.length, type: batch[0].type, done, total: items.length })
  }
  return result
}

/** Returns the URIs that GET /me/library/contains reports as saved/followed. */
export async function findStillInLibrary(
  request: Request,
  uris: string[],
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const still: string[] = []
  let done = 0
  for (const group of chunk(uris, LIBRARY_BATCH_SIZE)) {
    const flags = await request<boolean[]>(`/me/library/contains?${new URLSearchParams({ uris: group.join(',') })}`, options)
    group.forEach((uri, i) => {
      if (flags?.[i]) still.push(uri)
    })
    done += group.length
    onProgress?.(done, uris.length)
  }
  return still
}

/** Errors after which further requests are pointless: quota, auth, abort. */
export function isFatal(e: unknown): boolean {
  if (e instanceof DOMException && e.name === 'AbortError') return true
  const name = (e as { name?: string } | null)?.name
  return name === 'QuotaExceededError' || name === 'AuthError'
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Loading state of one library section in the UI. */
export interface TypeState {
  status: 'idle' | 'loading' | 'loaded' | 'error'
  items: LibraryItem[]
  loaded: number
  total: number | null
  error?: string
}

import type { Request, RequestOptions } from './api'
import { PAGE_SIZE } from './config'
import { readAddedAt, type LibraryItem } from './library'

/** One row of a playlist, at its original position. Duplicates and unplayable rows are kept. */
export interface PlaylistEntry {
  position: number
  /** null when Spotify returns no item for the row (removed/unavailable content). */
  uri: string | null
  type: string | null
  name: string | null
  /** Local files (spotify:local:…) can't be re-added through the API. */
  isLocal: boolean
  addedAt: string | null
  addedBy: string | null
}

export interface PlaylistContents {
  uri: string
  name: string
  ownerId: string | null
  snapshotId: string | null
  /** `total` reported by Spotify on the first page. */
  expectedTotal: number | null
  /** entries.length === expectedTotal and the playlist didn't change during the fetch. */
  complete: boolean
  entries: PlaylistEntry[]
}

interface ApiPlaylistRow {
  added_at?: string | null
  added_by?: { id?: string } | null
  is_local?: boolean
  // `item` replaced `track` in Feb 2026; read either.
  item?: { uri?: string; type?: string; name?: string } | null
  track?: { uri?: string; type?: string; name?: string } | null
}

interface ApiPlaylistPage {
  items?: ApiPlaylistRow[]
  next?: string | null
  total?: number
}

export function playlistId(uri: string): string {
  const parts = uri.split(':')
  if (parts.length !== 3 || parts[0] !== 'spotify' || parts[1] !== 'playlist') {
    throw new Error(`Not a playlist URI: ${uri}`)
  }
  return parts[2]
}

export function toEntry(row: ApiPlaylistRow, position: number): PlaylistEntry {
  const obj = row.item ?? row.track ?? null
  return {
    position,
    uri: typeof obj?.uri === 'string' ? obj.uri : null,
    type: typeof obj?.type === 'string' ? obj.type : null,
    name: typeof obj?.name === 'string' ? obj.name : null,
    isLocal: row.is_local === true,
    addedAt: readAddedAt(row),
    addedBy: row.added_by?.id ?? null,
  }
}

async function fetchSnapshotId(request: Request, id: string, options: RequestOptions): Promise<string | null> {
  const res = await request<{ snapshot_id?: string } | null>(`/playlists/${id}?fields=snapshot_id`, options)
  return res?.snapshot_id ?? null
}

async function fetchEntries(
  request: Request,
  id: string,
  options: RequestOptions,
): Promise<{ entries: PlaylistEntry[]; expectedTotal: number | null }> {
  const entries: PlaylistEntry[] = []
  let expectedTotal: number | null = null
  let url: string | null = `/playlists/${id}/items?limit=${PAGE_SIZE}&additional_types=track,episode`
  while (url) {
    const page: ApiPlaylistPage = (await request<ApiPlaylistPage | null>(url, options)) ?? {}
    expectedTotal ??= page.total ?? null
    const rows = page.items ?? []
    // Positions follow API order across pages; nothing is deduplicated or skipped.
    for (const row of rows) entries.push(toEntry(row, entries.length))
    url = rows.length > 0 ? (page.next ?? null) : null
  }
  return { entries, expectedTotal }
}

/**
 * Reads a playlist's full ordered contents. The snapshot id is compared before and after
 * so an edit during the (paged) fetch can't produce a silently reordered backup; on a
 * mismatch it retries once and otherwise marks the result incomplete.
 */
export async function fetchPlaylistContents(
  request: Request,
  playlist: LibraryItem,
  options: RequestOptions = {},
): Promise<PlaylistContents> {
  const id = playlistId(playlist.uri)
  let attempt = 0
  for (;;) {
    const before = await fetchSnapshotId(request, id, options)
    const { entries, expectedTotal } = await fetchEntries(request, id, options)
    const after = await fetchSnapshotId(request, id, options)
    // If Spotify returns no snapshot id at all, fall back to the entry-count check alone.
    const stable = before === after
    if (!stable && attempt++ < 1) continue
    return {
      uri: playlist.uri,
      name: playlist.name,
      ownerId: playlist.playlist?.ownerId ?? null,
      snapshotId: after ?? playlist.playlist?.snapshotId ?? null,
      expectedTotal,
      complete: stable && expectedTotal !== null && entries.length === expectedTotal,
      entries,
    }
  }
}

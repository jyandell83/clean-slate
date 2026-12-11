import type { Request, RequestOptions } from './api'
import { CONTENT_TYPES, errorMessage, type ContentType, type LibraryItem } from './library'
import { fetchPlaylistContents, type PlaylistContents } from './playlists'

export interface Backup {
  format: 'clean-slate-backup'
  version: 1 | 2
  exportedAt: string
  user: { id: string; displayName: string | null }
  /** Every loaded library item, by type. addedAt is null where Spotify gave none. */
  library: Record<ContentType, Omit<LibraryItem, 'type'>[]>
  /** Ordered contents of owned playlists and any playlist selected for removal. */
  playlists: PlaylistContents[]
  playlistErrors: { uri: string; name: string; error: string }[]
  restoreNotes: string
}

const RESTORE_NOTES =
  'Re-save library items with PUT /me/library (uris, max 40 per call). Rebuild a playlist with ' +
  'POST /me/playlists, then POST /playlists/{id}/items with the entries\' uris in `position` order ' +
  '(skip entries whose uri is null or isLocal is true; keep duplicates).'

/** Owned playlists (unfollowing deletes them) plus any selected playlist. */
export function playlistsToSnapshot(playlists: LibraryItem[], selected: Set<string>): LibraryItem[] {
  return playlists.filter((p) => p.playlist?.ownedByMe || selected.has(p.uri))
}

export interface BackupProgress {
  done: number
  total: number
  current: string
}

export async function buildBackup(
  request: Request,
  user: { id: string; display_name: string | null },
  library: Record<ContentType, LibraryItem[]>,
  selected: Set<string>,
  onProgress: (p: BackupProgress) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<Backup> {
  const targets = playlistsToSnapshot(library.playlist, selected)
  const playlists: PlaylistContents[] = []
  const playlistErrors: Backup['playlistErrors'] = []
  for (const [i, p] of targets.entries()) {
    onProgress({ done: i, total: targets.length, current: p.name })
    try {
      playlists.push(await fetchPlaylistContents(request, p, options))
    } catch (e) {
      if (options.signal?.aborted) throw e
      playlistErrors.push({ uri: p.uri, name: p.name, error: errorMessage(e) })
    }
  }
  onProgress({ done: targets.length, total: targets.length, current: '' })

  const lib = {} as Backup['library']
  for (const { type } of CONTENT_TYPES) {
    lib[type] = library[type].map(({ type: _type, ...rest }) => rest)
  }
  return {
    format: 'clean-slate-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    user: { id: user.id, displayName: user.display_name },
    library: lib,
    playlists,
    playlistErrors,
    restoreNotes: RESTORE_NOTES,
  }
}

/** What a downloaded backup protects, used to gate removal. */
export interface BackupCoverage {
  fileName: string
  uris: Set<string>
  /** Playlists whose ordered contents were saved completely. */
  completePlaylists: Set<string>
  /** Playlists whose contents failed or may be incomplete, with the reason. */
  playlistProblems: Map<string, string>
}

export function coverageOf(backup: Backup, fileName: string): BackupCoverage {
  const uris = new Set(Object.values(backup.library).flatMap((items) => items.map((i) => i.uri)))
  const completePlaylists = new Set<string>()
  const playlistProblems = new Map<string, string>()
  for (const p of backup.playlists) {
    if (p.complete) completePlaylists.add(p.uri)
    else
      playlistProblems.set(
        p.uri,
        `Saved ${p.entries.length} of ${p.expectedTotal ?? '?'} items, or the playlist changed while it was being read.`,
      )
  }
  for (const e of backup.playlistErrors) playlistProblems.set(e.uri, e.error)
  return { fileName, uris, completePlaylists, playlistProblems }
}

export interface CoverageCheck {
  /** Selected items not in the backup at all. */
  missing: string[]
  /** Selected playlists whose contents weren't fully backed up, with the reason. */
  playlistProblems: { uri: string; reason: string }[]
}

export function checkCoverage(coverage: BackupCoverage | null, selected: LibraryItem[]): CoverageCheck {
  if (!coverage) return { missing: selected.map((s) => s.uri), playlistProblems: [] }
  const missing: string[] = []
  const playlistProblems: CoverageCheck['playlistProblems'] = []
  for (const item of selected) {
    if (!coverage.uris.has(item.uri)) missing.push(item.uri)
    else if (item.type === 'playlist' && !coverage.completePlaylists.has(item.uri)) {
      playlistProblems.push({
        uri: item.uri,
        reason: coverage.playlistProblems.get(item.uri) ?? 'Contents were not included in the backup.',
      })
    }
  }
  return { missing, playlistProblems }
}

export function backupFileName(date = new Date()): string {
  const stamp = date.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `spotify-library-backup-${stamp}.json`
}

export function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

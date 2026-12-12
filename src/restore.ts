import type { Request, RequestOptions } from './api'
import { bool, isObj, num, str } from './json'
import {
  CONTENT_TYPES,
  errorMessage,
  isFatal,
  modifyLibrary,
  readAddedAt,
  type BatchProgress,
  type BatchResult,
  type ContentType,
  type LibraryItem,
  type PlaylistMeta,
} from './library'
import type { PlaylistContents, PlaylistEntry } from './playlists'
import { createPlaylist, fillPlaylist } from './playlistWriter'
import { isSpotifyUri } from './uri'

// ---------------------------------------------------------------------------
// Parsing an uploaded backup file (untrusted input: validate everything)

export class BackupFormatError extends Error {}

export interface ParsedBackup {
  version: number
  exportedAt: string | null
  user: { id: string | null; displayName: string | null }
  library: Record<ContentType, LibraryItem[]>
  /** Ordered playlist contents keyed by playlist URI. */
  playlists: Map<string, PlaylistContents>
  /** Rows dropped because their URI wasn't a valid Spotify URI of the expected type. */
  invalidRows: number
}

function parsePlaylistMeta(v: unknown): PlaylistMeta {
  const m = isObj(v) ? v : {}
  return {
    ownerId: str(m.ownerId),
    ownedByMe: m.ownedByMe === true,
    snapshotId: str(m.snapshotId),
    total: num(m.total),
    description: str(m.description),
    public: bool(m.public),
    collaborative: m.collaborative === true,
  }
}

function parseEntry(v: unknown, index: number): PlaylistEntry {
  const e = isObj(v) ? v : {}
  return {
    position: num(e.position) ?? index,
    uri: str(e.uri),
    type: str(e.type),
    name: str(e.name),
    isLocal: e.isLocal === true,
    addedAt: readAddedAt({ added_at: e.addedAt }),
    addedBy: str(e.addedBy),
  }
}

export function parseBackup(text: string): ParsedBackup {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new BackupFormatError('The file is not valid JSON.')
  }
  if (!isObj(raw) || raw.format !== 'clean-slate-backup') {
    throw new BackupFormatError('This is not a Clean Slate backup file.')
  }
  const version = num(raw.version)
  if (version !== 1 && version !== 2) {
    throw new BackupFormatError(`Unsupported backup version: ${String(raw.version)}.`)
  }
  const lib = isObj(raw.library) ? raw.library : {}
  const user = isObj(raw.user) ? raw.user : {}
  let invalidRows = 0

  const library = {} as Record<ContentType, LibraryItem[]>
  for (const { type } of CONTENT_TYPES) {
    const rows = Array.isArray(lib[type]) ? (lib[type] as unknown[]) : []
    const seen = new Set<string>()
    library[type] = []
    for (const row of rows) {
      const r = isObj(row) ? row : {}
      if (!isSpotifyUri(r.uri, type) || seen.has(r.uri)) {
        invalidRows++
        continue
      }
      seen.add(r.uri)
      library[type].push({
        uri: r.uri,
        type,
        name: str(r.name) || r.uri,
        subtitle: str(r.subtitle) ?? '',
        addedAt: readAddedAt({ added_at: r.addedAt }),
        ...(type === 'playlist' ? { playlist: parsePlaylistMeta(r.playlist) } : {}),
      })
    }
  }

  const playlists = new Map<string, PlaylistContents>()
  for (const p of Array.isArray(raw.playlists) ? raw.playlists : []) {
    if (!isObj(p) || !isSpotifyUri(p.uri, 'playlist')) {
      invalidRows++
      continue
    }
    const entries = (Array.isArray(p.entries) ? p.entries : [])
      .map(parseEntry)
      .sort((a, b) => a.position - b.position) // stable: ties keep file order
    playlists.set(p.uri, {
      uri: p.uri,
      name: str(p.name) || p.uri,
      ownerId: str(p.ownerId),
      snapshotId: str(p.snapshotId),
      expectedTotal: num(p.expectedTotal),
      complete: p.complete === true,
      entries,
    })
  }

  return {
    version,
    exportedAt: str(raw.exportedAt),
    user: { id: str(user.id), displayName: str(user.displayName) },
    library,
    playlists,
    invalidRows,
  }
}

// ---------------------------------------------------------------------------
// Planning

/**
 * Order to re-save items of one type in. Saved-item listings are newest first, and
 * re-saving stamps "now" as the date added, so save oldest first to keep the original
 * relative order (best effort; the original dates themselves can't be restored).
 */
export function restoreOrder(items: LibraryItem[]): LibraryItem[] {
  const ordered = [...items].reverse()
  if (ordered.every((i) => i.addedAt !== null)) {
    ordered.sort((a, b) => Date.parse(a.addedAt!) - Date.parse(b.addedAt!))
  }
  return ordered
}

/** Playlist rows that can be re-added through the API, in position order. */
export function addableEntries(contents: PlaylistContents): { uris: string[]; skipped: PlaylistEntry[] } {
  const uris: string[] = []
  const skipped: PlaylistEntry[] = []
  for (const e of contents.entries) {
    if (!e.isLocal && (isSpotifyUri(e.uri, 'track') || isSpotifyUri(e.uri, 'episode'))) uris.push(e.uri)
    else skipped.push(e)
  }
  return { uris, skipped }
}

export interface PlaylistRestore {
  source: LibraryItem
  contents: PlaylistContents | null
  /** Set once the new playlist exists, so a retry resumes instead of creating another. */
  newPlaylistId: string | null
  /** Items confirmed in the new playlist. */
  added: number
  /** Items that will be added (excludes skipped rows). */
  total: number
  skipped: PlaylistEntry[]
  error: string | null
  done: boolean
}

export interface RestorePlan {
  /** Re-saved / re-followed via PUT /me/library, oldest first within each type. */
  save: LibraryItem[]
  /** Playlists the backup's owner owned: recreated from their saved contents. */
  recreate: PlaylistRestore[]
}

export function planRestore(selected: LibraryItem[], backup: ParsedBackup): RestorePlan {
  const save: LibraryItem[] = []
  const recreate: PlaylistRestore[] = []
  for (const item of selected) {
    if (item.type === 'playlist' && item.playlist?.ownedByMe) {
      const contents = backup.playlists.get(item.uri) ?? null
      const { uris, skipped } = contents ? addableEntries(contents) : { uris: [], skipped: [] }
      recreate.push({
        source: item,
        contents,
        newPlaylistId: null,
        added: 0,
        total: uris.length,
        skipped,
        error: null,
        done: false,
      })
    } else {
      save.push(item)
    }
  }
  return {
    save: CONTENT_TYPES.flatMap(({ type }) => restoreOrder(save.filter((i) => i.type === type))),
    recreate,
  }
}

// ---------------------------------------------------------------------------
// Running

/** Spotify returns descriptions HTML-escaped; decode before sending them back. */
export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return named[code.toLowerCase()] ?? m
  })
}

export interface PlaylistRestoreOutcome {
  state: PlaylistRestore
  /** True if the error means further requests are pointless (quota/auth). */
  fatal: boolean
}

/**
 * Recreates one playlist from its backup, or resumes a partially recreated one: once
 * newPlaylistId is set, a retry fills that playlist instead of creating another.
 */
export async function restorePlaylist(
  request: Request,
  initial: PlaylistRestore,
  onProgress: (s: PlaylistRestore) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<PlaylistRestoreOutcome> {
  let s: PlaylistRestore = { ...initial, error: null }
  const update = (patch: Partial<PlaylistRestore>) => {
    s = { ...s, ...patch }
    onProgress(s)
  }
  if (!s.contents) {
    return { state: { ...s, error: 'The backup has no contents for this playlist.' }, fatal: false }
  }
  const { uris } = addableEntries(s.contents)
  try {
    if (!s.newPlaylistId) {
      const meta = s.source.playlist
      const newPlaylistId = await createPlaylist(
        request,
        {
          name: s.source.name,
          description: meta?.description ? decodeEntities(meta.description) : undefined,
          public: meta?.public ?? false, // unknown in v1 backups → private
          collaborative: meta?.collaborative,
        },
        options,
      )
      update({ newPlaylistId })
    }
    const finished = await fillPlaylist(request, s.newPlaylistId!, uris, s.added, (added) => update({ added }), options)
    if (!finished) return { state: { ...s, error: 'Stopped by you.' }, fatal: true }
    return { state: { ...s, done: true }, fatal: false }
  } catch (e) {
    return { state: { ...s, error: errorMessage(e) }, fatal: isFatal(e) }
  }
}

export interface RestoreProgress {
  stage: 'saving' | 'playlists'
  save?: BatchProgress
  playlist?: PlaylistRestore
  playlistIndex?: number
}

export interface RestoreResult {
  save: BatchResult
  playlists: PlaylistRestore[]
  stoppedReason?: string
}

/** Re-saves library items, then recreates playlists one at a time. */
export async function runRestore(
  request: Request,
  plan: RestorePlan,
  onProgress: (p: RestoreProgress) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<RestoreResult> {
  const save = await modifyLibrary(request, 'PUT', plan.save, (p) => onProgress({ stage: 'saving', save: p }), options)
  const playlists = [...plan.recreate]
  let stoppedReason = save.stoppedReason

  for (let i = 0; i < playlists.length && !stoppedReason; i++) {
    if (playlists[i].done) continue
    if (options.signal?.aborted) {
      stoppedReason = 'Stopped by you.'
      break
    }
    const { state, fatal } = await restorePlaylist(
      request,
      playlists[i],
      (s) => onProgress({ stage: 'playlists', playlist: s, playlistIndex: i }),
      options,
    )
    playlists[i] = state
    if (fatal) stoppedReason = state.error ?? 'Stopped.'
  }
  return { save, playlists, stoppedReason }
}

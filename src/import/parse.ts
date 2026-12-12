import { isObj, num, str, type Obj } from '../json'
import type { Wanted } from './match'

// Reading an import file (untrusted input). A bad file throws; a bad row is kept and
// marked, so the user can see every line of their file accounted for.

export class ImportFormatError extends Error {}

export interface ImportEntry extends Wanted {
  /** 1-based position in the file. */
  row: number
  /** Spotify track URI, or null when the song has to be searched for by title. */
  uri: string | null
  /** The file gave an ID that turned out to be unusable, so the title is used instead. */
  hadId: boolean
  /** The row as written, for display. */
  given: string
  /** Why the row can't be used; null if it can. */
  problem: string | null
}

export interface ParsedImport {
  name: string | null
  entries: ImportEntry[]
}

const TRACK_ID = /^[A-Za-z0-9]{22}$/
const TRACK_URI = /^spotify:track:([A-Za-z0-9]{22})$/
const TRACK_URL = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i

/** Accepts a track URI, a bare track ID or an open.spotify.com link. Returns a URI, or null. */
export function parseTrackRef(value: string): string | null {
  const v = value.trim()
  const id = TRACK_URI.exec(v)?.[1] ?? TRACK_URL.exec(v)?.[1] ?? (TRACK_ID.test(v) ? v : null)
  return id && `spotify:track:${id}`
}

function parseRow(value: unknown, row: number): ImportEntry {
  const obj: Obj = typeof value === 'string' ? { uri: value } : isObj(value) ? value : {}
  const text = (v: unknown) => str(v)?.trim() || null
  const title = text(obj.title)
  const artist = text(obj.artist)
  const refs = [obj.uri, obj.id, obj.url].filter((v) => v !== undefined && v !== null && v !== '')
  const uris = new Set(refs.map((r) => (typeof r === 'string' ? parseTrackRef(r) : null)))
  const [uri = null] = uris

  let problem: string | null = null
  if (refs.length === 0) problem = 'Needs a title or a Spotify track ID.'
  else if (uris.has(null)) problem = 'Not a valid Spotify track ID, URI or link.'
  else if (uris.size > 1) problem = 'The ID, URI and link in this row point to different tracks.'

  const label = [title, artist].filter(Boolean).join(' — ')
  const raw = typeof refs[0] === 'string' ? refs[0] : JSON.stringify(value)
  return {
    row,
    uri: problem ? null : uri,
    title,
    artist,
    album: text(obj.album),
    year: num(Number(obj.year ?? NaN)),
    isrc: text(obj.isrc)?.replace(/[\s-]/g, '').toUpperCase() ?? null,
    hadId: problem !== null && refs.length > 0,
    given: label || raw.slice(0, 200),
    // With a title the song can still be searched for, whatever is wrong with its ID.
    problem: title ? null : problem,
  }
}

export function parseImport(text: string): ParsedImport {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new ImportFormatError('The file is not valid JSON.')
  }
  if (isObj(raw)) {
    if (raw.format === 'clean-slate-backup') {
      throw new ImportFormatError('This is a Clean Slate backup. Use “Restore from backup” instead.')
    }
    if (raw.format !== undefined && raw.format !== 'clean-slate-import') {
      throw new ImportFormatError(`Unknown format: ${String(raw.format)}.`)
    }
    if (raw.version !== undefined && num(raw.version) !== 1) {
      throw new ImportFormatError(`Unsupported import version: ${String(raw.version)}.`)
    }
  }
  // A bare list is accepted too.
  const rows = Array.isArray(raw) ? raw : isObj(raw) ? raw.tracks : undefined
  if (!Array.isArray(rows)) throw new ImportFormatError('The file needs a "tracks" list.')
  if (rows.length === 0) throw new ImportFormatError('The "tracks" list is empty.')
  return {
    name: isObj(raw) ? str(raw.name)?.trim() || null : null,
    entries: rows.map((r, i) => parseRow(r, i + 1)),
  }
}

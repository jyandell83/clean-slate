import { isObj, num, str, type Obj } from '../json'

// Reading an import file (untrusted input). A bad file throws; a bad row is kept and
// marked, so the user can see every line of their file accounted for.

export class ImportFormatError extends Error {}

export interface ImportEntry {
  /** 1-based position in the file. */
  row: number
  /** Spotify track URI, or null when the row has no usable ID. */
  uri: string | null
  title: string | null
  artist: string | null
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
  const title = str(obj.title)?.trim() || null
  const artist = str(obj.artist)?.trim() || null
  const refs = [obj.uri, obj.id, obj.url].filter((v) => v !== undefined && v !== null && v !== '')
  const uris = new Set(refs.map((r) => (typeof r === 'string' ? parseTrackRef(r) : null)))
  const [uri = null] = uris

  let problem: string | null = null
  if (refs.length === 0) problem = 'No Spotify track ID.'
  else if (uris.has(null)) problem = 'Not a valid Spotify track ID, URI or link.'
  else if (uris.size > 1) problem = 'The ID, URI and link in this row point to different tracks.'

  const label = [title, artist].filter(Boolean).join(' — ')
  const raw = typeof refs[0] === 'string' ? refs[0] : JSON.stringify(value)
  return { row, uri: problem ? null : uri, title, artist, given: label || raw.slice(0, 200), problem }
}

export function parseImport(text: string): ParsedImport {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''))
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

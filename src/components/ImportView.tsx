import { useEffect, useRef, useState } from 'react'
import type { Request, RequestOptions } from '../api'
import { parseImport, type ParsedImport } from '../import/parse'
import {
  STATUS_LABEL,
  isSelectable,
  pick,
  resolveRows,
  rowStatuses,
  toRows,
  type ImportRow,
  type Resolution,
  type RowStatus,
} from '../import/resolve'
import { runImport, type Destination, type ImportResult } from '../import/run'
import { errorMessage, type ContentType, type TypeState } from '../library'
import { fetchPlaylistContents } from '../playlists'
import { DestinationPicker } from './DestinationPicker'
import { ImportTable } from './ImportTable'
import { ProblemList, StepProgress } from './RunStatus'

interface Props {
  request: Request
  onWait: RequestOptions['onWait']
  playlists: TypeState
  /** Reloads one section of the library, after an import changed it. */
  onReload: (type: ContentType) => void
  onBack: () => void
}

type Phase =
  | { kind: 'pick' }
  | { kind: 'checking'; done: number; total: number }
  | { kind: 'review' }
  | { kind: 'running'; done: number; total: number }
  | { kind: 'done'; result: ImportResult }

/** What an existing playlist already holds, so duplicates can be marked. */
type Contents = { status: 'loading' } | { status: 'loaded'; uris: Set<string>; complete: boolean } | { status: 'error'; error: string }

const LOADING: Contents = { status: 'loading' }

const NOTHING: Set<string> = new Set()
const fmt = (n: number) => n.toLocaleString()

export function ImportView({ request, onWait, playlists, onReload, onBack }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' })
  const [fileError, setFileError] = useState<string | null>(null)
  const [file, setFile] = useState<ParsedImport | null>(null)
  const [{ rows, saved, stoppedReason, savedCheckError }, setResolution] = useState<Resolution>({
    rows: [],
    saved: new Set(),
  })
  /** Row numbers, not URIs: a row's track changes when another version is picked. */
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  /** Across retries, so the summary covers the whole import. */
  const [imported, setImported] = useState<Set<number>>(() => new Set())
  const [destination, setDestination] = useState<Destination>({ kind: 'liked' })
  const [allowDuplicates, setAllowDuplicates] = useState(false)
  const [loaded, setLoaded] = useState<{ key: string; contents: Contents } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const abort = useRef<AbortController | null>(null)

  const existingId = destination.kind === 'existing' ? destination.id : ''
  const contentsKey = `${existingId}#${attempt}`
  // Keyed, so a result for a previously chosen playlist is never used for this one.
  const contents = loaded?.key === contentsKey ? loaded.contents : LOADING
  useEffect(() => {
    if (!existingId) return
    const ac = new AbortController()
    const done = (contents: Contents) => {
      if (!ac.signal.aborted) setLoaded({ key: contentsKey, contents })
    }
    const playlist = { uri: `spotify:playlist:${existingId}`, type: 'playlist' as const, name: '', subtitle: '', addedAt: null }
    fetchPlaylistContents(request, playlist, { signal: ac.signal, onWait }).then(
      ({ entries, complete }) => done({ status: 'loaded', uris: new Set(entries.flatMap((e) => e.uri ?? [])), complete }),
      (e) => done({ status: 'error', error: errorMessage(e) }),
    )
    return () => ac.abort()
  }, [request, onWait, existingId, contentsKey])

  const liked = destination.kind === 'liked'
  const target = destination.kind === 'liked' ? 'Liked Songs' : `“${destination.name.trim()}”`
  const present = liked ? saved : destination.kind === 'existing' && contents.status === 'loaded' ? contents.uris : NOTHING
  const destinationReady =
    liked || (destination.kind === 'new' ? destination.name.trim() !== '' : existingId !== '' && contents.status === 'loaded')
  const labels = { ...STATUS_LABEL, ...(liked ? {} : { saved: 'Already in playlist' }) }
  const statuses = rowStatuses(rows, present, !liked && allowDuplicates)
  const count = (status: RowStatus) => statuses.filter((s) => s.status === status).length
  // What would actually be imported: a ticked row can turn into a repeat or a saved song.
  const chosen = rows.filter((r, i) => isSelectable(statuses[i].status) && selected.has(r.entry.row))

  const select = (row: number, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(row)
      else next.delete(row)
      return next
    })

  const check = async (toCheck: ImportRow[]) => {
    const ac = new AbortController()
    abort.current = ac
    setPhase({ kind: 'checking', done: 0, total: 0 })
    const res = await resolveRows(request, toCheck, (done, total) => setPhase({ kind: 'checking', done, total }), {
      signal: ac.signal,
      onWait,
    })
    // Preselect rows that just became ready; questionable ones need a deliberate tick.
    const fresh = res.rows.filter((r, i) => r.status === 'ready' && toCheck[i].status !== 'ready')
    setSelected((prev) => new Set([...prev, ...fresh.map((r) => r.entry.row)]))
    setResolution((prev) => ({ ...res, saved: new Set([...prev.saved, ...res.saved]) }))
    setPhase({ kind: 'review' })
  }

  const loadFile = async (f: File) => {
    setFileError(null)
    try {
      const parsed = parseImport(await f.text())
      setFile(parsed)
      await check(toRows(parsed.entries))
    } catch (e) {
      setFileError(errorMessage(e))
    }
  }

  const replaceRow = (row: ImportRow, alsoSaved: Iterable<string> = [], checkError?: string) =>
    setResolution((prev) => ({
      ...prev,
      savedCheckError: checkError ?? prev.savedCheckError,
      rows: prev.rows.map((r) => (r.entry.row === row.entry.row ? row : r)),
      saved: new Set([...prev.saved, ...alsoSaved]),
    }))

  const pickVersion = (n: number, uri: string) => {
    const row = rows.find((r) => r.entry.row === n)
    if (!row) return
    replaceRow(pick(row, uri))
    select(n, true)
  }

  const searchAgain = async (n: number, title: string, artist: string) => {
    const row = rows.find((r) => r.entry.row === n)
    if (!row) return
    const entry = { ...row.entry, uri: null, hadId: false, isrc: null, title, artist: artist || null, problem: null }
    const res = await resolveRows(request, toRows([entry]), () => {}, { onWait })
    replaceRow(res.rows[0], res.saved, res.savedCheckError)
    select(n, res.rows[0].status === 'ready')
  }

  const run = async (wanted: Set<number>, previous?: ImportResult) => {
    const items = rows.flatMap((r) => (r.track && wanted.has(r.entry.row) ? [{ row: r.entry.row, uri: r.track.uri }] : []))
    const to = destination.kind === 'new' ? { ...destination, name: destination.name.trim() } : destination
    const ac = new AbortController()
    abort.current = ac
    setPhase({ kind: 'running', done: 0, total: items.length })
    const result = await runImport(
      request,
      to,
      items,
      (p) => setPhase({ kind: 'running', done: p.done, total: p.total }),
      { signal: ac.signal, onWait },
      previous?.cursor,
    )
    setImported((prev) => new Set([...prev, ...result.imported]))
    setPhase({ kind: 'done', result })
    onReload(liked ? 'track' : 'playlist')
  }

  if (phase.kind === 'pick' || !file) {
    return (
      <section>
        <h2>Import songs</h2>
        <p>Choose a JSON file with a list of songs: titles and artists, or Spotify track IDs, URIs or links.</p>
        <input
          type="file"
          aria-label="Import file"
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void loadFile(f)
            e.target.value = '' // so the same file can be picked again after fixing it
          }}
        />
        {fileError && <p className="error">{fileError}</p>}
        <div className="controls">
          <button onClick={onBack}>Back</button>
        </div>
      </section>
    )
  }

  if (phase.kind === 'checking') {
    return (
      <section>
        <h2>Looking up songs on Spotify…</h2>
        <StepProgress done={phase.done} total={phase.total}>
          <p className="muted">
            {fmt(phase.done)} of {fmt(phase.total)} songs checked
          </p>
        </StepProgress>
        <button onClick={() => abort.current?.abort()}>Stop</button>
      </section>
    )
  }

  if (phase.kind === 'running') {
    return (
      <section>
        <h2>Importing…</h2>
        <StepProgress done={phase.done} total={phase.total}>
          <p>
            Adding to {target}: {fmt(phase.done)} of {fmt(phase.total)}
          </p>
        </StepProgress>
        <button onClick={() => abort.current?.abort()}>Stop after current batch</button>
      </section>
    )
  }

  if (phase.kind === 'done') {
    const { result } = phase
    const names = new Map(rows.map((r) => [String(r.entry.row), r.track?.title ?? r.entry.given]))
    // Every row that was never part of the import, so the whole file is accounted for.
    const skipped = [
      { label: liked ? 'already in Liked Songs' : 'already in the playlist', n: count('saved') },
      { label: 'repeated in the file', n: count('repeat') },
      { label: 'with no version picked', n: count('choose') },
      { label: 'not found on Spotify', n: count('missing') },
      { label: 'invalid', n: count('invalid') },
      { label: "couldn't be checked", n: count('error') },
      { label: 'not selected', n: count('ready') + count('check') - chosen.length },
    ].filter((s) => s.n > 0)
    return (
      <section>
        <h2>Import finished</h2>
        <p className={imported.size > 0 ? 'ok' : 'warning'}>
          Added {fmt(imported.size)} song(s) to {target}.{' '}
          {result.cursor && (
            <a href={`https://open.spotify.com/playlist/${result.cursor.id}`} target="_blank" rel="noreferrer">
              Open playlist
            </a>
          )}
        </p>
        {result.verifyError && <p className="warning">Couldn't verify the import: {result.verifyError}</p>}
        {result.stoppedReason && <p className="warning">Stopped early: {result.stoppedReason}</p>}
        <ProblemList
          problems={result.failed.map((f) => ({ uri: String(f.row), error: f.error }))}
          nameOf={(row) => names.get(row) ?? `Row ${row}`}
          label="not imported"
        />
        {skipped.length > 0 && (
          <p className="muted">Skipped: {skipped.map((s) => `${fmt(s.n)} ${s.label}`).join(', ')}.</p>
        )}
        <div className="controls">
          <button onClick={onBack}>Back to library</button>
          {result.failed.length > 0 && (
            <button onClick={() => void run(new Set(result.failed.map((f) => f.row)), result)}>
              Retry {fmt(result.failed.length)} song(s)
            </button>
          )}
        </div>
      </section>
    )
  }

  // phase.kind === 'review'
  const undecided = count('choose') + count('check')
  return (
    <section>
      <h2>{file.name ? `Import “${file.name}”` : 'Import songs'}</h2>
      <p className="muted">
        {(Object.keys(STATUS_LABEL) as RowStatus[])
          .filter((s) => count(s) > 0)
          .map((s) => `${labels[s]}: ${fmt(count(s))}`)
          .join(' · ')}
      </p>
      {stoppedReason && <p className="warning">Stopped early: {stoppedReason} Songs in your Liked Songs aren't marked yet.</p>}
      {liked && savedCheckError && (
        <p className="warning">
          Couldn't check which songs you already have ({savedCheckError}). Some may already be saved.
        </p>
      )}
      {undecided > 0 && (
        <p className="warning">
          {fmt(undecided)} song(s) need a decision. They're only imported if you pick a version or tick them.
        </p>
      )}
      <DestinationPicker
        value={destination}
        onChange={setDestination}
        defaultName={file.name ?? 'Imported songs'}
        playlists={playlists}
        onReloadPlaylists={() => onReload('playlist')}
        allowDuplicates={allowDuplicates}
        onAllowDuplicates={setAllowDuplicates}
      />
      {existingId && contents.status === 'loading' && <p className="muted">Checking what's already in {target}…</p>}
      {existingId && contents.status === 'error' && (
        <p className="warning">
          Couldn't read {target}: {contents.error}{' '}
          <button onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      )}
      {existingId && contents.status === 'loaded' && !contents.complete && (
        <p className="warning">{target} couldn't be read completely, so some songs in it may not be marked.</p>
      )}
      <div className="controls">
        <button
          onClick={() => setSelected(new Set(rows.flatMap((r, i) => (statuses[i].status === 'ready' ? [r.entry.row] : []))))}
          disabled={count('ready') === 0}
        >
          Select all ready
        </button>
        <button onClick={() => setSelected(new Set())} disabled={chosen.length === 0}>
          Clear selection
        </button>
        {count('error') > 0 && <button onClick={() => void check(rows)}>Check {fmt(count('error'))} again</button>}
      </div>
      <ImportTable
        rows={rows}
        statuses={statuses}
        labels={labels}
        selected={selected}
        onToggle={(n) => select(n, !selected.has(n))}
        onPick={pickVersion}
        onSearch={searchAgain}
      />
      <p className="muted">
        {liked
          ? 'The first song in your file should end up at the top of Liked Songs.'
          : `Songs are added in the order of your file${destination.kind === 'existing' ? ', after what is already in the playlist' : ''}.`}
      </p>
      <div className="controls">
        <button onClick={onBack}>Cancel</button>
        <button
          onClick={() => void run(new Set(chosen.map((r) => r.entry.row)))}
          disabled={chosen.length === 0 || !destinationReady}
        >
          Add {fmt(chosen.length)} song(s) to {destination.kind === 'existing' && !existingId ? 'a playlist' : target}
        </button>
      </div>
    </section>
  )
}

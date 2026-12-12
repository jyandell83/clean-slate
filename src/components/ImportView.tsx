import { useRef, useState } from 'react'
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
import { importToLikedSongs, type ImportResult } from '../import/run'
import { errorMessage } from '../library'
import { ImportTable } from './ImportTable'
import { ProblemList, StepProgress } from './RunStatus'

interface Props {
  request: Request
  onWait: RequestOptions['onWait']
  /** Called after an import run so the song list can be reloaded. */
  onImported: () => void
  onBack: () => void
}

type Phase =
  | { kind: 'pick' }
  | { kind: 'checking'; done: number; total: number }
  | { kind: 'review' }
  | { kind: 'running'; done: number; total: number }
  | { kind: 'done'; result: ImportResult }

const fmt = (n: number) => n.toLocaleString()

export function ImportView({ request, onWait, onImported, onBack }: Props) {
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
  const [imported, setImported] = useState<Set<string>>(() => new Set())
  const abort = useRef<AbortController | null>(null)

  const statuses = rowStatuses(rows, saved)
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

  const run = async (uris: Set<string>) => {
    const tracks = rows.flatMap((r, i) =>
      r.track && isSelectable(statuses[i].status) && uris.has(r.track.uri) ? [r.track] : [],
    )
    const ac = new AbortController()
    abort.current = ac
    setPhase({ kind: 'running', done: 0, total: tracks.length })
    const result = await importToLikedSongs(
      request,
      tracks,
      (p) => setPhase({ kind: 'running', done: p.done, total: p.total }),
      { signal: ac.signal, onWait },
    )
    setImported((prev) => new Set([...prev, ...result.imported]))
    setPhase({ kind: 'done', result })
    onImported()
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
            Saving to Liked Songs: {fmt(phase.done)} of {fmt(phase.total)}
          </p>
        </StepProgress>
        <button onClick={() => abort.current?.abort()}>Stop after current batch</button>
      </section>
    )
  }

  if (phase.kind === 'done') {
    const { result } = phase
    const names = new Map(rows.flatMap((r) => (r.track ? [[r.track.uri, r.track.title] as const] : [])))
    // Every row that was never part of the import, so the whole file is accounted for.
    const skipped = [
      { label: 'already in Liked Songs', n: count('saved') },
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
          Added {fmt(imported.size)} song(s) to your Liked Songs.
        </p>
        {result.verifyError && <p className="warning">Couldn't verify the import: {result.verifyError}</p>}
        {result.stoppedReason && <p className="warning">Stopped early: {result.stoppedReason}</p>}
        <ProblemList problems={result.failed} nameOf={(uri) => names.get(uri) ?? uri} label="not imported" />
        {skipped.length > 0 && (
          <p className="muted">Skipped: {skipped.map((s) => `${fmt(s.n)} ${s.label}`).join(', ')}.</p>
        )}
        <div className="controls">
          <button onClick={onBack}>Back to library</button>
          {result.failed.length > 0 && (
            <button onClick={() => void run(new Set(result.failed.map((f) => f.uri)))}>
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
          .map((s) => `${STATUS_LABEL[s]}: ${fmt(count(s))}`)
          .join(' · ')}
      </p>
      {stoppedReason && <p className="warning">Stopped early: {stoppedReason} Songs you already have aren't marked yet.</p>}
      {savedCheckError && (
        <p className="warning">
          Couldn't check which songs you already have ({savedCheckError}). Some may already be saved.
        </p>
      )}
      {undecided > 0 && (
        <p className="warning">
          {fmt(undecided)} song(s) need a decision. They're only imported if you pick a version or tick them.
        </p>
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
        selected={selected}
        onToggle={(n) => select(n, !selected.has(n))}
        onPick={pickVersion}
        onSearch={searchAgain}
      />
      <p className="muted">The first song in your file should end up at the top of Liked Songs.</p>
      <div className="controls">
        <button onClick={onBack}>Cancel</button>
        <button onClick={() => void run(new Set(chosen.map((r) => r.track!.uri)))} disabled={chosen.length === 0}>
          Add {fmt(chosen.length)} song(s) to Liked Songs
        </button>
      </div>
    </section>
  )
}

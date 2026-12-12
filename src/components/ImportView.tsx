import { useRef, useState } from 'react'
import type { Request, RequestOptions } from '../api'
import { parseImport, type ParsedImport } from '../import/parse'
import { isSelectable, resolveRows, toRows, type ImportRow, type Resolution, type RowStatus } from '../import/resolve'
import { importToLikedSongs, type ImportResult } from '../import/run'
import { errorMessage } from '../library'
import { Pager } from './Pager'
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

const PAGE = 100
const fmt = (n: number) => n.toLocaleString()

const STATUS_LABEL: Record<RowStatus, string> = {
  pending: 'Not checked',
  ready: 'Ready',
  check: 'Check this',
  saved: 'Already saved',
  repeat: 'Repeat',
  missing: 'Not found',
  invalid: 'Invalid',
  error: "Couldn't check",
}

export function ImportView({ request, onWait, onImported, onBack }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' })
  const [fileError, setFileError] = useState<string | null>(null)
  const [file, setFile] = useState<ParsedImport | null>(null)
  const [resolution, setResolution] = useState<Resolution>({ rows: [] })
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  /** Across retries, so the summary covers the whole import. */
  const [imported, setImported] = useState<Set<string>>(() => new Set())
  const [page, setPage] = useState(0)
  const abort = useRef<AbortController | null>(null)

  const { rows } = resolution
  const count = (status: RowStatus) => rows.filter((r) => r.status === status).length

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
    const selectable = new Set(res.rows.filter(isSelectable).map((r) => r.entry.uri!))
    setSelected((prev) => new Set([...[...prev].filter((u) => selectable.has(u)), ...fresh.map((r) => r.entry.uri!)]))
    setResolution(res)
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

  const run = async (uris: Set<string>) => {
    const tracks = rows.flatMap((r) => (r.track && isSelectable(r) && uris.has(r.track.uri) ? [r.track] : []))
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

  const toggle = (uri: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(uri)) next.delete(uri)
      else next.add(uri)
      return next
    })

  if (phase.kind === 'pick' || !file) {
    return (
      <section>
        <h2>Import songs</h2>
        <p>Choose a JSON file with a list of Spotify track IDs, URIs or links.</p>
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
    const names = new Map(rows.flatMap((r) => (r.track ? [[r.track.uri, r.track.name] as const] : [])))
    // Every row that was never part of the import, so the whole file is accounted for.
    const skipped = [
      { label: 'already in Liked Songs', n: count('saved') },
      { label: 'repeated in the file', n: count('repeat') },
      { label: 'invalid', n: count('invalid') },
      { label: 'not found on Spotify', n: count('missing') },
      { label: "couldn't be checked", n: count('error') },
      { label: 'not selected', n: rows.filter((r) => isSelectable(r) && !selected.has(r.entry.uri!)).length },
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
  const ready = rows.filter((r) => r.status === 'ready')
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE))
  return (
    <section>
      <h2>{file.name ? `Import “${file.name}”` : 'Import songs'}</h2>
      <p className="muted">
        {(Object.keys(STATUS_LABEL) as RowStatus[])
          .filter((s) => count(s) > 0)
          .map((s) => `${STATUS_LABEL[s]}: ${fmt(count(s))}`)
          .join(' · ')}
      </p>
      {resolution.stoppedReason && <p className="warning">Stopped early: {resolution.stoppedReason}</p>}
      {resolution.savedCheckError && (
        <p className="warning">
          Couldn't check which songs you already have ({resolution.savedCheckError}). Some may already be saved.
        </p>
      )}
      {count('check') > 0 && (
        <p className="warning">
          {fmt(count('check'))} song(s) need a look before importing. They're only imported if you tick them.
        </p>
      )}
      <div className="controls">
        <button onClick={() => setSelected(new Set(ready.map((r) => r.entry.uri!)))} disabled={ready.length === 0}>
          Select all ready
        </button>
        <button onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
          Clear selection
        </button>
        {count('error') > 0 && <button onClick={() => void check(rows)}>Check {fmt(count('error'))} again</button>}
      </div>
      <table>
        <thead>
          <tr>
            <th className="check" />
            <th>#</th>
            <th>In your file</th>
            <th>On Spotify</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(page * PAGE, (page + 1) * PAGE).map((r) => {
            const uri = isSelectable(r) ? r.entry.uri : null
            const on = uri !== null && selected.has(uri)
            return (
              <tr key={r.entry.row} className={on ? 'selected' : ''} onClick={() => uri && toggle(uri)}>
                <td className="check">
                  <input
                    type="checkbox"
                    aria-label={`Import row ${r.entry.row}`}
                    checked={on}
                    disabled={!uri}
                    onChange={() => uri && toggle(uri)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </td>
                <td className="muted">{r.entry.row}</td>
                <td className="given">{r.entry.given}</td>
                <td>
                  {r.track ? (
                    <>
                      {r.track.name} <span className="muted">{r.track.subtitle}</span>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  {STATUS_LABEL[r.status]}
                  {r.note && <div className="muted">{r.note}</div>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <Pager page={page} pageCount={pageCount} onPage={setPage} />
      <p className="muted">The first song in your file should end up at the top of Liked Songs.</p>
      <div className="controls">
        <button onClick={onBack}>Cancel</button>
        <button onClick={() => void run(selected)} disabled={selected.size === 0}>
          Add {fmt(selected.size)} song(s) to Liked Songs
        </button>
      </div>
    </section>
  )
}

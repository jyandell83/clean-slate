import { useMemo, useRef, useState } from 'react'
import type { Request, RequestOptions } from '../api'
import { CONTENT_TYPES, errorMessage, findStillInLibrary, labelFor, type ContentType, type LibraryItem, type TypeState } from '../library'
import {
  parseBackup,
  planRestore,
  restoreOrder,
  runRestore,
  type ParsedBackup,
  type PlaylistRestore,
  type RestorePlan,
  type RestoreProgress,
  type RestoreResult,
} from '../restore'
import { ItemBrowser } from './ItemBrowser'

interface Props {
  request: Request
  meId: string
  onWait: RequestOptions['onWait']
  /** Called after a restore run so the library lists can be reloaded. */
  onRestored: () => void
  onBack: () => void
}

type Phase =
  | { kind: 'pick' }
  | { kind: 'checking'; done: number; total: number }
  | { kind: 'select' }
  | { kind: 'running'; progress: RestoreProgress | null }
  | { kind: 'done' }

const fmt = (n: number) => n.toLocaleString()

export function RestoreView({ request, meId, onWait, onRestored, onBack }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' })
  const [fileError, setFileError] = useState<string | null>(null)
  const [backup, setBackup] = useState<ParsedBackup | null>(null)
  /** URIs currently in the library; null if the check failed. */
  const [present, setPresent] = useState<Set<string> | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [showPresent, setShowPresent] = useState(false)
  const [result, setResult] = useState<RestoreResult | null>(null)
  const abort = useRef<AbortController | null>(null)

  const allItems = useMemo(() => (backup ? CONTENT_TYPES.flatMap(({ type }) => backup.library[type]) : []), [backup])
  const byUri = useMemo(() => new Map(allItems.map((i) => [i.uri, i])), [allItems])

  const loadFile = async (file: File) => {
    setFileError(null)
    let parsed: ParsedBackup
    try {
      parsed = parseBackup(await file.text())
    } catch (e) {
      setFileError(errorMessage(e))
      return
    }
    setBackup(parsed)
    const uris = CONTENT_TYPES.flatMap(({ type }) => parsed.library[type].map((i) => i.uri))
    setPhase({ kind: 'checking', done: 0, total: uris.length })
    try {
      const inLibrary = new Set(
        await findStillInLibrary(request, uris, { onWait }, (done, total) => setPhase({ kind: 'checking', done, total })),
      )
      setPresent(inLibrary)
      setCheckError(null)
      // Preselect what's missing; never preselect something already in the library.
      setSelected(new Set(uris.filter((u) => !inLibrary.has(u))))
    } catch (e) {
      setPresent(null)
      setCheckError(errorMessage(e))
      setSelected(new Set())
      setShowPresent(true)
    }
    setPhase({ kind: 'select' })
  }

  const run = async (plan: RestorePlan) => {
    const ac = new AbortController()
    abort.current = ac
    setPhase({ kind: 'running', progress: null })
    const res = await runRestore(request, plan, (progress) => setPhase({ kind: 'running', progress }), {
      signal: ac.signal,
      onWait,
    })
    abort.current = null
    setResult(res)
    setPhase({ kind: 'done' })
    onRestored()
  }

  const retryPlan = (res: RestoreResult): RestorePlan => {
    const failed = new Set([...res.save.failed.map((f) => f.uri), ...res.save.notAttempted])
    const save = CONTENT_TYPES.flatMap(({ type }) =>
      restoreOrder(allItems.filter((i) => i.type === type && failed.has(i.uri))),
    )
    return { save, recreate: res.playlists.filter((p) => !p.done) }
  }

  if (phase.kind === 'pick' || !backup) {
    return (
      <section>
        <h2>Restore from backup</h2>
        <p>Choose a backup file downloaded by this app.</p>
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void loadFile(file)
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
        <h2>Checking your current library…</h2>
        <progress max={phase.total} value={phase.done} />
        <p className="muted">
          {fmt(phase.done)} of {fmt(phase.total)} items checked
        </p>
      </section>
    )
  }

  if (phase.kind === 'running') {
    const p = phase.progress
    return (
      <section>
        <h2>Restoring…</h2>
        {p?.stage === 'saving' && p.save && (
          <>
            <progress max={p.save.total} value={p.save.done} />
            <p>
              Saving {labelFor(p.save.type).toLowerCase()}: {fmt(p.save.done)} of {fmt(p.save.total)}
            </p>
          </>
        )}
        {p?.stage === 'playlists' && p.playlist && (
          <>
            <progress max={Math.max(1, p.playlist.total)} value={p.playlist.added} />
            <p>
              Rebuilding “{p.playlist.source.name}”: {fmt(p.playlist.added)} of {fmt(p.playlist.total)} items
            </p>
          </>
        )}
        <button onClick={() => abort.current?.abort()}>Stop after current step</button>
      </section>
    )
  }

  if (phase.kind === 'done' && result) {
    const saved = result.save.done.length
    const failedSaves = [...result.save.failed, ...result.save.notAttempted.map((uri) => ({ uri, error: 'Not attempted' }))]
    const failedPlaylists = result.playlists.filter((p) => !p.done)
    return (
      <section>
        <h2>Restore finished</h2>
        <p className="ok">Re-saved {fmt(saved)} item(s).</p>
        {result.stoppedReason && <p className="warning">Stopped early: {result.stoppedReason}</p>}
        {failedSaves.length > 0 && (
          <details open>
            <summary className="error">{fmt(failedSaves.length)} item(s) not restored</summary>
            <ul className="scroll">
              {failedSaves.map((f) => (
                <li key={f.uri}>
                  {byUri.get(f.uri)?.name ?? f.uri}: <span className="muted">{f.error}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {result.playlists.length > 0 && (
          <>
            <h3>Playlists</h3>
            <ul>
              {result.playlists.map((p) => (
                <PlaylistOutcome key={p.source.uri} p={p} />
              ))}
            </ul>
          </>
        )}
        <div className="controls">
          <button onClick={onBack}>Back to library</button>
          {(failedSaves.length > 0 || failedPlaylists.length > 0) && (
            <button onClick={() => void run(retryPlan(result))}>Retry what didn't finish</button>
          )}
        </div>
      </section>
    )
  }

  // phase.kind === 'select'
  const selectedItems = allItems.filter((i) => selected.has(i.uri))
  const plan = planRestore(selectedItems, backup)
  const differentAccount = backup.user.id !== null && backup.user.id !== meId
  const noContents = plan.recreate.filter((p) => !p.contents)
  const incomplete = plan.recreate.filter((p) => p.contents && !p.contents.complete)
  const skippedRows = plan.recreate.reduce((n, p) => n + p.skipped.length, 0)
  const duplicateRisk = plan.recreate.filter((p) => present?.has(p.source.uri))
  const sections = Object.fromEntries(
    CONTENT_TYPES.map(({ type }): [ContentType, TypeState] => {
      const items = backup.library[type].filter((i) => showPresent || !present?.has(i.uri))
      return [type, { status: 'loaded', items, loaded: items.length, total: items.length }]
    }),
  ) as Record<ContentType, TypeState>

  return (
    <section>
      <h2>Restore from backup</h2>
      <p className="muted">
        Backup from {backup.exportedAt ? new Date(backup.exportedAt).toLocaleString() : 'an unknown date'}
        {backup.user.displayName || backup.user.id ? ` · account ${backup.user.displayName ?? backup.user.id}` : ''}
        {backup.invalidRows > 0 && ` · ${fmt(backup.invalidRows)} unreadable row(s) ignored`}
      </p>
      {differentAccount && (
        <p className="warning">This backup was made from a different Spotify account. Items will be restored to yours.</p>
      )}
      {checkError ? (
        <p className="warning">
          Couldn't check which items are already in your library ({checkError}). Nothing is preselected.
        </p>
      ) : (
        <label className="controls">
          <input type="checkbox" checked={showPresent} onChange={(e) => setShowPresent(e.target.checked)} /> Also
          show items already in your library
        </label>
      )}

      <ItemBrowser
        sections={sections}
        selected={selected}
        setSelected={setSelected}
        tag={(item: LibraryItem) =>
          present === null ? null : present.has(item.uri) ? (
            <span className="tag muted">in library</span>
          ) : (
            <span className="tag">missing</span>
          )
        }
      />

      <h3>What will happen</h3>
      <ul>
        {CONTENT_TYPES.map(({ type, label }) => {
          const n = plan.save.filter((i) => i.type === type).length
          if (n === 0) return null
          return (
            <li key={type}>
              {type === 'playlist' ? `Re-follow ${fmt(n)} playlist(s) by others` : `Re-save ${fmt(n)} ${label.toLowerCase()}`}
            </li>
          )
        })}
        {plan.recreate.length > 0 && (
          <li>
            Recreate {fmt(plan.recreate.length)} playlist(s) you owned, with their items in the original order
          </li>
        )}
      </ul>
      <ul className="muted">
        <li>Re-saved items get today's date as their “date added”. Spotify doesn't allow setting the original date.</li>
        {plan.recreate.length > 0 && (
          <li>
            Recreated playlists are new playlists: new link, no followers, no custom cover image. To get a deleted
            playlist back as the original, try <strong>Recover playlists</strong> in your account at{' '}
            <a href="https://www.spotify.com/account/recover-playlists/" target="_blank" rel="noreferrer">
              spotify.com
            </a>{' '}
            first.
          </li>
        )}
        {skippedRows > 0 && (
          <li>{fmt(skippedRows)} playlist row(s) are local files or unavailable and can't be re-added.</li>
        )}
        {plan.save.some((i) => i.type === 'playlist') && (
          <li>Re-following only works if the owner hasn't deleted or made the playlist private.</li>
        )}
      </ul>
      {noContents.length > 0 && (
        <p className="warning">
          The backup has no contents for {noContents.map((p) => `“${p.source.name}”`).join(', ')}. These will fail.
        </p>
      )}
      {incomplete.length > 0 && (
        <p className="warning">
          The backup of {incomplete.map((p) => `“${p.source.name}”`).join(', ')} may be incomplete. Whatever was saved
          will be restored.
        </p>
      )}
      {duplicateRisk.length > 0 && (
        <p className="warning">
          {duplicateRisk.map((p) => `“${p.source.name}”`).join(', ')} still exist in your library. Restoring will
          create a second copy.
        </p>
      )}

      <div className="controls">
        <button onClick={onBack}>Cancel</button>
        <button onClick={() => void run(plan)} disabled={selectedItems.length === 0}>
          Restore {fmt(selectedItems.length)} item(s)
        </button>
      </div>
    </section>
  )
}

function PlaylistOutcome({ p }: { p: PlaylistRestore }) {
  const link = p.newPlaylistId ? `https://open.spotify.com/playlist/${p.newPlaylistId}` : null
  return (
    <li>
      <strong>{p.source.name}</strong>:{' '}
      {p.done ? (
        <span className="ok">recreated with {fmt(p.added)} item(s)</span>
      ) : (
        <span className="error">
          {p.newPlaylistId ? `stopped at ${fmt(p.added)} of ${fmt(p.total)} items` : 'not created'}
          {p.error && `: ${p.error}`}
        </span>
      )}
      {p.skipped.length > 0 && <span className="muted"> ({fmt(p.skipped.length)} local/unavailable skipped)</span>}
      {link && (
        <>
          {' '}
          <a href={link} target="_blank" rel="noreferrer">
            Open
          </a>
        </>
      )}
    </li>
  )
}

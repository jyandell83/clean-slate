import { labelFor, type LibraryItem, type RemovalProgress, type RemovalResult } from '../library'

export interface RemovalState {
  items: LibraryItem[]
  phase: 'removing' | 'verifying' | 'done'
  progress: RemovalProgress | null
  result?: RemovalResult
  /** Removed per the API but still reported by /me/library/contains. */
  stillPresent?: string[]
  verifyError?: string
}

interface Props {
  state: RemovalState
  notice: string | null
  onStop: () => void
  onRetry: () => void
  onBack: () => void
}

export function RemovalView({ state, notice, onStop, onRetry, onBack }: Props) {
  const { phase, progress, result, items } = state
  const names = new Map(items.map((i) => [i.uri, i.name]))
  const nameOf = (uri: string) => names.get(uri) ?? uri

  if (phase !== 'done' || !result) {
    return (
      <section>
        <h2>{phase === 'verifying' ? 'Verifying…' : 'Removing…'}</h2>
        <progress max={items.length} value={progress?.done ?? 0} />
        {progress && phase === 'removing' && (
          <p>
            Batch {progress.batch} of {progress.batches} ({labelFor(progress.type)}): {progress.done.toLocaleString()}{' '}
            of {progress.total.toLocaleString()} done
          </p>
        )}
        {notice && <p className="warning">{notice}</p>}
        {phase === 'removing' && <button onClick={onStop}>Stop after current batch</button>}
      </section>
    )
  }

  const still = new Set(state.stillPresent ?? [])
  const removed = result.removed.filter((u) => !still.has(u))
  const problems = [
    ...result.failed,
    ...[...still].map((uri) => ({ uri, error: 'Still in library after removal.' })),
  ]
  const remaining = problems.length + result.notAttempted.length

  return (
    <section>
      <h2>Done</h2>
      <p className="ok">Removed {removed.length.toLocaleString()} item(s).</p>
      {state.verifyError && <p className="warning">Couldn't verify the removal: {state.verifyError}</p>}
      {result.stoppedReason && (
        <p className="warning">
          Stopped early: {result.stoppedReason} {result.notAttempted.length.toLocaleString()} item(s) were not attempted.
        </p>
      )}
      {problems.length > 0 && (
        <details open>
          <summary className="error">{problems.length.toLocaleString()} item(s) failed</summary>
          <ul className="scroll">
            {problems.map((p) => (
              <li key={p.uri}>
                {nameOf(p.uri)}: <span className="muted">{p.error}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="controls">
        <button onClick={onBack}>Back to library</button>
        {remaining > 0 && (
          <button className="danger" onClick={onRetry}>
            Review {remaining.toLocaleString()} remaining…
          </button>
        )}
      </div>
    </section>
  )
}

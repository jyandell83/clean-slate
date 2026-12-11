import { useState } from 'react'
import type { BackupProgress } from '../backup'
import { errorMessage } from '../library'

interface Props {
  /** Builds and downloads the backup; resolves with the file name. */
  onBackup: (onProgress: (p: BackupProgress) => void) => Promise<string>
  disabled?: boolean
  label?: string
}

export function BackupPanel({ onBackup, disabled, label = 'Download JSON backup' }: Props) {
  const [progress, setProgress] = useState<BackupProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      setSaved(await onBackup(setProgress))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <div className="backup-panel">
      <button onClick={run} disabled={disabled || busy}>
        {busy ? 'Building backup…' : label}
      </button>
      {busy && progress && progress.total > 0 && (
        <span className="muted">
          {' '}
          Reading playlist contents {progress.done}/{progress.total}
          {progress.current && `: ${progress.current}`}
        </span>
      )}
      {saved && <span className="ok"> Saved {saved}</span>}
      {error && <p className="error">Backup failed: {error}</p>}
    </div>
  )
}

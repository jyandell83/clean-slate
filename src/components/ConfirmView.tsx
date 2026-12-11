import { useState } from 'react'
import { checkCoverage, type BackupCoverage, type BackupProgress } from '../backup'
import { CONTENT_TYPES, type LibraryItem } from '../library'
import { BackupPanel } from './BackupPanel'

interface Props {
  items: LibraryItem[]
  coverage: BackupCoverage | null
  allLoaded: boolean
  onBackup: (onProgress: (p: BackupProgress) => void) => Promise<string>
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmView({ items, coverage, allLoaded, onBackup, onConfirm, onCancel }: Props) {
  const [acknowledged, setAcknowledged] = useState(false)
  const { missing, playlistProblems } = checkCoverage(coverage, items)
  const backedUp = missing.length === 0
  const canRemove = items.length > 0 && backedUp && (playlistProblems.length === 0 || acknowledged)
  const ownedPlaylists = items.filter((i) => i.playlist?.ownedByMe)
  const otherPlaylists = items.filter((i) => i.playlist && !i.playlist.ownedByMe)
  const names = new Map(items.map((i) => [i.uri, i.name]))
  const nameOf = (uri: string) => names.get(uri) ?? uri

  return (
    <section className="confirm">
      <h2>Review removal</h2>
      <p>
        These {items.length.toLocaleString()} items will be removed from your Spotify library. This tool has no undo;
        the backup is the only way to restore them.
      </p>

      {CONTENT_TYPES.map(({ type, label }) => {
        const group = items.filter((i) => i.type === type)
        if (group.length === 0) return null
        return (
          <details key={type}>
            <summary>
              {label}: {group.length.toLocaleString()}
            </summary>
            <ul className="scroll">
              {group.map((i) => (
                <li key={i.uri}>
                  {i.name} <span className="muted">{i.subtitle}</span>
                </li>
              ))}
            </ul>
          </details>
        )
      })}

      {ownedPlaylists.length > 0 && (
        <p className="warning">
          {ownedPlaylists.length} playlist(s) are owned by you. Removing them from your library deletes them. Their
          tracks, in order, are saved in the backup.
        </p>
      )}
      {otherPlaylists.length > 0 && (
        <p className="muted">You will unfollow {otherPlaylists.length} playlist(s) owned by others.</p>
      )}

      <h3>1. Back up</h3>
      {!allLoaded && <p className="warning">Some library sections haven't finished loading or failed to load.</p>}
      <BackupPanel onBackup={onBackup} disabled={!allLoaded} />
      {coverage && backedUp && <p className="ok">Backup {coverage.fileName} includes every selected item.</p>}
      {coverage && !backedUp && (
        <p className="warning">
          The latest backup is missing {missing.length} selected item(s). Download a new backup.
        </p>
      )}
      {backedUp && playlistProblems.length > 0 && (
        <div className="warning">
          <p>The backup doesn't fully cover the contents of these playlists:</p>
          <ul>
            {playlistProblems.map((p) => (
              <li key={p.uri}>
                {nameOf(p.uri)}: {p.reason}
              </li>
            ))}
          </ul>
          <label>
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> Remove
            them anyway. I accept their contents may not be recoverable from this backup.
          </label>
        </div>
      )}

      <h3>2. Remove</h3>
      <div className="controls">
        <button onClick={onCancel}>Back</button>
        <button className="danger" onClick={onConfirm} disabled={!canRemove}>
          Remove {items.length.toLocaleString()} items
        </button>
      </div>
    </section>
  )
}

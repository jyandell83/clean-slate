import type { BackupProgress } from '../backup'
import type { ContentType, TypeState } from '../library'
import { BackupPanel } from './BackupPanel'
import { ItemBrowser } from './ItemBrowser'

interface Props {
  library: Record<ContentType, TypeState>
  selected: Set<string>
  setSelected: (update: (prev: Set<string>) => Set<string>) => void
  onReload: (type: ContentType) => void
  onReview: () => void
  onBackup: (onProgress: (p: BackupProgress) => void) => Promise<string>
  allLoaded: boolean
}

export function LibraryView({ library, selected, setSelected, onReload, onReview, onBackup, allLoaded }: Props) {
  return (
    <>
      <ItemBrowser sections={library} selected={selected} setSelected={setSelected} onReload={onReload} />
      <footer className="bar">
        <strong>{selected.size.toLocaleString()} selected</strong>
        <button onClick={() => setSelected(() => new Set())} disabled={selected.size === 0}>
          Clear all
        </button>
        <BackupPanel onBackup={onBackup} disabled={!allLoaded} label="Download backup" />
        <span className="spacer" />
        <button className="danger" onClick={onReview} disabled={selected.size === 0}>
          Review removal…
        </button>
      </footer>
    </>
  )
}

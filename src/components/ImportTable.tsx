import { useState } from 'react'
import { isSelectable, type ImportRow, type RowStatus } from '../import/resolve'
import { describeTrack } from '../import/track'
import { Pager } from './Pager'

const PAGE = 100

interface Props {
  rows: ImportRow[]
  statuses: { status: RowStatus; note: string | null }[]
  labels: Record<RowStatus, string>
  /** Selected row numbers. */
  selected: Set<number>
  onToggle: (row: number) => void
  onPick: (row: number, uri: string) => void
  /** Looks one row up again with a corrected title and artist. */
  onSearch: (row: number, title: string, artist: string) => Promise<void>
}

export function ImportTable({ rows, statuses, labels, selected, onToggle, onPick, onSearch }: Props) {
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<number | null>(null)
  const start = page * PAGE

  return (
    <>
      <table className="import">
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
          {rows.slice(start, start + PAGE).map((r, i) => {
            const { status, note } = statuses[start + i]
            const n = r.entry.row
            const on = isSelectable(status) && selected.has(n)
            return (
              <tr key={n} className={on ? 'selected' : ''}>
                <td className="check">
                  <input
                    type="checkbox"
                    aria-label={`Import row ${n}`}
                    checked={on}
                    disabled={!isSelectable(status)}
                    onChange={() => onToggle(n)}
                  />
                </td>
                <td className="muted">{n}</td>
                <td>{r.entry.given}</td>
                <td>
                  <Match row={r} onPick={(uri) => onPick(n, uri)} />
                  {editing === n ? (
                    <SearchForm
                      row={r}
                      onCancel={() => setEditing(null)}
                      onSearch={async (title, artist) => {
                        await onSearch(n, title, artist)
                        setEditing(null)
                      }}
                    />
                  ) : (
                    <button className="link" aria-label={`Search again for row ${n}`} onClick={() => setEditing(n)}>
                      Search again…
                    </button>
                  )}
                </td>
                <td>
                  {labels[status]}
                  {note && <div className="muted">{note}</div>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <Pager page={page} pageCount={Math.max(1, Math.ceil(rows.length / PAGE))} onPage={setPage} />
    </>
  )
}

/** The matched track, with a menu of other results when there are any. */
function Match({ row, onPick }: { row: ImportRow; onPick: (uri: string) => void }) {
  const { track, candidates } = row
  const others = candidates.length > (track ? 1 : 0)
  return (
    <>
      {track && (
        <div>
          {track.title} <span className="muted">{describeTrack(track)}</span>{' '}
          <a href={`https://open.spotify.com/track/${track.uri.split(':')[2]}`} target="_blank" rel="noreferrer">
            Open
          </a>
        </div>
      )}
      {others && (
        <select
          aria-label={`Version for row ${row.entry.row}`}
          value={track?.uri ?? ''}
          onChange={(e) => onPick(e.target.value)}
        >
          {!track && (
            <option value="" disabled>
              {row.status === 'missing' ? 'Closest results' : 'Pick a version'} ({candidates.length})…
            </option>
          )}
          {candidates.map((c) => (
            <option key={c.track.uri} value={c.track.uri}>
              {c.track.title} · {describeTrack(c.track)}
            </option>
          ))}
        </select>
      )}
    </>
  )
}

interface SearchFormProps {
  row: ImportRow
  onSearch: (title: string, artist: string) => Promise<void>
  onCancel: () => void
}

function SearchForm({ row, onSearch, onCancel }: SearchFormProps) {
  const [title, setTitle] = useState(row.entry.title ?? '')
  const [artist, setArtist] = useState(row.entry.artist ?? '')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="controls"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        void onSearch(title.trim(), artist.trim())
      }}
    >
      <input aria-label="Title" placeholder="Title" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
      <input aria-label="Artist" placeholder="Artist" value={artist} onChange={(e) => setArtist(e.target.value)} />
      <button type="submit" disabled={busy || !title.trim()}>
        {busy ? 'Searching…' : 'Search'}
      </button>
      <button type="button" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
    </form>
  )
}

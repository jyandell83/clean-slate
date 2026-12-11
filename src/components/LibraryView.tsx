import { useState } from 'react'
import type { BackupProgress } from '../backup'
import { EMPTY_FILTER, applyFilter, hasDates, type Filter } from '../filters'
import { CONTENT_TYPES, type ContentType, type LibraryItem, type TypeState } from '../library'
import { BackupPanel } from './BackupPanel'

const PAGE = 100
const fmt = (n: number) => n.toLocaleString()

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
  const [tab, setTab] = useState<ContentType>('track')
  const [filters, setFilters] = useState<Record<ContentType, Filter>>(
    () => Object.fromEntries(CONTENT_TYPES.map(({ type }) => [type, EMPTY_FILTER])) as Record<ContentType, Filter>,
  )
  const [page, setPage] = useState(0)

  const state = library[tab]
  const filter = filters[tab]
  const { items, undatedExcluded } = applyFilter(state.items, filter)
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = items.slice(currentPage * PAGE, (currentPage + 1) * PAGE)
  const selectedInTab = state.items.filter((i) => selected.has(i.uri)).length
  const selectedInFilter = items.filter((i) => selected.has(i.uri)).length
  const datesAvailable = hasDates(state.items)
  const label = CONTENT_TYPES.find((c) => c.type === tab)!.label

  const updateFilter = (patch: Partial<Filter>) => {
    setFilters((prev) => ({ ...prev, [tab]: { ...prev[tab], ...patch } }))
    setPage(0)
  }
  const selectMany = (list: LibraryItem[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      for (const i of list) {
        if (on) next.add(i.uri)
        else next.delete(i.uri)
      }
      return next
    })
  const toggle = (uri: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(uri)) next.delete(uri)
      else next.add(uri)
      return next
    })

  return (
    <>
      <nav className="tabs">
        {CONTENT_TYPES.map(({ type, label }) => {
          const s = library[type]
          const count = s.items.filter((i) => selected.has(i.uri)).length
          return (
            <button
              key={type}
              className={type === tab ? 'active' : ''}
              onClick={() => {
                setTab(type)
                setPage(0)
              }}
            >
              {label}{' '}
              <span className="muted">
                {s.status === 'loading'
                  ? `(${fmt(s.loaded)}${s.total != null ? `/${fmt(s.total)}` : ''}…)`
                  : s.status === 'error'
                    ? '(error)'
                    : `(${fmt(s.items.length)})`}
              </span>
              {count > 0 && <span className="badge">{fmt(count)}</span>}
            </button>
          )
        })}
      </nav>

      {state.status === 'error' && (
        <p className="error">
          Couldn't load {label.toLowerCase()}: {state.error} <button onClick={() => onReload(tab)}>Retry</button>
        </p>
      )}

      <div className="controls">
        <input
          type="search"
          placeholder={`Filter ${label.toLowerCase()}…`}
          value={filter.text}
          onChange={(e) => updateFilter({ text: e.target.value })}
        />
        {tab === 'playlist' && (
          <select value={filter.owner} onChange={(e) => updateFilter({ owner: e.target.value as Filter['owner'] })}>
            <option value="all">All owners</option>
            <option value="mine">Owned by me</option>
            <option value="others">Owned by others</option>
          </select>
        )}
        {datesAvailable ? (
          <span>
            Added (UTC) from{' '}
            <input type="date" value={filter.addedFrom} onChange={(e) => updateFilter({ addedFrom: e.target.value })} />{' '}
            to <input type="date" value={filter.addedTo} onChange={(e) => updateFilter({ addedTo: e.target.value })} />
          </span>
        ) : (
          state.status === 'loaded' &&
          state.items.length > 0 && <span className="muted">Spotify gives no date added for {label.toLowerCase()}.</span>
        )}
      </div>
      {undatedExcluded > 0 && (
        <p className="muted">
          {fmt(undatedExcluded)} item(s) have no date added and are hidden by the date filter.
        </p>
      )}

      <div className="controls">
        <button onClick={() => selectMany(items, true)} disabled={items.length === 0}>
          Select {fmt(items.length)} shown
        </button>
        <button onClick={() => selectMany(items, false)} disabled={selectedInFilter === 0}>
          Deselect {fmt(selectedInFilter)} shown
        </button>
        <button onClick={() => selectMany(state.items, false)} disabled={selectedInTab === 0}>
          Clear {label.toLowerCase()} selection
        </button>
        <button onClick={() => onReload(tab)} disabled={state.status === 'loading'}>
          Reload
        </button>
      </div>

      <table>
        <thead>
          <tr>
            <th className="check" />
            <th>Name</th>
            <th />
            <th className="date">Added</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((item) => (
            <tr key={item.uri} onClick={() => toggle(item.uri)} className={selected.has(item.uri) ? 'selected' : ''}>
              <td className="check">
                <input type="checkbox" checked={selected.has(item.uri)} onChange={() => toggle(item.uri)} onClick={(e) => e.stopPropagation()} />
              </td>
              <td>
                {item.name}
                {item.playlist?.ownedByMe && <span className="tag">yours</span>}
              </td>
              <td className="muted">{item.subtitle}</td>
              <td className="date muted">{item.addedAt ? item.addedAt.slice(0, 10) : '—'}</td>
            </tr>
          ))}
          {visible.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                {state.status === 'loading' ? 'Loading…' : 'Nothing to show.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {pageCount > 1 && (
        <div className="controls">
          <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
            ‹ Prev
          </button>
          <span>
            Page {currentPage + 1} of {pageCount}
          </span>
          <button disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
            Next ›
          </button>
        </div>
      )}

      <footer className="bar">
        <strong>{fmt(selected.size)} selected</strong>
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

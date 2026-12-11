import type { LibraryItem } from './library'

export interface Filter {
  text: string
  /** Inclusive YYYY-MM-DD bounds, compared against the UTC date of addedAt. */
  addedFrom: string
  addedTo: string
  /** Playlists only. */
  owner: 'all' | 'mine' | 'others'
}

export const EMPTY_FILTER: Filter = { text: '', addedFrom: '', addedTo: '', owner: 'all' }

export interface FilterResult {
  items: LibraryItem[]
  /** Items excluded only because they have no addedAt while a date bound is set. */
  undatedExcluded: number
}

export function hasDates(items: LibraryItem[]): boolean {
  return items.some((i) => i.addedAt !== null)
}

export function applyFilter(items: LibraryItem[], f: Filter): FilterResult {
  const text = f.text.trim().toLowerCase()
  const dated = f.addedFrom !== '' || f.addedTo !== ''
  let undatedExcluded = 0
  const out = items.filter((item) => {
    if (text && !`${item.name} ${item.subtitle}`.toLowerCase().includes(text)) return false
    if (f.owner !== 'all' && item.playlist) {
      if ((f.owner === 'mine') !== item.playlist.ownedByMe) return false
    }
    if (dated) {
      if (item.addedAt === null) {
        undatedExcluded++
        return false
      }
      const day = new Date(item.addedAt).toISOString().slice(0, 10)
      if (f.addedFrom && day < f.addedFrom) return false
      if (f.addedTo && day > f.addedTo) return false
    }
    return true
  })
  return { items: out, undatedExcluded }
}

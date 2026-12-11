import { describe, expect, it } from 'vitest'
import { EMPTY_FILTER, applyFilter, hasDates } from '../filters'
import type { LibraryItem } from '../library'

const mk = (name: string, addedAt: string | null): LibraryItem => ({
  uri: `spotify:track:${name}`,
  type: 'track',
  name,
  subtitle: '',
  addedAt,
})
const items = [mk('old', '2015-06-01T10:00:00Z'), mk('new', '2023-01-01T00:00:00Z'), mk('undated', null)]

describe('applyFilter', () => {
  it('keeps undated items when no date bound is set', () => {
    expect(applyFilter(items, EMPTY_FILTER).items).toHaveLength(3)
  })

  it('applies inclusive date bounds and counts undated exclusions', () => {
    const r = applyFilter(items, { ...EMPTY_FILTER, addedFrom: '2015-06-01', addedTo: '2020-12-31' })
    expect(r.items.map((i) => i.name)).toEqual(['old'])
    expect(r.undatedExcluded).toBe(1)
  })

  it('matches text against name and subtitle', () => {
    expect(applyFilter(items, { ...EMPTY_FILTER, text: 'NEW' }).items.map((i) => i.name)).toEqual(['new'])
  })

  it('hasDates is false when no item carries a date', () => {
    expect(hasDates([mk('a', null)])).toBe(false)
    expect(hasDates(items)).toBe(true)
  })
})

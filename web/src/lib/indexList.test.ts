import { describe, expect, it } from 'vitest'
import { row, rows } from '../test/fakeApi'
import { applyViewChange, DEFAULT_VIEW, filterIndices, paginate, sortIndices, viewScope, type ListView } from './indexList'

const names = (list: { name: string }[]) => list.map((index) => index.name)

describe('filtering and pagination', () => {
  const all = rows('a-', 237)

  it('searches every index before paginating', () => {
    let view: ListView = DEFAULT_VIEW
    expect(names(paginate(all, view, 'a').rows)).toHaveLength(25)
    view = applyViewChange(view, { type: 'page', page: 7 }, 'a')
    expect(paginate(all, view, 'a').rows[0]?.name).toBe('a-150')

    view = applyViewChange(view, { type: 'filter', filter: '^a-23[0-6]$' }, 'a')
    const page = paginate(all, view, 'a')
    expect(names(page.rows)).toEqual(['a-230', 'a-231', 'a-232', 'a-233', 'a-234', 'a-235', 'a-236'])
    expect(page.page).toBe(1)

    view = applyViewChange(view, { type: 'filter', filter: 'absent' }, 'a')
    expect(paginate(all, view, 'a')).toMatchObject({ rows: [], start: 0, end: 0, page: 1, pages: 1 })
  })

  it('treats an incomplete regular expression as no filter', () => {
    expect(filterIndices(all, '[a-')).toHaveLength(237)
  })

  it('clamps the page when the list shrinks and restarts on another cluster', () => {
    const view = applyViewChange(DEFAULT_VIEW, { type: 'page', page: 8 }, 'a')
    expect(paginate(all, view, 'a').page).toBe(8)
    expect(paginate(all.slice(0, 30), view, 'a')).toMatchObject({ page: 2, start: 26, end: 30 })
    expect(paginate(all, view, 'another-cluster').page).toBe(1)
    expect(view.scope).toBe(viewScope('', 'a'))
  })

  it('restarts at page 1 when the order or page size changes', () => {
    const paged = applyViewChange(DEFAULT_VIEW, { type: 'page', page: 3 }, 'a')
    expect(applyViewChange(paged, { type: 'size', size: 10 }, 'a').page).toBe(1)
    expect(applyViewChange(paged, { type: 'direction', direction: 'desc' }, 'a').page).toBe(1)
    const sorted = applyViewChange(paged, { type: 'sort', sort: 'size' }, 'a')
    expect(sorted).toMatchObject({ page: 1, sort: 'size', direction: 'desc' })
    expect(applyViewChange(sorted, { type: 'sort', sort: 'name' }, 'a').direction).toBe('asc')
  })
})

describe('sorting', () => {
  it('sorts all filtered rows before paging without changing the source list', () => {
    const list = rows('a-', 237).map((index, i) => ({
      ...index,
      created_at: 1_700_000_000_000 + i * 1000,
      size_bytes: i * 1024,
      status: i % 2 ? 'close' : 'open',
    }))
    let view = applyViewChange(DEFAULT_VIEW, { type: 'filter', filter: '^a-1' }, 'a')
    view = applyViewChange(view, { type: 'sort', sort: 'created' }, 'a')
    expect(paginate(list, view, 'a').rows[0]?.name).toBe('a-199')
    view = applyViewChange(view, { type: 'page', page: 2 }, 'a')
    expect(paginate(list, view, 'a').rows[0]?.name).toBe('a-174')
    view = applyViewChange(view, { type: 'direction', direction: 'asc' }, 'a')
    expect(paginate(list, view, 'a').rows[0]?.name).toBe('a-100')
    view = applyViewChange(view, { type: 'sort', sort: 'status' }, 'a')
    expect(names(paginate(list, view, 'a').rows.slice(0, 3))).toEqual(['a-100', 'a-102', 'a-104'])
    view = applyViewChange(view, { type: 'direction', direction: 'desc' }, 'a')
    expect(names(paginate(list, view, 'a').rows.slice(0, 3))).toEqual(['a-101', 'a-103', 'a-105'])
    expect(list[0]?.name).toBe('a-000')
  })

  it('orders numeric metrics with natural name ties and unknown values last in both directions', () => {
    const list = [
      row('index-10', { size_bytes: 10, created_at: 10, status: 'close' }),
      row('index-2', { size_bytes: 10, created_at: 10, status: 'close' }),
      row('zero', { size_bytes: 0, created_at: 0, status: 'open' }),
      row('hundred', { size_bytes: 100, created_at: 100, status: 'open' }),
      row('missing', { size_bytes: null, created_at: null, status: '' }),
      row('unavailable', { size_bytes: Number.NaN, created_at: -1, status: 'unknown' }),
    ]
    for (const field of ['created', 'size'] as const) {
      expect(names(sortIndices(list, field, 'desc'))).toEqual(['hundred', 'index-2', 'index-10', 'zero', 'missing', 'unavailable'])
      expect(names(sortIndices(list, field, 'asc'))).toEqual(['zero', 'index-2', 'index-10', 'hundred', 'missing', 'unavailable'])
    }
    expect(names(sortIndices(list, 'status', 'asc'))).toEqual(['hundred', 'zero', 'index-2', 'index-10', 'missing', 'unavailable'])
    expect(names(sortIndices(list, 'status', 'desc'))).toEqual(['index-2', 'index-10', 'hundred', 'zero', 'missing', 'unavailable'])
  })
})

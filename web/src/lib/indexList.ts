import type { IndexRow } from '../api/types'

export type SortField = 'name' | 'created' | 'status' | 'size'
export type SortDirection = 'asc' | 'desc'
export const PAGE_SIZES = [10, 25, 50, 100] as const
export type PageSize = (typeof PAGE_SIZES)[number]

/** How one index list is browsed. Lists keep their own view across refreshes. */
export interface ListView {
  filter: string
  page: number
  size: PageSize
  sort: SortField
  direction: SortDirection
  /** Cluster and filter the page belongs to; a different one restarts at page 1. */
  scope: string
}

export const DEFAULT_VIEW: ListView = {
  filter: '',
  page: 1,
  size: 25,
  sort: 'name',
  direction: 'asc',
  scope: '',
}

export function viewScope(filter: string, cluster: string | undefined): string {
  return `${cluster ?? ''}\u0000${filter}`
}

/** Case-insensitive regular expression match on the index name. An invalid
 * pattern matches everything, so typing a partial expression never empties the list. */
export function filterIndices(list: readonly IndexRow[], pattern: string): IndexRow[] {
  if (!pattern) return [...list]
  let re: RegExp
  try {
    re = new RegExp(pattern, 'i')
  } catch {
    return [...list]
  }
  return list.filter((index) => re.test(index.name))
}

export function compareNames(a: IndexRow, b: IndexRow): number {
  return (
    a.name.localeCompare(b.name, undefined, { numeric: true }) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  )
}

function metric(index: IndexRow, field: Exclude<SortField, 'name'>): number | null {
  if (field === 'status') {
    if (index.status === 'open') return 0
    return index.status === 'close' || index.status === 'closed' ? 1 : null
  }
  const value = field === 'created' ? index.created_at : index.size_bytes
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Sorts a copy. Unknown metrics always come last, in either direction, and
 * ties fall back to a natural name order so the result is stable. */
export function sortIndices(
  list: readonly IndexRow[],
  field: SortField,
  direction: SortDirection,
): IndexRow[] {
  return [...list].sort((a, b) => {
    let order: number
    if (field === 'name') {
      order = compareNames(a, b)
    } else {
      const av = metric(a, field)
      const bv = metric(b, field)
      if (av === null || bv === null) {
        if (av === bv) return compareNames(a, b)
        return av === null ? 1 : -1
      }
      order = av - bv
    }
    return (direction === 'desc' ? -order : order) || compareNames(a, b)
  })
}

export interface Page {
  /** Every index that matches the filter, sorted. Bulk selection uses these. */
  matches: IndexRow[]
  rows: IndexRow[]
  page: number
  pages: number
  /** 1-based positions of the first and last visible rows; 0 when empty. */
  start: number
  end: number
}

export function paginate(list: readonly IndexRow[], view: ListView, cluster: string | undefined): Page {
  const matches = sortIndices(filterIndices(list, view.filter), view.sort, view.direction)
  const pages = Math.max(1, Math.ceil(matches.length / view.size))
  const requested = view.scope === viewScope(view.filter, cluster) ? view.page : 1
  const page = Math.min(Math.max(1, requested), pages)
  const offset = (page - 1) * view.size
  return {
    matches,
    rows: matches.slice(offset, offset + view.size),
    page,
    pages,
    start: matches.length ? offset + 1 : 0,
    end: Math.min(offset + view.size, matches.length),
  }
}

/** Changing the sort field restarts at page 1 with the field's natural order. */
export function withSort(view: ListView, sort: SortField): ListView {
  return { ...view, sort, direction: sort === 'created' || sort === 'size' ? 'desc' : 'asc', page: 1 }
}

export type ViewChange =
  | { type: 'filter'; filter: string }
  | { type: 'page'; page: number }
  | { type: 'size'; size: PageSize }
  | { type: 'sort'; sort: SortField }
  | { type: 'direction'; direction: SortDirection }

/** Applies a user change. Anything that reorders or refilters the list restarts at page 1. */
export function applyViewChange(view: ListView, change: ViewChange, cluster: string | undefined): ListView {
  switch (change.type) {
    case 'filter':
      return { ...view, filter: change.filter, page: 1, scope: viewScope(change.filter, cluster) }
    case 'page':
      return { ...view, page: change.page, scope: viewScope(view.filter, cluster) }
    case 'size':
      return { ...view, size: change.size, page: 1 }
    case 'sort':
      return withSort(view, change.sort)
    case 'direction':
      return { ...view, direction: change.direction, page: 1 }
  }
}

import { useState, type ReactNode } from 'react'
import type { IndexRow } from '../api/types'
import { formatCount, formatCreated } from '../lib/format'
import { PAGE_SIZES, type ListView, type Page, type PageSize, type SortDirection, type SortField, type ViewChange } from '../lib/indexList'
import { Select, TextInput } from './ui/primitives'
import styles from './IndexTable.module.css'

const SORT_LABELS: Record<SortField, string> = {
  name: 'Name',
  created: 'Date created',
  status: 'Open / closed',
  size: 'Size',
}

const DIRECTION_LABELS: Record<SortField, [asc: string, desc: string]> = {
  name: ['A–Z', 'Z–A'],
  created: ['Oldest first', 'Newest first'],
  status: ['Open first', 'Closed first'],
  size: ['Smallest first', 'Largest first'],
}

interface PagerProps {
  label: string
  view: ListView
  page: Page
  onChange: (change: ViewChange) => void
}

export function Pager({ label, view, page, onChange }: PagerProps) {
  const [asc, desc] = DIRECTION_LABELS[view.sort]
  const go = (target: number) => {
    onChange({ type: 'page', page: Math.min(Math.max(1, target), page.pages) })
  }
  return (
    <div className={styles.pager} role="group" aria-label={`${label} pagination`}>
      <span className={styles.range}>
        {page.start}–{page.end} of {page.matches.length}
      </span>
      <div className={styles.group}>
        Sort by
        <Select
          aria-label={`${label} sort by`}
          value={view.sort}
          onChange={(event) => {
            onChange({ type: 'sort', sort: event.target.value as SortField })
          }}
        >
          {(Object.keys(SORT_LABELS) as SortField[]).map((field) => (
            <option key={field} value={field}>
              {SORT_LABELS[field]}
            </option>
          ))}
        </Select>
        <Select
          aria-label={`${label} sort order`}
          value={view.direction}
          onChange={(event) => {
            onChange({ type: 'direction', direction: event.target.value as SortDirection })
          }}
        >
          <option value="asc">{asc}</option>
          <option value="desc">{desc}</option>
        </Select>
      </div>
      <label className={styles.group}>
        Rows
        <Select
          aria-label={`${label} rows per page`}
          value={view.size}
          onChange={(event) => {
            onChange({ type: 'size', size: Number(event.target.value) as PageSize })
          }}
        >
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </Select>
      </label>
      <div className={styles.group}>
        <PageButton label={label} title="First page" disabled={page.page === 1} onClick={() => { go(1) }}>
          «
        </PageButton>
        <PageButton label={label} title="Previous page" disabled={page.page === 1} onClick={() => { go(page.page - 1) }}>
          ‹
        </PageButton>
        <PageNumber key={page.page} label={label} page={page.page} pages={page.pages} onCommit={go} />
        <PageButton label={label} title="Next page" disabled={page.page === page.pages} onClick={() => { go(page.page + 1) }}>
          ›
        </PageButton>
        <PageButton label={label} title="Last page" disabled={page.page === page.pages} onClick={() => { go(page.pages) }}>
          »
        </PageButton>
      </div>
    </div>
  )
}

function PageButton({
  label,
  title,
  disabled,
  onClick,
  children,
}: {
  label: string
  title: string
  disabled: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      className={styles.pageButton}
      aria-label={`${label}: ${title}`}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** Free typing; the page changes on Enter or when the field loses focus. */
function PageNumber({
  label,
  page,
  pages,
  onCommit,
}: {
  label: string
  page: number
  pages: number
  onCommit: (page: number) => void
}) {
  const [text, setText] = useState(String(page))
  const commit = () => {
    const value = Number(text)
    if (Number.isInteger(value)) onCommit(value)
    else setText(String(page))
  }
  return (
    <label className={styles.group}>
      Page
      <TextInput
        className={styles.pageNumber}
        type="number"
        inputMode="numeric"
        min={1}
        max={pages}
        aria-label={`${label} page number`}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
        }}
      />
      <span>of {pages}</span>
    </label>
  )
}

export type Column = 'health' | 'status' | 'docs' | 'size' | 'created' | 'primary' | 'replica'

export const FULL_COLUMNS: readonly Column[] = ['health', 'status', 'docs', 'size', 'created', 'primary', 'replica']
export const PANEL_COLUMNS: readonly Column[] = ['docs', 'size', 'created', 'status']

const COLUMNS: Record<Column, { header: string; numeric?: true; cell: (index: IndexRow) => ReactNode }> = {
  health: {
    header: 'Health',
    cell: (index) => (
      <span className={styles.health} data-health={index.health}>
        {index.health}
      </span>
    ),
  },
  status: {
    header: 'Status',
    cell: (index) =>
      index.status === 'open' ? <span className={styles.open}>open</span> : <span className={styles.closed}>close</span>,
  },
  docs: { header: 'Docs', numeric: true, cell: (index) => formatCount(index.doc_count) },
  size: { header: 'Size', numeric: true, cell: (index) => index.size_human || '—' },
  created: {
    header: 'Created (UTC)',
    cell: (index) => {
      const created = formatCreated(index.created_at)
      return (
        <span className={styles.created} title={created?.iso}>
          {created?.label ?? '—'}
        </span>
      )
    },
  },
  primary: { header: 'Pri', numeric: true, cell: (index) => index.primary },
  replica: { header: 'Rep', numeric: true, cell: (index) => index.replica },
}

interface IndexTableProps {
  label: string
  rows: readonly IndexRow[]
  columns: readonly Column[]
  /** Whether rows can be selected; a string explains why they cannot. */
  selectable: true | string
  selected: ReadonlySet<string>
  onToggle: (name: string) => void
  emptyText: string
  compact?: boolean
}

export function IndexTable({ label, rows, columns, selectable, selected, onToggle, emptyText, compact }: IndexTableProps) {
  if (rows.length === 0) return <div className={styles.empty}>{emptyText}</div>
  const canSelect = selectable === true
  return (
    <div className={styles.scroller} data-compact={compact}>
      <table className={styles.table} aria-label={label} aria-multiselectable={canSelect || undefined}>
        <thead>
          <tr>
            <th scope="col" className={styles.select} aria-label="Selected">
              Sel
            </th>
            <th scope="col">Index</th>
            {columns.map((column) => (
              <th scope="col" key={column} data-numeric={COLUMNS[column].numeric}>
                {COLUMNS[column].header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((index) => {
            const isSelected = canSelect && selected.has(index.name)
            return (
              <tr
                key={index.name}
                aria-selected={canSelect ? isSelected : undefined}
                data-selectable={canSelect}
                title={canSelect ? 'Select source index' : selectable}
                onClick={canSelect ? () => { onToggle(index.name) } : undefined}
              >
                <td className={styles.select}>
                  {canSelect ? (
                    <input
                      type="checkbox"
                      className={styles.check}
                      checked={isSelected}
                      aria-label={`Select ${index.name}`}
                      onClick={(event) => { event.stopPropagation() }}
                      onChange={() => { onToggle(index.name) }}
                    />
                  ) : (
                    '—'
                  )}
                </td>
                <td className={styles.name}>{index.name}</td>
                {columns.map((column) => (
                  <td key={column} data-numeric={COLUMNS[column].numeric}>
                    {COLUMNS[column].cell(index)}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

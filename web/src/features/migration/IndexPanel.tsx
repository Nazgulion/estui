import type { ClusterInfo, IndexRow, Side } from '../../api/types'
import { IndexActionButtons, useIndexActions } from '../../components/IndexActions'
import { IndexTable, PANEL_COLUMNS, Pager } from '../../components/IndexTable'
import { Button, Card, CardHeader, TextInput } from '../../components/ui/primitives'
import { paginate, type ListView, type ViewChange } from '../../lib/indexList'
import styles from './Migration.module.css'

interface Props {
  side: Side
  /** Accessible name, e.g. "Node A indices". */
  label: string
  heading: string
  indices: readonly IndexRow[]
  info: ClusterInfo | null
  view: ListView
  onViewChange: (change: ViewChange) => void
  selected: ReadonlySet<string>
  onSelect: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void
  refresh: () => Promise<void>
}

/** One node's indices. Its selection is what Start copies when this node is
 * the copy source, and what Open, Close and Delete act on either way. */
export function IndexPanel({ side, label, heading, indices, info, view, onViewChange, selected, onSelect, refresh }: Props) {
  const actions = useIndexActions({ side, info, onSelect, refresh })
  const page = paginate(indices, view, info?.cluster_uuid)
  // Only indices still listed count, so a vanished index is never acted on.
  const chosen = indices.filter((index) => selected.has(index.name)).map((index) => index.name)
  const selectMatches = (select: boolean) => {
    onSelect((current) => {
      const next = new Set(current)
      for (const index of page.matches) {
        if (select) next.add(index.name)
        else next.delete(index.name)
      }
      return next
    })
  }
  return (
    <div className={styles.panel}>
      <Card aria-label={label}>
        <CardHeader>
          <span className={styles.panelHeading}>{heading}</span>
          <span className={styles.panelActions} role="group" aria-label={`${label} actions`}>
            <span className={styles.panelCount}>Selected: {chosen.length}</span>
            <IndexActionButtons
              disabled={chosen.length === 0 || !actions.ready}
              onAction={(action) => { actions.request(action, chosen) }}
            />
          </span>
        </CardHeader>
        {actions.notice && <div className={styles.panelNotice}>{actions.notice}</div>}
        <div className={styles.panelTools}>
          <TextInput
            type="search"
            aria-label={`Filter ${label}`}
            placeholder="/regex..."
            value={view.filter}
            onChange={(event) => { onViewChange({ type: 'filter', filter: event.target.value }) }}
          />
          <span className={styles.panelCount}>
            {page.matches.length}/{indices.length}
          </span>
          <Button small variant="secondary" title="Select every matching index across all pages" onClick={() => { selectMatches(true) }}>
            All matches
          </Button>
          <Button small variant="secondary" title="Clear matching selections across all pages" onClick={() => { selectMatches(false) }}>
            Clear matches
          </Button>
        </div>
        <Pager label={label} view={view} page={page} onChange={onViewChange} />
        <IndexTable
          label={label}
          compact
          rows={page.rows}
          columns={PANEL_COLUMNS}
          selectable
          selected={selected}
          onToggle={(name) => {
            onSelect((current) => {
              const next = new Set(current)
              if (!next.delete(name)) next.add(name)
              return next
            })
          }}
          emptyText={indices.length ? 'No matching indices' : 'No indices'}
        />
      </Card>
      {actions.dialog}
    </div>
  )
}

import type { IndexRow } from '../../api/types'
import { IndexTable, PANEL_COLUMNS, Pager } from '../../components/IndexTable'
import { Button, Card, CardHeader, TextInput } from '../../components/ui/primitives'
import { paginate, type ListView, type ViewChange } from '../../lib/indexList'
import styles from './Migration.module.css'

interface Props {
  /** Accessible name, e.g. "Node A indices". */
  label: string
  heading: string
  indices: readonly IndexRow[]
  cluster: string | undefined
  view: ListView
  onViewChange: (change: ViewChange) => void
  /** Only the copy source of the current direction can be selected. */
  isSource: boolean
  selected: ReadonlySet<string>
  onSelect: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void
}

export function IndexPanel({ label, heading, indices, cluster, view, onViewChange, isSource, selected, onSelect }: Props) {
  const page = paginate(indices, view, cluster)
  const selectMatches = (select: boolean) => {
    if (!isSource) return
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
        <CardHeader>{heading}</CardHeader>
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
          <Button small variant="secondary" disabled={!isSource} title="Select every matching index across all pages" onClick={() => { selectMatches(true) }}>
            All matches
          </Button>
          <Button small variant="secondary" disabled={!isSource} title="Clear matching selections across all pages" onClick={() => { selectMatches(false) }}>
            Clear matches
          </Button>
        </div>
        <Pager label={label} view={view} page={page} onChange={onViewChange} />
        <IndexTable
          label={label}
          compact
          rows={page.rows}
          columns={PANEL_COLUMNS}
          selectable={isSource ? true : 'Flip direction to select indices from this cluster'}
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
    </div>
  )
}

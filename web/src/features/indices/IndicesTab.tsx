import type { Side } from '../../api/types'
import { ClusterSummary, ConnectPrompt, NODE_NAMES, NodeSwitch } from '../../components/Connection'
import { IndexActionButtons, useIndexActions } from '../../components/IndexActions'
import { FULL_COLUMNS, IndexTable, Pager } from '../../components/IndexTable'
import { Badge, Button, Card, CardHeader, StatusDot, TextInput } from '../../components/ui/primitives'
import type { Connections } from '../../hooks/useConnections'
import type { ClusterView } from '../../hooks/useDashboard'
import { paginate, type ListView, type ViewChange } from '../../lib/indexList'
import connectionStyles from '../../components/Connection.module.css'
import styles from './IndicesTab.module.css'

interface Props {
  /** The node being browsed, and the cluster it is connected to. */
  side: Side
  onSideChange: (side: Side) => void
  cluster: ClusterView
  connections: Connections
  view: ListView
  onViewChange: (change: ViewChange) => void
  selected: ReadonlySet<string>
  onSelect: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void
  refresh: () => Promise<void>
}

export function IndicesTab({ side, onSideChange, cluster, connections, view, onViewChange, selected, onSelect, refresh }: Props) {
  const actions = useIndexActions({ side, info: cluster.info, onSelect, refresh })
  const name = NODE_NAMES[side]
  const nodeSwitch = <NodeSwitch value={side} onChange={onSideChange} />

  if (!cluster.ok && cluster.indices.length === 0) {
    return (
      <ConnectPrompt side={side} connections={connections}>
        {nodeSwitch}
      </ConnectPrompt>
    )
  }

  const page = paginate(cluster.indices, view, cluster.info?.cluster_uuid)
  const toggle = (index: string) => {
    onSelect((current) => {
      const next = new Set(current)
      if (!next.delete(index)) next.add(index)
      return next
    })
  }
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
    <>
      <form
        className={connectionStyles.row}
        aria-label={`${name} connection`}
        onSubmit={(event) => {
          event.preventDefault()
          void connections.test(side)
        }}
      >
        {nodeSwitch}
        <StatusDot state={connections.dot(side)} label={`${name} connection`} />
        <TextInput
          ref={connections.register(side)}
          className={connectionStyles.host}
          aria-label={`${name} host`}
          placeholder="http://host:9200"
          value={connections.host(side)}
          onChange={(event) => {
            connections.setHost(side, event.target.value)
          }}
        />
        <Button type="submit" small disabled={connections.testing[side]}>
          {connections.testing[side] ? '…' : 'Reconnect'}
        </Button>
        <ClusterSummary info={cluster.info} disk={cluster.disk} meterWidth={80} />
      </form>

      {actions.notice}

      <Card aria-label="Indices">
        <CardHeader>
          <span className={styles.title}>{name} indices</span>
          <TextInput
            className={styles.filter}
            type="search"
            aria-label="Filter indices"
            placeholder="/regex filter..."
            value={view.filter}
            onChange={(event) => {
              onViewChange({ type: 'filter', filter: event.target.value })
            }}
          />
          <Badge aria-label="Matching indices">
            {page.matches.length}/{cluster.indices.length}
          </Badge>
        </CardHeader>
        <Pager label="Indices" view={view} page={page} onChange={onViewChange} />
        <IndexTable
          label="Indices"
          rows={page.rows}
          columns={FULL_COLUMNS}
          selectable
          selected={selected}
          onToggle={toggle}
          emptyText={cluster.indices.length ? 'No matching indices' : 'No indices'}
        />
      </Card>

      <div className={styles.actions}>
        <Button small variant="secondary" title="Select every matching index across all pages" onClick={() => { selectMatches(true) }}>
          All matches
        </Button>
        <Button small variant="secondary" title="Clear matching selections across all pages" onClick={() => { selectMatches(false) }}>
          Clear matches
        </Button>
        <span className={styles.count}>{selected.size} selected</span>
        <IndexActionButtons
          disabled={selected.size === 0 || !actions.ready}
          onAction={(action) => { actions.request(action, [...selected]) }}
        />
      </div>

      {actions.dialog}
    </>
  )
}

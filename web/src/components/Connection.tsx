import type { ReactNode, SyntheticEvent } from 'react'
import type { ClusterInfo, ConnectionState, DiskStats, Side } from '../api/types'
import type { Connections } from '../hooks/useConnections'
import { Button, Meter, StatusDot, TextInput } from './ui/primitives'
import styles from './Connection.module.css'

export const NODE_NAMES: Record<Side, string> = { source: 'Node A', target: 'Node B' }

export function ClusterSummary({ info, disk, meterWidth }: { info: ClusterInfo | null; disk: DiskStats | null; meterWidth: number }) {
  if (!info && !disk) return null
  const used = disk?.used_percent ?? 0
  return (
    <span className={styles.summary}>
      {info && (
        <span>
          {info.cluster_name} · v{info.version} · {info.node_count ?? 0} nodes
        </span>
      )}
      {disk && (
        <>
          <Meter percent={used} width={meterWidth} label={`${info?.cluster_name ?? 'Cluster'} disk used`} />
          <span>
            {used}% full, {100 - used}% free · {disk.total_human}
          </span>
        </>
      )}
    </span>
  )
}

const dotLabels = { ok: 'Connected', error: 'Connection failed', testing: 'Testing connection', idle: 'Not connected' }

interface RowProps {
  side: Side
  connections: Connections
  info: ClusterInfo | null
  disk: DiskStats | null
  tag?: { value: string; onChange: (value: string) => void }
  /** The endpoint saved with an interrupted migration. */
  saved?: ConnectionState
  actionLabel: string
  meterWidth?: number
  showNodeName?: boolean
}

/** One cluster endpoint: its address, a connection test and its health. */
export function ConnectionRow({ side, connections, info, disk, tag, saved, actionLabel, meterWidth = 60, showNodeName = true }: RowProps) {
  const name = NODE_NAMES[side]
  const submit = (event: SyntheticEvent) => {
    event.preventDefault()
    void connections.test(side)
  }
  const dot = connections.dot(side)
  return (
    <form className={styles.row} onSubmit={submit} aria-label={`${name} connection`}>
      {showNodeName && <span className={styles.node}>{name}</span>}
      <StatusDot state={dot} label={`${name}: ${dotLabels[dot]}`} />
      <TextInput
        ref={connections.register(side)}
        className={styles.host}
        aria-label={`${name} host`}
        placeholder={`${showNodeName ? `${name} ` : ''}http://host:9200`}
        value={connections.host(side)}
        onChange={(event) => {
          connections.setHost(side, event.target.value)
        }}
      />
      {tag && (
        <TextInput
          className={styles.tag}
          aria-label={`${name} tag`}
          placeholder={`tag (e.g. ${side === 'source' ? 'Production' : 'Staging'})`}
          value={tag.value}
          onChange={(event) => {
            tag.onChange(event.target.value)
          }}
        />
      )}
      <Button type="submit" small disabled={connections.testing[side]}>
        {connections.testing[side] ? '…' : actionLabel}
      </Button>
      {saved && (
        <Button
          small
          variant="secondary"
          onClick={() => {
            connections.fillHost(side, saved.host)
          }}
        >
          Use saved endpoint
        </Button>
      )}
      <ClusterSummary info={info} disk={disk} meterWidth={meterWidth} />
    </form>
  )
}

/** Chooses which node a single-cluster view shows. */
export function NodeSwitch({ value, onChange }: { value: Side; onChange: (side: Side) => void }) {
  return (
    <span className={styles.nodeSwitch} role="group" aria-label="Show node">
      {(['source', 'target'] as const).map((side) => (
        <button
          key={side}
          type="button"
          className={styles.nodeOption}
          aria-pressed={value === side}
          onClick={() => { onChange(side) }}
        >
          {NODE_NAMES[side]}
        </button>
      ))}
    </span>
  )
}

/** Shown in place of the index list until the node's cluster is reachable. */
export function ConnectPrompt({ side, connections, children }: { side: Side; connections: Connections; children?: ReactNode }) {
  const name = NODE_NAMES[side]
  const dot = connections.dot(side)
  return (
    <div className={styles.prompt}>
      {children}
      <div className={styles.promptIcon} aria-hidden="true">
        🔒
      </div>
      <h2 className={styles.promptTitle}>Connect to Elasticsearch</h2>
      <p className={styles.promptHint}>Enter the {name} host to view and manage its indices</p>
      <form
        className={styles.promptForm}
        aria-label={`${name} connection`}
        onSubmit={(event) => {
          event.preventDefault()
          void connections.test(side)
        }}
      >
        <StatusDot state={dot} label={`${name}: ${dotLabels[dot]}`} />
        <TextInput
          ref={connections.register(side)}
          aria-label={`${name} host`}
          placeholder="http://host:9200"
          value={connections.host(side)}
          onChange={(event) => {
            connections.setHost(side, event.target.value)
          }}
        />
        <Button type="submit" disabled={connections.testing[side]}>
          {connections.testing[side] ? '…' : 'Test Connection'}
        </Button>
      </form>
    </div>
  )
}

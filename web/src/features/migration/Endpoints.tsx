import type { ActiveMigration, Direction, Side } from '../../api/types'
import { ConnectionRow, NODE_NAMES } from '../../components/Connection'
import { Button } from '../../components/ui/primitives'
import type { Connections } from '../../hooks/useConnections'
import type { ClusterView } from '../../hooks/useDashboard'
import styles from './Migration.module.css'

interface Props {
  clusters: Record<Side, ClusterView>
  connections: Connections
  tags: Record<Side, string>
  onTagChange: (side: Side, tag: string) => void
  direction: Direction
  onFlip: () => void
  /** An interrupted migration whose saved endpoints must be reconnected. */
  recovering: ActiveMigration | null
}

/** Both connection rows, with the direction toggle between them. While
 * recovering, the rows offer the saved endpoints and the direction is fixed. */
export function Endpoints({ clusters, connections, tags, onTagChange, direction, onFlip, recovering }: Props) {
  const label = (side: Side) => NODE_NAMES[side] + (tags[side] ? ` (${tags[side]})` : '')
  const row = (side: Side) => (
    <ConnectionRow
      side={side}
      connections={connections}
      info={clusters[side].info}
      disk={clusters[side].disk}
      tag={{ value: tags[side], onChange: (tag) => { onTagChange(side, tag) } }}
      saved={recovering ? (side === 'source' ? recovering.source : recovering.dest) : undefined}
      actionLabel={recovering ? 'Reconnect' : 'Test'}
    />
  )
  const forward = direction === 'source->target'
  return (
    <>
      {recovering && <p className={styles.hint}>Use each saved endpoint and click Reconnect, then Check Compat before continuing.</p>}
      {row('source')}
      {!recovering && (
        <div className={styles.flip}>
          <Button
            variant="secondary"
            className={styles.flipButton}
            aria-label={`Flip direction (now ${forward ? 'Node A to Node B' : 'Node B to Node A'})`}
            title="Flip direction"
            onClick={onFlip}
          >
            <span data-from={forward || undefined}>{label('source')}</span>
            <svg className={styles.flipArrow} data-reverse={!forward || undefined} viewBox="0 0 24 12" aria-hidden="true">
              <path d="M1 6h20M16 1.5 21 6l-5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span data-from={!forward || undefined}>{label('target')}</span>
          </Button>
        </div>
      )}
      {row('target')}
    </>
  )
}

import type { RemapDraft } from '../../lib/remap'
import styles from './Remap.module.css'

/** Source and destination hosts of a reindex. */
export function Route({ draft }: { draft: RemapDraft }) {
  return (
    <div className={styles.route}>
      <div>
        <span className={styles.routeLabel}>Source</span>
        <span className={styles.routeHost}>{draft.from}</span>
      </div>
      <span className={styles.routeArrow} aria-hidden="true">
        →
      </span>
      <div>
        <span className={styles.routeLabel}>Destination</span>
        <span className={styles.routeHost}>{draft.to}</span>
      </div>
    </div>
  )
}

export function IndexHeading({ name, position }: { name: string; position: number }) {
  return (
    <div className={styles.indexHeading}>
      <span>Index {position + 1}</span>
      <h3>{name}</h3>
    </div>
  )
}

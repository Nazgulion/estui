import type { HistoryEntry } from '../../api/types'
import { formatCount, formatDate, formatDuration } from '../../lib/format'
import { statusLabel } from '../../lib/status'
import { Summary } from '../../components/ui/primitives'
import { CheckpointNotes, indexRoute } from './IndexProgress'
import styles from './Migration.module.css'

export function History({ entries }: { entries: readonly HistoryEntry[] }) {
  if (entries.length === 0) return null
  return (
    <section className={styles.history} aria-labelledby="history-title">
      <h2 id="history-title" className={styles.historyTitle}>
        Migration History
      </h2>
      {entries.map((entry) => (
        <HistoryCard key={`${entry.started_at}-${entry.completed_at}`} entry={entry} />
      ))}
    </section>
  )
}

function HistoryCard({ entry }: { entry: HistoryEntry }) {
  const reverse = entry.direction === 'target->source'
  const a = entry.source.cluster_name || entry.source.host || 'Node A'
  const b = entry.dest.cluster_name || entry.dest.host || 'Node B'
  const [from, to] = reverse ? [b, a] : [a, b]
  const [fromHost, toHost] = reverse ? [entry.dest.host, entry.source.host] : [entry.source.host, entry.dest.host]
  const duration = entry.started_at && entry.completed_at ? formatDuration(entry.started_at, entry.completed_at) : null
  return (
    <article className={styles.historyCard}>
      <div className={styles.historyDescription}>
        {entry.description || 'Migration'} from {from} to {to}
      </div>
      <div className={styles.historyDetail}>
        {fromHost} → {toHost} · Completed: {formatDate(entry.completed_at)}
        {duration && ` · Duration: ${duration}`} · {entry.indices.length} indices
      </div>
      {entry.allow_live_source && (
        <Summary
          tone="live"
          text="Live copy: original source retained; closed sources temporarily opened and restored. Verification covers captured documents only, not later source changes."
        />
      )}
      <details className={styles.historyIndices}>
        <summary>Show indices</summary>
        <ul className={styles.historyList}>
          {entry.indices.map((index) => (
            <li key={index.name}>
              {indexRoute(index.name, index.target_index)}
              {index.docs_total > 0 && ` (${formatCount(index.docs_total)} docs)`}
              {index.status !== 'completed' && (
                <>
                  {' — '}
                  <span className={styles.bad}>{statusLabel(index.status)}</span>
                </>
              )}
              <CheckpointNotes index={index} />
            </li>
          ))}
        </ul>
      </details>
    </article>
  )
}

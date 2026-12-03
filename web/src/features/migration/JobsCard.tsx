import { useState } from 'react'
import type { MigrateJob } from '../../api/types'
import { ConfirmDialog } from '../../components/Dialog'
import { Button, Card, CardHeader, ProgressMark } from '../../components/ui/primitives'
import { progressKind, statusLabel } from '../../lib/status'
import { CheckpointNotes, indexRoute } from './IndexProgress'
import styles from './Migration.module.css'

interface Props {
  jobs: readonly MigrateJob[]
  migrating: boolean
  onStop: () => Promise<boolean>
}

export function JobsCard({ jobs, migrating, onStop }: Props) {
  const [confirming, setConfirming] = useState(false)
  const [stopRequested, setStopRequested] = useState(false)
  // A stop applies to the run in progress; the button resets once it ends.
  const stopping = stopRequested && migrating
  if (!migrating && stopRequested) setStopRequested(false)

  return (
    <Card aria-label="Migration jobs">
      <CardHeader>
        Migration Jobs
        {migrating && (
          <Button small variant="danger" disabled={stopping} onClick={() => { setConfirming(true) }}>
            {stopping ? 'Stopping…' : 'Stop'}
          </Button>
        )}
      </CardHeader>
      <div className={styles.body}>
        {jobs.map((job) => {
          const percent = job.total > 0 ? Math.round((job.progress / job.total) * 100) : null
          return (
            <div key={job.source_index}>
              <div className={styles.job}>
                <ProgressMark kind={progressKind(job.status)} />
                <span>{indexRoute(job.source_index, job.target_index)}</span>
                <span className={styles.jobStatus}>
                  {statusLabel(job.status)}
                  {percent !== null && ` ${percent}%`}
                </span>
                {(Boolean(job.logs?.length) || job.error) && (
                  <details className={styles.logsToggle}>
                    <summary>logs</summary>
                    {job.logs?.length ? <pre className={styles.logs}>{job.logs.join('\n')}</pre> : null}
                    {job.error && <div className={styles.error}>{job.error}</div>}
                  </details>
                )}
              </div>
              <CheckpointNotes index={job} />
            </div>
          )
        })}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Stop the running migration?"
          message="The current index fails safely and can be resumed with Continue."
          confirmLabel="Stop migration"
          danger
          onCancel={() => { setConfirming(false) }}
          onConfirm={() => {
            setConfirming(false)
            setStopRequested(true)
            void onStop().then((ok) => {
              if (!ok) setStopRequested(false)
            })
          }}
        />
      )}
    </Card>
  )
}

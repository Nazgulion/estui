import { useState } from 'react'
import { errorMessage } from '../../api/client'
import type { CollisionAction, MigrateRequest } from '../../api/types'
import { Dialog, dialogStyles } from '../../components/Dialog'
import { Button, LiveConsent } from '../../components/ui/primitives'
import { migrationRequest, type MigrationPlan } from '../../lib/migrationPlan'
import styles from './Migration.module.css'

interface Props {
  plan: MigrationPlan
  onSubmit: (request: MigrateRequest) => Promise<void>
  onClose: () => void
}

export function StartDialog({ plan, onSubmit, onClose }: Props) {
  const [collision, setCollision] = useState<CollisionAction>('rename')
  const [acknowledged, setAcknowledged] = useState(false)
  const [allowLive, setAllowLive] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const destination = `${plan.destination.name}${plan.destination.tag} (${plan.destination.host})`

  const submit = async () => {
    let request: MigrateRequest
    try {
      request = migrationRequest(plan, { collision, acknowledged, allowLiveSource: allowLive })
    } catch (problem) {
      setError(errorMessage(problem))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit(request)
    } catch (problem) {
      setError(`Migration failed:\n${errorMessage(problem)}`)
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      title="🚀 Start Migration"
      tone="primary"
      width={560}
      error={error}
      onClose={onClose}
      actions={
        <Button variant="danger" disabled={submitting} onClick={() => void submit()}>
          Yes, migrate
        </Button>
      }
    >
      <div className={styles.facts}>
        <p className={dialogStyles.message}>
          By default, source indices must already be write-blocked so the source and destination can be
          independently compared. The live-copy option below adds no source write block, temporarily opens closed
          sources, restores their initial state, and verifies captured documents only. Destinations are
          write-blocked during verification, then closed with the source’s original write-block state. Aliases
          are not automatically copied.
        </p>
        <div>
          <strong>{plan.names.length}</strong> indices will be migrated
        </div>
        <div>
          <span className={styles.factLabel}>Node A:</span> <strong>{plan.nodeA.label}</strong>{' '}
          <span className={styles.factHost}>({plan.nodeA.host})</span>
        </div>
        <div>
          <span className={styles.factLabel}>Node B:</span> <strong>{plan.nodeB.label}</strong>{' '}
          <span className={styles.factHost}>({plan.nodeB.host})</span>
        </div>
        <div>
          <span className={styles.factLabel}>Direction:</span> <strong>{plan.directionText}</strong>
        </div>
        {plan.query && (
          <div>
            <span className={styles.factLabel}>Query:</span> <code className={styles.query}>{plan.query}</code>
          </div>
        )}
      </div>

      <LiveConsent checked={allowLive} onChange={setAllowLive} />
      {plan.description && <p className={styles.descriptionNote}>📋 {plan.description}</p>}

      {plan.local ? (
        <>
          <p className={dialogStyles.message}>
            Both connections point to the same cluster. Each copy uses a new prefixed index; originals are
            preserved.
          </p>
          <ul className={dialogStyles.list}>
            {plan.names.map((name) => (
              <li key={name}>
                {name} → reindex_{name}_&lt;unique suffix&gt;
              </li>
            ))}
          </ul>
        </>
      ) : (
        plan.existing.length > 0 && (
          <fieldset>
            <legend className={styles.collisionTitle}>
              <strong>{plan.existing.length}</strong> indices already exist on {destination}. Choose what to do:
            </legend>
            <ul className={dialogStyles.list}>
              {plan.existing.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            <label className={styles.choice}>
              <input
                type="radio"
                name="collision-action"
                value="rename"
                checked={collision === 'rename'}
                onChange={() => { setCollision('rename') }}
              />
              Reindex into a new name: original_reindex_&lt;unique suffix&gt; (preserves existing data)
            </label>
            <label className={styles.choice}>
              <input
                type="radio"
                name="collision-action"
                value="overwrite"
                checked={collision === 'overwrite'}
                onChange={() => { setCollision('overwrite') }}
              />
              Overwrite using the same index name
            </label>
            <p className={styles.danger}>
              Overwrite permanently replaces the old destination data and index configuration, including its
              aliases. Stop destination writers and write-block those indices first. A verified temporary copy is
              prepared before replacement; a failed cutover may leave the original name unavailable.
            </p>
            <label className={styles.choice}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => { setAcknowledged(event.target.checked) }}
              />
              I understand that overwriting permanently deletes the old destination data.
            </label>
          </fieldset>
        )
      )}

      {!plan.local && plan.newOnly.length > 0 && (
        <>
          <p className={styles.newTitle}>
            <strong>{plan.newOnly.length}</strong> new to {plan.destination.name}
            {plan.destination.tag}:
          </p>
          <ul className={dialogStyles.list}>
            {plan.newOnly.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  )
}

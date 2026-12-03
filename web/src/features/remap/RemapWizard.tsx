import { useState } from 'react'
import { errorMessage } from '../../api/client'
import type { MigrateRequest } from '../../api/types'
import { Dialog } from '../../components/Dialog'
import { Button, LiveConsent } from '../../components/ui/primitives'
import { buildRemapRequest, removesOriginal, validateDraft, type RemapDraft, type RemapPlan } from '../../lib/remap'
import { PlanEditor } from './PlanEditor'
import { Route } from './RemapParts'
import { Review } from './RemapReview'
import styles from './Remap.module.css'

interface Props {
  /** The plan as captured when the wizard opened. */
  initial: RemapDraft
  onSubmit: (request: MigrateRequest) => Promise<void>
  onClose: () => void
}

/** Two steps: configure each index's mapping and fate, then review every step
 * that will run before anything is sent. */
export function RemapWizard({ initial, onSubmit, onClose }: Props) {
  const [draft, setDraft] = useState(initial)
  const [step, setStep] = useState<'configure' | 'review'>('configure')
  const [uploads, setUploads] = useState(0)
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const removal = removesOriginal(draft)

  const updatePlan = (index: number, patch: Partial<RemapPlan>) => {
    setDraft((prev) => ({ ...prev, plans: prev.plans.map((plan, i) => (i === index ? { ...plan, ...patch } : plan)) }))
  }
  const setLive = (allowLiveSource: boolean) => {
    setDraft((prev) => ({
      ...prev,
      allowLiveSource,
      // Live copy never removes or backs up the original.
      plans: allowLiveSource ? prev.plans.map((plan) => ({ ...plan, originalAction: 'keep' as const })) : prev.plans,
    }))
  }
  const review = () => {
    try {
      const plans = validateDraft(draft)
      setDraft((prev) => ({ ...prev, plans }))
      setError(null)
      setStep('review')
    } catch (problem) {
      setError(errorMessage(problem))
    }
  }
  const start = async () => {
    if (removal && !acknowledged) {
      setError('Confirm removal of the original indices before starting.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit(buildRemapRequest(draft, acknowledged))
    } catch (problem) {
      setError(`Reindex did not start: ${errorMessage(problem)}`)
      setSubmitting(false)
    }
  }

  if (step === 'review') {
    return (
      <Dialog
        title="Review reindex steps"
        aside="2 / 2 · Review"
        width={760}
        error={error}
        onClose={onClose}
        actions={
          <>
            <Button variant="secondary" onClick={() => { setError(null); setStep('configure') }}>
              Back
            </Button>
            <Button variant={removal ? 'danger' : 'primary'} disabled={submitting} onClick={() => void start()}>
              Start reindex
            </Button>
          </>
        }
      >
        <Review draft={draft} />
        {removal && (
          <label className={styles.ack}>
            <input type="checkbox" checked={acknowledged} onChange={(event) => { setAcknowledged(event.target.checked) }} />
            <span>I confirm removal of the original indices listed above after verification, including their aliases.</span>
          </label>
        )}
      </Dialog>
    )
  }

  return (
    <Dialog
      title="Reindex with mapping"
      aside="1 / 2 · Configure"
      width={760}
      error={error}
      onClose={onClose}
      actions={
        <Button disabled={uploads > 0} onClick={review}>
          Review steps →
        </Button>
      }
    >
      <p className={styles.intro}>
        Create new indices with your mappings. Default verification requires write-blocked sources; live copy adds
        no write block and temporarily opens closed sources.
      </p>
      <Route draft={draft} />
      <LiveConsent checked={draft.allowLiveSource} onChange={setLive} />
      {draft.plans.map((plan, index) => (
        <PlanEditor
          key={plan.name}
          plan={plan}
          position={index}
          live={draft.allowLiveSource}
          onChange={(patch) => { updatePlan(index, patch) }}
          onUploadStart={() => { setUploads((n) => n + 1) }}
          onUploadEnd={() => { setUploads((n) => n - 1) }}
          onError={setError}
        />
      ))}
    </Dialog>
  )
}

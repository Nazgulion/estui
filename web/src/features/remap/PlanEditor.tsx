import { useId, useState, type ChangeEvent } from 'react'
import { errorMessage } from '../../api/client'
import type { OriginalAction } from '../../api/types'
import { Select, TextInput } from '../../components/ui/primitives'
import { MAX_MAPPING_BYTES, validateMappingText, type RemapPlan } from '../../lib/remap'
import { IndexHeading } from './RemapParts'
import styles from './Remap.module.css'

interface PlanEditorProps {
  plan: RemapPlan
  position: number
  live: boolean
  onChange: (patch: Partial<RemapPlan>) => void
  onUploadStart: () => void
  onUploadEnd: () => void
  onError: (message: string) => void
}

/** Destination name, mapping and original-index choice for one index. */
export function PlanEditor({ plan, position, live, onChange, onUploadStart, onUploadEnd, onError }: PlanEditorProps) {
  const id = useId()
  const [loading, setLoading] = useState(false)

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    if (file.size > MAX_MAPPING_BYTES) {
      onError('Mapping file exceeds 1 MiB.')
      input.value = ''
      return
    }
    setLoading(true)
    onUploadStart()
    try {
      const raw = await file.text()
      validateMappingText(raw)
      onChange({ mapping: raw })
    } catch (problem) {
      onError(`Cannot load mapping: ${errorMessage(problem)}`)
    } finally {
      input.value = ''
      setLoading(false)
      onUploadEnd()
    }
  }

  return (
    <section className={styles.index} aria-label={`Index ${plan.name}`}>
      <IndexHeading name={plan.name} position={position} />
      <div className={styles.fields}>
        <label className={styles.field}>
          <span className={styles.label}>New destination name</span>
          <TextInput value={plan.destination} onChange={(event) => { onChange({ destination: event.target.value }) }} />
        </label>
        <div className={styles.field}>
          <div className={styles.toolbar}>
            <label className={styles.label} htmlFor={`${id}-mapping`}>
              Mapping JSON
            </label>
            <input
              className={styles.file}
              type="file"
              accept=".json,application/json,text/plain"
              aria-label={`Upload mapping JSON for ${plan.name}`}
              disabled={loading}
              onChange={(event) => void upload(event)}
            />
          </div>
          <textarea
            id={`${id}-mapping`}
            spellCheck={false}
            rows={8}
            disabled={loading}
            aria-describedby={`${id}-help`}
            placeholder={'{"properties":{"field":{"type":"keyword"}}}'}
            value={plan.mapping}
            onChange={(event) => { onChange({ mapping: event.target.value }) }}
          />
          <details className={styles.help} id={`${id}-help`}>
            <summary>Accepted formats &amp; limits · 1 MiB max</summary>
            <p>
              Paste a mappings object, {'{"mappings": ...}'}, or this index’s GET _mapping response. Settings and
              aliases are not accepted. Existing analysis settings are reused; new analyzers must already be defined
              there.
            </p>
          </details>
        </div>
        <div className={styles.options}>
          <label className={styles.field}>
            <span className={styles.label}>After successful verification</span>
            <Select
              value={plan.originalAction}
              disabled={live}
              onChange={(event) => { onChange({ originalAction: event.target.value as OriginalAction }) }}
            >
              <option value="keep">Keep original unchanged</option>
              <option value="backup">Back up original, then remove old name</option>
              <option value="delete">Remove original without backup</option>
            </Select>
          </label>
          {plan.originalAction === 'backup' && (
            <label className={styles.field}>
              <span className={styles.label}>Backup name · source cluster</span>
              <TextInput value={plan.backupIndex} onChange={(event) => { onChange({ backupIndex: event.target.value }) }} />
            </label>
          )}
        </div>
      </div>
    </section>
  )
}

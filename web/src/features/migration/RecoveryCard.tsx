import { useState } from 'react'
import { errorMessage } from '../../api/client'
import { useApi } from '../../api/context'
import type { ActiveMigration, CompatResult, CompatSide, Side } from '../../api/types'
import { ConfirmDialog } from '../../components/Dialog'
import { Button, Card, CardHeader, LiveConsent } from '../../components/ui/primitives'
import { useScopedState } from '../../hooks/useScopedState'
import { formatCount, formatDate } from '../../lib/format'
import { isFinished, progressKind, statusLabel } from '../../lib/status'
import { CheckpointNotes, indexRoute, ProgressDots } from './IndexProgress'
import styles from './Migration.module.css'

interface Props {
  active: ActiveMigration
  /** The server is reverifying this migration for a Continue. */
  preparing: boolean
  tags: Record<Side, string>
  onUseHost: (side: Side, host: string) => void
  onContinue: (allowLiveSource: boolean) => Promise<boolean>
  onAbandon: () => Promise<void>
  /** Swaps both endpoints, reconnects them and continues. */
  onSwap: () => Promise<void>
  onError: (message: string) => void
}

/** An interrupted migration: what is done, and how to continue or abandon it. */
export function RecoveryCard({ active, preparing, tags, onUseHost, onContinue, onAbandon, onSwap, onError }: Props) {
  const api = useApi()
  // Consent and compatibility apply to this migration only.
  const [allowLive, setAllowLive] = useScopedState(active.started_at, false)
  const [compat, setCompat] = useScopedState<CompatResult | null>(active.started_at, null)
  const [confirmAbandon, setConfirmAbandon] = useState(false)
  const [continuing, setContinuing] = useState(false)
  // Reverifying completed copies can take a while; no second request meanwhile.
  const verifying = continuing || preparing
  const done = active.indices.filter((index) => isFinished(index.status)).length

  const continueMigration = async () => {
    setContinuing(true)
    try {
      if (await onContinue(allowLive)) setAllowLive(false)
    } finally {
      setContinuing(false)
    }
  }

  const checkCompat = async () => {
    try {
      setCompat(await api.checkCompat())
    } catch (error) {
      setCompat(null)
      onError(`Check Compat failed: ${errorMessage(error)}`)
    }
  }

  const tagged = (side: Side) =>
    tags[side] ? (
      <>
        <span className={styles.tagLabel}>{tags[side]}</span> —{' '}
      </>
    ) : null
  const hostButton = (side: Side, host: string) => (
    <button type="button" className={styles.hostLink} title="Use this endpoint" onClick={() => { onUseHost(side, host) }}>
      {host}
    </button>
  )

  return (
    <>
      <Card aria-label="Interrupted migration">
        <CardHeader className={styles.recoveryHeader}>
          <div className={styles.recoveryTitle}>{active.description || 'Migration'}</div>
          <div className={styles.meta}>
            Node A: {tagged('source')}
            {hostButton('source', active.source.host)}
            {active.direction === 'target->source' ? ' ← ' : ' → '}
            Node B: {tagged('target')}
            {hostButton('target', active.dest.host)} · Started: {formatDate(active.started_at)}
            {active.query && (
              <>
                {' · Query: '}
                <code className={styles.query}>{active.query}</code>
              </>
            )}
          </div>
        </CardHeader>
        <div className={styles.body}>
          {active.indices.map((index) => (
            <div key={index.name}>
              <div className={styles.indexLine}>
                <span className={styles.indexName} title={indexRoute(index.name, index.target_index)}>
                  {indexRoute(index.name, index.target_index)}
                </span>
                <span className={styles.dots}>
                  <ProgressDots kind={progressKind(index.status)} />
                </span>
                <span className={styles.progressText}>
                  {statusLabel(index.status)}
                  {index.docs_total > 0 && ` ${formatCount(index.transferred)}/${formatCount(index.docs_total)}`}
                </span>
              </div>
              <CheckpointNotes index={index} />
              {index.error && <div className={styles.error}>{index.error}</div>}
            </div>
          ))}
          {!active.allow_live_source && <LiveConsent checked={allowLive} onChange={setAllowLive} />}
          <div className={styles.footer}>
            <span className={styles.tally} role="status">
              {verifying ? 'Verifying completed copies…' : `${String(done)} done · ${String(active.indices.length - done)} remaining`}
            </span>
            <Button small disabled={verifying} onClick={() => void checkCompat()}>
              Check Compat
            </Button>
            <Button disabled={verifying} onClick={() => void continueMigration()}>
              {verifying ? 'Verifying…' : 'Continue'}
            </Button>
            <Button small variant="danger" disabled={verifying} onClick={() => { setConfirmAbandon(true) }}>
              Abandon
            </Button>
          </div>
        </div>
      </Card>
      {compat && <CompatCard compat={compat} onSwap={onSwap} />}
      {confirmAbandon && (
        <ConfirmDialog
          title="Abandon this migration?"
          message="Temporarily opened sources are closed again first. Copies made so far are kept; the migration moves to history and cannot be continued."
          confirmLabel="Abandon"
          danger
          onCancel={() => { setConfirmAbandon(false) }}
          onConfirm={() => {
            setConfirmAbandon(false)
            void onAbandon()
          }}
        />
      )}
    </>
  )
}

function CompatLine({ name, side }: { name: string; side: CompatSide }) {
  return (
    <div>
      {name}: <span aria-label={side.match ? 'matches' : 'does not match'}>{side.match ? '✅' : '❌'}</span> saved:
      {side.saved.name}/{side.saved.host}
      {side.current && ` | now:${side.current.name}`}
    </div>
  )
}

function CompatCard({ compat, onSwap }: { compat: CompatResult; onSwap: () => Promise<void> }) {
  return (
    <Card aria-label="Compatibility">
      <div className={styles.compat} role="status">
        <CompatLine name="Node A" side={compat.source} />
        <CompatLine name="Node B" side={compat.dest} />
        {compat.compatible ? (
          <span className={styles.good}>✅ Compatible</span>
        ) : compat.swapped ? (
          <>
            <span className={styles.warn}>⚠ Roles swapped</span>{' '}
            <Button small onClick={() => void onSwap()}>
              Swap &amp; Continue
            </Button>
          </>
        ) : (
          <span className={styles.bad}>❌ Mismatch</span>
        )}
      </div>
    </Card>
  )
}

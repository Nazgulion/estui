import { useEffect, useRef, type ReactNode } from 'react'
import { errorMessage } from '../api/client'
import { useApi } from '../api/context'
import type { ClusterInfo, IndexAction, Side } from '../api/types'
import { useScopedState } from '../hooks/useScopedState'
import { NODE_NAMES } from './Connection'
import { ConfirmDialog } from './Dialog'
import { Button, Notice, type NoticeTone } from './ui/primitives'

const VERBS: Record<IndexAction, { label: string; progress: string; message: (where: string, n: number) => string }> = {
  delete: { label: 'Delete', progress: 'Deleting', message: (where, n) => `Delete ${n} indices on ${where}? Cannot be undone.` },
  open: { label: 'Open', progress: 'Opening', message: (where, n) => `Open ${n} indices on ${where}.` },
  close: { label: 'Close', progress: 'Closing', message: (where, n) => `Close ${n} indices on ${where}.` },
}

/** An action awaiting confirmation, pinned to the cluster that was displayed. */
interface PendingAction {
  action: IndexAction
  names: string[]
  clusterUUID: string
  where: string
}

type Status = { tone: NoticeTone; text: string } | null

interface Options {
  side: Side
  /** The cluster shown on this side; actions are refused once it changes. */
  info: ClusterInfo | null
  onSelect: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void
  refresh: () => Promise<void>
}

/** Open, close and delete for one node's selected indices: a confirmation
 * naming the node and cluster, then a status line with the outcome. Switching
 * the node discards both, so nothing from one cluster shows against another. */
export function useIndexActions({ side, info, onSelect, refresh }: Options) {
  const api = useApi()
  const [pending, setPending] = useScopedState<PendingAction | null>(side, null)
  const [status, setStatus] = useScopedState<Status>(side, null)
  const clearTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => { clearTimeout(clearTimer.current) }, [])
  const clusterUUID = info?.cluster_uuid

  const run = async ({ action, names, clusterUUID }: PendingAction) => {
    clearTimeout(clearTimer.current)
    setStatus({ tone: 'busy', text: `${VERBS[action].progress} ${names.length} indices…` })
    try {
      const results = await api.indexAction(action, side, names, clusterUUID)
      const failed = results.filter((result) => !result.ok)
      // Failed indices stay selected so the action can be retried.
      onSelect(() => new Set(failed.map((result) => result.index)))
      const summary = `${names.length - failed.length} succeeded, ${failed.length} failed`
      const details = failed.map((result) => `${result.index}: ${result.error ?? 'unknown error'}`).join('; ')
      setStatus({ tone: failed.length ? 'error' : 'info', text: failed.length ? `${summary}: ${details}` : summary })
      if (!failed.length) clearTimer.current = setTimeout(() => { setStatus(null) }, 3000)
    } catch (error) {
      setStatus({ tone: 'error', text: `Error: ${errorMessage(error)}` })
    }
    await refresh()
  }

  const request = (action: IndexAction, names: readonly string[]) => {
    if (!clusterUUID || names.length === 0) return
    const where = info.cluster_name ? `${NODE_NAMES[side]} (${info.cluster_name})` : NODE_NAMES[side]
    setPending({ action, names: [...names], clusterUUID, where })
  }

  const notice: ReactNode = status && (
    <Notice tone={status.tone} onDismiss={status.tone === 'busy' ? undefined : () => { setStatus(null) }}>
      {status.text}
    </Notice>
  )

  const dialog: ReactNode = pending && (
    <ConfirmDialog
      title={`⚠ ${VERBS[pending.action].label} ${pending.names.length} indices on ${NODE_NAMES[side]}?`}
      message={VERBS[pending.action].message(pending.where, pending.names.length)}
      items={pending.names}
      confirmLabel="Yes"
      danger
      onCancel={() => { setPending(null) }}
      onConfirm={() => {
        setPending(null)
        void run(pending)
      }}
    />
  )

  return { request, ready: Boolean(clusterUUID), notice, dialog }
}

/** The Open, Close and Delete buttons for a selection. */
export function IndexActionButtons({ disabled, onAction }: { disabled: boolean; onAction: (action: IndexAction) => void }) {
  return (['open', 'close', 'delete'] as const).map((action) => (
    <Button
      key={action}
      small
      variant={action === 'delete' ? 'danger' : action === 'close' ? 'warn' : 'primary'}
      disabled={disabled}
      onClick={() => { onAction(action) }}
    >
      {VERBS[action].label}
    </Button>
  ))
}

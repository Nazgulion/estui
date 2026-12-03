import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../api/client'
import { useApi } from '../../api/context'
import type { IndexAction } from '../../api/types'
import { ClusterSummary, ConnectPrompt } from '../../components/Connection'
import { ConfirmDialog } from '../../components/Dialog'
import { FULL_COLUMNS, IndexTable, Pager } from '../../components/IndexTable'
import { Badge, Button, Card, CardHeader, Notice, StatusDot, TextInput, type NoticeTone } from '../../components/ui/primitives'
import type { Connections } from '../../hooks/useConnections'
import type { ClusterView } from '../../hooks/useDashboard'
import { paginate, type ListView, type ViewChange } from '../../lib/indexList'
import connectionStyles from '../../components/Connection.module.css'
import styles from './IndicesTab.module.css'

const VERBS: Record<IndexAction, { label: string; progress: string; message: (count: number) => string }> = {
  delete: { label: 'Delete', progress: 'Deleting', message: (n) => `Delete ${n} indices? Cannot be undone.` },
  open: { label: 'Open', progress: 'Opening', message: (n) => `Open ${n} indices.` },
  close: { label: 'Close', progress: 'Closing', message: (n) => `Close ${n} indices.` },
}

/** An action awaiting confirmation, pinned to the cluster that was displayed. */
interface PendingAction {
  action: IndexAction
  names: string[]
  sourceUUID: string
}

interface Props {
  source: ClusterView
  connections: Connections
  view: ListView
  onViewChange: (change: ViewChange) => void
  selected: ReadonlySet<string>
  onSelect: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void
  refresh: () => Promise<void>
}

export function IndicesTab({ source, connections, view, onViewChange, selected, onSelect, refresh }: Props) {
  const api = useApi()
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [status, setStatus] = useState<{ tone: NoticeTone; text: string } | null>(null)
  const clearTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => { clearTimeout(clearTimer.current) }, [])

  if (!source.ok && source.indices.length === 0) return <ConnectPrompt connections={connections} />

  const clusterUUID = source.info?.cluster_uuid
  const page = paginate(source.indices, view, clusterUUID)
  const toggle = (name: string) => {
    onSelect((current) => {
      const next = new Set(current)
      if (!next.delete(name)) next.add(name)
      return next
    })
  }
  const selectMatches = (select: boolean) => {
    onSelect((current) => {
      const next = new Set(current)
      for (const index of page.matches) {
        if (select) next.add(index.name)
        else next.delete(index.name)
      }
      return next
    })
  }

  const run = async ({ action, names, sourceUUID }: PendingAction) => {
    clearTimeout(clearTimer.current)
    setStatus({ tone: 'busy', text: `${VERBS[action].progress} ${names.length} indices…` })
    try {
      const results = await api.indexAction(action, names, sourceUUID)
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

  const request = (action: IndexAction) => {
    if (!clusterUUID || selected.size === 0) return
    setPending({ action, names: [...selected], sourceUUID: clusterUUID })
  }

  return (
    <>
      <form
        className={connectionStyles.row}
        aria-label="Node A connection"
        onSubmit={(event) => {
          event.preventDefault()
          void connections.test('source')
        }}
      >
        <StatusDot state={connections.dot('source')} label="Node A connection" />
        <TextInput
          ref={connections.register('source')}
          className={connectionStyles.host}
          aria-label="Node A host"
          placeholder="http://host:9200"
          value={connections.host('source')}
          onChange={(event) => {
            connections.setHost('source', event.target.value)
          }}
        />
        <Button type="submit" small disabled={connections.testing.source}>
          {connections.testing.source ? '…' : 'Reconnect'}
        </Button>
        <ClusterSummary info={source.info} disk={source.disk} meterWidth={80} />
      </form>

      {status && (
        <Notice tone={status.tone} onDismiss={status.tone === 'busy' ? undefined : () => { setStatus(null) }}>
          {status.text}
        </Notice>
      )}

      <Card aria-label="Indices">
        <CardHeader>
          <span className={styles.title}>Indices</span>
          <TextInput
            className={styles.filter}
            type="search"
            aria-label="Filter indices"
            placeholder="/regex filter..."
            value={view.filter}
            onChange={(event) => {
              onViewChange({ type: 'filter', filter: event.target.value })
            }}
          />
          <Badge aria-label="Matching indices">
            {page.matches.length}/{source.indices.length}
          </Badge>
        </CardHeader>
        <Pager label="Indices" view={view} page={page} onChange={onViewChange} />
        <IndexTable
          label="Indices"
          rows={page.rows}
          columns={FULL_COLUMNS}
          selectable
          selected={selected}
          onToggle={toggle}
          emptyText={source.indices.length ? 'No matching indices' : 'No indices'}
        />
      </Card>

      <div className={styles.actions}>
        <Button small variant="secondary" title="Select every matching index across all pages" onClick={() => { selectMatches(true) }}>
          All matches
        </Button>
        <Button small variant="secondary" title="Clear matching selections across all pages" onClick={() => { selectMatches(false) }}>
          Clear matches
        </Button>
        <span className={styles.count}>{selected.size} selected</span>
        {(['open', 'close', 'delete'] as const).map((action) => (
          <Button
            key={action}
            small
            variant={action === 'delete' ? 'danger' : action === 'close' ? 'warn' : 'primary'}
            disabled={selected.size === 0 || !clusterUUID}
            onClick={() => { request(action) }}
          >
            {VERBS[action].label}
          </Button>
        ))}
      </div>

      {pending && (
        <ConfirmDialog
          title={`⚠ ${VERBS[pending.action].label} ${pending.names.length} indices?`}
          message={VERBS[pending.action].message(pending.names.length)}
          items={pending.names}
          confirmLabel="Yes"
          danger
          onCancel={() => { setPending(null) }}
          onConfirm={() => {
            setPending(null)
            void run(pending)
          }}
        />
      )}
    </>
  )
}

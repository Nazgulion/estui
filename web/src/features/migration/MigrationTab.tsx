import { useState } from 'react'
import { errorMessage } from '../../api/client'
import { useApi } from '../../api/context'
import type { Direction, MigrateRequest, Side } from '../../api/types'
import { NODE_NAMES } from '../../components/Connection'
import { Button, TextInput } from '../../components/ui/primitives'
import type { Connections } from '../../hooks/useConnections'
import type { Dashboard } from '../../hooks/useDashboard'
import type { ListView, ViewChange } from '../../lib/indexList'
import { planMigration, type MigrationPlan } from '../../lib/migrationPlan'
import { newPlan, type RemapDraft } from '../../lib/remap'
import { RemapWizard } from '../remap/RemapWizard'
import { Endpoints } from './Endpoints'
import { History } from './History'
import { IndexPanel } from './IndexPanel'
import { JobsCard } from './JobsCard'
import { QueryPreview } from './QueryPreview'
import { RecoveryCard } from './RecoveryCard'
import { StartDialog } from './StartDialog'
import styles from './Migration.module.css'

export interface MigrationForm {
  query: string
  description: string
}

type Selection = ReadonlySet<string>
type SelectionUpdate = (current: Selection) => Selection

interface Props {
  dashboard: Dashboard
  connections: Connections
  direction: Direction
  onFlip: () => void
  tags: Record<Side, string>
  onTagChange: (side: Side, tag: string) => void
  form: MigrationForm
  onFormChange: (form: MigrationForm) => void
  views: Record<Side, ListView>
  onViewChange: (side: Side, change: ViewChange) => void
  /** Each node's own selection; the copy source's is what Start copies. */
  selected: Record<Side, Selection>
  onSelect: (side: Side, update: SelectionUpdate) => void
  refresh: () => Promise<void>
  notify: (message: string) => void
}

type OpenDialog = { kind: 'start'; plan: MigrationPlan } | { kind: 'remap'; draft: RemapDraft } | null

export function MigrationTab(props: Props) {
  const { dashboard, connections, direction, tags, form, selected, onSelect, refresh, notify } = props
  const api = useApi()
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const { source, target, migrating } = dashboard
  const active = dashboard.migration?.active ?? null
  const recovering = !migrating && active !== null
  const sourceSide: Side = direction === 'source->target' ? 'source' : 'target'
  const copySource = dashboard[sourceSide]
  // Selections are listed in the copy source's order.
  const selectedRows = copySource.indices.filter((index) => selected[sourceSide].has(index.name))
  const clearSelection = () => { onSelect(sourceSide, () => new Set()) }

  const startMigration = async (request: MigrateRequest) => {
    await api.migrate(request)
    setDialog(null)
    clearSelection()
    await refresh()
  }

  const openStart = () => {
    if (selectedRows.length === 0) return
    setDialog({
      kind: 'start',
      plan: planMigration({
        names: selectedRows.map((index) => index.name),
        description: form.description,
        direction,
        query: form.query,
        source: source.indices,
        target: target.indices,
        nodes: {
          // The connected hosts, never what is typed in the host fields: the
          // confirmation must name the clusters the request will act on.
          a: { tag: tags.source, info: source.info, host: source.host },
          b: { tag: tags.target, info: target.info, host: target.host },
        },
      }),
    })
  }

  const openRemap = () => {
    if (selectedRows.length === 0) return
    const forward = direction === 'source->target'
    setDialog({
      kind: 'remap',
      draft: {
        description: form.description,
        direction,
        query: form.query,
        sourceUUID: source.info?.cluster_uuid,
        targetUUID: target.info?.cluster_uuid,
        from: (forward ? source : target).host,
        to: (forward ? target : source).host,
        allowLiveSource: false,
        plans: selectedRows.map((index) => newPlan(index.name, index.uuid)),
      },
    })
  }

  const continueMigration = async (allowLiveSource: boolean) => {
    try {
      await api.continueMigration(allowLiveSource)
      clearSelection()
      return true
    } catch (error) {
      notify(`Continue failed: ${errorMessage(error)}`)
      return false
    } finally {
      await refresh()
    }
  }

  const swapAndContinue = async () => {
    const a = connections.host('source')
    const b = connections.host('target')
    connections.setHost('source', b)
    connections.setHost('target', a)
    const [sourceOK, targetOK] = await Promise.all([connections.test('source', b), connections.test('target', a)])
    if (sourceOK && targetOK) await continueMigration(false)
  }

  const heading = (side: Side) => {
    const name = dashboard[side].info?.cluster_name ?? NODE_NAMES[side]
    return tags[side] ? `${tags[side]} — ${name}` : name
  }

  return (
    <>
      {!migrating && (
        <Endpoints
          clusters={dashboard}
          connections={connections}
          tags={tags}
          onTagChange={props.onTagChange}
          direction={direction}
          onFlip={props.onFlip}
          recovering={recovering ? active : null}
        />
      )}

      {recovering && (
        <RecoveryCard
          active={active}
          preparing={dashboard.preparing}
          tags={tags}
          onUseHost={connections.fillHost}
          onContinue={continueMigration}
          onAbandon={async () => {
            try {
              await api.abandonMigration()
            } catch (error) {
              notify(`Abandon failed: ${errorMessage(error)}`)
            }
            await refresh()
          }}
          onSwap={swapAndContinue}
          onError={notify}
        />
      )}

      {(migrating || dashboard.jobs.length > 0) && (
        <JobsCard
          jobs={dashboard.jobs}
          migrating={migrating}
          onStop={async () => {
            try {
              await api.stopMigration()
              return true
            } catch (error) {
              notify(`Stop failed: ${errorMessage(error)}`)
              return false
            } finally {
              await refresh()
            }
          }}
        />
      )}

      {/* A saved migration must be resolved before another can start. */}
      {!migrating && !active && (source.ok && target.ok ? (
        <>
          <QueryPreview
            side={sourceSide}
            selectedRows={selectedRows}
            query={form.query}
            onQueryChange={(query) => { props.onFormChange({ ...form, query }) }}
          />

          <div className={styles.panels}>
            {(['source', 'target'] as const).map((side) => (
              <IndexPanel
                key={side}
                side={side}
                label={`${NODE_NAMES[side]} indices`}
                heading={heading(side)}
                indices={dashboard[side].indices}
                info={dashboard[side].info}
                view={props.views[side]}
                onViewChange={(change) => { props.onViewChange(side, change) }}
                selected={selected[side]}
                onSelect={(update) => { onSelect(side, update) }}
                refresh={refresh}
              />
            ))}
          </div>

          <div className={styles.startBar}>
            <span className={styles.selectedCount}>
              {selectedRows.length} selected on {NODE_NAMES[sourceSide]}
            </span>
            <span className={styles.note}>Verified copy through estui</span>
            <TextInput
              className={styles.description}
              aria-label="Description"
              placeholder="Description (optional)"
              value={form.description}
              onChange={(event) => { props.onFormChange({ ...form, description: event.target.value }) }}
            />
            <Button variant="secondary" disabled={selectedRows.length === 0} onClick={openRemap}>
              Reindex with mapping
            </Button>
            <Button disabled={selectedRows.length === 0} onClick={openStart}>
              Start{selectedRows.length > 0 && ` (${selectedRows.length})`}
            </Button>
          </div>
        </>
      ) : (
        <p className={styles.locked}>
          <span className={styles.lockedIcon} aria-hidden="true">🔒</span>
          Test both connections above to view indices
        </p>
      ))}

      <History entries={dashboard.migration?.history ?? []} />

      {dialog?.kind === 'start' && (
        <StartDialog plan={dialog.plan} onSubmit={startMigration} onClose={() => { setDialog(null) }} />
      )}
      {dialog?.kind === 'remap' && (
        <RemapWizard initial={dialog.draft} onSubmit={startMigration} onClose={() => { setDialog(null) }} />
      )}
    </>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Api } from '../api/client'
import type { ClusterInfo, DiskStats, IndexRow, MigrateJob, MigrationState, Side } from '../api/types'

export interface ClusterView {
  info: ClusterInfo | null
  /** Connected and its indices loaded. */
  ok: boolean
  indices: IndexRow[]
  disk: DiskStats | null
  /** Last known address; kept while the cluster is unreachable. */
  host: string
}

export interface Dashboard {
  loaded: boolean
  source: ClusterView
  target: ClusterView
  migration: MigrationState | null
  jobs: MigrateJob[]
  migrating: boolean
  /** A start or Continue, possibly from another tab, is still validating. */
  preparing: boolean
}

const offline = (host = ''): ClusterView => ({ info: null, ok: false, indices: [], disk: null, host })

export const EMPTY_DASHBOARD: Dashboard = {
  loaded: false,
  source: offline(),
  target: offline(),
  migration: null,
  jobs: [],
  migrating: false,
  preparing: false,
}

/** One consistent snapshot of both clusters and the migration. Each part fails
 * independently: an offline destination never hides a healthy source. */
async function load(api: Api, previous: Dashboard): Promise<Dashboard> {
  const [clusters, disk, migration, status] = await Promise.all([
    api.clusters().catch(() => null),
    api.disk().catch(() => null),
    api.migrationState().catch(() => previous.migration),
    api.migrationStatus().catch(() => null),
  ])
  const side = async (name: Side): Promise<ClusterView> => {
    const info = clusters?.[name] ?? null
    const host = info?.host ?? clusters?.hosts?.[name] ?? previous[name].host
    if (!info) return offline(host)
    try {
      return { info, ok: true, indices: await api.indices(name), disk: disk?.[name] ?? null, host }
    } catch {
      return { ...offline(host), info }
    }
  }
  const [source, target] = await Promise.all([side('source'), side('target')])
  return {
    loaded: true,
    source,
    target,
    migration,
    jobs: status ? (status.jobs ?? []) : previous.jobs,
    migrating: status ? status.active : previous.migrating,
    preparing: status ? status.preparing === true : previous.preparing,
  }
}

/** Loads the dashboard and refreshes it every `intervalMs` while the page is visible. */
export function useDashboard(api: Api, intervalMs: number) {
  const [dashboard, setDashboard] = useState<Dashboard>(EMPTY_DASHBOARD)
  const latest = useRef(dashboard)
  const requested = useRef(0)
  const applied = useRef(0)

  const refresh = useCallback(async () => {
    const id = ++requested.current
    const next = await load(api, latest.current)
    // A slow response must not overwrite a newer one.
    if (id < applied.current) return
    applied.current = id
    latest.current = next
    setDashboard(next)
  }, [api])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const tick = async () => {
      if (document.visibilityState !== 'hidden') await refresh()
      if (!stopped) timer = setTimeout(() => void tick(), intervalMs)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [refresh, intervalMs])

  return { dashboard, refresh }
}

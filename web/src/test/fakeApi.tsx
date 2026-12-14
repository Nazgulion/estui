import { render } from '@testing-library/react'
import { vi } from 'vitest'
import type { Api } from '../api/client'
import { ApiContext } from '../api/context'
import type {
  ActionResult,
  ClusterInfo,
  CompatResult,
  DiskStats,
  IndexRow,
  MigrateJob,
  MigrateRequest,
  MigrationState,
  Side,
  TestResult,
} from '../api/types'
import { App } from '../App'

export function cluster(uuid: string, extra: Partial<ClusterInfo> = {}): ClusterInfo {
  return { cluster_name: uuid, cluster_uuid: uuid, version: '8.19.7', node_count: 1, host: `http://${uuid}:9200`, ...extra }
}

export function row(name: string, extra: Partial<IndexRow> = {}): IndexRow {
  return {
    name,
    uuid: `${name}-uuid`,
    status: 'open',
    health: 'green',
    doc_count: 1,
    size_human: '1kb',
    size_bytes: null,
    created_at: null,
    primary: 1,
    replica: 0,
    ...extra,
  }
}

/** `count` indices named prefix000, prefix001, … */
export function rows(prefix: string, count: number): IndexRow[] {
  return Array.from({ length: count }, (_, i) => row(prefix + String(i).padStart(3, '0')))
}

/** An in-memory backend. Tests change its fields to simulate the clusters;
 * every method is a spy, so requests can be asserted. */
export class FakeApi implements Api {
  clustersValue: Record<Side, ClusterInfo | null> = { source: cluster('a'), target: cluster('b') }
  indicesValue: Record<Side, IndexRow[]> = { source: rows('a-', 237), target: rows('b-', 237) }
  diskValue: Record<Side, DiskStats | null> = { source: null, target: null }
  state: MigrationState = {}
  jobs: MigrateJob[] = []
  migrating = false
  preparing = false
  compat: CompatResult | null = null
  actionResults: ((indices: string[]) => ActionResult[]) | null = null

  hosts: Partial<Record<Side, string>> = {}
  clusters = vi.fn(() =>
    Promise.resolve({ source: this.clustersValue.source, target: this.clustersValue.target, hosts: this.hosts }),
  )
  indices = vi.fn((side: Side) =>
    this.clustersValue[side] ? Promise.resolve(this.indicesValue[side]) : Promise.reject(new Error('offline')),
  )
  disk = vi.fn(() => Promise.resolve(this.diskValue))
  migrationState = vi.fn(() => Promise.resolve(this.state))
  migrationStatus = vi.fn(() => Promise.resolve({ active: this.migrating, preparing: this.preparing, jobs: this.jobs }))
  checkCompat = vi.fn(() => (this.compat ? Promise.resolve(this.compat) : Promise.reject(new Error('no active migration'))))
  testConnection = vi.fn((_side: Side, _host: string): Promise<TestResult> => Promise.resolve({ ok: true, info: cluster('a') }))
  indexAction = vi.fn((_action: string, _side: Side, indices: string[], _uuid: string) =>
    Promise.resolve(this.actionResults ? this.actionResults(indices) : indices.map((index) => ({ index, ok: true }))),
  )
  previewQuery = vi.fn((_side: Side, index: string, query: string) => Promise.resolve({ index, count: 42, query }))
  migrate = vi.fn((_request: MigrateRequest) => Promise.resolve({ status: 'started' }))
  continueMigration = vi.fn((_allowLiveSource: boolean) => Promise.resolve({ status: 'started' }))
  stopMigration = vi.fn(() => Promise.resolve({ status: 'stopping' }))
  abandonMigration = vi.fn(() => Promise.resolve({ status: 'abandoned' }))
}

export function renderApp(api: FakeApi, pollInterval = 60_000) {
  return render(
    <ApiContext value={api}>
      <App pollInterval={pollInterval} />
    </ApiContext>,
  )
}

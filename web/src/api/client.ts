import type {
  ActionResult,
  ClustersResponse,
  CompatResult,
  DiskResponse,
  IndexAction,
  IndexRow,
  MigrateRequest,
  MigrationState,
  MigrationStatus,
  PreviewResult,
  Side,
  TestResult,
} from './types'

/** A non-2xx response. `body` keeps extra fields such as `missing` or `collisions`. */
export class ApiError extends Error {
  readonly status: number
  readonly body: Record<string, unknown>

  constructor(status: number, body: Record<string, unknown>) {
    super(typeof body.error === 'string' && body.error ? body.error : `HTTP ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export interface Api {
  clusters(): Promise<ClustersResponse>
  indices(side: Side): Promise<IndexRow[]>
  disk(): Promise<DiskResponse>
  migrationState(): Promise<MigrationState>
  migrationStatus(): Promise<MigrationStatus>
  checkCompat(): Promise<CompatResult>
  testConnection(side: Side, host: string): Promise<TestResult>
  /** Acts on one side's indices, if that side is still the cluster `clusterUUID`. */
  indexAction(action: IndexAction, side: Side, indices: string[], clusterUUID: string): Promise<ActionResult[]>
  previewQuery(side: Side, index: string, query: string): Promise<PreviewResult>
  migrate(request: MigrateRequest): Promise<unknown>
  continueMigration(allowLiveSource: boolean): Promise<unknown>
  stopMigration(): Promise<unknown>
  abandonMigration(): Promise<unknown>
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit =
    body === undefined
      ? { headers: { Accept: 'application/json' } }
      : {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
  const response = await fetch(path, init)
  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON bodies are reported by status below.
  }
  if (!response.ok) {
    throw new ApiError(response.status, isRecord(data) ? data : {})
  }
  return data as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

export const httpApi: Api = {
  clusters: () => request('/api/clusters'),
  indices: async (side) => asArray(await request<IndexRow[] | null>(`/api/indices/${side}`)),
  disk: () => request('/api/disk'),
  migrationState: () => request('/api/migrate/state'),
  migrationStatus: () => request('/api/migrate/status'),
  checkCompat: () => request('/api/check-compat'),
  testConnection: (side, host) =>
    request(side === 'source' ? '/api/test-source' : '/api/test-dest', { host }),
  indexAction: async (action, side, indices, clusterUUID) => {
    const result = await request<{ results?: ActionResult[] }>(`/api/indices/${action}`, {
      side,
      indices,
      cluster_uuid: clusterUUID,
    })
    const results = asArray(result.results)
    if (results.length !== indices.length) throw new Error('Incomplete action response')
    return results
  },
  previewQuery: (side, index, query) => request('/api/preview-query', { host: side, index, query }),
  migrate: (body) => request('/api/migrate', body),
  continueMigration: (allowLiveSource) =>
    request('/api/migrate/continue', { allow_live_source: allowLiveSource }),
  stopMigration: () => request('/api/migrate/stop', {}),
  abandonMigration: () => request('/api/migrate/abandon', {}),
}

/** A readable message for any thrown value, including the server's hints. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const { missing, hint } = error.body
    const parts = [error.message]
    if (Array.isArray(missing) && missing.length) parts.push(`Missing: ${missing.join(', ')}`)
    if (typeof hint === 'string' && hint) parts.push(hint)
    return parts.join('\n')
  }
  return error instanceof Error ? error.message : String(error)
}

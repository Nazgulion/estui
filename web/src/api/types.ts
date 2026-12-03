// Mirrors the JSON written by internal/web and internal/elastic. Field names
// stay snake_case so these types can be compared with the Go structs directly.

export type Side = 'source' | 'target'
export type Direction = 'source->target' | 'target->source'

export interface IndexRow {
  name: string
  health: string
  status: string
  doc_count: number
  size_human: string
  size_bytes: number | null
  created_at: number | null
  primary: number
  replica: number
  uuid: string
}

export interface DiskStats {
  total_bytes: number
  available_bytes: number
  used_percent: number
  total_human: string
  available_human: string
}

export interface ClusterInfo {
  cluster_name: string
  cluster_uuid: string
  version: string
  /** Missing when the cluster health lookup failed. */
  node_count?: number
  host: string
}

export interface ClustersResponse {
  source: ClusterInfo | null
  target: ClusterInfo | null
  errors?: Partial<Record<Side, string>>
  /** Configured addresses, reported even when a cluster is unreachable. */
  hosts?: Partial<Record<Side, string>>
}

export interface DiskResponse {
  source: DiskStats | null
  target: DiskStats | null
}

export type JobStatus =
  | 'queued'
  | 'running'
  | 'verifying'
  | 'verified'
  | 'completed'
  | 'copied_live'
  | 'skipped'
  | 'failed'
  | 'abandoned'

export type OriginalAction = 'keep' | 'backup' | 'delete'

export interface RemapState {
  options: {
    mapping?: unknown
    destination: string
    original_action: OriginalAction
    backup_index?: string
    source_uuid: string
  }
  phase?: string
  backup_index?: string
  source_deleted?: boolean
}

/** Recovery fields shared by running jobs and saved checkpoints. */
export interface IndexCheckpoint {
  allow_live_source?: boolean
  target_index?: string
  remap?: RemapState
  source_write_blocked?: boolean
  status: JobStatus
  error?: string
  logs?: string[]
}

export interface IndexState extends IndexCheckpoint {
  name: string
  docs_total: number
  transferred: number
}

export interface ConnectionState {
  host: string
  cluster_name: string
  cluster_uuid: string
}

interface MigrationRecord {
  allow_live_source?: boolean
  description: string
  query?: string
  direction?: Direction
  source: ConnectionState
  dest: ConnectionState
  indices: IndexState[]
  started_at: string
}

export interface ActiveMigration extends MigrationRecord {
  updated_at?: string
}

export interface HistoryEntry extends MigrationRecord {
  completed_at: string
}

export interface MigrationState {
  active?: ActiveMigration | null
  history?: HistoryEntry[] | null
}

export interface MigrateJob extends IndexCheckpoint {
  source_index: string
  progress: number
  total: number
}

export interface MigrationStatus {
  active: boolean
  /** A start or Continue is validating against the clusters. */
  preparing?: boolean
  jobs: MigrateJob[] | null
}

interface ClusterRef {
  uuid: string
  name: string
  host: string
}

export interface CompatSide {
  match: boolean
  role: string
  saved: ClusterRef
  current?: ClusterRef
}

export interface CompatResult {
  source: CompatSide
  dest: CompatSide
  compatible: boolean
  swapped?: boolean
}

export type TestResult = { ok: true; info: ClusterInfo } | { ok: false; error: string }

export type IndexAction = 'delete' | 'open' | 'close'

export interface ActionResult {
  index: string
  ok: boolean
  error?: string
}

export interface RemapRequest {
  /** The mapping text exactly as supplied; parsing could round large numbers. */
  mapping: string
  destination: string
  original_action: OriginalAction
  backup_index: string
  source_uuid: string
  confirm_removal: boolean
}

export type CollisionAction = 'rename' | 'overwrite'

export interface MigrateRequest {
  indices: string[]
  description: string
  direction: Direction
  query: string
  source_uuid: string | undefined
  target_uuid: string | undefined
  allow_live_source: boolean
  collision_action?: CollisionAction
  overwrite_uuids?: Record<string, string>
  remaps?: Record<string, RemapRequest>
}

export interface PreviewResult {
  index: string
  count: number
  query: string
}

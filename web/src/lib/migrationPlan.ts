import type { ClusterInfo, Direction, IndexRow, MigrateRequest, CollisionAction } from '../api/types'

export interface NodeLabels {
  a: { tag: string; info: ClusterInfo | null; host: string }
  b: { tag: string; info: ClusterInfo | null; host: string }
}

/** Everything the Start dialog shows and sends, captured when it opens. A
 * reconnect or a refresh while the dialog is open cannot change what is sent. */
export interface MigrationPlan {
  names: string[]
  description: string
  direction: Direction
  query: string
  sourceUUID: string | undefined
  targetUUID: string | undefined
  /** Destination index UUIDs for the names that already exist there. */
  overwriteUUIDs: Record<string, string>
  local: boolean
  existing: string[]
  newOnly: string[]
  nodeA: { label: string; host: string }
  nodeB: { label: string; host: string }
  directionText: string
  destination: { name: string; tag: string; host: string }
}

const tagSuffix = (tag: string) => (tag ? ` (${tag})` : '')

export function planMigration(input: {
  names: string[]
  description: string
  direction: Direction
  query: string
  source: readonly IndexRow[]
  target: readonly IndexRow[]
  nodes: NodeLabels
}): MigrationPlan {
  const { names, direction, nodes } = input
  const forward = direction === 'source->target'
  const destinations = forward ? input.target : input.source
  const sourceUUID = nodes.a.info?.cluster_uuid
  const targetUUID = nodes.b.info?.cluster_uuid
  const overwriteUUIDs: Record<string, string> = Object.create(null) as Record<string, string>
  for (const name of names) {
    const existing = destinations.find((index) => index.name === name)
    if (existing) overwriteUUIDs[name] = existing.uuid
  }
  const existing = names.filter((name) => name in overwriteUUIDs)
  const label = (node: NodeLabels['a'], fallback: string) =>
    (node.tag ? `${node.tag} — ` : '') + (node.info?.cluster_name ?? fallback)
  const a = `Node A${tagSuffix(nodes.a.tag)}`
  const b = `Node B${tagSuffix(nodes.b.tag)}`
  return {
    names: [...names],
    description: input.description,
    direction,
    query: input.query,
    sourceUUID,
    targetUUID,
    overwriteUUIDs,
    local: Boolean(sourceUUID) && sourceUUID === targetUUID,
    existing,
    newOnly: names.filter((name) => !existing.includes(name)),
    nodeA: { label: label(nodes.a, 'Node A'), host: nodes.a.host },
    nodeB: { label: label(nodes.b, 'Node B'), host: nodes.b.host },
    directionText: forward ? `From ${a} to ${b}` : `From ${b} to ${a}`,
    destination: forward
      ? { name: 'Node B', tag: tagSuffix(nodes.b.tag), host: nodes.b.host }
      : { name: 'Node A', tag: tagSuffix(nodes.a.tag), host: nodes.a.host },
  }
}

export class PlanError extends Error {}

/** The request for a confirmed plan, or a PlanError explaining what is missing. */
export function migrationRequest(
  plan: MigrationPlan,
  choice: { collision: CollisionAction; acknowledged: boolean; allowLiveSource: boolean },
): MigrateRequest {
  const collision: CollisionAction | undefined = plan.local ? 'rename' : plan.existing.length ? choice.collision : undefined
  if (choice.allowLiveSource && collision === 'overwrite') {
    throw new PlanError('Live copy cannot overwrite an existing destination. Choose a separate copy.')
  }
  if (collision === 'overwrite' && !choice.acknowledged) {
    throw new PlanError('Confirm that the old destination data will be permanently deleted.')
  }
  return {
    indices: [...plan.names],
    description: plan.description,
    direction: plan.direction,
    query: plan.query,
    source_uuid: plan.sourceUUID,
    target_uuid: plan.targetUUID,
    allow_live_source: choice.allowLiveSource,
    ...(collision ? { collision_action: collision } : {}),
    overwrite_uuids: collision === 'overwrite' ? { ...plan.overwriteUUIDs } : {},
  }
}

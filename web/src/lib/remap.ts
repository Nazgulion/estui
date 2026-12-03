import type { Direction, MigrateRequest, OriginalAction, RemapRequest } from '../api/types'

export const MAX_MAPPING_BYTES = 1024 * 1024

/** A name with a random suffix, so a new index never collides with an old one. */
export function remapName(prefix: string, name: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${prefix}${Array.from(name).slice(0, 45).join('')}_${suffix}`
}

/** Throws unless the text is a JSON object within the size limit. The text
 * itself is sent unchanged: JSON.parse would round integers above 2^53, such as
 * a long field's null_value. */
export function validateMappingText(raw: string): void {
  if (new TextEncoder().encode(raw).length > MAX_MAPPING_BYTES) {
    throw new Error('Mapping exceeds 1 MiB.')
  }
  let mapping: unknown
  try {
    mapping = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Mapping is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    })
  }
  if (!mapping || Array.isArray(mapping) || typeof mapping !== 'object') {
    throw new Error('Mapping must be a JSON object.')
  }
}

export interface RemapPlan {
  name: string
  sourceUUID: string
  mapping: string
  destination: string
  originalAction: OriginalAction
  backupIndex: string
}

/** A mapping reindex plan. Cluster identities and the direction are captured
 * when the editor opens, so a later reconnect cannot redirect it. */
export interface RemapDraft {
  description: string
  direction: Direction
  query: string
  sourceUUID: string | undefined
  targetUUID: string | undefined
  from: string
  to: string
  allowLiveSource: boolean
  plans: RemapPlan[]
}

export function newPlan(name: string, sourceUUID: string): RemapPlan {
  return {
    name,
    sourceUUID,
    mapping: '',
    destination: remapName('tmp_reindexed_', name),
    originalAction: 'keep',
    backupIndex: remapName('original_', name),
  }
}

/** Checks every plan and returns them with trimmed names, or throws the first problem. */
export function validateDraft(draft: RemapDraft): RemapPlan[] {
  return draft.plans.map((plan) => {
    if (draft.allowLiveSource && plan.originalAction !== 'keep') {
      throw new Error('Live copy requires Keep original unchanged; source backup/removal is disabled.')
    }
    try {
      validateMappingText(plan.mapping)
    } catch (error) {
      throw new Error(`${plan.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
    const destination = plan.destination.trim()
    const backupIndex = plan.backupIndex.trim()
    if (!destination || destination === plan.name) {
      throw new Error(`Choose a new destination name for ${plan.name}`)
    }
    if (
      plan.originalAction === 'backup' &&
      (!backupIndex || backupIndex === plan.name || backupIndex === destination)
    ) {
      throw new Error(`Choose a distinct backup name for ${plan.name}`)
    }
    if (plan.originalAction === 'delete' && draft.query && draft.query !== '*') {
      throw new Error('Filtered reindex requires keeping the original or making a full backup.')
    }
    return { ...plan, destination, backupIndex }
  })
}

export function removesOriginal(draft: RemapDraft): boolean {
  return draft.plans.some((plan) => plan.originalAction !== 'keep')
}

export function buildRemapRequest(draft: RemapDraft, acknowledged: boolean): MigrateRequest {
  const remaps: Record<string, RemapRequest> = Object.create(null) as Record<string, RemapRequest>
  for (const plan of draft.plans) {
    remaps[plan.name] = {
      mapping: plan.mapping,
      destination: plan.destination,
      original_action: plan.originalAction,
      backup_index: plan.originalAction === 'backup' ? plan.backupIndex : '',
      source_uuid: plan.sourceUUID,
      confirm_removal: plan.originalAction !== 'keep' && acknowledged,
    }
  }
  return {
    indices: draft.plans.map((plan) => plan.name),
    description: draft.description,
    direction: draft.direction,
    query: draft.query,
    source_uuid: draft.sourceUUID,
    target_uuid: draft.targetUUID,
    allow_live_source: draft.allowLiveSource,
    remaps,
  }
}

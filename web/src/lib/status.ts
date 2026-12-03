import type { IndexCheckpoint, JobStatus, RemapState } from '../api/types'

export type ProgressKind = 'live' | 'done' | 'running' | 'fail' | 'pending'

export function isFinished(status: JobStatus): boolean {
  return status === 'completed' || status === 'copied_live' || status === 'skipped'
}

export function progressKind(status: JobStatus): ProgressKind {
  switch (status) {
    case 'copied_live':
      return 'live'
    case 'completed':
    case 'skipped':
      return 'done'
    case 'running':
      return 'running'
    case 'failed':
      return 'fail'
    default:
      return 'pending'
  }
}

export function statusLabel(status: JobStatus): string {
  return status === 'copied_live' ? 'Live copy' : status
}

/** What a live copy did and did not guarantee, or null for a strict copy. */
export function liveCopySummary(index: IndexCheckpoint): string | null {
  if (!index.allow_live_source) return null
  if (index.status !== 'copied_live') {
    return 'Live copy: original source retained; closed sources are temporarily opened and restored. Verification covers captured documents only; later writes are not synchronized.'
  }
  const destination =
    index.source_write_blocked === false
      ? ' Destination closed; temporary write block removed to match the source.'
      : ' Destination closed with writes blocked.'
  return (
    'Captured documents verified. Current-source equality is not verified; later writes are not synchronized. Original source retained; initial open/closed state restored.' +
    destination
  )
}

export function remapSummary(remap: RemapState | undefined): string | null {
  if (!remap?.options.mapping) return null
  if (remap.phase === 'delete_pending') {
    return 'Original deletion outcome unknown; manual reconciliation required · Destination and backup copies retained'
  }
  let text = remap.source_deleted ? 'Original removed' : 'Original retained'
  if (remap.backup_index) text += ` · Backup on source: ${remap.backup_index}`
  return text
}

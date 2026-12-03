import type { IndexCheckpoint } from '../../api/types'
import { ProgressMark, Summary } from '../../components/ui/primitives'
import { liveCopySummary, remapSummary } from '../../lib/status'

/** The source → destination name, when the destination differs. */
export function indexRoute(name: string, target?: string): string {
  return target && target !== name ? `${name} → ${target}` : name
}

export function ProgressDots({ kind }: { kind: Parameters<typeof ProgressMark>[0]['kind'] }) {
  return Array.from({ length: 10 }, (_, i) => <ProgressMark key={i} kind={kind} />)
}

export function CheckpointNotes({ index }: { index: IndexCheckpoint }) {
  return (
    <>
      <Summary tone="remap" text={remapSummary(index.remap)} />
      <Summary tone="live" text={liveCopySummary(index)} />
    </>
  )
}

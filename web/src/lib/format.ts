export function formatCount(value: number | null | undefined): string {
  return value ? value.toLocaleString() : '0'
}

/** ISO timestamp and a compact UTC label, or null for a missing or invalid time. */
export function formatCreated(ms: number | null | undefined): { iso: string; label: string } | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return null
  const iso = date.toISOString()
  return { iso, label: iso.slice(0, 16).replace('T', ' ') }
}

export function formatDuration(start: string, end: string): string | null {
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (!(ms > 0)) return null
  const seconds = Math.floor(ms / 1000)
  return (seconds >= 60 ? `${Math.floor(seconds / 60)}m ` : '') + `${seconds % 60}s`
}

export function formatDate(value: string): string {
  return new Date(value).toLocaleString()
}

export type DiskLevel = 'safe' | 'warn' | 'danger'

export function diskLevel(usedPercent: number): DiskLevel {
  return usedPercent > 85 ? 'danger' : usedPercent > 75 ? 'warn' : 'safe'
}

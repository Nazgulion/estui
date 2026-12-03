import { describe, expect, it } from 'vitest'
import { liveCopySummary, progressKind, remapSummary } from './status'

describe('status text', () => {
  it('explains the restored destination write state of a live copy', () => {
    expect(liveCopySummary({ status: 'copied_live', allow_live_source: true, source_write_blocked: false })).toMatch(/temporary write block removed/)
    expect(liveCopySummary({ status: 'copied_live', allow_live_source: true, source_write_blocked: true })).toMatch(/writes blocked/)
    expect(liveCopySummary({ status: 'running', allow_live_source: true })).toMatch(/captured documents only/)
    expect(liveCopySummary({ status: 'completed' })).toBeNull()
  })

  it('reports an uncertain original deletion', () => {
    const options = { mapping: {}, destination: 'd', original_action: 'delete' as const, source_uuid: 'u' }
    expect(remapSummary({ options, phase: 'delete_pending' })).toMatch(/manual reconciliation/)
    expect(remapSummary({ options, source_deleted: true, backup_index: 'bak' })).toBe('Original removed · Backup on source: bak')
    expect(remapSummary(undefined)).toBeNull()
  })

  it('maps statuses to progress marks', () => {
    expect(progressKind('copied_live')).toBe('live')
    expect(progressKind('skipped')).toBe('done')
    expect(progressKind('verifying')).toBe('pending')
  })
})

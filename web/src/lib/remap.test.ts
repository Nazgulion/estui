import { describe, expect, it } from 'vitest'
import { buildRemapRequest, newPlan, remapName, validateDraft, validateMappingText, type RemapDraft } from './remap'

function draft(patch: Partial<RemapDraft> = {}): RemapDraft {
  return {
    description: '',
    direction: 'source->target',
    query: '',
    sourceUUID: 'a',
    targetUUID: 'b',
    from: 'http://a',
    to: 'http://b',
    allowLiveSource: false,
    plans: [{ ...newPlan('test', 'test-uuid'), mapping: '{}' }],
    ...patch,
  }
}

describe('mapping text', () => {
  it('accepts only JSON objects within 1 MiB', () => {
    expect(() => { validateMappingText('{"properties":{}}') }).not.toThrow()
    expect(() => { validateMappingText('{oops') }).toThrow(/not valid JSON/)
    expect(() => { validateMappingText('[]') }).toThrow(/JSON object/)
    expect(() => { validateMappingText('null') }).toThrow(/JSON object/)
    expect(() => { validateMappingText(`{"a":"${'x'.repeat(1024 * 1024)}"}`) }).toThrow(/exceeds 1 MiB/)
  })

  it('keeps the exact text, including integers beyond 2^53', () => {
    const raw = '{"properties":{"v":{"type":"long","null_value":9007199254740993}}}'
    const request = buildRemapRequest(draft({ plans: [{ ...newPlan('test', 'test-uuid'), mapping: raw }] }), false)
    expect(request.remaps?.test?.mapping).toBe(raw)
  })
})

describe('plans', () => {
  it('generates distinct, bounded names', () => {
    const name = remapName('tmp_reindexed_', 'x'.repeat(100))
    expect(name).toMatch(/^tmp_reindexed_x{45}_[0-9a-f]{16}$/)
    expect(remapName('p_', 'n')).not.toBe(remapName('p_', 'n'))
  })

  it('rejects removing the original of a filtered copy without a backup', () => {
    const plans = [{ ...newPlan('test', 'u'), mapping: '{}', originalAction: 'delete' as const }]
    expect(() => validateDraft(draft({ query: 'v:1', plans }))).toThrow(/full backup/)
    expect(() => validateDraft(draft({ query: '*', plans }))).not.toThrow()
  })

  it('requires distinct destination and backup names', () => {
    const plan = { ...newPlan('test', 'u'), mapping: '{}' }
    expect(() => validateDraft(draft({ plans: [{ ...plan, destination: ' test ' }] }))).toThrow(/new destination/)
    expect(() => validateDraft(draft({ plans: [{ ...plan, originalAction: 'backup', backupIndex: plan.destination }] }))).toThrow(/distinct backup/)
    expect(validateDraft(draft({ plans: [{ ...plan, destination: '  trimmed  ' }] }))[0]?.destination).toBe('trimmed')
  })

  it('never removes the original during a live copy', () => {
    const plans = [{ ...newPlan('test', 'u'), mapping: '{}', originalAction: 'backup' as const }]
    expect(() => validateDraft(draft({ allowLiveSource: true, plans }))).toThrow(/Keep original unchanged/)
  })

  it('confirms removal only when acknowledged and sends a backup name only for backups', () => {
    const plan = { ...newPlan('constructor', 'u'), mapping: '{}' }
    const request = buildRemapRequest(draft({ plans: [{ ...plan, originalAction: 'delete' }] }), true)
    const remaps = new Map(Object.entries(request.remaps ?? {}))
    expect(remaps.get('constructor')).toMatchObject({ original_action: 'delete', backup_index: '', confirm_removal: true, source_uuid: 'u' })
    const kept = buildRemapRequest(draft({ plans: [plan] }), true)
    expect(new Map(Object.entries(kept.remaps ?? {})).get('constructor')?.confirm_removal).toBe(false)
    expect(kept).toMatchObject({ indices: ['constructor'], source_uuid: 'a', target_uuid: 'b', direction: 'source->target' })
  })
})

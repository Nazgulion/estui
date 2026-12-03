import { describe, expect, it } from 'vitest'
import { cluster, row } from '../test/fakeApi'
import { migrationRequest, planMigration, PlanError } from './migrationPlan'

function plan(local = false) {
  return planMigration({
    names: ['test', 'fresh'],
    description: 'review',
    direction: 'source->target',
    query: 'status:active',
    source: [row('test'), row('fresh')],
    target: [row('test', { uuid: 'confirmed-destination' })],
    nodes: {
      a: { tag: 'Prod', info: cluster('a'), host: 'http://a' },
      b: { tag: '', info: cluster(local ? 'a' : 'b'), host: 'http://b' },
    },
  })
}

const choice = { collision: 'rename', acknowledged: false, allowLiveSource: false } as const

describe('migration plan', () => {
  it('records existing destinations with their UUIDs', () => {
    const p = plan()
    expect(p).toMatchObject({ existing: ['test'], newOnly: ['fresh'], local: false, directionText: 'From Node A (Prod) to Node B' })
    expect(p.overwriteUUIDs).toEqual({ test: 'confirmed-destination' })
    expect(p.nodeA.label).toBe('Prod — a')
  })

  it('sends the chosen collision action with the confirmed identities', () => {
    expect(migrationRequest(plan(), choice)).toMatchObject({
      collision_action: 'rename',
      overwrite_uuids: {},
      source_uuid: 'a',
      target_uuid: 'b',
      query: 'status:active',
      allow_live_source: false,
    })
    expect(migrationRequest(plan(), { ...choice, collision: 'overwrite', acknowledged: true }).overwrite_uuids).toEqual({
      test: 'confirmed-destination',
    })
  })

  it('requires acknowledgement to overwrite and forbids overwrite for live copies', () => {
    expect(() => migrationRequest(plan(), { ...choice, collision: 'overwrite' })).toThrow(PlanError)
    expect(() => migrationRequest(plan(), { ...choice, collision: 'overwrite', acknowledged: true, allowLiveSource: true })).toThrow(/cannot overwrite/)
  })

  it('always copies to a new name on the same cluster', () => {
    const request = migrationRequest(plan(true), { ...choice, collision: 'overwrite' })
    expect(request.collision_action).toBe('rename')
    expect(request.overwrite_uuids).toEqual({})
  })
})

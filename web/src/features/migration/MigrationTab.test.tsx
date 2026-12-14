import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { ActiveMigration } from '../../api/types'
import { cluster, FakeApi, renderApp, row } from '../../test/fakeApi'

type User = ReturnType<typeof userEvent.setup>

async function openMigration(api = new FakeApi(), pollInterval?: number) {
  const user = userEvent.setup()
  renderApp(api, pollInterval)
  await screen.findByRole('table', { name: 'Indices' })
  await user.click(screen.getByRole('tab', { name: 'Migration' }))
  return { api, user }
}

const panel = (name: 'Node A indices' | 'Node B indices') => screen.getByRole('region', { name })
const panelNames = (name: 'Node A indices' | 'Node B indices') =>
  within(panel(name))
    .getAllByRole('row')
    .slice(1)
    .map((tr) => tr.querySelectorAll('td')[1]?.textContent)

function interrupted(patch: Partial<ActiveMigration> = {}): ActiveMigration {
  return {
    description: 'Nightly',
    started_at: '2026-12-02T10:00:00Z',
    source: { host: 'http://saved-source:9200', cluster_name: 'a', cluster_uuid: 'a' },
    dest: { host: 'http://saved-target:9200', cluster_name: 'b', cluster_uuid: 'b' },
    indices: [{ name: 'test', status: 'failed', docs_total: 10, transferred: 4, error: 'stopped by operator' }],
    ...patch,
  }
}

async function selectAndStart(user: User, names: string[]) {
  for (const name of names) await user.click(within(panel('Node A indices')).getByText(name))
  await user.click(screen.getByRole('button', { name: `Start (${names.length})` }))
  return screen.getByRole('dialog', { name: /Start Migration/ })
}

describe('endpoints', () => {
  it('shows the hosts the backend is connected to', async () => {
    const api = new FakeApi()
    api.clustersValue = { source: cluster('a', { host: 'https://production-a' }), target: cluster('b', { host: 'https://production-b' }) }
    await openMigration(api)
    expect(screen.getByLabelText('Node A host')).toHaveValue('https://production-a')
    expect(screen.getByLabelText('Node B host')).toHaveValue('https://production-b')
  })

  it('shows node counts including zero and both disk bars', async () => {
    const api = new FakeApi()
    api.clustersValue = { source: cluster('a', { node_count: 0 }), target: cluster('b', { node_count: 3 }) }
    api.diskValue = {
      source: { used_percent: 80, total_human: '1 GB', total_bytes: 1, available_bytes: 1, available_human: '' },
      target: { used_percent: 10, total_human: '2 GB', total_bytes: 1, available_bytes: 1, available_human: '' },
    }
    await openMigration(api)
    expect(screen.getByText(/· 0 nodes/)).toBeInTheDocument()
    expect(screen.getByText(/· 3 nodes/)).toBeInTheDocument()
    expect(screen.getAllByRole('meter')).toHaveLength(2)
    expect(screen.getByText('80% full, 20% free · 1 GB')).toBeInTheDocument()
  })

  it('keeps a typed host through refreshes until a test succeeds', async () => {
    const { api, user } = await openMigration(new FakeApi(), 20)
    const input = screen.getByLabelText('Node B host')
    await user.clear(input)
    await user.type(input, 'http://new-target:9200')
    const calls = api.clusters.mock.calls.length
    await waitFor(() => { expect(api.clusters.mock.calls.length).toBeGreaterThan(calls + 1) })
    expect(input).toHaveValue('http://new-target:9200')
    await user.click(within(screen.getByRole('form', { name: 'Node B connection' })).getByRole('button', { name: 'Test' }))
    expect(api.testConnection).toHaveBeenCalledWith('target', 'http://new-target:9200')
  })
})

describe('index panels', () => {
  it('paginate and filter independently', async () => {
    const { user } = await openMigration()
    expect(panelNames('Node A indices')).toHaveLength(25)
    await user.click(within(panel('Node B indices')).getByRole('button', { name: 'Node B indices: Last page' }))
    expect(panelNames('Node B indices')[0]).toBe('b-225')
    expect(panelNames('Node A indices')[0]).toBe('a-000')
    await user.type(screen.getByLabelText('Filter Node A indices'), '^a-236$')
    expect(panelNames('Node A indices')).toEqual(['a-236'])
    expect(panelNames('Node B indices')[0]).toBe('b-225')
  })

  it('start only from the copy source, while Node B keeps its own selection', async () => {
    const { user } = await openMigration()
    await user.click(within(panel('Node B indices')).getByText('b-001'))
    expect(within(panel('Node B indices')).getByText('Selected: 1')).toBeInTheDocument()
    expect(screen.getByText('0 selected on Node A')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
  })

  it('clear the selection when the direction flips and then select on Node B', async () => {
    const { user } = await openMigration()
    await user.click(within(panel('Node A indices')).getByText('a-001'))
    expect(screen.getByText('1 selected on Node A')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Flip direction/ }))
    expect(screen.getByText('0 selected on Node B')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Flip direction/ }))
    expect(screen.getByText('0 selected on Node A')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Flip direction/ }))
    await user.type(screen.getByLabelText('Filter Node B indices'), '^b-1')
    await user.click(within(panel('Node B indices')).getByRole('button', { name: 'All matches' }))
    expect(screen.getByText('100 selected on Node B')).toBeInTheDocument()
    await user.click(within(panel('Node B indices')).getByRole('button', { name: 'Clear matches' }))
    expect(screen.getByText('0 selected on Node B')).toBeInTheDocument()
  })

  for (const [side, name, prefix, uuid] of [
    ['source', 'Node A indices', 'a', 'a'],
    ['target', 'Node B indices', 'b', 'b'],
  ] as const) {
    it(`open, close and delete on ${name.slice(0, 6)} after confirming`, async () => {
      const api = new FakeApi()
      api.actionResults = (indices) => indices.map((index) => ({ index, ok: index !== `${prefix}-002`, error: 'forbidden' }))
      const { user } = await openMigration(api)
      const own = within(panel(name))
      expect(own.getByRole('button', { name: 'Delete' })).toBeDisabled()
      await user.click(own.getByText(`${prefix}-001`))
      await user.click(own.getByText(`${prefix}-002`))
      await user.click(own.getByRole('button', { name: 'Delete' }))

      const dialog = screen.getByRole('dialog', { name: `⚠ Delete 2 indices on ${name.slice(0, 6)}?` })
      expect(dialog).toHaveTextContent(`Delete 2 indices on ${name.slice(0, 6)} (${uuid})? Cannot be undone.`)
      await user.click(within(dialog).getByRole('button', { name: 'Yes' }))
      expect(api.indexAction).toHaveBeenCalledWith('delete', side, [`${prefix}-001`, `${prefix}-002`], uuid)
      expect(await own.findByRole('alert')).toHaveTextContent(`1 succeeded, 1 failed: ${prefix}-002: forbidden`)
      // The failure stays selected for a retry; the other panel is untouched.
      expect(own.getByText('Selected: 1')).toBeInTheDocument()
      expect(own.getByRole('checkbox', { name: `Select ${prefix}-002` })).toBeChecked()
    })
  }

  it('preview the selected Node B index when copying in reverse', async () => {
    const { api, user } = await openMigration()
    await user.click(screen.getByRole('button', { name: /Flip direction/ }))
    await user.click(within(panel('Node B indices')).getByText('b-001'))
    await user.type(screen.getByLabelText('Lucene query'), 'status:active')
    await user.selectOptions(screen.getByLabelText('Preview index'), 'b-001')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(api.previewQuery).toHaveBeenCalledWith('target', 'b-001', 'status:active')
    expect(await screen.findByText('42 docs match')).toBeInTheDocument()
  })
})

describe('start dialog', () => {
  it('names the connected hosts, not an untested host being typed', async () => {
    const api = new FakeApi()
    api.clustersValue = { source: cluster('a', { host: 'http://prod-a:9200' }), target: cluster('b', { host: 'http://prod-b:9200' }) }
    const { user } = await openMigration(api)
    const nodeB = screen.getByLabelText('Node B host')
    await user.clear(nodeB)
    await user.type(nodeB, 'http://staging-b:9200')

    const dialog = await selectAndStart(user, ['a-001'])
    expect(dialog).toHaveTextContent('http://prod-b:9200')
    expect(dialog).not.toHaveTextContent('staging-b')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await user.click(screen.getByRole('button', { name: 'Reindex with mapping' }))
    const wizard = await screen.findByRole('dialog')
    expect(wizard).toHaveTextContent('http://prod-a:9200')
    expect(wizard).toHaveTextContent('http://prod-b:9200')
    expect(wizard).not.toHaveTextContent('staging-b')
  })

  for (const choice of ['rename', 'overwrite'] as const) {
    it(`sends the ${choice} choice with the identities confirmed when it opened`, async () => {
      const api = new FakeApi()
      api.indicesValue = { source: [row('test', { uuid: 'source-index' })], target: [row('test', { uuid: 'confirmed-destination' })] }
      const { user } = await openMigration(api, 20)
      await user.type(screen.getByLabelText('Lucene query'), 'status:active')
      const dialog = await selectAndStart(user, ['test'])

      // A reconnect while the dialog is open must not change what is sent.
      api.clustersValue.source = cluster('changed')
      api.indicesValue.target = [row('test', { uuid: 'replacement' })]
      const calls = api.clusters.mock.calls.length
      await waitFor(() => { expect(api.clusters.mock.calls.length).toBeGreaterThan(calls + 1) })

      await user.click(within(dialog).getByRole('radio', { name: choice === 'rename' ? /new name/ : /Overwrite/ }))
      if (choice === 'overwrite') await user.click(within(dialog).getByRole('checkbox', { name: /permanently deletes/ }))
      await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))

      expect(api.migrate).toHaveBeenCalledTimes(1)
      expect(api.migrate.mock.calls[0]?.[0]).toMatchObject({
        collision_action: choice,
        source_uuid: 'a',
        target_uuid: 'b',
        direction: 'source->target',
        query: 'status:active',
        overwrite_uuids: choice === 'overwrite' ? { test: 'confirmed-destination' } : {},
      })
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    })
  }

  it('requires acknowledging that overwrite deletes data', async () => {
    const api = new FakeApi()
    api.indicesValue = { source: [row('test')], target: [row('test')] }
    const { user } = await openMigration(api)
    const dialog = await selectAndStart(user, ['test'])
    await user.click(within(dialog).getByRole('radio', { name: /Overwrite/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))
    expect(api.migrate).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/permanently deleted/)
  })

  it('uses a prefixed copy and offers no overwrite on the same cluster', async () => {
    const api = new FakeApi()
    api.clustersValue.target = cluster('a')
    api.indicesValue = { source: [row('test')], target: [row('test')] }
    const { user } = await openMigration(api)
    const dialog = await selectAndStart(user, ['test'])
    expect(within(dialog).getByText(/test → reindex_test_/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('radio')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))
    expect(api.migrate.mock.calls[0]?.[0]).toMatchObject({ collision_action: 'rename', overwrite_uuids: {} })
  })

  it('makes live copy an explicit choice that cannot overwrite', async () => {
    const api = new FakeApi()
    api.indicesValue = { source: [row('test'), row('new')], target: [row('test')] }
    const { user } = await openMigration(api)
    let dialog = await selectAndStart(user, ['test'])
    expect(within(dialog).getByText(/later additions, updates and deletions are not synchronized/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: /Allow live copy/ }))
    await user.click(within(dialog).getByRole('radio', { name: /Overwrite/ }))
    await user.click(within(dialog).getByRole('checkbox', { name: /permanently deletes/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))
    expect(api.migrate).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/cannot overwrite/)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(within(panel('Node A indices')).getByText('test')) // deselect
    dialog = await selectAndStart(user, ['new'])
    await user.click(within(dialog).getByRole('checkbox', { name: /Allow live copy/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))
    expect(api.migrate.mock.calls[0]?.[0]).toMatchObject({ indices: ['new'], allow_live_source: true })
  })

  it('keeps the dialog open with the server error and hints', async () => {
    const api = new FakeApi()
    api.indicesValue = { source: [row('test')], target: [] }
    api.migrate.mockRejectedValueOnce(new Error('destination indices already exist'))
    const { user } = await openMigration(api)
    const dialog = await selectAndStart(user, ['test'])
    await user.click(within(dialog).getByRole('button', { name: 'Yes, migrate' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Migration failed: destination indices already exist')
  })
})

describe('interrupted migration', () => {
  it('offers both reconnection fields but no new migration', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    await openMigration(api)
    expect(screen.getByLabelText('Node A host')).toBeInTheDocument()
    expect(screen.getByLabelText('Node B host')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Reconnect' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check Compat' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reindex with mapping' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Flip direction/ })).toBeNull()
    expect(screen.getByText('stopped by operator')).toBeInTheDocument()
    expect(screen.getByText('failed 4/10')).toBeInTheDocument()
  })

  it('fills a saved endpoint without connecting', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    const { user } = await openMigration(api)
    const row = screen.getByRole('form', { name: 'Node B connection' })
    await user.click(within(row).getByRole('button', { name: 'Use saved endpoint' }))
    expect(screen.getByLabelText('Node B host')).toHaveValue('http://saved-target:9200')
    expect(screen.getByLabelText('Node B host')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'http://saved-source:9200' }))
    expect(screen.getByLabelText('Node A host')).toHaveValue('http://saved-source:9200')
    expect(api.testConnection).not.toHaveBeenCalled()
  })

  it('sends live consent with Continue', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    const { user } = await openMigration(api)
    await user.click(screen.getByRole('checkbox', { name: /Allow live copy/ }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(api.continueMigration).toHaveBeenCalledWith(true)
  })

  it('locks the recovery actions while Continue reverifies completed copies', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    let finish: ((result: { status: string }) => void) | undefined
    api.continueMigration.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const { user } = await openMigration(api)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(screen.getByRole('button', { name: 'Verifying…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Abandon' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Check Compat' })).toBeDisabled()
    expect(screen.getByText('Verifying completed copies…')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Verifying…' }))
    expect(api.continueMigration).toHaveBeenCalledTimes(1)
    finish?.({ status: 'started' })
    expect(await screen.findByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it('shows a Continue started from another tab', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    api.preparing = true
    await openMigration(api)
    expect(screen.getByRole('button', { name: 'Verifying…' })).toBeDisabled()
  })

  it('reports a refused Continue', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    api.continueMigration.mockRejectedValueOnce(new Error('connected clusters do not match the saved migration'))
    const { user } = await openMigration(api)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Continue failed: connected clusters do not match')
  })

  it('swaps endpoints, reconnects both and continues when roles are swapped', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    api.compat = {
      compatible: false,
      swapped: true,
      source: { match: false, role: 'source', saved: { uuid: 'a', name: 'a', host: 'h1' }, current: { uuid: 'b', name: 'b', host: 'h2' } },
      dest: { match: false, role: 'destination', saved: { uuid: 'b', name: 'b', host: 'h2' }, current: { uuid: 'a', name: 'a', host: 'h1' } },
    }
    const { user } = await openMigration(api)
    await user.click(screen.getByRole('button', { name: 'Check Compat' }))
    expect(await screen.findByText('⚠ Roles swapped')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Swap & Continue' }))
    await waitFor(() => { expect(api.continueMigration).toHaveBeenCalledWith(false) })
    expect(api.testConnection).toHaveBeenCalledWith('source', 'http://b:9200')
    expect(api.testConnection).toHaveBeenCalledWith('target', 'http://a:9200')
  })

  it('abandons only after confirmation', async () => {
    const api = new FakeApi()
    api.state = { active: interrupted() }
    const { user } = await openMigration(api)
    await user.click(screen.getByRole('button', { name: 'Abandon' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(api.abandonMigration).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Abandon' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandon' }))
    expect(api.abandonMigration).toHaveBeenCalledTimes(1)
  })
})

describe('running migration', () => {
  it('hides endpoint editors and stops once after confirmation', async () => {
    const api = new FakeApi()
    api.migrating = true
    const job = { source_index: 'test', target_index: 'test', progress: 1, total: 2, logs: ['[10:00:00] starting migration'] }
    api.jobs = [{ ...job, status: 'running' }]
    const { user } = await openMigration(api, 30)
    expect(screen.queryByLabelText('Node A host')).toBeNull()
    expect(screen.queryByLabelText('Node B host')).toBeNull()
    expect(screen.getByText('running 50%')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Stop' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stop migration' }))
    expect(api.stopMigration).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeDisabled()

    api.migrating = false
    api.jobs = [{ ...job, status: 'failed', error: 'stopped by operator' }]
    await waitFor(() => { expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull() })
    expect(screen.getByText('failed 50%')).toBeInTheDocument()
  })
})

describe('live copy results and history', () => {
  it('explains what a finished live copy verified', async () => {
    const api = new FakeApi()
    api.jobs = [{ source_index: 'test', target_index: 'test', allow_live_source: true, status: 'copied_live', progress: 1, total: 1 }]
    api.state = {
      history: [
        {
          allow_live_source: true,
          description: '',
          started_at: '2026-10-13T00:00:00Z',
          completed_at: '2026-10-13T00:01:05Z',
          source: { host: 'source', cluster_name: '', cluster_uuid: 'a' },
          dest: { host: 'target', cluster_name: '', cluster_uuid: 'b' },
          indices: [{ name: 'test', status: 'copied_live', allow_live_source: true, docs_total: 1, transferred: 1 }],
        },
      ],
    }
    await openMigration(api)
    expect(screen.getAllByText(/Current-source equality is not verified/).length).toBeGreaterThan(0)
    expect(screen.getByText('Live copy')).toBeInTheDocument()
    expect(screen.getByText(/Duration: 1m 5s/)).toBeInTheDocument()
  })

  it('shows the actual host direction of a reverse migration', async () => {
    const api = new FakeApi()
    api.state = {
      history: [
        {
          description: '',
          direction: 'target->source',
          started_at: '',
          completed_at: '2026-10-13T00:00:00Z',
          source: { host: 'node-a', cluster_name: '', cluster_uuid: 'a' },
          dest: { host: 'node-b', cluster_name: '', cluster_uuid: 'b' },
          indices: [],
        },
      ],
    }
    await openMigration(api)
    expect(screen.getByText(/node-b → node-a/)).toBeInTheDocument()
    expect(screen.getByText(/Migration from node-b to node-a/)).toBeInTheDocument()
  })
})

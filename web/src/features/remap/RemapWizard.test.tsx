import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { MigrateRequest } from '../../api/types'
import { newPlan, type RemapDraft } from '../../lib/remap'
import { cluster, FakeApi, renderApp, row } from '../../test/fakeApi'
import { RemapWizard } from './RemapWizard'

function draft(patch: Partial<RemapDraft> = {}): RemapDraft {
  return {
    description: '',
    direction: 'source->target',
    query: '',
    sourceUUID: 'source',
    targetUUID: 'dest',
    from: 'https://source',
    to: 'https://dest',
    allowLiveSource: false,
    plans: [newPlan('test', 'source-index')],
    ...patch,
  }
}

function renderWizard(initial = draft()) {
  const user = userEvent.setup()
  const onSubmit = vi.fn((_request: MigrateRequest) => Promise.resolve())
  render(<RemapWizard initial={initial} onSubmit={onSubmit} onClose={() => undefined} />)
  return { user, onSubmit, sent: () => onSubmit.mock.calls[0]?.[0] }
}

const mappingBox = () => screen.getByRole('textbox', { name: 'Mapping JSON' })

/** Sets a field's value at once; typing JSON would need keyboard escapes. */
function paste(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } })
}

describe('mapping reindex', () => {
  it('pins the clusters and source index captured when it opened', async () => {
    const api = new FakeApi()
    api.indicesValue = { source: [row('test', { uuid: 'source-index' })], target: [] }
    const user = userEvent.setup()
    renderApp(api, 20)
    await screen.findByRole('table', { name: 'Indices' })
    await user.click(screen.getByRole('tab', { name: 'Migration' }))
    await user.click(within(screen.getByRole('region', { name: 'Node A indices' })).getByText('test'))
    await user.click(screen.getByRole('button', { name: 'Reindex with mapping' }))
    const destination = screen.getByRole<HTMLInputElement>('textbox', { name: 'New destination name' })
    expect(destination.value).toMatch(/^tmp_reindexed_test_[0-9a-f]{16}$/)

    api.clustersValue.source = cluster('changed')
    api.indicesValue.source = [row('test', { uuid: 'changed' })]
    paste(mappingBox(), '{}')
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    await user.click(screen.getByRole('button', { name: 'Start reindex' }))
    expect(api.migrate.mock.calls[0]?.[0]).toMatchObject({ source_uuid: 'a', target_uuid: 'b', direction: 'source->target', remaps: { test: { source_uuid: 'source-index' } } })
  })

  it('reviews edited names and requires acknowledging removal of the original', async () => {
    const { user, onSubmit, sent } = renderWizard()
    const raw = '{"properties":{"v":{"type":"long","null_value":9007199254740993}}}'
    paste(mappingBox(), raw)
    paste(screen.getByRole('textbox', { name: 'New destination name' }), 'my_reindexed_test')
    await user.selectOptions(screen.getByRole('combobox', { name: 'After successful verification' }), 'backup')
    paste(screen.getByRole('textbox', { name: 'Backup name · source cluster' }), 'original_saved_test')
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))

    const steps = screen.getByRole('region', { name: 'Steps for test' })
    expect(steps).toHaveTextContent('my_reindexed_test')
    expect(steps).toHaveTextContent('original_saved_test')
    expect(steps).toHaveTextContent('all original documents')
    await user.click(screen.getByRole('button', { name: 'Start reindex' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Confirm removal')

    await user.click(screen.getByRole('checkbox', { name: /I confirm removal/ }))
    await user.click(screen.getByRole('button', { name: 'Start reindex' }))
    expect(sent()?.remaps?.test).toEqual({
      mapping: raw,
      destination: 'my_reindexed_test',
      original_action: 'backup',
      backup_index: 'original_saved_test',
      source_uuid: 'source-index',
      confirm_removal: true,
    })
  })

  it('keeps uploaded mapping text exactly, through Back and review', async () => {
    const { user, sent } = renderWizard()
    const raw = '{"mappings":{"properties":{"v":{"type":"keyword"}}}}'
    await user.upload(screen.getByLabelText('Upload mapping JSON for test'), new File([raw], 'mapping.json', { type: 'application/json' }))
    expect(mappingBox()).toHaveValue(raw)
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(mappingBox()).toHaveValue(raw)
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    await user.click(screen.getByRole('button', { name: 'Start reindex' }))
    expect(sent()?.remaps?.test).toMatchObject({ mapping: raw, original_action: 'keep', backup_index: '' })
  })

  it('never starts with invalid or oversized mappings', async () => {
    const { user, onSubmit } = renderWizard()
    paste(mappingBox(), '{oops')
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    expect(screen.getByRole('alert')).toHaveTextContent('test: Mapping is not valid JSON')

    const big = new File(['x'.repeat(1024 * 1024 + 1)], 'big.json')
    const text = vi.spyOn(big, 'text')
    await user.upload(screen.getByLabelText('Upload mapping JSON for test'), big)
    expect(screen.getByRole('alert')).toHaveTextContent('Mapping file exceeds 1 MiB.')
    expect(text).not.toHaveBeenCalled()

    await user.upload(screen.getByLabelText('Upload mapping JSON for test'), new File(['[1]'], 'array.json'))
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot load mapping: Mapping must be a JSON object.')
    expect(mappingBox()).toHaveValue('{oops')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('refuses to remove the original of a filtered copy without a backup', async () => {
    const { user, onSubmit } = renderWizard(draft({ query: 'v:1' }))
    paste(mappingBox(), '{}')
    await user.selectOptions(screen.getByRole('combobox', { name: 'After successful verification' }), 'delete')
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    expect(screen.getByRole('alert')).toHaveTextContent('full backup')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('keeps live consent through review and forces keeping the original', async () => {
    const { user, sent } = renderWizard()
    paste(mappingBox(), '{}')
    const action = screen.getByRole('combobox', { name: 'After successful verification' })
    await user.selectOptions(action, 'backup')
    await user.click(screen.getByRole('checkbox', { name: /Allow live copy/ }))
    expect(action).toBeDisabled()
    expect(action).toHaveValue('keep')

    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    const steps = screen.getByRole('region', { name: 'Steps for test' })
    expect(steps).toHaveTextContent('fingerprint and count')
    expect(steps).toHaveTextContent('temporarily open it if closed')
    expect(steps).toHaveTextContent('restore its initial open/closed state')
    expect(steps).not.toHaveTextContent('permanently remove source index')

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('checkbox', { name: /Allow live copy/ })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'After successful verification' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Review steps →' }))
    await user.click(screen.getByRole('button', { name: 'Start reindex' }))
    expect(sent()).toMatchObject({ allow_live_source: true, remaps: { test: { original_action: 'keep', backup_index: '' } } })
  })
})

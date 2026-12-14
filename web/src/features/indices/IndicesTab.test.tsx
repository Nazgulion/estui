import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { cluster, FakeApi, renderApp, row } from '../../test/fakeApi'

const visibleNames = () =>
  within(screen.getByRole('table', { name: 'Indices' }))
    .getAllByRole('row')
    .slice(1)
    .map((tr) => tr.querySelectorAll('td')[1]?.textContent)

async function setup(api = new FakeApi()) {
  const user = userEvent.setup()
  renderApp(api)
  await screen.findByRole('table', { name: 'Indices' })
  return { api, user }
}

async function goToPage(user: ReturnType<typeof userEvent.setup>, page: number) {
  const input = screen.getByLabelText('Indices page number')
  await user.clear(input)
  await user.type(input, `${page}{Enter}`)
}

describe('Indices tab', () => {
  it('asks for a connection while the source is unreachable', async () => {
    const api = new FakeApi()
    api.clustersValue.source = null
    api.hosts = { source: 'http://configured:9200' }
    const user = userEvent.setup()
    renderApp(api)
    expect(await screen.findByRole('heading', { name: 'Connect to Elasticsearch' })).toBeInTheDocument()
    // The configured address is offered, so reconnecting is one click.
    expect(screen.getByLabelText('Node A host')).toHaveValue('http://configured:9200')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    expect(api.testConnection).toHaveBeenCalledWith('source', 'http://configured:9200')
  })

  it('shows Node A when Node B is unavailable', async () => {
    const api = new FakeApi()
    api.clustersValue.target = null
    await setup(api)
    expect(visibleNames()).toHaveLength(25)
    expect(screen.getByText('237 src · 0 tgt indices')).toBeInTheDocument()
  })

  it('searches every index before paginating', async () => {
    const { user } = await setup()
    expect(visibleNames()[0]).toBe('a-000')
    await goToPage(user, 7)
    expect(visibleNames()[0]).toBe('a-150')

    await user.type(screen.getByLabelText('Filter indices'), '^a-23[[0-6]$')
    expect(visibleNames()).toEqual(['a-230', 'a-231', 'a-232', 'a-233', 'a-234', 'a-235', 'a-236'])
    expect(screen.getByLabelText('Indices page number')).toHaveValue(1)

    await user.clear(screen.getByLabelText('Filter indices'))
    await user.type(screen.getByLabelText('Filter indices'), 'absent')
    expect(screen.getByText('No matching indices')).toBeInTheDocument()
    expect(screen.getByText('0–0 of 0')).toBeInTheDocument()
  })

  it('keeps selections across pages and selects off-page matches', async () => {
    const { user } = await setup()
    await user.click(screen.getByRole('checkbox', { name: 'Select a-001' }))
    await goToPage(user, 2)
    await user.click(screen.getByText('a-026'))
    expect(screen.getByText('2 selected')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Filter indices'), '^a-1')
    await user.click(screen.getByRole('button', { name: 'All matches' }))
    expect(screen.getByText('102 selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear matches' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
  })

  it('confirms an action, pins the displayed cluster, and keeps failures selected', async () => {
    const api = new FakeApi()
    api.indicesValue.source = [row('a'), row('b'), row('c')]
    api.actionResults = (indices) => indices.map((index) => ({ index, ok: index !== 'b', error: index === 'b' ? '<img src=x onerror=alert(1)> forbidden' : undefined }))
    const { user } = await setup(api)
    await user.click(screen.getByText('a'))
    await user.click(screen.getByText('b'))
    await user.click(screen.getByRole('button', { name: 'Close' }))

    const dialog = screen.getByRole('dialog', { name: /Close 2 indices/ })
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['a', 'b'])
    api.clustersValue.source = cluster('replaced')
    await user.click(within(dialog).getByRole('button', { name: 'Yes' }))

    expect(api.indexAction).toHaveBeenCalledWith('close', 'source', ['a', 'b'], 'a')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('1 succeeded, 1 failed: b: <img src=x onerror=alert(1)> forbidden')
    // Error text is rendered as text, never as markup.
    expect(alert.querySelector('img')).toBeNull()
  })

  it('keeps the filter, page and selection of failed indices after an action', async () => {
    const api = new FakeApi()
    api.actionResults = (indices) => indices.map((index) => ({ index, ok: false, error: 'forbidden' }))
    const { user } = await setup(api)
    await user.type(screen.getByLabelText('Filter indices'), '^a-1')
    await goToPage(user, 3)
    await user.click(screen.getByText('a-151'))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Yes' }))
    await screen.findByRole('alert')
    expect(screen.getByLabelText('Filter indices')).toHaveValue('^a-1')
    expect(visibleNames()[0]).toBe('a-150')
    expect(screen.getByRole('checkbox', { name: 'Select a-151' })).toBeChecked()
  })

  it('clamps the page when a refresh shrinks the list', async () => {
    const api = new FakeApi()
    const user = userEvent.setup()
    renderApp(api, 30)
    await screen.findByRole('table', { name: 'Indices' })
    await goToPage(user, 8)
    expect(visibleNames()[0]).toBe('a-175')
    api.indicesValue.source = api.indicesValue.source.slice(0, 30)
    await waitFor(() => { expect(visibleNames()).toHaveLength(5) })
    expect(screen.getByLabelText('Indices page number')).toHaveValue(2)
  })

  it('sorts with independent choices per list', async () => {
    const api = new FakeApi()
    api.indicesValue.source = api.indicesValue.source.map((index, i) => ({ ...index, size_bytes: i }))
    const { user } = await setup(api)
    await user.selectOptions(screen.getByLabelText('Indices sort by'), 'size')
    expect(screen.getByLabelText('Indices sort order')).toHaveValue('desc')
    expect(visibleNames()[0]).toBe('a-236')
    await user.click(screen.getByRole('tab', { name: 'Migration' }))
    expect(within(screen.getByRole('region', { name: 'Node A indices' })).getByLabelText('Node A indices sort by')).toHaveValue('name')
    await user.click(screen.getByRole('tab', { name: 'Indices' }))
    expect(visibleNames()[0]).toBe('a-236')
  })

  it('selects an index named constructor', async () => {
    const api = new FakeApi()
    api.indicesValue.source = [row('constructor'), row('__proto__')]
    const { user } = await setup(api)
    await user.click(screen.getByText('constructor'))
    await user.click(screen.getByText('__proto__'))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
  })

  it('clears the selection when switching tabs', async () => {
    const { user } = await setup()
    await user.click(screen.getByText('a-001'))
    await user.click(screen.getByRole('tab', { name: 'Migration' }))
    await user.click(screen.getByRole('tab', { name: 'Indices' }))
    expect(screen.getByText('0 selected')).toBeInTheDocument()
  })

  it('manages Node B without touching the Node A connection', async () => {
    const api = new FakeApi()
    api.clustersValue = { source: cluster('a', { host: 'http://node-a:9200' }), target: cluster('b', { host: 'http://node-b:9200' }) }
    const { user } = await setup(api)
    await user.type(screen.getByLabelText('Filter indices'), '^a-00')
    await user.click(screen.getByRole('button', { name: 'Node B', pressed: false }))

    expect(screen.getByLabelText('Node B host')).toHaveValue('http://node-b:9200')
    expect(screen.queryByLabelText('Node A host')).toBeNull()
    // Node B has its own filter.
    expect(screen.getByLabelText('Filter indices')).toHaveValue('')
    expect(visibleNames()[0]).toBe('b-000')

    await user.click(screen.getByText('b-001'))
    await user.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = screen.getByRole('dialog', { name: '⚠ Open 1 indices on Node B?' })
    await user.click(within(dialog).getByRole('button', { name: 'Yes' }))
    expect(api.indexAction).toHaveBeenCalledWith('open', 'target', ['b-001'], 'b')
    expect(api.testConnection).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Node A' }))
    expect(screen.getByLabelText('Node A host')).toHaveValue('http://node-a:9200')
    expect(screen.getByLabelText('Filter indices')).toHaveValue('^a-00')
    // The Node B result is not shown against Node A.
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps typed hosts for both nodes across tabs', async () => {
    const api = new FakeApi()
    api.clustersValue.target = null
    const { user } = await setup(api)
    await user.click(screen.getByRole('button', { name: 'Node B' }))
    expect(screen.getByRole('heading', { name: 'Connect to Elasticsearch' })).toBeInTheDocument()
    await user.type(screen.getByLabelText('Node B host'), 'http://typed-b:9200')
    await user.click(screen.getByRole('tab', { name: 'Migration' }))
    expect(screen.getByLabelText('Node B host')).toHaveValue('http://typed-b:9200')
    await user.click(screen.getByRole('tab', { name: 'Indices' }))
    expect(screen.getByLabelText('Node B host')).toHaveValue('http://typed-b:9200')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    expect(api.testConnection).toHaveBeenCalledWith('target', 'http://typed-b:9200')
  })

  it('shows created times in UTC and placeholders for missing values', async () => {
    const api = new FakeApi()
    api.indicesValue.source = [row('epoch', { created_at: 0 }), row('unknown')]
    await setup(api)
    expect(screen.getByText('1970-01-01 00:00')).toHaveAttribute('title', '1970-01-01T00:00:00.000Z')
    expect(screen.queryByText(/Invalid Date/)).toBeNull()
  })
})

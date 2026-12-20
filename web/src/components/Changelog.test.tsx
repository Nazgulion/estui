import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { FakeApi, renderApp } from '../test/fakeApi'

async function renderHeader() {
  renderApp(new FakeApi())
  await screen.findByRole('table', { name: 'Indices' })
  return within(screen.getByRole('banner')).getByRole('button', { name: /view changelog/i })
}

describe('Health wait release', () => {
  it('shows version 3.3.1 in the header', async () => {
    const version = await renderHeader()
    expect(version).toBeVisible()
    expect(version).toHaveTextContent(/^v?3\.3\.1$/)
  })

  it('lists 3.3.1 first with only the fix for waiting the full time on HTTP 408', async () => {
    const user = userEvent.setup()
    await user.click(await renderHeader())
    const dialog = screen.getByRole('dialog')
    const [latest] = within(dialog).getAllByRole('region', { name: /^Version / })
    if (!latest) throw new Error('No releases in the changelog')
    expect(latest).toHaveAccessibleName('Version 3.3.1')

    // A singular query also rejects a release with more than one change.
    const change = within(latest).getByRole('listitem')
    expect(within(change).getByText('Fixed')).toBeVisible()
    expect(change).toHaveTextContent(/\b408\b/)
    expect(change).toHaveTextContent(/health|shard allocation|yellow|green/i)
    expect(change).toHaveTextContent(/wait|poll|time[ds]?[-_ ]?out/i)
    expect(change).toHaveTextContent(/full|entire|remaining|budget|60\s*s|minute|premature|early|cut short/i)
  })
})

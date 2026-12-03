import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeApi, renderApp } from '../../test/fakeApi'
import { SECTIONS } from './content'

async function setup() {
  const user = userEvent.setup()
  renderApp(new FakeApi())
  await screen.findByRole('table', { name: 'Indices' })
  return user
}

describe('Documentation', () => {
  beforeEach(() => {
    // jsdom does not lay out or scroll.
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('opens from the header and lists every section', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Docs' }))
    const dialog = screen.getByRole('dialog', { name: 'Documentation' })
    const nav = within(dialog).getByRole('navigation', { name: 'Documentation sections' })
    expect(within(nav).getAllByRole('button')).toHaveLength(SECTIONS.length)
    for (const section of SECTIONS) {
      expect(within(dialog).getByRole('region', { name: section.title })).toBeInTheDocument()
    }
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('jumps to a section from the index and from in-page links', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Docs' }))
    const dialog = screen.getByRole('dialog', { name: 'Documentation' })
    const nav = within(dialog).getByRole('navigation')

    await user.click(within(nav).getByRole('button', { name: 'Troubleshooting' }))
    expect(within(nav).getByRole('button', { name: 'Troubleshooting' })).toHaveAttribute('aria-current', 'location')
    expect(screen.getByRole('heading', { name: 'Troubleshooting' })).toHaveFocus()

    const migration = within(dialog).getByRole('region', { name: 'Migrating indices' })
    await user.click(within(migration).getByRole('link', { name: 'live copy' }))
    expect(within(nav).getByRole('button', { name: 'Live copy (no write block)' })).toHaveAttribute('aria-current', 'location')
    expect(window.location.hash).toBe('')
  })

  it('opens with ? but not while typing', async () => {
    const user = await setup()
    await user.click(screen.getByLabelText('Filter indices'))
    await user.keyboard('?')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Filter indices')).toHaveValue('?')

    await user.click(document.body)
    await user.keyboard('?')
    expect(screen.getByRole('dialog', { name: 'Documentation' })).toBeInTheDocument()
  })

  it('copies a code example', async () => {
    // user-event provides the clipboard.
    const user = await setup()
    await user.click(screen.getByRole('button', { name: 'Docs' }))
    const quickStart = screen.getByRole('region', { name: 'Quick start' })
    const [startExample] = within(quickStart).getAllByRole('button', { name: 'Copy shell example' })
    if (!startExample) throw new Error('no shell example')
    await user.click(startExample)
    expect(await navigator.clipboard.readText()).toMatch(/^\.\/estui {2,}# port 8080/)
    expect(within(quickStart).getByText('Copied')).toBeInTheDocument()
  })
})

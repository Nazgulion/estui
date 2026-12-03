import { expect, test, type Page } from '@playwright/test'

/** Fails the test on any console error, uncaught exception or CSP violation. */
function watchForErrors(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  return problems
}

test.describe('estui web UI', () => {
  let problems: string[] = []
  test.beforeEach(async ({ page }) => {
    problems = watchForErrors(page)
    await page.goto('/')
  })
  test.afterEach(() => {
    expect(problems).toEqual([])
  })

  test('is served under a strict content security policy', async ({ request }) => {
    const response = await request.get('/')
    expect(response.headers()['content-security-policy']).toContain("script-src 'self'")
    expect(response.headers()['cache-control']).toBe('no-cache')
  })

  test('lists, pages and filters the source indices', async ({ page }) => {
    const table = page.getByRole('table', { name: 'Indices' })
    await expect(table.locator('tbody tr')).toHaveCount(25)
    const pager = page.getByRole('group', { name: 'Indices pagination' })
    await expect(pager).toContainText('1–25 of 64')
    await expect(page.getByLabel('Node A host')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+$/)

    await page.getByRole('button', { name: 'Indices: Next page' }).click()
    await expect(pager).toContainText('26–50 of 64')

    await page.getByLabel('Filter indices').fill('^orders')
    await expect(page.getByLabel('Matching indices')).toHaveText('21/64')
    await expect(pager).toContainText('1–21 of 21')
  })

  test('plans a migration from the selection without starting it', async ({ page }) => {
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST') writes.push(request.url())
    })
    await page.getByRole('tab', { name: 'Migration' }).click()
    await expect(page.getByText('prod-eu · v8.19.7 · 3 nodes')).toBeVisible()
    await expect(page.getByText('staging · v8.19.7 · 1 nodes')).toBeVisible()

    const panel = page.getByRole('region', { name: 'Node A indices' })
    await panel.getByLabel('Filter Node A indices').fill('^orders')
    await panel.getByLabel('Select orders-v04').check()
    await panel.getByLabel('Select orders-v10').check()
    await page.getByRole('button', { name: 'Start (2)' }).click()

    const dialog = page.getByRole('dialog', { name: /Start Migration/ })
    await expect(dialog).toContainText('2 indices will be migrated')
    // Both also exist on staging.
    await expect(dialog).toContainText('2 indices already exist on Node B')
    await expect(dialog.getByRole('radio', { name: /Reindex into a new name/ })).toBeChecked()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    expect(writes).toEqual([])
  })

  test('shows the changelog', async ({ page }) => {
    await page.getByRole('button', { name: /view changelog/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('region', { name: /^Version / }).first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('opens the documentation and jumps between sections', async ({ page }) => {
    await page.keyboard.press('?')
    const dialog = page.getByRole('dialog', { name: 'Documentation' })
    await expect(dialog.getByRole('heading', { name: 'Overview' })).toBeVisible()
    await dialog.getByRole('navigation').getByRole('button', { name: 'Troubleshooting' }).click()
    await expect(dialog.getByRole('heading', { name: 'Troubleshooting' })).toBeInViewport()
    await expect(dialog.getByRole('heading', { name: 'Overview' })).not.toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: 'Docs' }).click()
    await expect(dialog).toBeVisible()
  })
})

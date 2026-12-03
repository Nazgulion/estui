import { defineConfig } from '@playwright/test'
import { E2E_PORT } from './e2e/globalSetup'

// `npm run e2e` builds estui and drives it in Chrome against two read-only
// fake clusters. It needs Go and an installed Google Chrome.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/globalSetup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${String(E2E_PORT)}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
  },
})

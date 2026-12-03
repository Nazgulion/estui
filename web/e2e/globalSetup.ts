import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { indexNames, startFakeCluster } from './fakeElasticsearch'

export const E2E_PORT = Number(process.env.E2E_PORT ?? 18311)

/** Builds estui and serves it against two fake clusters from a throwaway
 * directory, so the run never touches a real cluster or saved migration. */
export default async function globalSetup() {
  const root = resolve(import.meta.dirname, '../..')
  const dir = mkdtempSync(join(tmpdir(), 'estui-e2e-'))
  const binary = join(dir, 'estui')
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: root, stdio: 'inherit' })

  const source = await startFakeCluster({
    name: 'prod-eu',
    nodes: 3,
    freeBytes: 3.6e11,
    indices: indexNames(['logs-2026.11.', 'orders-v', 'metrics-app-'], 64),
  })
  const target = await startFakeCluster({
    name: 'staging',
    nodes: 1,
    freeBytes: 1.5e12,
    indices: indexNames(['orders-v', 'tmp-'], 18),
  })
  const config = join(dir, 'config.yaml')
  writeFileSync(
    config,
    [
      'log_level: info',
      `log_file: ${join(dir, 'estui.log')}`,
      'sources:',
      `  - { name: prod-eu, hosts: ["${source.url}"] }`,
      'targets:',
      `  - { name: staging, hosts: ["${target.url}"] }`,
      '',
    ].join('\n'),
  )
  // Its own cache directory, so the single-instance lock never conflicts with
  // an estui the developer is running.
  const server = spawn(binary, ['-port', String(E2E_PORT), config], {
    cwd: dir,
    stdio: 'inherit',
    env: { ...process.env, XDG_CACHE_HOME: join(dir, 'cache') },
  })
  await waitUntilServing(`http://127.0.0.1:${String(E2E_PORT)}/`, server)

  return async () => {
    server.kill()
    await Promise.all([source.close(), target.close()])
    const writes = [...source.requests, ...target.requests].filter((r) => !r.startsWith('GET ') && !r.startsWith('HEAD '))
    rmSync(dir, { recursive: true, force: true })
    if (writes.length > 0) throw new Error(`the UI caused cluster writes: ${writes.join(', ')}`)
  }
}

async function waitUntilServing(url: string, server: ChildProcess) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && server.exitCode === null) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`estui did not start serving ${url}`)
}

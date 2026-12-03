import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A read-only stand-in for one Elasticsearch cluster: enough for estui to
 * connect, list indices and report disk usage. Every write is refused, so an
 * end-to-end test can never mutate anything by accident. */
export interface FakeCluster {
  name: string
  url: string
  /** Requests received, as "METHOD /path". */
  requests: string[]
  close: () => Promise<void>
}

export interface FakeClusterSpec {
  name: string
  nodes: number
  freeBytes: number
  indices: string[]
}

const TOTAL_BYTES = 2e12

function catIndices(spec: FakeClusterSpec) {
  return spec.indices.map((index, i) => ({
    health: 'green',
    status: i % 9 === 4 ? 'close' : 'open',
    index,
    uuid: `${spec.name}-${index}`,
    pri: '1',
    rep: '0',
    'docs.count': String((i * 7919) % 250_000),
    'store.size': String(((i * 104_729) % 900_000_000) + 4096),
    'creation.date': String(Date.UTC(2026, 9, 1) + i * 60_480_000),
  }))
}

export async function startFakeCluster(spec: FakeClusterSpec): Promise<FakeCluster> {
  const requests: string[] = []
  const responses: Record<string, unknown> = {
    '/': { cluster_name: spec.name, cluster_uuid: `${spec.name}-uuid`, version: { number: '8.19.7' } },
    '/_cluster/health': { status: 'green', number_of_nodes: spec.nodes },
    '/_cluster/stats': { _nodes: { failed: 0 }, nodes: { fs: { total_in_bytes: TOTAL_BYTES, available_in_bytes: spec.freeBytes } } },
    '/_cluster/settings': { persistent: {}, transient: {}, defaults: {} },
    '/_cat/indices': catIndices(spec),
  }
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://fake').pathname
    requests.push(`${request.method ?? 'GET'} ${path}`)
    response.setHeader('X-Elastic-Product', 'Elasticsearch')
    response.setHeader('Content-Type', 'application/json')
    const body = responses[path]
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.statusCode = 405
      response.end(JSON.stringify({ error: 'read-only fake cluster' }))
    } else if (body === undefined) {
      response.statusCode = 404
      response.end(JSON.stringify({ error: `${path} is not simulated` }))
    } else {
      response.end(JSON.stringify(body))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    name: spec.name,
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () => new Promise((resolve) => { server.close(() => { resolve() }) }),
  }
}

/** Index names like logs-2026.11.00, orders-v01, … cycling through prefixes. */
export function indexNames(prefixes: string[], count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefixes[i % prefixes.length] ?? 'index-'}${String(i).padStart(2, '0')}`)
}

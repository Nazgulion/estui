import { describe, expect, it, vi } from 'vitest'
import { ApiError, errorMessage, httpApi } from './client'

function respond(status: number, body: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }))
}

describe('http client', () => {
  it('posts JSON and returns the body', async () => {
    const fetch = respond(200, { status: 'started' })
    await httpApi.migrate({ indices: ['a'], description: '', direction: 'source->target', query: '', source_uuid: 's', target_uuid: 't', allow_live_source: false })
    const [path, init] = fetch.mock.calls[0] ?? []
    expect(path).toBe('/api/migrate')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init?.body as string)).toMatchObject({ indices: ['a'], source_uuid: 's' })
  })

  it('raises the server error with its hints', async () => {
    respond(400, { error: 'some indices do not exist on source cluster', missing: ['x'], hint: 'Flip direction.' })
    const error = await httpApi.migrate({} as never).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(errorMessage(error)).toBe('some indices do not exist on source cluster\nMissing: x\nFlip direction.')
  })

  it('reports a status when the body is not JSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('gateway down', { status: 502 }))
    await expect(httpApi.clusters()).rejects.toThrow('HTTP 502')
  })

  it('rejects an index action response that does not cover every index', async () => {
    respond(200, { results: [{ index: 'a', ok: true }] })
    await expect(httpApi.indexAction('close', 'source', ['a', 'b'], 's')).rejects.toThrow(/Incomplete/)
  })

  it('names the node and the cluster it expects in an index action', async () => {
    const fetch = respond(200, { results: [{ index: 'a', ok: true }] })
    await httpApi.indexAction('delete', 'target', ['a'], 'uuid-b')
    const [url, init] = fetch.mock.calls[0] ?? []
    expect(url).toBe('/api/indices/delete')
    expect(JSON.parse(init?.body as string)).toEqual({ side: 'target', indices: ['a'], cluster_uuid: 'uuid-b' })
  })

  it('treats a null index list as empty', async () => {
    respond(200, null)
    await expect(httpApi.indices('source')).resolves.toEqual([])
  })
})

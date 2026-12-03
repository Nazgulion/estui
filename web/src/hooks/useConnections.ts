import { useCallback, useRef, useState } from 'react'
import { errorMessage, type Api } from '../api/client'
import type { Side } from '../api/types'
import type { DotState } from '../components/ui/primitives'
import type { Dashboard } from './useDashboard'

const NAMES: Record<Side, string> = { source: 'Node A', target: 'Node B' }

/** Host editing and connection tests for both clusters. An edited host is kept
 * as a draft until a test succeeds, so polling never overwrites typing. */
export function useConnections(
  api: Api,
  dashboard: Dashboard,
  refresh: () => Promise<void>,
  callbacks: { onConnected: () => void; onError: (message: string) => void },
) {
  const [drafts, setDrafts] = useState<Partial<Record<Side, string>>>({})
  const [testing, setTesting] = useState<Partial<Record<Side, boolean>>>({})
  const [failed, setFailed] = useState<Partial<Record<Side, boolean>>>({})
  const inputs = useRef<Partial<Record<Side, HTMLInputElement | null>>>({})
  const { onConnected, onError } = callbacks

  const host = (side: Side) => drafts[side] ?? dashboard[side].host

  const setHost = useCallback((side: Side, value: string) => {
    setDrafts((prev) => ({ ...prev, [side]: value }))
  }, [])

  /** Fills a host field, for example with a saved endpoint, without connecting. */
  const fillHost = useCallback(
    (side: Side, value: string) => {
      setHost(side, value)
      inputs.current[side]?.focus()
      // Clipboard access is optional (insecure contexts, permissions).
      if ('clipboard' in navigator) navigator.clipboard.writeText(value).catch(() => undefined)
    },
    [setHost],
  )

  const test = useCallback(
    async (side: Side, explicitHost?: string): Promise<boolean> => {
      const value = (explicitHost ?? drafts[side] ?? dashboard[side].host).trim()
      if (!value) {
        onError(`Enter a host for ${NAMES[side]}.`)
        return false
      }
      setTesting((prev) => ({ ...prev, [side]: true }))
      let ok = false
      try {
        const result = await api.testConnection(side, value)
        if (result.ok) ok = true
        else onError(`${NAMES[side]}: ${result.error}`)
      } catch (error) {
        onError(`${NAMES[side]} failed: ${errorMessage(error)}`)
      }
      await refresh()
      setTesting((prev) => ({ ...prev, [side]: false }))
      setFailed((prev) => ({ ...prev, [side]: !ok }))
      if (ok) {
        setDrafts((prev) => ({ ...prev, [side]: undefined }))
        onConnected()
      }
      return ok
    },
    [api, dashboard, drafts, onConnected, onError, refresh],
  )

  const dot = (side: Side): DotState => {
    if (testing[side]) return 'testing'
    if (dashboard[side].ok) return 'ok'
    return failed[side] ? 'error' : 'idle'
  }

  const register = (side: Side) => (element: HTMLInputElement | null) => {
    inputs.current[side] = element
  }

  return { host, setHost, fillHost, test, dot, testing, register }
}

export type Connections = ReturnType<typeof useConnections>

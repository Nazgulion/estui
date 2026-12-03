import { useCallback, useState } from 'react'

/** State that resets to `initial` whenever `scope` changes, such as a selection
 * that belongs to one tab, direction and pair of clusters. The reset happens
 * during render, so stale state is never shown and no effect is needed. */
export function useScopedState<T>(scope: string, initial: T) {
  const [state, setState] = useState<{ scope: string; value: T }>({ scope, value: initial })
  let current = state
  if (state.scope !== scope) {
    current = { scope, value: initial }
    setState(current)
  }
  const update = useCallback(
    (next: T | ((value: T) => T)) => {
      setState((prev) => {
        const value = prev.scope === scope ? prev.value : initial
        return { scope, value: typeof next === 'function' ? (next as (value: T) => T)(value) : next }
      })
    },
    [scope, initial],
  )
  return [current.value, update] as const
}

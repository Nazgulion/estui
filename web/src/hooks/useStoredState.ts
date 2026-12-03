import { useCallback, useState } from 'react'

/** A string kept in localStorage, for labels the operator chose. */
export function useStoredState(key: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  })
  const update = useCallback(
    (next: string) => {
      setValue(next)
      try {
        localStorage.setItem(key, next)
      } catch {
        // Storage can be unavailable (private mode, quotas); the label still works for this session.
      }
    },
    [key],
  )
  return [value, update]
}

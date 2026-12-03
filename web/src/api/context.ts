import { createContext, use } from 'react'
import { httpApi, type Api } from './client'

export const ApiContext = createContext<Api>(httpApi)

/** The API in use: the HTTP client in the app, a fake in tests. */
export function useApi(): Api {
  return use(ApiContext)
}

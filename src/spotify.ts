import { createClient, sleep } from './api'
import { getAccessToken, refreshAccessToken } from './auth'

/** The app's Spotify client. Modules take `Request` as a parameter so tests can pass a fake. */
export const request = createClient({
  getAccessToken,
  refreshAccessToken,
  fetch: (input, init) => fetch(input, init),
  sleep,
})

export interface Me {
  id: string
  display_name: string | null
}

export function getMe(): Promise<Me> {
  return request<Me>('/me')
}

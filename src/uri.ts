const ID = /^[A-Za-z0-9]+$/

/** True for a well-formed spotify:<type>:<id> URI of the given type. */
export function isSpotifyUri(value: unknown, type: string): value is string {
  if (typeof value !== 'string') return false
  const parts = value.split(':')
  return parts.length === 3 && parts[0] === 'spotify' && parts[1] === type && ID.test(parts[2])
}

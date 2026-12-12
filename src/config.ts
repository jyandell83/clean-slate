export const CLIENT_ID: string = import.meta.env.VITE_SPOTIFY_CLIENT_ID ?? ''

export const REDIRECT_PATH = '/callback'

export function redirectUri(): string {
  return `${window.location.origin}${REDIRECT_PATH}`
}

export const API_BASE = 'https://api.spotify.com/v1'

// Read scopes cover every listing. PUT/DELETE /me/library need library-modify
// (tracks/albums/shows/episodes), follow-modify (artists) and playlist-modify-public
// (playlists). Recreating private/collaborative playlists on restore also needs
// playlist-modify-private.
export const SCOPES = [
  'user-library-read',
  'user-library-modify',
  'user-follow-read',
  'user-follow-modify',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
]

// Hard limit for PUT/DELETE /me/library and GET /me/library/contains.
export const LIBRARY_BATCH_SIZE = 40

// Max URIs per POST /playlists/{id}/items.
export const PLAYLIST_ADD_BATCH_SIZE = 100

// Max IDs per GET /tracks.
export const TRACK_LOOKUP_BATCH_SIZE = 100

// GET /search: max results per page and max query length.
export const SEARCH_LIMIT = 10
export const SEARCH_MAX_QUERY = 250

// Max page size for the /me/* listing endpoints.
export const PAGE_SIZE = 50

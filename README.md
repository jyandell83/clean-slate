# Clean Slate

A small local web app that lists your Spotify saved songs, albums, followed artists, playlists, podcasts and saved episodes. It lets you select items in bulk and remove them, after downloading a JSON backup.

It runs in the browser on your machine. There is no server, and tokens are kept in `sessionStorage` (cleared when you close the tab).

## Setup

1. Create an app at <https://developer.spotify.com/dashboard>.
   - Redirect URI: `http://127.0.0.1:5173/callback`. Use the IP literal, because Spotify rejects `localhost`.
   - API: Web API.
   - New apps are on the **Personal** tier: the app owner needs Spotify **Premium**, and only the owner plus up to 5 users added under *User Management* can log in.
2. `cp .env.example .env.local` and set `VITE_SPOTIFY_CLIENT_ID`.
3. `npm install && npm run dev`, then open <http://127.0.0.1:5173>.

## Usage

1. Log in. Every library section loads one after another.
2. Filter and select items. Where Spotify provides a date added (songs, albums, podcasts, episodes), you can filter by date range. Followed artists and playlists have no date added.
3. **Review removal** opens the confirmation screen. You must download a backup that covers the selection before **Remove** is enabled.
4. Removal runs in batches of 40, waits out rate limits, records failures per batch, then checks with Spotify that the removed items are gone. Anything that failed stays selected so you can retry it.

Removing a playlist **you own** deletes it, because unfollowing your own playlist is how Spotify deletes it. Removing someone else's playlist only unfollows it.

## Backup file

`spotify-library-backup-<timestamp>.json`:

- `library.<type>[]`: `uri`, `name`, `subtitle`, `addedAt` (`null` where Spotify gives none). Playlists also have `playlist.ownedByMe`, `snapshotId` and `total`.
- `playlists[]`: the full ordered contents of every playlist you own and every playlist selected for removal. Each `entries[]` row has `position`, `uri`, `type`, `name`, `isLocal`, `addedAt` and `addedBy`. Duplicates are kept, and unavailable rows are kept with `uri: null`, so the positions match the original playlist. `complete` is `false` if fewer rows arrived than `expectedTotal`, or if the playlist changed while it was being read.
- `playlistErrors[]`: playlists whose contents couldn't be read.

To rebuild a playlist, create it with `POST /me/playlists`, then add the entries' URIs in `position` order with `POST /playlists/{id}/items`. Skip `null` URIs and local files, which can't be added through the API. To re-save library items, use `PUT /me/library` (at most 40 URIs per call).

## Scripts

| Command | |
|---|---|
| `npm run dev` | Dev server on 127.0.0.1:5173 |
| `npm test` | Unit tests (Vitest) |
| `npm run typecheck` | `tsc -b` |
| `npm run lint` | oxlint |
| `npm run build` | Typecheck and production build |

# Clean Slate

A small local web app that lists your Spotify saved songs, albums, followed artists, playlists, podcasts and saved episodes. It lets you select items in bulk and remove them, after downloading a JSON backup, and restore from that backup later.

It runs in the browser on your machine. There is no server, and tokens are kept in `sessionStorage` (cleared when you close the tab).

## Before you use this

- **You need Spotify Premium and your own Spotify developer app.** Spotify's Personal tier only lets the app's owner (who must have Premium) and up to 5 people they add under *User Management* log in. There is no shared Client ID; each person creates their own app (see Setup).
- **This tool deletes things from your library.** Keep the backup file it makes you download. Removing a playlist you own deletes it. It is provided as-is with no warranty (see [LICENSE](LICENSE)).
- **Spotify's API changes often.** This was last checked against the Spotify Web API in **December 2026**. If something stops working, check Spotify's [Web API changelog](https://developer.spotify.com/documentation/web-api).
- Requires **Node.js 20.19+ or 22.12+**.
- Not affiliated with or endorsed by Spotify.

## Setup

1. Create an app at <https://developer.spotify.com/dashboard>.
   - Redirect URI: `http://127.0.0.1:5173/callback`. Use the IP literal, because Spotify rejects `localhost`.
   - API: Web API.
   - New apps are on the **Personal** tier: the app owner needs Spotify **Premium**, and only the owner plus up to 5 users added under *User Management* can log in.
2. `cp .env.example .env.local` and set `VITE_SPOTIFY_CLIENT_ID`.
3. `npm install && npm run dev`, then open <http://127.0.0.1:5173>.

**`redirect_uri: Not matching configuration`** means the dashboard's redirect URI differs from the one the app sends, which the login screen shows. In your app's dashboard **Settings → Edit**, add it exactly as shown, click **Add**, then **Save**.

When an update needs new permissions, the app sends you back to the login screen. Log in again to approve them.

## Usage

1. Log in. Every library section loads one after another.
2. Filter and select items. Where Spotify provides a date added (songs, albums, podcasts, episodes), you can filter by date range. Followed artists and playlists have no date added.
3. **Review removal** opens the confirmation screen. You must download a backup that covers the selection before **Remove** is enabled.
4. Removal runs in batches of 40, waits out rate limits, records failures per batch, then checks with Spotify that the removed items are gone. Anything that failed stays selected so you can retry it.

Removing a playlist **you own** deletes it, because unfollowing your own playlist is how Spotify deletes it. Removing someone else's playlist only unfollows it.

## Restoring

Click **Restore from backup…** and choose a backup file. The app checks which items are already in your library and preselects only the missing ones.

- Songs, albums, artists, podcasts and episodes are re-saved, and playlists by others are re-followed.
- Playlists you owned are recreated with the same name, description and visibility, and their items are added back in the original order, duplicates included.
- Local files and unavailable rows can't be added through the API, so they're skipped and counted.
- Re-saved items get today's date as their date added. They're saved oldest first, so their relative order is kept.
- A recreated playlist is a new playlist: new link, no followers, no custom cover. For a recently deleted playlist, try **Recover playlists** on your spotify.com account page first, which brings back the original.
- If rebuilding a playlist fails partway, **Retry** continues adding to the same new playlist. It starts from the number of items actually in it, so nothing is duplicated.

## Backup file

`spotify-library-backup-<timestamp>.json` (format version 2; version 1 files can still be restored):

- `library.<type>[]`: `uri`, `name`, `subtitle`, `addedAt` (`null` where Spotify gives none). Playlists also have `playlist.ownedByMe`, `snapshotId`, `total`, `description`, `public` and `collaborative`.
- `playlists[]`: the full ordered contents of every playlist you own and every playlist selected for removal. Each `entries[]` row has `position`, `uri`, `type`, `name`, `isLocal`, `addedAt` and `addedBy`. Duplicates are kept, and unavailable rows are kept with `uri: null`, so the positions match the original playlist. `complete` is `false` if fewer rows arrived than `expectedTotal`, or if the playlist changed while it was being read.
- `playlistErrors[]`: playlists whose contents couldn't be read.

The **Restore** screen uses this file. It re-saves with `PUT /me/library` (40 URIs per call), and recreates playlists with `POST /me/playlists` plus `POST /playlists/{id}/items` (100 URIs per call, in `position` order).

## Scripts

| Command | |
|---|---|
| `npm run dev` | Dev server on 127.0.0.1:5173 |
| `npm test` | Unit tests (Vitest) |
| `npm run typecheck` | `tsc -b` |
| `npm run lint` | oxlint |
| `npm run build` | Typecheck and production build |

## License

[MIT](LICENSE)

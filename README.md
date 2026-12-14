# Clean Slate

A small local web app that lists your Spotify saved songs, albums, followed artists, playlists, podcasts and saved episodes. It lets you select items in bulk and remove them, after downloading a JSON backup, and restore from that backup later. It can also import a list of songs, for example one written by an AI, into your Liked Songs or a playlist.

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

## Importing songs

Click **Import songs…** to add a list of songs to your Liked Songs, a new playlist or an existing one. The list is JSON, and it doesn't matter where it comes from: an AI chat, a script or your own typing.

1. Choose a file, or paste the JSON. A whole AI reply is fine; the app finds the list in it.
2. The app looks every song up on Spotify. Review the result:

   | Status | Meaning |
   |---|---|
   | Ready | Title, artist and kind of version match. Ticked for you. |
   | Pick a version | Several plausible matches, or none that fits exactly. Nothing is imported until you pick one. |
   | Check this | The Spotify ID works, but its song doesn't match the title or artist in your list, or can't be played in your country. Tick it if it's right. |
   | Not found | Nothing suitable on Spotify. |
   | Already saved / Already in playlist | The destination has this song, possibly from another release. |
   | Repeat | Same song as an earlier row. |
   | Invalid | The row has no title and no usable Spotify ID. |
   | Couldn't check | The lookup failed or was stopped. Use **Check … again**. |

   **Search again…** lets you correct a title or artist.
3. Choose where the songs go, then add them. If something fails, **Retry** picks up where it stopped, without creating a second playlist or adding songs twice.

Good to know:

- Live, remix, acoustic, cover and similar versions are never chosen for you unless your list asks for them. Remasters count as the same song.
- Playlists get the songs in the order of your list, after anything already there. Repeats and songs already in the playlist are skipped unless you tick **Allow duplicates**.
- Liked Songs shows the newest first, so the list is saved in reverse to put its first song on top. Spotify doesn't guarantee that order.
- You can only add to playlists you own or collaborative ones. New playlists are private unless you tick **Public**.
- Songs listed by title take one or two searches each, one after another. If Spotify's quota runs out, finished matches are kept for as long as the page stays open.

### JSON format

**Download example** on the import screen gives you a file to start from.

```json
{
  "format": "clean-slate-import",
  "version": 1,
  "name": "My list",
  "tracks": [
    { "title": "Electric Relaxation", "artist": "A Tribe Called Quest" },
    { "title": "Bohemian Rhapsody", "artist": "Queen", "album": "A Night at the Opera", "year": 1975 },
    { "url": "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT" }
  ]
}
```

Only `tracks` is required; a bare list works too. `name` is suggested as the name of a new playlist. Each track needs a `title` or a Spotify reference:

| Field | |
|---|---|
| `title`, `artist` | Used to search. Without an artist you always have to pick the version. |
| `album`, `year` | Optional. Decide between several releases or recordings. |
| `isrc` | Optional. The recording's international code, if you have it. |
| `uri`, `id` or `url` | Optional. A Spotify track URI, ID or link, used instead of searching. If it doesn't work, the title is searched for. |

### Example AI prompt

Also under **Make a list with an AI** on the import screen. Change the first line and paste it into any AI chat. The app itself never contacts an AI.

```text
Make me a list of 25 essential 90s hip hop songs.

Reply with only valid JSON, in exactly this structure:

{
  "name": "90s Hip Hop Essentials",
  "tracks": [
    {
      "title": "Electric Relaxation",
      "artist": "A Tribe Called Quest",
      "album": "Midnight Marauders"
    },
    {
      "title": "Juicy",
      "artist": "The Notorious B.I.G.",
      "album": "Ready to Die"
    }
  ]
}

Rules:
- Every track needs "title" and "artist", spelled as on the official release.
- Use only the main artist in "artist". Leave featured artists out.
- Use the plain song title. Only add "(Live)", "(Remix)" or similar if I asked for that version.
- Pick the best-known version of each song, normally the original studio recording.
- Add "album": the original studio album that version is on. Avoid compilations, live albums and deluxe editions, unless I asked for them. Leave "album" out if you are not sure.
- Do not include Spotify IDs, links or URIs.
- Only include real, released songs, and don't repeat any.
```

Leave Spotify IDs out of the prompt: AI tools tend to invent them. Don't paste your Spotify library into an AI either, because Spotify's terms don't allow its content to be fed to AI models.

## Backup file

`spotify-library-backup-<timestamp>.json` (format version 2; version 1 files can still be restored):

- `library.<type>[]`: `uri`, `name`, `subtitle`, `addedAt` (`null` where Spotify gives none). Playlists also have `playlist.ownedByMe`, `snapshotId`, `total`, `description`, `public` and `collaborative`.
- `playlists[]`: the full ordered contents of every playlist you own and every playlist selected for removal. Each `entries[]` row has `position`, `uri`, `type`, `name`, `isLocal`, `addedAt` and `addedBy`. Duplicates are kept, and unavailable rows are kept with `uri: null`, so the positions match the original playlist. `complete` is `false` if fewer rows arrived than `expectedTotal`, or if the playlist changed while it was being read.
- `playlistErrors[]`: playlists whose contents couldn't be read.

The **Restore** screen uses this file. It re-saves with `PUT /me/library` (40 URIs per call), and recreates playlists with `POST /me/playlists` plus `POST /playlists/{id}/items` (100 URIs per call, in `position` order).

## Development

How the import works and why it's built that way: [docs/import-design.md](docs/import-design.md).

| Command | |
|---|---|
| `npm run dev` | Dev server on 127.0.0.1:5173 |
| `npm test` | Unit tests (Vitest) |
| `npm run typecheck` | `tsc -b` |
| `npm run lint` | oxlint |
| `npm run build` | Typecheck and production build |

## License

[MIT](LICENSE)

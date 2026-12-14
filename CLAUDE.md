# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A client-only React 19 + TypeScript + Vite app for bulk-removing items from a Spotify library (songs, albums, followed artists, playlists, shows, episodes), with a mandatory JSON backup first, restoring from that backup, and importing song lists from JSON. No backend, router, state library or UI kit. Keep it that way unless asked: the only runtime dependencies are react and react-dom.

## Commands

- `npm run dev`: serves on **127.0.0.1:5173** (strictPort). This must match the Spotify redirect URI `http://127.0.0.1:5173/callback`.
- `npm test`: Vitest, unit tests in `src/__tests__/`. One file: `npx vitest run src/__tests__/library.test.ts`. One test: add `-t "name"`.
- `npm run typecheck` (`tsc -b`, includes the test files), `npm run lint` (oxlint), `npm run build`.
- Needs `VITE_SPOTIFY_CLIENT_ID` in `.env.local`.

## Architecture

- `src/api.ts`: `createClient(deps)` builds the single `Request` function that every API call goes through. On a 401 it refreshes once. On a 429 it waits `Retry-After` and retries (bounded), but a 429 with `reason: QUOTA_EXCEEDED` throws `QuotaExceededError` and is never retried. 5xx and network errors use exponential backoff, **except for POST**: a failed POST may still have been applied on the server, so it is never retried automatically. An empty 2xx body returns `null`. Dependencies are injected so tests can pass fakes.
- `src/spotify.ts`: the app's real client instance, wired to `auth.ts`. Feature modules take `request: Request` as a parameter instead of importing this, which keeps them testable.
- `src/auth.ts`: PKCE flow. Tokens are in `sessionStorage`. Concurrent refreshes share one promise, and a rotated refresh token is always stored. The OAuth callback is memoised, and `App.tsx`'s `start()` is module-level, because React StrictMode double-runs effects and an authorization code can only be exchanged once.
- `src/library.ts`: one loader per content type that normalises API entries into `LibraryItem`. `modifyLibrary(request, 'DELETE' | 'PUT', …)` removes or re-saves items through `/me/library` in batches of ≤40 URIs, one type per batch (`libraryBatches`). A failed batch is recorded and the run continues; quota or auth errors (`isFatal`) stop the run and mark the rest `notAttempted`. The abort signal is checked **only between batches**, never passed to an in-flight request. `findStillInLibrary` checks afterwards with `/me/library/contains`.
- `src/playlists.ts`: ordered playlist contents for backups.
- `src/backup.ts`: builds the backup file. `BackupCoverage`/`checkCoverage` decide whether the Remove button is enabled for the current selection.
- `src/restore.ts`: `parseBackup` validates the uploaded file (untrusted input), accepts versions 1 and 2, and keeps only well-formed `spotify:<type>:<id>` URIs. `planRestore` splits the selection: owned playlists are recreated, everything else (including other people's playlists) is re-saved with `PUT /me/library`. `restorePlaylist` creates the playlist once (keeping `newPlaylistId` for retries) and fills it through `playlistWriter.ts`.
- `src/playlistWriter.ts`: `createPlaylist`, and `fillPlaylist`, which reads the playlist's actual item count and resumes from there before appending in batches of 100. That is how partial failures avoid duplicates. It assumes the playlist holds nothing but a prefix of the given URIs, so it must not be used on a playlist that already had other contents. `appendToPlaylist` is the one for those: it carries a `PlaylistCursor` (expected length, plus any batch whose outcome is unclear), checks the playlist for that batch before sending anything again, and stops with an error if someone else changed the playlist meanwhile.
- `src/json.ts`, `src/uri.ts`: readers for untrusted JSON and URI checks, shared by restore and import.
- `src/import/` (rationale in `docs/import-design.md`): one pipeline, **parse → resolve → review → write → report**. `parse.ts` throws on bad input but keeps and marks bad rows; it finds the JSON inside an AI reply (fences, surrounding text). `example.ts` holds the example file and AI prompt, which must never contain Spotify content (their terms forbid feeding it to AI models). `resolve.ts` looks up IDs with `GET /tracks?ids=` (max 100), splits a rejected batch until the bad ID is isolated, and searches by title for rows without a working ID; finished rows survive a quota stop, and passing the rows back in resumes. `rowStatuses` *derives* "already there" and "repeat", because picking another version or destination can change both, so never store them on a row. `match.ts` is pure: `agrees` (lenient) flags IDs whose song doesn't match the file, because AI tools invent IDs; `rank` (strict) decides confident/ambiguous/none for search results. `search.ts` builds the queries (one or two per song, three with an ISRC). `run.ts`: `runImport` writes to a `Destination` (Liked Songs, new or existing playlist) and verifies; results are by row number, and passing `result.cursor` back in retries without creating or adding anything twice. Playlist writes stop at the first failure, because continuing would break the order. `ImportView.tsx` is the screen; `ImportSource.tsx` (file, paste, prompt), `DestinationPicker.tsx` and `ImportTable.tsx` (review) are its parts. Selection is by row number, not URI.
- `src/components/RunStatus.tsx`, `Pager.tsx`: progress, problem list and paging shared between screens.
- `src/components/ItemBrowser.tsx`: the tabs, filters, selection and table, shared by the library and restore screens.
- `src/App.tsx`: owns all state, starts removal from the click handler (not from an effect), and updates the library and selection from the result. `RestoreView` keeps its own state and bumps `reloadKey` so the library reloads after a restore.

## Tests

`src/__tests__/fakeSpotify.ts` is a stateful in-memory Spotify at the HTTP level. Prefer it over ad-hoc mocks: it runs the real client and enforces the documented limits, and `faults` injects failures, including writes that are applied but reported as failed. `roundtrip.test.ts` is the regression baseline for backup, removal and restore. `docs.test.ts` keeps the README's import example and AI prompt identical to `example.ts`. `fixtures/` holds import files for manual testing (the IDs in `import-valid.json` are real).

## Spotify API constraints (verified Dec 2026; recheck the changelogs before changing endpoints)

- Since Feb 2026, removal goes through the generic `DELETE /me/library?uris=` (max 40, mixed types allowed). The old per-type `DELETE /me/tracks`, `/me/following`, `/playlists/{id}/followers` and so on are removed. Unfollowing a playlist you own deletes it.
- Playlist contents come from `/playlists/{id}/items`. Entries use `item`, which replaced the deprecated `track`; the code reads both. Playlist totals: `items.total`, falling back to the deprecated `tracks.total`.
- Listing limits are 50 per page. `/me/following` uses a cursor; the loaders just follow `next`.
- Personal tier (formerly Development Mode): the app owner needs Premium; owner plus 5 allow-listed users. Spotify rejects `localhost` redirect URIs (`main.tsx` redirects `localhost` to `127.0.0.1`).
- Scopes are listed in `src/config.ts`. Creating private playlists needs `playlist-modify-private`. Tokens record the granted scopes, and `missingScopes()` forces a re-login when `SCOPES` gains a new one.
- `POST /me/playlists` takes a JSON body `{name, description, public, collaborative}` (collaborative requires `public: false`) and returns the playlist with `id`. `POST /playlists/{id}/items` takes `{uris}` (max 100, track/episode only). Always send a `description`, even an empty one: without it the Spotify app showed "null". Playlist descriptions come back HTML-escaped, so decode them (`decodeEntities`) before sending them back.

## Invariants to keep

- **Never assume `added_at` exists.** Read it via `readAddedAt()`, which returns `string | null`, for every type. Followed artists and playlists have none. The date filter only appears when some item has a date, and it reports how many undated items it hides.
- **Playlist backups must allow rebuilding the playlist:** keep every row in API order with an explicit `position`, including duplicates, `null`/unavailable items and local files. Never dedupe or skip. The snapshot id is compared before and after reading; on a mismatch it retries once, then sets `complete: false`.
- Library loading dedupes by URI, because offset paging can repeat an item. Playlist *contents* must not be deduped.
- Import never preselects a questionable match (`check`, `choose`): a version label the file didn't ask for (live, remix, cover…), a near-miss title, an unnamed artist, or same-titled recordings of different lengths are always the user's decision. Don't use Spotify's `best_match` or result order as a sign of confidence.
- Every import row ends up with a visible outcome. Liked Songs lists newest first, so imports are saved last-to-first to put the file's first song on top. Playlists are appended in file order. Repeats and songs already in the playlist are skipped unless the user allows duplicates.
- Restore never preselects items already in the library, and warns before recreating an owned playlist that still exists. Re-saved items go oldest first (`restoreOrder`), because Spotify stamps today's date as the date added.

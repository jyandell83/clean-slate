# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A client-only React 19 + TypeScript + Vite app for bulk-removing items from a Spotify library (songs, albums, followed artists, playlists, shows, episodes), with a mandatory JSON backup first. No backend, router, state library or UI kit. Keep it that way unless asked: the only runtime dependencies are react and react-dom.

## Commands

- `npm run dev`: serves on **127.0.0.1:5173** (strictPort). This must match the Spotify redirect URI `http://127.0.0.1:5173/callback`.
- `npm test`: Vitest, unit tests in `src/__tests__/`. One file: `npx vitest run src/__tests__/library.test.ts`. One test: add `-t "name"`.
- `npm run typecheck` (`tsc -b`, includes the test files), `npm run lint` (oxlint), `npm run build`.
- Needs `VITE_SPOTIFY_CLIENT_ID` in `.env.local`.

## Architecture

- `src/api.ts`: `createClient(deps)` builds the single `Request` function that every API call goes through. On a 401 it refreshes once. On a 429 it waits `Retry-After` and retries (bounded), but a 429 with `reason: QUOTA_EXCEEDED` throws `QuotaExceededError` and is never retried. 5xx and network errors use exponential backoff. An empty 2xx body returns `null`. Dependencies are injected so tests can pass fakes.
- `src/spotify.ts`: the app's real client instance, wired to `auth.ts`. Feature modules take `request: Request` as a parameter instead of importing this, which keeps them testable.
- `src/auth.ts`: PKCE flow. Tokens are in `sessionStorage`. Concurrent refreshes share one promise, and a rotated refresh token is always stored. The OAuth callback is memoised, and `App.tsx`'s `start()` is module-level, because React StrictMode double-runs effects and an authorization code can only be exchanged once.
- `src/library.ts`: one loader per content type that normalises API entries into `LibraryItem`. `removeFromLibrary` sends `DELETE /me/library` in batches of ≤40 URIs, one type per batch. A failed batch is recorded and the run continues; quota or auth errors stop the run and mark the rest `notAttempted`. The abort signal is checked **only between batches**, never passed to an in-flight DELETE. `findStillInLibrary` checks afterwards with `/me/library/contains`.
- `src/playlists.ts`: ordered playlist contents for backups.
- `src/backup.ts`: builds the backup file. `BackupCoverage`/`checkCoverage` decide whether the Remove button is enabled for the current selection.
- `src/App.tsx`: owns all state, starts removal from the click handler (not from an effect), and updates the library and selection from the result.

## Spotify API constraints (verified Dec 2026; recheck the changelogs before changing endpoints)

- Since Feb 2026, removal goes through the generic `DELETE /me/library?uris=` (max 40, mixed types allowed). The old per-type `DELETE /me/tracks`, `/me/following`, `/playlists/{id}/followers` and so on are removed. Unfollowing a playlist you own deletes it.
- Playlist contents come from `/playlists/{id}/items`. Entries use `item`, which replaced the deprecated `track`; the code reads both. Playlist totals: `items.total`, falling back to the deprecated `tracks.total`.
- Listing limits are 50 per page. `/me/following` uses a cursor; the loaders just follow `next`.
- Personal tier (formerly Development Mode): the app owner needs Premium; owner plus 5 allow-listed users. Spotify rejects `localhost` redirect URIs (`main.tsx` redirects `localhost` to `127.0.0.1`).
- Scopes are listed in `src/config.ts`. Per the docs, playlist removal needs only `playlist-modify-public`. That hasn't been tested against private playlists.

## Invariants to keep

- **Never assume `added_at` exists.** Read it via `readAddedAt()`, which returns `string | null`, for every type. Followed artists and playlists have none. The date filter only appears when some item has a date, and it reports how many undated items it hides.
- **Playlist backups must allow rebuilding the playlist:** keep every row in API order with an explicit `position`, including duplicates, `null`/unavailable items and local files. Never dedupe or skip. The snapshot id is compared before and after reading; on a mismatch it retries once, then sets `complete: false`.
- Library loading dedupes by URI, because offset paging can repeat an item. Playlist *contents* must not be deduped.

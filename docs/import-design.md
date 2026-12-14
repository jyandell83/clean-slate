# Import: design notes

What was added for importing songs, what changed in the existing code, and why.

## One pipeline

**parse → resolve → review → write → report**, in `src/import/`. Every source (file, paste) and every destination (Liked Songs, new playlist, existing playlist) goes through the same steps; only the last write differs.

| Step | File | Does |
|---|---|---|
| Parse | `parse.ts` | Reads untrusted JSON. Bad input throws; a bad row is kept with a reason. |
| Resolve | `resolve.ts`, `search.ts`, `match.ts`, `track.ts` | Looks songs up by ID in batches of 100, or searches by title, and judges the results. |
| Review | `ImportView.tsx`, `ImportTable.tsx`, `DestinationPicker.tsx` | The user picks versions, corrects searches and chooses the destination. |
| Write, report | `run.ts`, `playlistWriter.ts` | Writes, checks that the songs arrived, and accounts for every row. |

## Changes to existing code

Restore already had most of the parts, so they were moved out and shared instead of copied:

- `json.ts`, `uri.ts`: reading untrusted JSON and checking Spotify URIs.
- `playlistWriter.ts`: creating and filling playlists.
- `RunStatus.tsx`, `Pager.tsx`: progress, problem lists and paging.

Requests, retries, rate limits and login are the existing client in `api.ts`, unchanged. Regression tests for backup, removal, restore and login were added before anything was moved, and the move has its own commit.

## Decisions

**Matches are strict.** A song is ticked only if title, artist and kind of version agree. A wrong import goes unnoticed, while an extra question costs one click. Spotify's `best_match` and result order aren't used as evidence, because how they're chosen isn't documented.

**Length separates recordings.** Two tracks with the same title and artist but more than 10 seconds apart may be different songs, so the user decides, unless the album, year or ISRC in the list settles it.

**IDs are checked against the title.** AI tools invent Spotify IDs, and an invented one can belong to a real but different song.

**"Already there" and "repeat" are derived, not stored.** Picking another version or destination can change both for several rows at once.

**Playlist writes stop at the first failure.** Continuing would put later songs before earlier ones.

**A failed write is never blindly repeated.** After a server or network error, Spotify may still have added the songs. The app remembers the playlist's expected length and the batch in doubt (`PlaylistCursor`), and looks in the playlist before sending anything again. If the playlist changed in a way it can't explain, it stops and says so.

**Restore keeps its own `fillPlaylist`.** It resumes from the item count alone, which is only safe for a playlist that holds nothing else. `appendToPlaylist` handles playlists with other contents.

**No AI integration.** The app offers a prompt to copy and accepts any reply. That needs no key or dependency and works with any AI tool. The prompt is written by hand and contains nothing from the user's library, because Spotify's terms forbid feeding its content to AI models.

## Known limits

- The order within Liked Songs is best effort; Spotify doesn't document it.
- A review in progress lives in memory, so reloading the page loses it.
- If creating a playlist fails with a server error, Spotify may have made an empty one anyway. The app says so, but can't find it.
- Version labels are recognised in English only. Others usually lead to a question, not a wrong match.

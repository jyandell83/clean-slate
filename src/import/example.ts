// What the import screen offers as a starting point. Written by hand: Spotify's terms
// don't allow feeding its content to AI models, so the prompt must never include any.

/** Shows every way to name a song. */
export const EXAMPLE_IMPORT = {
  format: 'clean-slate-import',
  version: 1,
  name: 'Example list',
  tracks: [
    { title: 'Electric Relaxation', artist: 'A Tribe Called Quest' },
    { title: 'Bohemian Rhapsody', artist: 'Queen', album: 'A Night at the Opera', year: 1975 },
    { url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' },
  ],
}

const PROMPT_SHAPE = {
  name: '90s Hip Hop Essentials',
  tracks: [
    { title: 'Electric Relaxation', artist: 'A Tribe Called Quest', album: 'Midnight Marauders' },
    { title: 'Juicy', artist: 'The Notorious B.I.G.', album: 'Ready to Die' },
  ],
}

export const EXAMPLE_PROMPT = `Make me a list of 25 essential 90s hip hop songs.

Reply with only valid JSON, in exactly this structure:

${JSON.stringify(PROMPT_SHAPE, null, 2)}

Rules:
- Every track needs "title" and "artist", spelled as on the official release.
- Use only the main artist in "artist". Leave featured artists out.
- Use the plain song title. Only add "(Live)", "(Remix)" or similar if I asked for that version.
- Pick the best-known version of each song, normally the original studio recording.
- Add "album": the original studio album that version is on. Avoid compilations, live albums and deluxe editions, unless I asked for them. Leave "album" out if you are not sure.
- Do not include Spotify IDs, links or URIs.
- Only include real, released songs, and don't repeat any.
`

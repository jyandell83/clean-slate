/** Lower-cases and drops accents, punctuation and spacing differences for comparison. */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** True if one text contains the other, in whole words. */
function overlaps(a: string, b: string): boolean {
  const x = ` ${normalize(a)} `
  const y = ` ${normalize(b)} `
  // Nothing comparable (e.g. a title that is only symbols): don't claim a mismatch.
  if (x.trim() === '' || y.trim() === '') return true
  return x.includes(y) || y.includes(x)
}

/**
 * Whether a file's title/artist plausibly describe the track its ID points to. Lenient
 * ("Billie Jean" fits "Billie Jean - Remastered"): it exists to catch wrong IDs.
 */
export function agrees(
  given: { title: string | null; artist: string | null },
  track: { title: string; artists: string[] },
): boolean {
  const { title, artist } = given
  if (title && !overlaps(title, track.title)) return false
  return !artist || track.artists.length === 0 || track.artists.some((a) => overlaps(artist, a))
}

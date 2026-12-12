import type { Request, RequestOptions } from '../api'
import { errorMessage, findStillInLibrary, modifyLibrary, type BatchProgress } from '../library'

/** Both lists are in file order. */
export interface ImportResult {
  imported: string[]
  /** Includes songs that were never attempted because the run stopped. */
  failed: { uri: string; error: string }[]
  stoppedReason?: string
  verifyError?: string
}

/**
 * Saves tracks, given in file order, to Liked Songs and checks that they arrived. Liked
 * Songs lists the newest first, so the last one is saved first and the file's first song
 * ends up on top (best effort: Spotify doesn't document the order within one request).
 */
export async function importToLikedSongs(
  request: Request,
  tracks: { uri: string }[],
  onProgress: (p: BatchProgress) => void,
  options: Pick<RequestOptions, 'signal' | 'onWait'> = {},
): Promise<ImportResult> {
  const { done, failed, notAttempted, stoppedReason } = await modifyLibrary(
    request,
    'PUT',
    tracks.map(({ uri }) => ({ uri, type: 'track' as const })).reverse(),
    onProgress,
    options,
  )
  const imported = new Set(done)
  const errors = new Map(failed.map((f) => [f.uri, f.error]))
  for (const uri of notAttempted) errors.set(uri, 'Not attempted.')

  let verifyError: string | undefined
  try {
    const present = new Set(await findStillInLibrary(request, done, { onWait: options.onWait }))
    for (const uri of done) {
      if (present.has(uri)) continue
      imported.delete(uri)
      errors.set(uri, "Accepted, but it isn't in your Liked Songs.")
    }
  } catch (e) {
    verifyError = errorMessage(e)
  }
  const uris = tracks.map((t) => t.uri)
  return {
    imported: uris.filter((uri) => imported.has(uri)),
    failed: uris.flatMap((uri) => (errors.has(uri) ? [{ uri, error: errors.get(uri)! }] : [])),
    stoppedReason,
    verifyError,
  }
}

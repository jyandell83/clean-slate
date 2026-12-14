import { useCallback, useEffect, useRef, useState } from 'react'
import { QuotaExceededError, formatSeconds, type WaitReason } from './api'
import { AuthError, handleCallback, hasSession, login, logout, missingScopes } from './auth'
import { backupFileName, buildBackup, coverageOf, downloadJson, type BackupCoverage, type BackupProgress } from './backup'
import { CLIENT_ID, REDIRECT_PATH, redirectUri } from './config'
import {
  CONTENT_TYPES,
  errorMessage,
  findStillInLibrary,
  loadLibrary,
  modifyLibrary,
  type ContentType,
  type LibraryItem,
  type TypeState,
} from './library'
import { getMe, request, type Me } from './spotify'
import { ConfirmView } from './components/ConfirmView'
import { ImportView } from './components/ImportView'
import { LibraryView } from './components/LibraryView'
import { RemovalView, type RemovalState } from './components/RemovalView'
import { RestoreView } from './components/RestoreView'

const emptyLibrary = (): Record<ContentType, TypeState> =>
  Object.fromEntries(
    CONTENT_TYPES.map(({ type }): [ContentType, TypeState] => [type, { status: 'idle', items: [], loaded: 0, total: null }]),
  ) as Record<ContentType, TypeState>

// Module-level so React StrictMode's double effect can't run the OAuth callback twice.
let startup: Promise<Me | null> | null = null
function start(): Promise<Me | null> {
  startup ??= (async () => {
    if (window.location.pathname === REDIRECT_PATH) await handleCallback()
    if (!hasSession()) return null
    if (missingScopes()) {
      logout()
      throw new AuthError('This version of the app needs extra permissions. Please log in again.')
    }
    return getMe()
  })()
  return startup
}

type Screen = 'library' | 'confirm' | 'removing' | 'restore' | 'import'

export default function App() {
  const [phase, setPhase] = useState<'starting' | 'login' | 'ready'>('starting')
  const [authError, setAuthError] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [library, setLibrary] = useState(emptyLibrary)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [coverage, setCoverage] = useState<BackupCoverage | null>(null)
  const [screen, setScreen] = useState<Screen>('library')
  const [removal, setRemoval] = useState<RemovalState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const noticeTimer = useRef<number | undefined>(undefined)
  const removalAbort = useRef<AbortController | null>(null)

  const onWait = useCallback((seconds: number, reason: WaitReason) => {
    setNotice(
      reason === 'rate-limit'
        ? `Spotify rate limit reached. Retrying in ${formatSeconds(seconds)}…`
        : `Spotify server error. Retrying in ${formatSeconds(seconds)}…`,
    )
    window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), seconds * 1000 + 500)
  }, [])

  const signOut = useCallback((message: string | null = null) => {
    logout()
    startup = null
    setMe(null)
    setLibrary(emptyLibrary())
    setSelected(new Set())
    setCoverage(null)
    setScreen('library')
    setAuthError(message)
    setPhase('login')
  }, [])

  useEffect(() => {
    start().then(
      (user) => {
        setMe(user)
        setPhase(user ? 'ready' : 'login')
      },
      (e) => signOut(errorMessage(e)),
    )
  }, [signOut])

  const setType = (type: ContentType, patch: Partial<TypeState>) =>
    setLibrary((prev) => ({ ...prev, [type]: { ...prev[type], ...patch } }))

  /** Loads one section; returns false when loading other sections is pointless (quota/auth). */
  const loadType = useCallback(
    async (type: ContentType, meId: string, signal?: AbortSignal): Promise<boolean> => {
      setType(type, { status: 'loading', items: [], loaded: 0, total: null, error: undefined })
      try {
        const items = await loadLibrary(request, type, meId, (p) => setType(type, p), { signal, onWait })
        setType(type, { status: 'loaded', items, loaded: items.length, total: items.length })
        return true
      } catch (e) {
        if (signal?.aborted) return false
        if (e instanceof AuthError) {
          signOut(e.message)
          return false
        }
        setType(type, { status: 'error', error: errorMessage(e) })
        return !(e instanceof QuotaExceededError)
      }
    },
    [onWait, signOut],
  )

  useEffect(() => {
    if (!me) return
    const ac = new AbortController()
    ;(async () => {
      // Sequential to stay well within rate limits.
      for (const { type } of CONTENT_TYPES) {
        if (!(await loadType(type, me.id, ac.signal))) break
      }
    })()
    return () => ac.abort()
  }, [me, loadType, reloadKey])

  const allLoaded = CONTENT_TYPES.every(({ type }) => library[type].status === 'loaded')
  const allItems = CONTENT_TYPES.flatMap(({ type }) => library[type].items)
  const selectedItems = allItems.filter((i) => selected.has(i.uri))

  const runBackup = async (onProgress: (p: BackupProgress) => void): Promise<string> => {
    if (!me) throw new Error('Not logged in.')
    const lib = Object.fromEntries(CONTENT_TYPES.map(({ type }) => [type, library[type].items])) as Record<
      ContentType,
      LibraryItem[]
    >
    try {
      const backup = await buildBackup(request, me, lib, selected, onProgress, { onWait })
      const fileName = backupFileName()
      downloadJson(fileName, backup)
      setCoverage(coverageOf(backup, fileName))
      return fileName
    } catch (e) {
      if (e instanceof AuthError) signOut(e.message)
      throw e
    }
  }

  const startRemoval = async () => {
    const items = selectedItems
    const ac = new AbortController()
    removalAbort.current = ac
    setRemoval({ items, phase: 'removing', progress: null })
    setScreen('removing')

    const result = await modifyLibrary(
      request,
      'DELETE',
      items,
      (progress) => setRemoval((r) => r && { ...r, progress }),
      { signal: ac.signal, onWait },
    )
    setRemoval((r) => r && { ...r, phase: 'verifying', result })

    let stillPresent: string[] = []
    let verifyError: string | undefined
    try {
      stillPresent = await findStillInLibrary(request, result.done, { onWait })
    } catch (e) {
      verifyError = errorMessage(e)
    }

    const still = new Set(stillPresent)
    const gone = new Set(result.done.filter((u) => !still.has(u)))
    setLibrary((prev) => {
      const next = { ...prev }
      for (const { type } of CONTENT_TYPES) {
        next[type] = { ...prev[type], items: prev[type].items.filter((i) => !gone.has(i.uri)) }
      }
      return next
    })
    // Whatever didn't go stays selected so it can be retried.
    setSelected(new Set([...result.failed.map((f) => f.uri), ...result.notAttempted, ...stillPresent]))
    setRemoval((r) => r && { ...r, phase: 'done', result, stillPresent, verifyError })
    removalAbort.current = null
  }

  if (phase === 'starting') return <main className="center">Connecting to Spotify…</main>

  if (phase === 'login') {
    return (
      <main className="center">
        <h1>Clean Slate</h1>
        <p>Review and bulk-remove saved songs, albums, artists, playlists and podcasts from your Spotify library.</p>
        {!CLIENT_ID && (
          <p className="error">
            Set VITE_SPOTIFY_CLIENT_ID in .env.local and register <code>{redirectUri()}</code> as a redirect URI.
          </p>
        )}
        {authError && <p className="error">{authError}</p>}
        <p className="muted">
          Redirect URI (must match your Spotify app settings exactly): <code>{redirectUri()}</code>
        </p>
        <button onClick={() => login().catch((e) => setAuthError(errorMessage(e)))} disabled={!CLIENT_ID}>
          Log in with Spotify
        </button>
      </main>
    )
  }

  return (
    <main>
      <header>
        <h1>Clean Slate</h1>
        <span className="muted">{me?.display_name ?? me?.id}</span>
        <span className="spacer" />
        {screen === 'library' && <button onClick={() => setScreen('import')}>Import songs…</button>}
        {screen === 'library' && <button onClick={() => setScreen('restore')}>Restore from backup…</button>}
        <button onClick={() => signOut()} disabled={screen === 'removing' && removal?.phase !== 'done'}>
          Log out
        </button>
      </header>
      {notice && screen !== 'removing' && <p className="warning">{notice}</p>}

      {screen === 'library' && (
        <LibraryView
          library={library}
          selected={selected}
          setSelected={setSelected}
          onReload={(type) => me && loadType(type, me.id)}
          onReview={() => setScreen('confirm')}
          onBackup={runBackup}
          allLoaded={allLoaded}
        />
      )}
      {screen === 'confirm' && (
        <ConfirmView
          items={selectedItems}
          coverage={coverage}
          allLoaded={allLoaded}
          onBackup={runBackup}
          onConfirm={startRemoval}
          onCancel={() => setScreen('library')}
        />
      )}
      {screen === 'import' && me && (
        <ImportView
          request={request}
          onWait={onWait}
          playlists={library.playlist}
          onReload={(type) => void loadType(type, me.id)}
          onBack={() => setScreen('library')}
        />
      )}
      {screen === 'restore' && me && (
        <RestoreView
          request={request}
          meId={me.id}
          onWait={onWait}
          onRestored={() => setReloadKey((k) => k + 1)}
          onBack={() => setScreen('library')}
        />
      )}
      {screen === 'removing' && removal && (
        <RemovalView
          state={removal}
          notice={notice}
          onStop={() => removalAbort.current?.abort()}
          onRetry={() => setScreen('confirm')}
          onBack={() => setScreen('library')}
        />
      )}
    </main>
  )
}

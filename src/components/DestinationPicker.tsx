import type { Destination } from '../import/run'
import type { TypeState } from '../library'
import { playlistId } from '../playlists'

interface Props {
  /** "existing" with an empty id means no playlist is chosen yet. */
  value: Destination
  onChange: (d: Destination) => void
  defaultName: string
  playlists: TypeState
  onReloadPlaylists: () => void
  allowDuplicates: boolean
  onAllowDuplicates: (on: boolean) => void
}

export function DestinationPicker(props: Props) {
  const { value, onChange, defaultName, playlists, onReloadPlaylists, allowDuplicates, onAllowDuplicates } = props
  // Spotify only lets you add to your own and collaborative playlists.
  const writable = playlists.items.filter((p) => p.playlist?.ownedByMe || p.playlist?.collaborative)
  const choices: [Destination, string][] = [
    [{ kind: 'liked' }, 'Liked Songs'],
    [{ kind: 'new', name: defaultName, public: false }, 'New playlist'],
    [{ kind: 'existing', id: '', name: '' }, 'Existing playlist'],
  ]

  return (
    <fieldset className="destination">
      <legend>Import into</legend>
      <div className="controls">
        {choices.map(([initial, label]) => (
          <label key={initial.kind}>
            <input
              type="radio"
              name="destination"
              checked={value.kind === initial.kind}
              onChange={() => onChange(initial)}
            />{' '}
            {label}
          </label>
        ))}
      </div>
      {value.kind === 'new' && (
        <div className="controls">
          <input
            aria-label="Playlist name"
            placeholder="Playlist name"
            maxLength={100}
            value={value.name}
            onChange={(e) => onChange({ ...value, name: e.target.value })}
          />
          <label>
            <input type="checkbox" checked={value.public} onChange={(e) => onChange({ ...value, public: e.target.checked })} />{' '}
            Public
          </label>
        </div>
      )}
      {value.kind === 'existing' && (
        <div className="controls">
          {playlists.status === 'loaded' ? (
            <select
              aria-label="Playlist"
              value={value.id}
              onChange={(e) => {
                const item = writable.find((p) => playlistId(p.uri) === e.target.value)
                if (item) onChange({ kind: 'existing', id: e.target.value, name: item.name })
              }}
            >
              <option value="" disabled>
                {writable.length > 0 ? 'Choose a playlist…' : 'You have no playlists you can add to'}
              </option>
              {writable.map((p) => (
                <option key={p.uri} value={playlistId(p.uri)}>
                  {p.name}
                  {p.playlist?.total != null && ` (${p.playlist.total.toLocaleString()})`}
                </option>
              ))}
            </select>
          ) : playlists.status === 'loading' ? (
            <span className="muted">Loading your playlists…</span>
          ) : (
            <>
              <span className="warning">Your playlists aren't loaded{playlists.error ? `: ${playlists.error}` : '.'}</span>
              <button onClick={onReloadPlaylists}>Load playlists</button>
            </>
          )}
        </div>
      )}
      {value.kind !== 'liked' && (
        <label>
          <input type="checkbox" checked={allowDuplicates} onChange={(e) => onAllowDuplicates(e.target.checked)} /> Allow
          duplicates: songs repeated in the file{value.kind === 'existing' && ' or already in the playlist'}
        </label>
      )}
    </fieldset>
  )
}

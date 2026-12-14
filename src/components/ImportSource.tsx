import { useState } from 'react'
import { downloadJson } from '../backup'
import { EXAMPLE_IMPORT, EXAMPLE_PROMPT } from '../import/example'

interface Props {
  error: string | null
  /** Called with the raw text of a chosen file or of the paste box. */
  onText: (text: string | Promise<string>) => void
  onBack: () => void
}

/** First step of an import: where the list comes from. */
export function ImportSource({ error, onText, onBack }: Props) {
  const [pasted, setPasted] = useState('')
  const [prompt, setPrompt] = useState(EXAMPLE_PROMPT)
  const [copied, setCopied] = useState<string | null>(null)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied('Copied.')
    } catch {
      setCopied("Couldn't copy. Select the text and copy it yourself.")
    }
  }

  return (
    <section>
      <h2>Import songs</h2>
      <p>Choose or paste a JSON list of songs: titles and artists, or Spotify track IDs, URIs or links.</p>
      <input
        type="file"
        aria-label="Import file"
        accept="application/json,.json"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onText(f.text())
          e.target.value = '' // so the same file can be picked again after fixing it
        }}
      />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onText(pasted)
        }}
      >
        <textarea
          aria-label="Paste JSON"
          placeholder="…or paste JSON here"
          rows={8}
          spellCheck={false}
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
        />
        {error && <p className="error">{error}</p>}
        <div className="controls">
          <button type="button" onClick={onBack}>
            Back
          </button>
          <button type="submit" disabled={!pasted.trim()}>
            Use pasted list
          </button>
          <button type="button" onClick={() => downloadJson('clean-slate-example.json', EXAMPLE_IMPORT)}>
            Download example
          </button>
        </div>
      </form>
      <details>
        <summary>Make a list with an AI</summary>
        <p className="muted">
          Say what you want on the first line, copy this into any AI chat, then paste its reply above. Nothing is sent
          from here.
        </p>
        <textarea
          aria-label="AI prompt"
          rows={14}
          spellCheck={false}
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value)
            setCopied(null)
          }}
        />
        <div className="controls">
          <button onClick={() => void copy()}>Copy prompt</button>
          {copied && (
            <span className="muted" role="status">
              {copied}
            </span>
          )}
        </div>
      </details>
    </section>
  )
}

import { describe, expect, it } from 'vitest'
import readme from '../../README.md?raw'
import { EXAMPLE_PROMPT } from '../import/example'
import { parseImport } from '../import/parse'

const blocks = (lang: string) => [...readme.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g'))].map((m) => m[1])

describe('README', () => {
  it('shows the same AI prompt as the app', () => {
    expect(blocks('text')).toContain(EXAMPLE_PROMPT)
  })

  it('shows an import example that works', () => {
    const [example] = blocks('json')
    expect(parseImport(example).entries.map((e) => e.problem)).toEqual([null, null, null])
  })
})

import type { ReactNode } from 'react'

const fmt = (n: number) => n.toLocaleString()

/** Progress bar with a caption. */
export function StepProgress({ done, total, children }: { done: number; total: number; children?: ReactNode }) {
  return (
    <>
      <progress max={Math.max(1, total)} value={done} />
      {children}
    </>
  )
}

interface ProblemListProps {
  problems: { uri: string; error: string }[]
  nameOf: (uri: string) => string
  /** Follows the count, e.g. "failed". */
  label: string
}

/** Expandable list of items that didn't go through, with the reason for each. */
export function ProblemList({ problems, nameOf, label }: ProblemListProps) {
  if (problems.length === 0) return null
  return (
    <details open>
      <summary className="error">
        {fmt(problems.length)} item(s) {label}
      </summary>
      <ul className="scroll">
        {problems.map((p) => (
          <li key={p.uri}>
            {nameOf(p.uri)}: <span className="muted">{p.error}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

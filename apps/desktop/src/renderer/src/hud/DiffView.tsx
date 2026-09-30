import { memo, useMemo } from 'react'
import { diffRows, type FileDiff } from './diffInput'

/** Unified diff of one or more file changes: additions blue, deletions red, line numbers. */
export const DiffView = memo(function DiffView({
  diffs,
  path
}: {
  diffs: FileDiff[]
  path?: string
}): React.JSX.Element {
  const parts = useMemo(
    () => diffs.map((d) => ({ ...d, rows: diffRows(d.before, d.after) })),
    [diffs]
  )
  const added = parts.reduce((n, p) => n + p.rows.filter((r) => r.kind === 'add').length, 0)
  const removed = parts.reduce((n, p) => n + p.rows.filter((r) => r.kind === 'del').length, 0)
  return (
    <div className="diff">
      <div className="diff-head">
        {path && <span className="diff-path">{path}</span>}
        <span className="diff-stat">
          <span data-k="add">+{added}</span> <span data-k="del">−{removed}</span>
        </span>
      </div>
      {parts.map((p, i) => (
        <div className="diff-part" key={i}>
          {p.title && <div className="label diff-title">{p.title}</div>}
          <div className="diff-body">
            {p.rows.length === 0 && <div className="diff-empty">(no changes)</div>}
            {p.rows.map((r, j) =>
              r.kind === 'gap' ? (
                <div className="diff-row" data-k="gap" key={j}>
                  <span className="diff-gap">⋯ {r.hidden} unchanged lines</span>
                </div>
              ) : (
                <div className="diff-row" data-k={r.kind} key={j}>
                  <span className="diff-ln">{r.oldNo ?? ''}</span>
                  <span className="diff-ln">{r.newNo ?? ''}</span>
                  <span className="diff-sign">
                    {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''}
                  </span>
                  <span className="diff-text">{r.text || ' '}</span>
                </div>
              )
            )}
          </div>
        </div>
      ))}
    </div>
  )
})

import { useEffect, useMemo, useState } from 'react'
import type { PermissionDecision } from '../../../shared/types'
import { switchTab, useStore } from '../store/store'
import { play } from './sfx'
import { DiffView } from './DiffView'
import { diffForTool } from './diffInput'
import { toolLabel, toolSummary } from './toolSummary'

type Pos = 'up' | 'right' | 'down' | 'left'

interface Option {
  pos: Pos
  decision: PermissionDecision
  label: string
  key: string
}

const ARROWS: Record<string, Pos> = {
  ArrowUp: 'up',
  ArrowRight: 'right',
  ArrowDown: 'down',
  ArrowLeft: 'left'
}
// Line endpoints in the 560×460 dial box, from the core's edge to each option.
const LINES: Record<Pos, [number, number, number, number]> = {
  up: [280, 115, 280, 40],
  down: [280, 345, 280, 420],
  left: [165, 230, 120, 230],
  right: [395, 230, 440, 230]
}

/**
 * Four-way choice dial for tool permission requests. Arrow keys pick a branch, Enter confirms.
 * File edits show their diff beside the dial. Plans (ExitPlanMode) go to PlanReview and questions (AskUserQuestion) to AskQuestion.
 */
export function PermissionDial(): React.JSX.Element | null {
  const first = useStore((s) => s.permissions[0])
  const req =
    first?.toolName === 'ExitPlanMode' || first?.toolName === 'AskUserQuestion' ? undefined : first
  const pendingCount = useStore((s) => s.permissions.length)
  // A request from a tab the user isn't looking at says which project it is.
  const otherTab = useStore((s) =>
    req?.tab && req.tab !== s.activeTab ? s.tabs.find((t) => t.id === req.tab) : undefined
  )

  const options = useMemo<Option[]>(() => {
    if (!req) return []
    const o: Option[] = [
      { pos: 'up', decision: 'allow', label: 'Allow once', key: '↑' },
      { pos: 'left', decision: 'explain', label: 'Explain first', key: '←' },
      { pos: 'down', decision: 'deny', label: 'Deny', key: '↓' }
    ]
    if (!req.noAlwaysAllow)
      o.push({ pos: 'right', decision: 'allow-session', label: 'Allow for this session', key: '→' })
    return o
  }, [req])

  // Selection is tied to the request it was made for; a new request starts on its default.
  const [picked, setPicked] = useState<{ reqId: string; pos: Pos } | null>(null)
  const active: Pos =
    picked && picked.reqId === req?.reqId ? picked.pos : req?.defaultToNo ? 'down' : 'up'
  const setActive = (pos: Pos): void => {
    if (req) setPicked({ reqId: req.reqId, pos })
  }

  const diffs = useMemo(
    () => (req ? diffForTool(req.toolName, req.input, req.before) : null),
    [req]
  )

  const choose = (d: PermissionDecision): void => {
    if (!req) return
    void window.api.respondPermission(req.reqId, d)
    play(d === 'deny' ? 'deny' : 'allow')
    if (d === 'allow' || d === 'allow-session') useStore.getState().playGesture('nod')
    else if (d === 'deny') useStore.getState().playGesture('shake')
  }

  useEffect(() => {
    if (!req) return
    const onKey = (e: KeyboardEvent): void => {
      const pos = ARROWS[e.key]
      if (pos && options.some((o) => o.pos === pos)) {
        e.preventDefault()
        setActive(pos)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const o = options.find((x) => x.pos === active)
        if (o) choose(o.decision)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        choose('deny')
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  if (!req) return null
  const detail = req.title ?? toolSummary(req.toolName, req.input)

  return (
    <div
      className="dial-backdrop"
      data-diff={diffs ? '1' : '0'}
      role="dialog"
      aria-modal="true"
      aria-label="Permission request"
    >
      <div className="dial" key={req.reqId}>
        <svg viewBox="0 0 560 460" aria-hidden="true">
          {options.map((o) => (
            <line
              key={o.pos}
              x1={LINES[o.pos][0]}
              y1={LINES[o.pos][1]}
              x2={LINES[o.pos][2]}
              y2={LINES[o.pos][3]}
              data-active={active === o.pos ? '1' : '0'}
            />
          ))}
        </svg>
        <div className="dial-core">
          {otherTab && (
            <button
              className="dial-project"
              title="Show this project's tab"
              onClick={() => switchTab(otherTab.id)}
            >
              Project · {otherTab.name}
            </button>
          )}
          <span className="label">Permission required</span>
          <span className="dial-tool">{toolLabel(req.toolName)}</span>
          {detail && <span className="dial-detail">{detail}</span>}
        </div>
        {options.map((o) => (
          <button
            key={o.pos}
            className="dial-option"
            data-pos={o.pos}
            data-active={active === o.pos ? '1' : '0'}
            onMouseEnter={() => setActive(o.pos)}
            onClick={() => choose(o.decision)}
          >
            <kbd>{o.key}</kbd>
            {o.label}
          </button>
        ))}
        <div className="dial-footer label">
          Arrows choose · Enter confirm · Esc deny
          {pendingCount > 1 ? ` · ${pendingCount - 1} more waiting` : ''}
        </div>
      </div>
      {diffs && (
        <div className="dial-diff">
          <DiffView diffs={diffs} path={detail} />
        </div>
      )}
    </div>
  )
}

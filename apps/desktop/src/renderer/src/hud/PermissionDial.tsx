import { useEffect, useMemo, useState } from 'react'
import type { PermissionDecision } from '../../../shared/types'
import { useStore } from '../store/store'
import { toolSummary } from './toolSummary'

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
 */
export function PermissionDial(): React.JSX.Element | null {
  const req = useStore((s) => s.permissions[0])
  const pendingCount = useStore((s) => s.permissions.length)

  const options = useMemo<Option[]>(() => {
    if (!req) return []
    const o: Option[] = [
      { pos: 'up', decision: 'allow', label: '允許這一次', key: '↑' },
      { pos: 'left', decision: 'explain', label: '先說明原因', key: '←' },
      { pos: 'down', decision: 'deny', label: '拒絕', key: '↓' }
    ]
    if (!req.noAlwaysAllow)
      o.push({ pos: 'right', decision: 'allow-session', label: '本次對話都允許', key: '→' })
    return o
  }, [req])

  // Selection is tied to the request it was made for; a new request starts on its default.
  const [picked, setPicked] = useState<{ reqId: string; pos: Pos } | null>(null)
  const active: Pos =
    picked && picked.reqId === req?.reqId ? picked.pos : req?.defaultToNo ? 'down' : 'up'
  const setActive = (pos: Pos): void => {
    if (req) setPicked({ reqId: req.reqId, pos })
  }

  const choose = (d: PermissionDecision): void => {
    if (req) void window.api.respondPermission(req.reqId, d)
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
    <div className="dial-backdrop" role="dialog" aria-modal="true" aria-label="權限請求">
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
          <span className="label">Permission required</span>
          <span className="dial-tool">{req.toolName}</span>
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
          方向鍵選擇 · Enter 確認 · Esc 拒絕
          {pendingCount > 1 ? ` · 還有 ${pendingCount - 1} 個請求` : ''}
        </div>
      </div>
    </div>
  )
}

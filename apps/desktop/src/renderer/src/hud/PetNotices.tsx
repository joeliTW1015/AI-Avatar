import { useEffect, useRef, useState } from 'react'
import { formatDuration } from '../../../shared/format'
import { logOf, useStore } from '../store/store'
import { isRisky } from '../voice/approval'
import { listenOnce, talkOn } from '../voice/talk'
import { toolLabel, toolSummary } from './toolSummary'
import { play } from './sfx'

interface Done {
  key: string
  name: string
  ok: boolean
  interrupted: boolean
  durationMs: number
}

/** How long a finished-task card stays (failures stay until closed) */
const DONE_MS = 8000

const openFull = (): void => void window.api.togglePet(false)

/**
 * Pet mode notices above the subtitle: a permission request to allow or deny right here (she
 * reads it out and listens for the answer), and a card when a work or study turn finishes.
 */
export function PetNotices(): React.JSX.Element {
  const req = useStore((s) => s.permissions[0])
  const pages = useStore((s) => s.tabs)
  const speaking = useStore((s) => s.speaking)
  const [done, setDone] = useState<Done[]>([])
  const page = req?.tab ? pages.find((p) => p.id === req.tab) : undefined
  const plan = req?.toolName === 'ExitPlanMode'
  const ask = req?.toolName === 'AskUserQuestion'
  const cwd = useStore((s) => (req?.tab ? logOf(s, req.tab).cwd : '') || page?.cwd || '')
  const risky = !!req && !plan && (ask || isRisky(req, cwd))

  // After she has read the request out, listen once for "allow" / "deny" (unless it needs a click).
  const heard = useRef<string | null>(null)
  const spoke = useRef(false)
  useEffect(() => {
    if (!req) return
    if (speaking) spoke.current = true
    if (heard.current === req.reqId || risky || talkOn()) return
    // Wait for her line to finish (or a moment, if she isn't going to say anything).
    const t = setTimeout(
      () => {
        if (useStore.getState().speaking) return
        heard.current = req.reqId
        spoke.current = false
        void listenOnce(10_000)
      },
      spoke.current ? 300 : 2500
    )
    return () => clearTimeout(t)
  }, [req, speaking, risky])

  // A card for every work / study turn that finishes (results counted per page).
  useEffect(() => {
    const countOf = (st: ReturnType<typeof useStore.getState>): Map<string, number> =>
      new Map(
        st.tabs
          .filter((t) => t.mode !== 'chat')
          .map((t) => [t.id, logOf(st, t.id).items.filter((i) => i.kind === 'result').length])
      )
    let prev = countOf(useStore.getState())
    return useStore.subscribe((st) => {
      const counts = countOf(st)
      for (const [id, n] of counts) {
        if (n <= (prev.get(id) ?? n)) continue
        const last = logOf(st, id).items.findLast((i) => i.kind === 'result')
        if (last?.kind !== 'result') continue
        const card: Done = {
          key: `${id}:${n}`,
          name: st.tabs.find((t) => t.id === id)?.name ?? '',
          ok: last.ok,
          interrupted: last.interrupted,
          durationMs: last.durationMs
        }
        setDone((d) => [...d.slice(-2), card])
        if (card.ok || card.interrupted)
          setTimeout(() => setDone((d) => d.filter((x) => x.key !== card.key)), DONE_MS)
      }
      prev = counts
    })
  }, [])

  return (
    <div className="pet-notices">
      {req && (
        <div className="pet-card" data-kind={risky ? 'risky' : 'ask'} role="alertdialog">
          <div className="pet-card-head">
            <span className="label">
              {plan ? 'Plan ready' : ask ? 'Question' : 'Approval needed'}
            </span>
            {page && pages.length > 1 && <span className="pet-card-page">{page.name}</span>}
          </div>
          {!plan && (
            <div className="pet-card-body">
              <span className="pet-card-tool">{toolLabel(req.toolName)}</span>
              <span className="pet-card-detail">
                {req.title ?? toolSummary(req.toolName, req.input)}
              </span>
            </div>
          )}
          <div className="pet-card-actions">
            {plan || ask ? (
              <button className="btn btn-primary" onClick={openFull}>
                {plan ? 'Open to review' : 'Open to answer'}
              </button>
            ) : (
              <>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    play('allow')
                    void window.api.respondPermission(req.reqId, 'allow')
                  }}
                >
                  Allow
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    play('deny')
                    void window.api.respondPermission(req.reqId, 'deny')
                  }}
                >
                  Deny
                </button>
                <button className="btn-quiet" onClick={openFull} title="Open the full window">
                  Open
                </button>
                <span className="pet-card-hint">
                  {risky ? 'Needs a click' : 'or say “allow” / “deny”'}
                </span>
              </>
            )}
          </div>
        </div>
      )}
      {done.map((d) => (
        <div
          key={d.key}
          className="pet-card pet-done"
          data-kind={d.ok ? 'ok' : d.interrupted ? 'warn' : 'fail'}
        >
          <span className="pet-done-mark" aria-hidden="true">
            {d.ok ? '✓' : d.interrupted ? '■' : '!'}
          </span>
          <span className="pet-done-text">
            <span className="label">
              {d.ok ? 'Complete' : d.interrupted ? 'Stopped' : 'Failed'}
            </span>
            <span className="pet-card-page">
              {d.name} · {formatDuration(d.durationMs)}
            </span>
          </span>
          <button className="btn-quiet" onClick={openFull}>
            Open
          </button>
          <button
            className="float-x"
            aria-label="Dismiss"
            onClick={() => setDone((x) => x.filter((y) => y.key !== d.key))}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

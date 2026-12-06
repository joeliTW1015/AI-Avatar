import { useEffect, useState } from 'react'
import type { PermissionMode } from '../../../shared/types'
import { useStore, type PermissionReq } from '../store/store'
import { play } from './sfx'
import { Markdown } from './Markdown'

/**
 * Review screen for a finished plan (ExitPlanMode): the plan as markdown, then approve into a
 * permission mode, or send it back with notes.
 */
export function PlanReview(): React.JSX.Element | null {
  const req = useStore((s) => s.permissions[0])
  if (req?.toolName !== 'ExitPlanMode') return null
  return <PlanReviewDialog key={req.reqId} req={req} />
}

function PlanReviewDialog({ req }: { req: PermissionReq }): React.JSX.Element {
  const [notes, setNotes] = useState('')
  const otherTab = useStore((s) =>
    req.tab && req.tab !== s.activeTab ? s.tabs.find((t) => t.id === req.tab) : undefined
  )
  const plan = typeof req.input.plan === 'string' ? req.input.plan : ''

  const approve = (mode: PermissionMode): void => {
    void window.api.respondPermission(req.reqId, 'allow', { mode })
    play('allow')
    const st = useStore.getState()
    st.setMode(mode)
    st.playGesture('nod')
  }
  const hasNotes = notes.trim() !== ''
  const keepPlanning = (): void => {
    play('deny')
    void window.api.respondPermission(
      req.reqId,
      'deny',
      hasNotes ? { message: notes.trim() } : undefined
    )
  }

  // Ctrl+Enter approves with Accept Edits, or sends the notes when there are some (approving
  // cannot carry notes, so they would be lost). Escape never approves by accident.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        e.stopPropagation()
        if (hasNotes) keepPlanning()
        else approve('acceptEdits')
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="Plan review">
      <div className="plan-review">
        <header className="settings-head">
          <div>
            <div className="label settings-eyebrow">
              Plan review{otherTab ? ` · Project ${otherTab.name}` : ''}
            </div>
            <h1 className="settings-title">Review the plan</h1>
          </div>
          {typeof req.input.planFilePath === 'string' && (
            <button
              className="btn-quiet"
              onClick={() => void window.api.openPath(req.input.planFilePath as string)}
              title={req.input.planFilePath}
            >
              Open plan file
            </button>
          )}
        </header>
        <div className="plan-body entry-text">
          <Markdown text={plan || '(the plan is empty)'} />
        </div>
        <footer className="plan-foot">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional): what to change. Send them with “Revise with notes” (Ctrl+Enter)"
            rows={2}
          />
          <div className="plan-actions">
            <button
              className={hasNotes ? 'btn btn-primary' : 'btn'}
              onClick={keepPlanning}
              title={hasNotes ? 'Send the notes to revise the plan (Ctrl+Enter)' : undefined}
            >
              {hasNotes ? 'Revise with notes' : 'Keep planning'}
            </button>
            <span className="plan-spacer" />
            <button
              className="btn"
              onClick={() => approve('default')}
              disabled={hasNotes}
              title={
                hasNotes ? 'Clear the notes to approve' : 'Approve; confirm every change afterwards'
              }
            >
              Approve · Ask
            </button>
            <button
              className="btn"
              onClick={() => approve('auto')}
              disabled={hasNotes}
              title={
                hasNotes
                  ? 'Clear the notes to approve'
                  : 'Approve; then a classifier approves or denies each step, asking only when unsure'
              }
            >
              Approve · Auto
            </button>
            <button
              className="btn"
              data-danger="1"
              onClick={() => approve('bypassPermissions')}
              disabled={hasNotes}
              title={
                hasNotes
                  ? 'Clear the notes to approve'
                  : 'Approve and bypass all permission prompts for edits and commands'
              }
            >
              Approve · Bypass
            </button>
            <button
              className="btn btn-primary"
              onClick={() => approve('acceptEdits')}
              disabled={hasNotes}
              title={
                hasNotes
                  ? 'Clear the notes to approve'
                  : 'Approve and accept file edits automatically (Ctrl+Enter)'
              }
            >
              Approve · Accept Edits
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}

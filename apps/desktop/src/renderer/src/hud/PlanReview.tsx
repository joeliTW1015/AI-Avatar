import { useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { PermissionMode } from '../../../shared/types'
import { useStore, type PermissionReq } from '../store/store'
import { LINKS, keepFileLinks } from './mdLinks'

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
    const st = useStore.getState()
    st.setMode(mode)
    st.playGesture('nod')
  }
  const keepPlanning = (): void => {
    void window.api.respondPermission(req.reqId, 'deny', {
      message: notes.trim() || 'Keep planning; the user wants to revise the plan before approving.'
    })
  }

  // Ctrl+Enter approves with Accept Edits; nothing else is bound, so Escape can't approve by accident.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        e.stopPropagation()
        approve('acceptEdits')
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
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            urlTransform={keepFileLinks}
            components={LINKS}
          >
            {plan || '(the plan is empty)'}
          </ReactMarkdown>
        </div>
        <footer className="plan-foot">
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional): what to change — Claude revises the plan with them"
            rows={2}
          />
          <div className="plan-actions">
            <button className="btn" onClick={keepPlanning}>
              Keep planning
            </button>
            <span className="plan-spacer" />
            <button
              className="btn"
              onClick={() => approve('default')}
              title="Approve; confirm every change afterwards"
            >
              Approve · Ask
            </button>
            <button
              className="btn"
              onClick={() => approve('auto')}
              title="Approve; then a classifier approves or denies each step, asking only when unsure"
            >
              Approve · Auto
            </button>
            <button
              className="btn btn-primary"
              onClick={() => approve('acceptEdits')}
              title="Approve and accept file edits automatically (Ctrl+Enter)"
            >
              Approve · Accept Edits
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}

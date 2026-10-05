import { useEffect, useMemo, useState } from 'react'
import { questionsOf } from './askInput'
import { useStore, type PermissionReq } from '../store/store'
import { play } from './sfx'

/** Per question: the picked option labels, and the typed "Other" text (used when "Other" is on). */
interface Pick {
  labels: string[]
  other: boolean
  text: string
}
const EMPTY: Pick = { labels: [], other: false, text: '' }

const answerOf = (p: Pick): string => {
  const parts = [...p.labels, ...(p.other && p.text.trim() ? [p.text.trim()] : [])]
  return parts.join(', ')
}

/**
 * Form for Claude's questions (AskUserQuestion): a card per question with its options, an "Other"
 * answer in your own words, then Send. Skipping tells Claude to carry on with its own judgment.
 */
export function AskQuestion(): React.JSX.Element | null {
  const req = useStore((s) => s.permissions[0])
  if (req?.toolName !== 'AskUserQuestion') return null
  return <AskDialog key={req.reqId} req={req} />
}

function AskDialog({ req }: { req: PermissionReq }): React.JSX.Element {
  const questions = useMemo(() => questionsOf(req.input), [req])
  const [picks, setPicks] = useState<Pick[]>(() => questions.map(() => EMPTY))
  const otherTab = useStore((s) =>
    req.tab && req.tab !== s.activeTab ? s.tabs.find((t) => t.id === req.tab) : undefined
  )

  const update = (i: number, fn: (p: Pick) => Pick): void =>
    setPicks((all) => all.map((p, j) => (j === i ? fn(p) : p)))

  const choose = (i: number, label: string): void =>
    update(i, (p) => {
      if (questions[i].multiSelect)
        return {
          ...p,
          labels: p.labels.includes(label)
            ? p.labels.filter((l) => l !== label)
            : [...p.labels, label]
        }
      return { labels: [label], other: false, text: p.text }
    })

  const toggleOther = (i: number): void =>
    update(i, (p) =>
      questions[i].multiSelect
        ? { ...p, other: !p.other }
        : { labels: [], other: true, text: p.text }
    )

  const complete = questions.length > 0 && picks.every((p) => answerOf(p) !== '')

  const send = (): void => {
    if (!complete) return
    const answers: Record<string, string> = {}
    questions.forEach((q, i) => (answers[q.question] = answerOf(picks[i])))
    void window.api.respondPermission(req.reqId, 'allow', { answers })
    play('allow')
    useStore.getState().playGesture('nod')
  }
  const skip = (): void => {
    play('deny')
    void window.api.respondPermission(req.reqId, 'deny', {
      message:
        'The user skipped these questions. Carry on with your best judgment, or ask again in plain text.'
    })
  }

  // Ctrl+Enter sends; Escape never answers by accident (Skip is a button).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        e.stopPropagation()
        send()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="Questions">
      <div className="ask-form">
        <header className="settings-head">
          <div>
            <div className="label settings-eyebrow">
              Question{questions.length > 1 ? 's' : ''}
              {otherTab ? ` · Project ${otherTab.name}` : ''}
            </div>
            <h1 className="settings-title">Claude needs your input</h1>
          </div>
        </header>
        <div className="ask-body">
          {questions.length === 0 && <p className="ask-empty">(no questions were provided)</p>}
          {questions.map((q, i) => (
            <fieldset key={i} className="ask-q">
              <legend>
                {q.header && <span className="label ask-chip">{q.header}</span>}
                <span className="ask-text">{q.question}</span>
              </legend>
              <div className="ask-hint label">{q.multiSelect ? 'Choose any' : 'Choose one'}</div>
              <div className="ask-options">
                {q.options.map((o) => {
                  const on = picks[i].labels.includes(o.label)
                  return (
                    <button
                      key={o.label}
                      type="button"
                      className="ask-option"
                      role={q.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={on}
                      onClick={() => choose(i, o.label)}
                    >
                      <span className="ask-mark" data-multi={q.multiSelect ? '1' : undefined} />
                      <span className="ask-label">{o.label}</span>
                      {o.description && <span className="ask-desc">{o.description}</span>}
                    </button>
                  )
                })}
                <div className="ask-option ask-other" data-on={picks[i].other ? '1' : undefined}>
                  <button
                    type="button"
                    className="ask-other-head"
                    role={q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={picks[i].other}
                    onClick={() => toggleOther(i)}
                  >
                    <span className="ask-mark" data-multi={q.multiSelect ? '1' : undefined} />
                    <span className="ask-label">Other</span>
                  </button>
                  <input
                    className="ask-other-input"
                    value={picks[i].text}
                    placeholder="Your own answer…"
                    aria-label={`Other answer for: ${q.question}`}
                    onFocus={() => !picks[i].other && toggleOther(i)}
                    onChange={(e) => update(i, (p) => ({ ...p, text: e.target.value }))}
                  />
                </div>
              </div>
            </fieldset>
          ))}
        </div>
        <footer className="plan-foot">
          <div className="plan-actions">
            <button className="btn" onClick={skip} title="Let Claude decide">
              Skip
            </button>
            <span className="plan-spacer" />
            <button
              className="btn btn-primary"
              disabled={!complete}
              onClick={send}
              title="Send the answers (Ctrl+Enter)"
            >
              Send answers
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}

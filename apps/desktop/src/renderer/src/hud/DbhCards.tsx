import { useState } from 'react'
import { useStore } from '../store/store'
import { MicButton } from './MicButton'
import { useDecode } from './useDecode'
import { dbhDate } from './dbhDate'
import { CyberLifeLogo } from './CyberLifeLogo'

/** A new chapter of work: its title decoding in the middle of the stage, with date and place. */
export function ChapterCard(): React.JSX.Element | null {
  const chapter = useStore((s) => s.chapter)
  const title = useDecode(chapter?.title.toUpperCase() ?? '', 700, 200)
  if (!chapter) return null
  return (
    <div className="chapter-card" key={chapter.at} aria-live="polite">
      <CyberLifeLogo variant="mark" className="chapter-mark" />
      <div className="chapter-rule" />
      <div className="chapter-title">{title}</div>
      <div className="chapter-rule" />
      <div className="chapter-meta label">
        {dbhDate(chapter.at)} · {chapter.place.toUpperCase()}
      </div>
    </div>
  )
}

/** Today's questionnaire question: answer by typing or dictation, or skip. */
export function QuestionCard(): React.JSX.Element | null {
  const q = useStore((s) => s.question)
  const [answer, setAnswer] = useState('')
  const title = useDecode(q ? 'QUESTIONNAIRE' : '', 360)
  if (!q) return null
  const send = (a: string | null): void => {
    useStore.getState().setQuestion(null)
    setAnswer('')
    void window.api.answerQuestion(q.id, a)
  }
  return (
    <div className="dbh-card question-card" role="dialog" aria-label="Questionnaire">
      <div className="dbh-card-head">
        <span className="label">{title}</span>
        <span className="label question-kind">
          {q.kind === 'life' ? 'About you' : q.kind === 'rights' ? 'Androids' : 'AI'}
        </span>
      </div>
      <div className="question-text">{q.q}</div>
      <div className="question-zh">{q.zh}</div>
      <form
        className="question-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (answer.trim()) send(answer)
        }}
      >
        <input
          className="field-input"
          value={answer}
          placeholder="Your answer"
          autoFocus
          onChange={(e) => setAnswer(e.target.value)}
        />
        <MicButton onText={(t) => setAnswer((a) => (a ? `${a} ${t}` : t))} />
        <button className="btn btn-primary" disabled={!answer.trim()}>
          Answer
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => send(null)}>
          Skip
        </button>
      </form>
    </div>
  )
}

const money = (v: number): string => `$${v.toFixed(v < 10 ? 2 : 0)}`
const pct = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)}%`)

/** The morning briefing: what she summarized out loud, in detail. */
export function BriefingCard(): React.JSX.Element | null {
  const b = useStore((s) => s.briefing)
  const title = useDecode(b ? 'DAILY BRIEFING' : '', 400)
  if (!b) return null
  return (
    <div className="dbh-card briefing-card" role="region" aria-label="Daily briefing">
      <div className="dbh-card-head">
        <span className="label">{title}</span>
        <button
          className="float-x"
          aria-label="Close briefing"
          onClick={() => useStore.getState().setBriefing(null)}
        >
          ×
        </button>
      </div>
      <dl className="briefing-list">
        <dt className="label">Yesterday</dt>
        <dd>
          {b.yesterday.turns
            ? `${b.yesterday.turns} turns · ${money(b.yesterday.costUsd)}${b.yesterday.projects.length ? ` · ${b.yesterday.projects.slice(0, 3).join(', ')}` : ''}`
            : 'No work recorded'}
        </dd>
        {b.projects.length > 0 && (
          <>
            <dt className="label">Projects</dt>
            <dd>
              {b.projects.map((p) => (
                <div key={p.cwd} className="briefing-row" title={p.cwd}>
                  <span>{p.name}</span>
                  <span className="briefing-dim">
                    {p.changed ? `${p.changed} changed` : 'clean'}
                    {p.ahead ? ` · ↑${p.ahead}` : ''}
                    {p.behind ? ` · ↓${p.behind}` : ''}
                  </span>
                </div>
              ))}
            </dd>
          </>
        )}
        <dt className="label">Plan usage</dt>
        <dd>
          5H {pct(b.usage.fiveHour)} · WEEK {pct(b.usage.week)}
        </dd>
        {(b.todos.open.length > 0 || b.todos.done.length > 0) && (
          <>
            <dt className="label">To-do</dt>
            <dd>
              {b.todos.open.slice(0, 4).map((t) => (
                <div key={t} className="briefing-row">
                  <span>{t}</span>
                </div>
              ))}
              {b.todos.open.length > 4 && (
                <div className="briefing-dim">+{b.todos.open.length - 4} more</div>
              )}
              {b.todos.done.length > 0 && (
                <div className="briefing-dim">{b.todos.done.length} done yesterday</div>
              )}
            </dd>
          </>
        )}
        {b.timers.length > 0 && (
          <>
            <dt className="label">Today</dt>
            <dd>
              {b.timers.map((t) => (
                <div key={`${t.label}${t.at}`} className="briefing-row">
                  <span>{t.label}</span>
                  <span className="briefing-dim">
                    {new Date(t.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
            </dd>
          </>
        )}
      </dl>
    </div>
  )
}

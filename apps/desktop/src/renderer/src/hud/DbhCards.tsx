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
const tokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n)
const ago = (ts: number): string => {
  const m = Math.max(1, Math.round((Date.now() - ts) / 60_000))
  return m < 60
    ? `${m}m ago`
    : m < 1440
      ? `${Math.round(m / 60)}h ago`
      : `${Math.round(m / 1440)}d ago`
}

/** A weather / news section: a scanning placeholder while it loads, then it unfolds. */
function FeedSection({
  title,
  loading,
  children
}: {
  title: string
  loading: boolean
  children: React.ReactNode
}): React.JSX.Element | null {
  if (!loading && !children) return null
  return (
    <>
      <dt className="label">{title}</dt>
      <dd>
        {loading ? (
          <div className="feed-loading" aria-busy="true">
            <span className="label">ANALYZING…</span>
            <span className="feed-cells">
              {Array.from({ length: 8 }, (_, i) => (
                <i key={i} style={{ animationDelay: `${i * 90}ms` }} />
              ))}
            </span>
            <span className="feed-scan" />
          </div>
        ) : (
          <div className="feed-ready">{children}</div>
        )}
      </dd>
    </>
  )
}

/** The morning briefing: what she summarized out loud, in detail. */
export function BriefingCard(): React.JSX.Element | null {
  const b = useStore((s) => s.briefing)
  const feed = useStore((s) => s.briefingFeed)
  const title = useDecode(b ? 'DAILY BRIEFING' : '', 400)
  if (!b) return null
  const loading = feed === 'loading'
  const data = typeof feed === 'object' ? feed : null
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
        <dt className="label">Today</dt>
        <dd>
          {b.todos.open.length ? (
            <>
              {b.todos.open.slice(0, 5).map((t) => (
                <div key={t} className="briefing-row">
                  <span>{t}</span>
                </div>
              ))}
              {b.todos.open.length > 5 && (
                <div className="briefing-dim">+{b.todos.open.length - 5} more</div>
              )}
            </>
          ) : (
            <span className="briefing-dim">Nothing open</span>
          )}
        </dd>
        <dt className="label">Yesterday</dt>
        <dd>
          {b.todos.done.length > 0 && (
            <>
              {b.todos.done.slice(0, 4).map((t) => (
                <div key={t} className="briefing-row">
                  <span>✓ {t}</span>
                </div>
              ))}
              {b.todos.done.length > 4 && (
                <div className="briefing-dim">+{b.todos.done.length - 4} more done</div>
              )}
            </>
          )}
          <div className="briefing-dim">
            {b.yesterday.turns
              ? `${b.yesterday.turns} turns · ${money(b.yesterday.costUsd)} · ${tokens(b.yesterday.inputTokens)} in / ${tokens(b.yesterday.outputTokens)} out`
              : 'No work recorded'}
          </div>
        </dd>
        {b.incoming.length > 0 && (
          <>
            <dt className="label">Incoming</dt>
            <dd>
              {b.incoming.map((p) => (
                <div key={p.project} className="briefing-commits">
                  <div className="briefing-dim">{p.project}</div>
                  {p.commits.map((c) => (
                    <div key={c.time + c.title} className="briefing-row">
                      <span>{c.title}</span>
                      <span className="briefing-dim">
                        {c.author} · {ago(c.time)}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </dd>
          </>
        )}
        <FeedSection title="Weather" loading={loading}>
          {data?.weather.length
            ? data.weather.map((w) => (
                <div key={w.city} className="briefing-row">
                  <span>{w.city}</span>
                  <span className="briefing-dim">{w.line}</span>
                </div>
              ))
            : null}
        </FeedSection>
        <FeedSection title="News" loading={loading}>
          {data?.news.length
            ? data.news.map((n, i) => (
                <div key={i} className="briefing-news">
                  <span className="briefing-tag">{n.region}</span>
                  <span>{n.text}</span>
                </div>
              ))
            : null}
        </FeedSection>
      </dl>
    </div>
  )
}
